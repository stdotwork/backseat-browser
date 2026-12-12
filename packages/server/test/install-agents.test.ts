import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { agentConfigPath, agentEntry, findAgents, hasAgentServer, installAgent, uninstallAgent } from '../src/install.js';
import { addCodexServer, addJsonServer } from '../src/install-config.js';

const server = { command: '/h/backseat-browser', args: ['mcp'] };

let root: string;
let home: string;
let codexHome: string;
let bin: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backseat-browser-agents-'));
  home = join(root, 'home');
  codexHome = join(root, 'elsewhere', 'codex');
  bin = join(root, 'bin');
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * A `codex` that does what `codex mcp add|remove` does: it edits `$CODEX_HOME/config.toml`, else `~/.codex/config.toml`.
 * It sets its own PATH for `mkdir`, `sed` and `mv`, so the tests' PATH can stay without the system folders.
 */
async function fakeCodex(): Promise<void> {
  const script = `#!/bin/sh
PATH=/usr/bin:/bin
dir="\${CODEX_HOME:-$HOME/.codex}"
file="$dir/config.toml"
[ "$1" = mcp ] || exit 2
case "$2" in
  add)
    name="$3"; cmd="$5"; shift 5
    mkdir -p "$dir"
    args=""
    for a in "$@"; do args="$args, \\"$a\\""; done
    printf '\\n[mcp_servers.%s]\\ncommand = "%s"\\nargs = [%s]\\n' "$name" "$cmd" "\${args#, }" >> "$file"
    ;;
  remove)
    [ -f "$file" ] && sed "/^\\[mcp_servers\\.$3\\]/,\\$d" "$file" > "$file.new" && mv "$file.new" "$file"
    ;;
esac
`;
  await writeFile(join(bin, 'codex'), script);
  await chmod(join(bin, 'codex'), 0o755);
}

// PATH is only the test's own folder: the system folders would find the host's real `codex` or `claude`.
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ HOME: home, PATH: bin, ...extra });
const tables = (source: string): Record<string, Record<string, unknown>> => (parseToml(source).mcp_servers ?? {}) as Record<string, Record<string, unknown>>;

describe('where the Codex config is', () => {
  it('is under CODEX_HOME when that is set, and ~/.codex otherwise (also when it is empty)', () => {
    expect(agentConfigPath('codex', home, env({ CODEX_HOME: codexHome }))).toBe(join(codexHome, 'config.toml'));
    expect(agentConfigPath('codex', home, env())).toBe(join(home, '.codex', 'config.toml'));
    expect(agentConfigPath('codex', home, env({ CODEX_HOME: '  ' }))).toBe(join(home, '.codex', 'config.toml'));
    expect(agentConfigPath('claude', home, env({ CODEX_HOME: codexHome }))).toBe(join(home, '.claude.json'));
    const claudeDir = join(root, 'custom-claude');
    expect(agentConfigPath('claude', home, env({ CLAUDE_CONFIG_DIR: claudeDir }))).toBe(join(claudeDir, '.claude.json'));
    expect(agentConfigPath('claude', home, env({ CLAUDE_CONFIG_DIR: '  ' }))).toBe(join(home, '.claude.json'));
  });

  it('finds Codex by a config under CODEX_HOME', async () => {
    expect(await findAgents(home, env({ CODEX_HOME: codexHome }))).toEqual([]);
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), 'model = "x"\n');
    expect(await findAgents(home, env({ CODEX_HOME: codexHome }))).toEqual(['codex']);
    expect(await findAgents(home, env())).toEqual([]);
  });
});

describe('adding and removing Codex', () => {
  it('through a file edit: honours CODEX_HOME and sets the tool timeout above a browser prompt\'s wait', async () => {
    const result = await installAgent({ agent: 'codex', home, env: env({ CODEX_HOME: codexHome }), server });
    expect(result).toEqual({ agent: 'codex', configPath: join(codexHome, 'config.toml'), method: 'file' });
    const entry = tables(await readFile(join(codexHome, 'config.toml'), 'utf8'))['backseat-browser'];
    expect(entry).toEqual({ command: '/h/backseat-browser', args: ['mcp', '--agent', 'codex'], tool_timeout_sec: 330 });
    const removed = await uninstallAgent({ agent: 'codex', home, env: env({ CODEX_HOME: codexHome }) });
    expect(removed.removed).toBe(true);
    expect(tables(await readFile(join(codexHome, 'config.toml'), 'utf8'))['backseat-browser']).toBeUndefined();
  });

  // The fake `codex` is a shell script, which Windows does not run.
  it.skipIf(process.platform === 'win32')('through `codex mcp add`: finds the entry under CODEX_HOME and adds the timeout key, once', async () => {
    await fakeCodex();
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), '# mine\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "o"\n');
    const options = { agent: 'codex' as const, home, env: env({ CODEX_HOME: codexHome }), server };
    expect((await installAgent(options)).method).toBe('cli');
    const first = await readFile(join(codexHome, 'config.toml'), 'utf8');
    expect(first.startsWith('# mine\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "o"\n')).toBe(true);
    expect(tables(first)['backseat-browser']).toEqual({ command: '/h/backseat-browser', args: ['mcp', '--agent', 'codex'], tool_timeout_sec: 330 });
    await installAgent(options);
    const second = await readFile(join(codexHome, 'config.toml'), 'utf8');
    expect(second.match(/^\[mcp_servers\.backseat-browser\]$/gm)).toHaveLength(1);
    expect(second.match(/tool_timeout_sec/g)).toHaveLength(1);
    expect(tables(second).other).toEqual({ command: 'o' });
    expect((await uninstallAgent(options)).removed).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('through `codex mcp add` without CODEX_HOME: writes ~/.codex/config.toml with the key', async () => {
    await fakeCodex();
    await installAgent({ agent: 'codex', home, env: env(), server });
    expect(tables(await readFile(join(home, '.codex', 'config.toml'), 'utf8'))['backseat-browser']?.tool_timeout_sec).toBe(330);
  });

  it('leaves a timeout the table already has', async () => {
    const table = '[mcp_servers.backseat-browser]\ncommand = "/old"\nargs = ["mcp"]\ntool_timeout_sec = 600\n';
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), table);
    await fakeCodex();
    // The fake re-adds the table after the real flow removes the old one, so check the helper that decides.
    const { ensureCodexToolTimeout } = await import('../src/install-config.js');
    expect(ensureCodexToolTimeout(table)).toBe(table);
  });
});

describe('expanded MCP client paths, detection, install, and uninstall', () => {
  it('resolves config paths across Linux, macOS, and Windows and honours env overrides', () => {
    expect(agentConfigPath('claude', '/home/ada', { CLAUDE_CONFIG_DIR: '/cfg/claude' }, 'linux')).toBe('/cfg/claude/.claude.json');
    expect(agentConfigPath('claude-desktop', '/home/ada', { XDG_CONFIG_HOME: '/cfg' }, 'linux')).toBe('/cfg/Claude/claude_desktop_config.json');
    expect(agentConfigPath('claude-desktop', '/Users/ada', {}, 'darwin')).toBe('/Users/ada/Library/Application Support/Claude/claude_desktop_config.json');
    expect(agentConfigPath('claude-desktop', 'C:\\Users\\ada', { APPDATA: 'C:\\Users\\ada\\AppData\\Roaming' }, 'win32')).toBe('C:\\Users\\ada\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
    expect(agentConfigPath('cursor', '/home/ada', {}, 'linux')).toBe('/home/ada/.cursor/mcp.json');
    expect(agentConfigPath('windsurf', '/home/ada', {}, 'linux')).toBe('/home/ada/.codeium/windsurf/mcp_config.json');
    expect(agentConfigPath('vscode', '/home/ada', {}, 'linux')).toBe('/home/ada/.config/Code/User/mcp.json');
    expect(agentConfigPath('vscode', '/Users/ada', {}, 'darwin')).toBe('/Users/ada/Library/Application Support/Code/User/mcp.json');
    expect(agentConfigPath('vscode', 'C:\\Users\\ada', { APPDATA: 'C:\\Users\\ada\\AppData\\Roaming' }, 'win32')).toBe('C:\\Users\\ada\\AppData\\Roaming\\Code\\User\\mcp.json');
    expect(agentConfigPath('opencode', '/home/ada', { XDG_CONFIG_HOME: '/cfg' }, 'linux')).toBe('/cfg/opencode/opencode.json');
    expect(agentConfigPath('gemini', '/home/ada', {}, 'linux')).toBe('/home/ada/.gemini/settings.json');
    expect(agentConfigPath('antigravity', '/home/ada', {}, 'linux')).toBe('/home/ada/.gemini/antigravity/mcp_config.json');
    expect(agentConfigPath('t3', '/home/ada', {}, 'linux')).toBe('/home/ada/.t3/userdata/settings.json');
    expect(agentConfigPath('t3', '/home/ada', { T3CODE_HOME: '/srv/t3' }, 'linux')).toBe('/srv/t3/userdata/settings.json');
    expect(agentConfigPath('t3', 'C:\\Users\\ada', {}, 'win32')).toBe('C:\\Users\\ada\\.t3\\userdata\\settings.json');
  });

  it('detects clients by config directories/files without false positives between Gemini CLI and Antigravity', async () => {
    const testEnv = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config') };
    expect(await findAgents(home, testEnv, { platform: 'linux' })).toEqual([]);

    await mkdir(join(home, '.gemini', 'antigravity'), { recursive: true });
    expect(await findAgents(home, testEnv, { platform: 'linux' })).toEqual(['antigravity']);

    await writeFile(join(home, '.gemini', 'settings.json'), '{}\n');
    await mkdir(join(home, '.cursor'), { recursive: true });
    await mkdir(join(home, '.codeium', 'windsurf'), { recursive: true });
    await mkdir(join(home, '.config', 'Code', 'User'), { recursive: true });
    await mkdir(join(home, '.config', 'opencode'), { recursive: true });
    await mkdir(join(home, '.config', 'Claude'), { recursive: true });
    await mkdir(join(home, '.t3', 'userdata'), { recursive: true });

    expect(await findAgents(home, testEnv, { platform: 'linux' })).toEqual([
      'claude-desktop',
      'cursor',
      'windsurf',
      'vscode',
      'opencode',
      'gemini',
      'antigravity',
      't3',
    ]);
  });

  it('installs, detects, idempotently re-adds, and uninstalls every JSON client while preserving unrelated keys', async () => {
    const testEnv = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config') };
    const clients = ['claude-desktop', 'cursor', 'windsurf', 'vscode', 'opencode', 'gemini', 'antigravity', 't3'] as const;

    for (const agent of clients) {
      const configPath = agentConfigPath(agent, home, testEnv, 'linux');
      await mkdir(join(configPath, '..'), { recursive: true });
      await writeFile(configPath, `${JSON.stringify({ keepMe: true }, null, 2)}\n`);

      expect(await hasAgentServer(agent, configPath)).toBe(false);
      const first = await installAgent({ agent, home, env: testEnv, server, platform: 'linux' });
      expect(first).toEqual({ agent, configPath, method: 'file' });
      expect(await hasAgentServer(agent, configPath)).toBe(true);

      const contentAfterFirst = await readFile(configPath, 'utf8');
      expect(JSON.parse(contentAfterFirst)).toMatchObject({ keepMe: true });

      await installAgent({ agent, home, env: testEnv, server, platform: 'linux' });
      expect(await readFile(configPath, 'utf8')).toBe(contentAfterFirst);

      const removed = await uninstallAgent({ agent, home, env: testEnv, platform: 'linux' });
      expect(removed).toEqual({ agent, configPath, method: 'file', removed: true });
      expect(await hasAgentServer(agent, configPath)).toBe(false);
      expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({ keepMe: true });
    }
  });
});

describe('the entry names its agent', () => {
  /** The arguments of the `backseat-browser` entries in one config, whatever its format. */
  function entryArgs(agent: string, source: string): unknown[] {
    if (agent === 'codex') {
      const table = tables(source)['backseat-browser'];
      return table === undefined ? [] : [table.args];
    }
    const config = JSON.parse(source) as Record<string, Record<string, Record<string, unknown>>>;
    const container = agent === 'vscode' ? config.servers : agent === 'opencode' ? config.mcp : config.mcpServers;
    const entry = container?.['backseat-browser'];
    if (entry === undefined) return [];
    return [agent === 'opencode' ? (entry.command as string[]).slice(1) : entry.args];
  }

  it('writes --agent <id>, counts an entry without it as added, and replaces it rather than adding a second', async () => {
    const testEnv = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config') };
    const old = { command: '/h/backseat-browser', args: ['mcp'] };
    for (const agent of ['claude', 'codex', 'claude-desktop', 'cursor', 'windsurf', 'vscode', 'opencode', 'gemini', 'antigravity', 't3'] as const) {
      const configPath = agentConfigPath(agent, home, testEnv, 'linux');
      await mkdir(join(configPath, '..'), { recursive: true });
      // An entry from before the flag, as an older setup wrote it.
      const format = agent === 'codex' ? undefined : agent === 'claude' ? 'claude' : agent === 'vscode' ? 'vscode' : agent === 'opencode' ? 'opencode' : 'mcpServers';
      await writeFile(configPath, format === undefined ? addCodexServer('', old) : addJsonServer('{"keepMe":true}', old, format));
      expect(await hasAgentServer(agent, configPath)).toBe(true);

      await installAgent({ agent, home, env: testEnv, server, platform: 'linux' });
      const source = await readFile(configPath, 'utf8');
      expect(entryArgs(agent, source)).toEqual([['mcp', '--agent', agent]]);
      if (agent === 'codex') expect(source.split('[mcp_servers.backseat-browser]').length - 1).toBe(1);

      expect((await uninstallAgent({ agent, home, env: testEnv, platform: 'linux' })).removed).toBe(true);
      expect(await hasAgentServer(agent, configPath)).toBe(false);
    }
  });

  it('tells an entry that names its agent from one that does not, in every config format', async () => {
    const testEnv = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config') };
    const old = { command: '/h/backseat-browser', args: ['mcp'] };
    for (const agent of ['claude', 'codex', 'claude-desktop', 'cursor', 'windsurf', 'vscode', 'opencode', 'gemini', 'antigravity', 't3'] as const) {
      const configPath = agentConfigPath(agent, home, testEnv, 'linux');
      expect(await agentEntry(agent, configPath)).toBeUndefined();
      await mkdir(join(configPath, '..'), { recursive: true });
      const format = agent === 'codex' ? undefined : agent === 'claude' ? 'claude' : agent === 'vscode' ? 'vscode' : agent === 'opencode' ? 'opencode' : 'mcpServers';
      const write = async (args: string[]): Promise<void> => {
        const entry = { ...old, args };
        await writeFile(configPath, format === undefined ? addCodexServer('', entry) : addJsonServer('{}', entry, format));
      };
      await write(['mcp']);
      expect(await agentEntry(agent, configPath), `${agent}: an entry from before the flag`).toEqual({ tagged: false });
      await write(['mcp', '--agent', agent === 'cursor' ? 'codex' : 'cursor']);
      expect(await agentEntry(agent, configPath), `${agent}: an entry that names another agent`).toEqual({ tagged: false });
      await write(['mcp', '--agent']);
      expect(await agentEntry(agent, configPath), `${agent}: a flag without its value`).toEqual({ tagged: false });
      await installAgent({ agent, home, env: testEnv, server, platform: 'linux' });
      expect(await agentEntry(agent, configPath), `${agent}: an entry setup wrote`).toEqual({ tagged: true });
    }
  });

  it.skipIf(process.platform === 'win32')('passes --agent to codex mcp add', async () => {
    await fakeCodex();
    await installAgent({ agent: 'codex', home, env: env(), server });
    expect(tables(await readFile(join(home, '.codex', 'config.toml'), 'utf8'))['backseat-browser']?.args).toEqual(['mcp', '--agent', 'codex']);
  });
});
