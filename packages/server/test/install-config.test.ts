import { readFile } from 'node:fs/promises';

import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import {
  addClaudeServer,
  addCodexServer,
  addJsonServer,
  ensureCodexToolTimeout,
  hasJsonServer,
  removeClaudeServer,
  removeCodexServer,
  removeJsonServer,
  type McpCommand,
} from '../src/install-config.js';

const command: McpCommand = {
  command: '/home/owner/.nvm/versions/node/v26.13.1/bin/node',
  args: ['/home/owner/src/backseat-browser/packages/server/dist/cli.js', 'mcp'],
};

const codexFixture = await readFile(new URL('./fixtures/codex-config.toml', import.meta.url), 'utf8');
const claudeFixture = await readFile(new URL('./fixtures/claude-config.json', import.meta.url), 'utf8');

const codexEntry = `[mcp_servers.backseat-browser]
command = "/home/owner/.nvm/versions/node/v26.13.1/bin/node"
args = ["/home/owner/src/backseat-browser/packages/server/dist/cli.js", "mcp"]
tool_timeout_sec = 330
`;

describe('Claude Code config editing', () => {
  it('keeps every existing key and adds one stdio server', () => {
    const updated = addClaudeServer(claudeFixture, command);

    expect(JSON.parse(updated)).toEqual({
      projects: { '/work': { allowedTools: ['Read'] } },
      mcpServers: {
        other: { type: 'stdio', command: 'other-mcp', args: [] },
        'backseat-browser': {
          type: 'stdio',
          command: command.command,
          args: command.args,
          env: {},
        },
      },
    });
    expect(addClaudeServer(updated, command)).toBe(updated);
  });

  it('removes only its server and leaves the rest of the file', () => {
    const source = addClaudeServer(
      `${JSON.stringify({ projects: { keep: true }, mcpServers: { other: { command: 'other' } } }, null, 2)}\n`,
      command,
    );

    expect(JSON.parse(removeClaudeServer(source))).toEqual({
      projects: { keep: true },
      mcpServers: { other: { command: 'other' } },
    });
  });

  it('refuses to replace a non-object mcpServers value', () => {
    expect(() => addClaudeServer('{"mcpServers": []}\n', command)).toThrow('mcpServers must be an object');
  });
});

describe('Codex config editing', () => {
  it('adds one TOML table without reordering or dropping comments and servers', () => {
    const updated = addCodexServer(codexFixture, command);
    const eol = codexFixture.includes('\r\n') ? '\r\n' : '\n';

    expect(updated).toBe(`${codexFixture}${eol}${codexEntry.replaceAll('\n', eol)}`);
    expect(addCodexServer(updated, command)).toBe(updated);
    expect(updated.match(/^\[mcp_servers\.backseat-browser\]\r?$/gm)).toHaveLength(1);
  });

  it('replaces its old table in place, removes its nested tables, and preserves comments above it', () => {
    const source = `# before
[first]
value = 1

# unrelated comment above
[mcp_servers.backseat-browser]
command = "/old/node"
args = ["/old/cli.js", "mcp"]

[mcp_servers.backseat-browser.env]
OLD = "yes"

# after
[last]
value = 2
`;

    const updated = addCodexServer(source, command);

    expect(updated).toBe(`# before
[first]
value = 1

# unrelated comment above
${codexEntry}
# after
[last]
value = 2
`);
    expect(removeCodexServer(updated)).toBe(`# before
[first]
value = 1

# unrelated comment above
# after
[last]
value = 2
`);
  });

  it('removes only its table and nested tables', () => {
    const source = addCodexServer(codexFixture, command);
    const eol = codexFixture.includes('\r\n') ? '\r\n' : '\n';
    const nested = source.replace(
      `${eol}[ui]`,
      `${eol}[mcp_servers.backseat-browser.env]${eol}OLD = "yes"${eol}${eol}[ui]`,
    );

    expect(removeCodexServer(nested)).toBe(codexFixture);
  });

  it('escapes paths as TOML strings', () => {
    const updated = addCodexServer('', {
      command: '/path/with "quotes"/node',
      args: ['/path/with \\ backslash/cli.js', 'mcp'],
    });

    expect(updated).toContain('command = "/path/with \\"quotes\\"/node"');
    expect(updated).toContain('args = ["/path/with \\\\ backslash/cli.js", "mcp"]');
  });

  it('escapes ASCII DEL so the generated TOML parses with smol-toml', () => {
    const updated = addCodexServer('', {
      command: '/path/with\u007fdel/node',
      args: ['/path/with\u007fdel/cli.js', 'mcp'],
    });

    expect(parseToml(updated)).toEqual({
      mcp_servers: {
        'backseat-browser': {
          command: '/path/with\u007fdel/node',
          args: ['/path/with\u007fdel/cli.js', 'mcp'],
          tool_timeout_sec: 330,
        },
      },
    });
  });
});

describe('the timeout key after `codex mcp add`', () => {
  const added = '# keep\nmodel = "x"\n\n[mcp_servers.backseat-browser]\ncommand = "/h/backseat-browser"\nargs = ["mcp"]\n\n[ui]\nshow_tooltips = true\n';

  it('goes in after the last key of the table and leaves every other byte', () => {
    expect(ensureCodexToolTimeout(added)).toBe(added.replace('args = ["mcp"]\n', 'args = ["mcp"]\ntool_timeout_sec = 330\n'));
    expect(parseToml(ensureCodexToolTimeout(added)).mcp_servers).toEqual({ 'backseat-browser': { command: '/h/backseat-browser', args: ['mcp'], tool_timeout_sec: 330 } });
  });

  it('is a no-op when the key is there, the table is missing, or another table has the key', () => {
    const has = added.replace('args = ["mcp"]\n', 'args = ["mcp"]\ntool_timeout_sec = 90\n');
    expect(ensureCodexToolTimeout(has)).toBe(has);
    expect(ensureCodexToolTimeout(ensureCodexToolTimeout(added))).toBe(ensureCodexToolTimeout(added));
    expect(ensureCodexToolTimeout('[mcp_servers.other]\ncommand = "o"\n')).toBe('[mcp_servers.other]\ncommand = "o"\n');
    const elsewhere = '[mcp_servers.other]\ntool_timeout_sec = 5\n\n[mcp_servers.backseat-browser]\ncommand = "c"';
    expect(ensureCodexToolTimeout(elsewhere)).toBe('[mcp_servers.other]\ntool_timeout_sec = 5\n\n[mcp_servers.backseat-browser]\ncommand = "c"\ntool_timeout_sec = 330\n');
  });

  it('stays out of a nested table and a multi-line value', () => {
    const nested = '[mcp_servers.backseat-browser]\ncommand = "c"\nargs = [\n  "mcp",\n]\n[mcp_servers.backseat-browser.env]\nA = "1"\n';
    expect(ensureCodexToolTimeout(nested)).toBe('[mcp_servers.backseat-browser]\ncommand = "c"\nargs = [\n  "mcp",\n]\ntool_timeout_sec = 330\n[mcp_servers.backseat-browser.env]\nA = "1"\n');
  });

  it('ignores table headers and keys inside TOML multiline basic and literal strings', () => {
    const withMultiline = `prompt = """
[mcp_servers.backseat-browser]
command = "fake"
"""

literal = '''
[mcp_servers.backseat-browser]
tool_timeout_sec = 10
'''
`;
    const addedTable = addCodexServer(withMultiline, command);
    expect(parseToml(addedTable)).toMatchObject({
      prompt: '[mcp_servers.backseat-browser]\ncommand = "fake"\n',
      literal: '[mcp_servers.backseat-browser]\ntool_timeout_sec = 10\n',
      mcp_servers: {
        'backseat-browser': {
          command: command.command,
          args: command.args,
          tool_timeout_sec: 330,
        },
      },
    });
    expect(removeCodexServer(addedTable)).toBe(withMultiline);

    const multilineInsideServer = `[mcp_servers.backseat-browser]
command = "c"
note = """
[mcp_servers.other]
tool_timeout_sec = 5
"""
[mcp_servers.backseat-browser.env]
A = "1"
`;
    const withTimeout = ensureCodexToolTimeout(multilineInsideServer);
    expect(parseToml(withTimeout)).toMatchObject({
      mcp_servers: {
        'backseat-browser': {
          command: 'c',
          tool_timeout_sec: 330,
          env: { A: '1' },
        },
      },
    });
  });

  it('preserves CRLF line endings on Windows for add, timeout, and remove', () => {
    const crlf = '# win\r\nmodel = "gpt-5"\r\n\r\n[mcp_servers.other]\r\ncommand = "o"\r\n';
    const addedCrlf = addCodexServer(crlf, command);
    expect(addedCrlf).not.toMatch(/(?<!\r)\n/);
    expect(parseToml(addedCrlf).mcp_servers).toMatchObject({
      other: { command: 'o' },
      'backseat-browser': { command: command.command, args: command.args, tool_timeout_sec: 330 },
    });
    expect(addCodexServer(addedCrlf, command)).toBe(addedCrlf);
    expect(removeCodexServer(addedCrlf)).toBe(crlf);

    const noTimeout = '[mcp_servers.backseat-browser]\r\ncommand = "c"\r\nargs = ["mcp"]\r\n';
    const withTimeout = ensureCodexToolTimeout(noTimeout);
    expect(withTimeout).toBe('[mcp_servers.backseat-browser]\r\ncommand = "c"\r\nargs = ["mcp"]\r\ntool_timeout_sec = 330\r\n');
  });
});

describe('JSON config editing for other MCP clients', () => {
  it('supports standard mcpServers format (Claude Desktop, Cursor, Windsurf, Gemini CLI, Antigravity)', () => {
    const existing = `${JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'other', args: ['--a'] } } }, null, 2)}\n`;
    expect(hasJsonServer(existing, 'mcpServers')).toBe(false);

    const updated = addJsonServer(existing, command, 'mcpServers', 'Cursor');
    expect(hasJsonServer(updated, 'mcpServers')).toBe(true);
    expect(JSON.parse(updated)).toEqual({
      theme: 'dark',
      mcpServers: {
        other: { command: 'other', args: ['--a'] },
        'backseat-browser': { command: command.command, args: command.args },
      },
    });
    expect(addJsonServer(updated, command, 'mcpServers', 'Cursor')).toBe(updated);
    expect(JSON.parse(removeJsonServer(updated, 'mcpServers', 'Cursor'))).toEqual(JSON.parse(existing));
    expect(removeJsonServer(existing, 'mcpServers', 'Cursor')).toBe(existing);
  });

  it('supports VS Code servers format', () => {
    const existing = `${JSON.stringify({ inputs: [{ id: 'k' }], servers: { other: { type: 'stdio', command: 'x', args: [] } } }, null, 2)}\n`;
    expect(hasJsonServer(existing, 'vscode')).toBe(false);

    const updated = addJsonServer(existing, command, 'vscode', 'VS Code');
    expect(hasJsonServer(updated, 'vscode')).toBe(true);
    expect(JSON.parse(updated)).toEqual({
      inputs: [{ id: 'k' }],
      servers: {
        other: { type: 'stdio', command: 'x', args: [] },
        'backseat-browser': { type: 'stdio', command: command.command, args: command.args },
      },
    });
    expect(addJsonServer(updated, command, 'vscode', 'VS Code')).toBe(updated);
    expect(JSON.parse(removeJsonServer(updated, 'vscode', 'VS Code'))).toEqual(JSON.parse(existing));
    expect(() => addJsonServer('{"servers": "bad"}', command, 'vscode', 'VS Code')).toThrow('servers must be an object');
  });

  it('supports OpenCode mcp format', () => {
    const existing = `${JSON.stringify({ model: 'anthropic/claude-sonnet-4', mcp: { other: { type: 'local', command: ['other'], enabled: true } } }, null, 2)}\n`;
    expect(hasJsonServer(existing, 'opencode')).toBe(false);

    const updated = addJsonServer(existing, command, 'opencode', 'OpenCode');
    expect(hasJsonServer(updated, 'opencode')).toBe(true);
    expect(JSON.parse(updated)).toEqual({
      model: 'anthropic/claude-sonnet-4',
      mcp: {
        other: { type: 'local', command: ['other'], enabled: true },
        'backseat-browser': {
          type: 'local',
          command: [command.command, ...command.args],
          enabled: true,
        },
      },
    });
    expect(addJsonServer(updated, command, 'opencode', 'OpenCode')).toBe(updated);
    expect(JSON.parse(removeJsonServer(updated, 'opencode', 'OpenCode'))).toEqual(JSON.parse(existing));
    expect(() => addJsonServer('{"mcp": []}', command, 'opencode', 'OpenCode')).toThrow('mcp must be an object');
  });
});
