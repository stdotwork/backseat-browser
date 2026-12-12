import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SETUP_AGENTS, type AgentsStatus, type SetupStatus } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentConnections } from '../src/agent-connections.js';
import { Setup } from '../src/setup.js';

let root: string;
let home: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backseat-browser-setup-'));
  home = join(root, 'home');
  await mkdir(home, { recursive: true });
  env = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config'), T3CODE_HOME: join(root, 't3') };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const server = { command: '/usr/bin/node', args: ['/x/cli.js', 'mcp'] };
const probe = (t3: AgentsStatus['t3']) => ({ status: async (): Promise<AgentsStatus> => ({ t3 }) });
const found = (...names: string[]) => async (name: string): Promise<string | undefined> => (names.includes(name) ? `/bin/${name}` : undefined);

async function recordT3(origin: string): Promise<void> {
  await mkdir(join(root, 't3', 'userdata'), { recursive: true });
  await writeFile(join(root, 't3', 'userdata', 'server-runtime.json'), JSON.stringify({ version: 1, origin, pid: process.pid, startedAt: new Date().toISOString() }));
}

describe('setup status', () => {
  it('reports which agents are found and which have the backseat-browser entry in their user config', async () => {
    await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'backseat-browser': { type: 'stdio', command: 'x', args: [] }, other: {} } }));
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex', 'config.toml'), '[mcp_servers.other]\ncommand = "y"\n');
    await mkdir(join(home, '.cursor'), { recursive: true });
    const status = await new Setup({ env, server, agents: probe({ state: 'stopped' }), find: found('claude', 'codex'), platform: 'linux' }).status();
    expect(status.agents.map((a) => a.id)).toEqual([...SETUP_AGENTS]);
    expect(status.agents.find((a) => a.id === 'claude')).toEqual({ id: 'claude', found: true, registered: true, tagged: false });
    expect(status.agents.find((a) => a.id === 'codex')).toEqual({ id: 'codex', found: true, registered: false });
    expect(status.agents.find((a) => a.id === 'cursor')).toEqual({ id: 'cursor', found: true, registered: false });
    expect(status.agents.find((a) => a.id === 'vscode')).toEqual({ id: 'vscode', found: false, registered: false });
    expect(status.server).toEqual(server);
  });

  it('reads the config files and starts no agent command', async () => {
    // A `claude` that records every start would show if the status ran it.
    const bin = join(root, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'claude'), `#!/bin/sh\necho ran >> "${join(root, 'ran')}"\n`);
    await chmod(join(bin, 'claude'), 0o755);
    await new Setup({ env: { ...env, PATH: bin }, server, agents: probe({ state: 'missing' }), platform: 'linux' }).status();
    expect(existsSync(join(root, 'ran'))).toBe(false);
  });

  it('treats a config it cannot parse as not registered, and a missing agent as not found', async () => {
    await writeFile(join(home, '.claude.json'), '{ not json');
    const status = await new Setup({ env, server, agents: probe({ state: 'missing' }), find: found(), platform: 'linux' }).status();
    expect(status.agents.find((a) => a.id === 'claude')).toEqual({ id: 'claude', found: true, registered: false });
    expect(status.agents.find((a) => a.id === 'codex')).toEqual({ id: 'codex', found: false, registered: false });
    expect(status.t3).toEqual({ state: 'missing' });
  });

  it('detects clients by both CLI executables and config directories', async () => {
    await mkdir(join(home, '.codeium', 'windsurf'), { recursive: true });
    await mkdir(join(home, '.config', 'opencode'), { recursive: true });
    const status = await new Setup({
      env,
      server,
      agents: probe({ state: 'missing' }),
      find: found('code', 'agy'),
      platform: 'linux',
    }).status();
    const detected = status.agents.filter((a) => a.found).map((a) => a.id);
    expect(detected).toEqual(['windsurf', 'vscode', 'opencode', 'antigravity']);
  });

  it('gives T3 Code its address from server-runtime.json only while it runs', async () => {
    await recordT3('http://127.0.0.1:3773');
    expect((await new Setup({ env, server, agents: probe({ state: 'running' }), find: found(), platform: 'linux' }).status()).t3).toEqual({
      state: 'running',
      origin: 'http://127.0.0.1:3773',
    });
    expect((await new Setup({ env, server, agents: probe({ state: 'stopped' }), find: found(), platform: 'linux' }).status()).t3).toEqual({ state: 'stopped' });
  });

  it('gives no address for one Backseat Browser would not send anything to', async () => {
    await recordT3('http://192.168.1.5:3773');
    expect((await new Setup({ env, server, agents: probe({ state: 'running' }), find: found(), platform: 'linux' }).status()).t3).toEqual({ state: 'running' });
  });

  it('passes the refresh request to T3 Code\'s own probe', async () => {
    const seen: boolean[] = [];
    const agents = { status: async (refresh?: boolean): Promise<AgentsStatus> => (seen.push(refresh === true), { t3: { state: 'missing' } }) };
    await new Setup({ env, server, agents, find: found(), platform: 'linux' }).status(true);
    expect(seen).toEqual([true]);
  });
});

describe('adding one agent', () => {
  it('registers backseat-browser in that agent\'s config as `backseat-browser install --codex` does, and in nothing else', async () => {
    const setup = new Setup({ env, server, agents: probe({ state: 'missing' }), find: found('claude', 'codex'), platform: 'linux' });
    const status: SetupStatus = await setup.addAgent('codex');
    expect(status.agents.find((a) => a.id === 'claude')).toEqual({ id: 'claude', found: true, registered: false });
    expect(status.agents.find((a) => a.id === 'codex')).toEqual({ id: 'codex', found: true, registered: true, tagged: true });
    expect(await readFile(join(home, '.codex', 'config.toml'), 'utf8')).toBe(
      '[mcp_servers.backseat-browser]\ncommand = "/usr/bin/node"\nargs = ["/x/cli.js", "mcp", "--agent", "codex"]\ntool_timeout_sec = 330\n',
    );
    expect(existsSync(join(home, '.claude.json'))).toBe(false);
    // The browser link is not touched.
    expect(existsSync(join(home, '.config'))).toBe(false);
    expect(existsSync(join(home, '.local'))).toBe(false);
  });

  it('writes Codex\'s entry under CODEX_HOME when that is set', async () => {
    const codexHome = join(root, 'codex-home');
    const setup = new Setup({ env: { ...env, CODEX_HOME: codexHome }, server, agents: probe({ state: 'missing' }), find: found('codex'), platform: 'linux' });
    const status = await setup.addAgent('codex');
    expect(status.agents.find((agent) => agent.id === 'codex')?.registered).toBe(true);
    expect(await readFile(join(codexHome, 'config.toml'), 'utf8')).toContain('[mcp_servers.backseat-browser]');
    expect(existsSync(join(home, '.codex'))).toBe(false);
  });

  it('keeps the rest of a Claude Code config', async () => {
    await writeFile(join(home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { type: 'stdio', command: 'o', args: [] } } }));
    await new Setup({ env, server, agents: probe({ state: 'missing' }), find: found('claude'), platform: 'linux' }).addAgent('claude');
    const config = JSON.parse(await readFile(join(home, '.claude.json'), 'utf8')) as { theme: string; mcpServers: Record<string, unknown> };
    expect(config.theme).toBe('dark');
    expect(Object.keys(config.mcpServers).sort()).toEqual(['backseat-browser', 'other']);
  });

  it('adds Cursor, VS Code, OpenCode, Gemini CLI, Windsurf, Claude Desktop, and Antigravity', async () => {
    const setup = new Setup({ env, server, agents: probe({ state: 'missing' }), find: found(), platform: 'linux' });
    for (const id of ['cursor', 'vscode', 'opencode', 'gemini', 'windsurf', 'claude-desktop', 'antigravity'] as const) {
      const status = await setup.addAgent(id);
      expect(status.agents.find((agent) => agent.id === id)?.registered, id).toBe(true);
    }
    const vscodeConfig = JSON.parse(await readFile(join(home, '.config', 'Code', 'User', 'mcp.json'), 'utf8')) as {
      servers: Record<string, unknown>;
    };
    expect(vscodeConfig.servers['backseat-browser']).toEqual({ type: 'stdio', command: server.command, args: [...server.args, '--agent', 'vscode'] });

    const opencodeConfig = JSON.parse(await readFile(join(home, '.config', 'opencode', 'opencode.json'), 'utf8')) as {
      mcp: Record<string, unknown>;
    };
    expect(opencodeConfig.mcp['backseat-browser']).toEqual({
      type: 'local',
      command: [server.command, ...server.args, '--agent', 'opencode'],
      enabled: true,
    });
  });

  it('is repeatable and refuses unsupported agents', async () => {
    const setup = new Setup({ env, server, agents: probe({ state: 'missing' }), find: found('codex'), platform: 'linux' });
    await setup.addAgent('codex');
    await setup.addAgent('codex');
    expect((await readFile(join(home, '.codex', 'config.toml'), 'utf8')).match(/\[mcp_servers\.backseat-browser\]/g)).toHaveLength(1);
    await expect(setup.addAgent('t3-code')).rejects.toThrow('Unsupported agent');
    await expect(setup.addAgent(undefined)).rejects.toThrow('Unsupported agent');
  });
});

describe('setup status and connections', () => {
  it('says per registered agent whether its entry names that agent', async () => {
    // Cursor's entry is from an older setup (no --agent); Claude Code's names Claude Code; Codex's names another agent.
    await mkdir(join(home, '.cursor'), { recursive: true });
    await writeFile(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { 'backseat-browser': { command: 'x', args: ['mcp'] } } }));
    await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'backseat-browser': { type: 'stdio', command: 'x', args: ['mcp', '--agent', 'claude'], env: {} } } }));
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex', 'config.toml'), '[mcp_servers.backseat-browser]\ncommand = "x"\nargs = ["mcp", "--agent", "cursor"]\n');
    const status = await new Setup({ env, server, agents: probe({ state: 'missing' }), find: found(), platform: 'linux' }).status();
    const tagged = Object.fromEntries(status.agents.map((a) => [a.id, a.tagged]));
    expect(tagged).toMatchObject({ cursor: false, claude: true, codex: false });
    expect(tagged.windsurf).toBeUndefined();
  });

  it('gives each agent its last connection and says that connections are recorded', async () => {
    const connections = new AgentConnections(join(root, 'state'), () => new Date('2026-12-01T10:00:00.000Z'));
    await connections.record('t3', 'claude-code');
    const status = await new Setup({ env, server, agents: probe({ state: 'missing' }), find: found('claude'), platform: 'linux', connections }).status();
    expect(status.recordsConnections).toBe(true);
    expect(status.agents.find((a) => a.id === 't3')).toEqual({ id: 't3', found: false, registered: false, lastConnectedAt: '2026-12-01T10:00:00.000Z' });
    expect(status.agents.find((a) => a.id === 'claude')).toEqual({ id: 'claude', found: true, registered: false });
  });

  it('reports the helper version it was given, and leaves the field out for a development build', async () => {
    const setup = (version?: string) => new Setup({ env, server, agents: probe({ state: 'missing' }), find: found(), platform: 'linux', version });
    expect((await setup('0.2.0-rc.1').status()).helperVersion).toBe('0.2.0-rc.1');
    // A development build has no version: the key is absent, not undefined or a placeholder.
    expect('helperVersion' in (await setup(undefined).status())).toBe(false);
    expect('helperVersion' in JSON.parse(JSON.stringify(await setup().status()))).toBe(false);
  });

  it('keeps the helper version in the status that adding an agent returns', async () => {
    const status = await new Setup({ env, server, agents: probe({ state: 'missing' }), find: found('claude'), platform: 'linux', version: '0.2.0' }).addAgent('claude');
    expect(status.helperVersion).toBe('0.2.0');
  });
});
