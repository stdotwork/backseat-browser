import { readdir, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PROTOCOL_VERSION } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { AgentConnections, CONNECTIONS_FILE, MAX_CLIENT_NAMES } from '../src/agent-connections.js';
import { Agents } from '../src/agents/conversations.js';
import { mcpOptions } from '../src/cli.js';
import { DaemonSession } from '../src/client.js';
import { startDaemon, type DaemonHandle } from '../src/daemon.js';

let root: string;
let stateDir: string;
let daemon: DaemonHandle | undefined;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backseat-browser-connections-'));
  // `stateDirectory` with XDG_STATE_HOME=root, so an MCP server's DaemonSession finds this daemon.
  stateDir = join(root, 'backseat-browser');
  await mkdir(stateDir, { recursive: true });
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await daemon?.close();
  daemon = undefined;
  await rm(root, { recursive: true, force: true });
});

const fixed = (iso: string) => () => new Date(iso);
const saved = async (): Promise<{ agents: Record<string, string>; clients: Record<string, string> }> =>
  JSON.parse(await readFile(join(stateDir, CONNECTIONS_FILE), 'utf8')) as { agents: Record<string, string>; clients: Record<string, string> };

describe('recording connections', () => {
  it('keeps the time per setup agent, from --agent or a known client name, across a restart', async () => {
    const first = new AgentConnections(stateDir, fixed('2026-12-01T10:00:00.000Z'));
    await first.record('t3', 'claude-code');
    await first.record(undefined, 'codex-mcp-client');
    await first.record(undefined, 'claude-code');
    const again = new AgentConnections(stateDir, fixed('2026-12-02T10:00:00.000Z'));
    expect(await again.lastConnected()).toEqual({ t3: '2026-12-01T10:00:00.000Z', codex: '2026-12-01T10:00:00.000Z', claude: '2026-12-01T10:00:00.000Z' });
    await again.record('codex', 'anything');
    expect((await saved()).agents.codex).toBe('2026-12-02T10:00:00.000Z');
    if (process.platform !== 'win32') expect((await stat(join(stateDir, CONNECTIONS_FILE))).mode & 0o777).toBe(0o600);
  });

  it('settles only after every record started before it has written the file', async () => {
    const connections = new AgentConnections(stateDir, fixed('2026-12-01T10:00:00.000Z'));
    // Not awaited, as the daemon does on session.register.
    void connections.record('claude', 'claude-code');
    void connections.record('codex', 'codex');
    await connections.settled();
    expect((await saved()).agents).toEqual({ claude: '2026-12-01T10:00:00.000Z', codex: '2026-12-01T10:00:00.000Z' });
    expect((await readdir(stateDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('ignores an --agent that is no setup agent id and keeps other clients by their cleaned name, at most 20', async () => {
    const connections = new AgentConnections(stateDir, fixed('2026-12-01T10:00:00.000Z'));
    await connections.record('evil', 'Some\u0007  Client\n');
    await connections.record({ id: 'claude' }, 'x'.repeat(200));
    expect(await connections.lastConnected()).toEqual({});
    const file = await saved();
    expect(Object.keys(file.agents)).toEqual([]);
    expect(Object.keys(file.clients)).toEqual(['Some Client', 'x'.repeat(80)]);
    for (let index = 0; index < MAX_CLIENT_NAMES; index += 1) await connections.record(undefined, `client ${index}`);
    const names = Object.keys((await saved()).clients);
    expect(names).toHaveLength(20);
    expect(names[0]).toBe('client 0');
    expect(names.at(-1)).toBe('client 19');
  });

  it('keeps only times as toISOString writes them, and none more than 5 minutes ahead of the clock', async () => {
    const now = '2026-12-01T10:00:00.000Z';
    await writeFile(
      join(stateDir, CONNECTIONS_FILE),
      JSON.stringify({
        agents: {
          claude: '1',
          codex: '2026',
          cursor: '2026-12-01T10:00:00Z',
          windsurf: 'Dec 1 2026',
          vscode: '2999-01-01T00:00:00.000Z',
          opencode: '2026-12-01T10:06:00.000Z',
          gemini: '2026-12-01T10:04:00.000Z',
          t3: '2026-11-01T10:00:00.000Z',
          antigravity: '2026-02-31T00:00:00.000Z',
        },
        clients: { 'one': '1', 'two': '2999-01-01T00:00:00.000Z', 'three': '2026-11-01T10:00:00.000Z' },
      }),
    );
    expect(await new AgentConnections(stateDir, fixed(now)).lastConnected()).toEqual({ gemini: '2026-12-01T10:04:00.000Z', t3: '2026-11-01T10:00:00.000Z' });
    const again = new AgentConnections(stateDir, fixed(now));
    await again.record('claude', 'x');
    expect(Object.keys((await saved()).clients)).toEqual(['three']);
  });

  it('drops what it cannot trust in the file', async () => {
    await writeFile(
      join(stateDir, CONNECTIONS_FILE),
      JSON.stringify({ agents: { claude: '2026-12-01T10:00:00.000Z', evil: '2026-12-01T10:00:00.000Z', codex: 'yesterday' }, clients: { 'bad\u0001name': '2026-12-01T10:00:00.000Z' } }),
    );
    const connections = new AgentConnections(stateDir);
    expect(await connections.lastConnected()).toEqual({ claude: '2026-12-01T10:00:00.000Z' });
    await writeFile(join(stateDir, CONNECTIONS_FILE), '{ not json');
    expect(await new AgentConnections(stateDir).lastConnected()).toEqual({});
  });
});

describe('the mcp command', () => {
  it('reads --agent next to --claim-file, ignores an unknown id and still refuses other flags', () => {
    expect(mcpOptions(['--agent', 'claude'])).toEqual({ agent: 'claude' });
    expect(mcpOptions(['--claim-file', '/c', '--agent', 't3'])).toEqual({ claimFile: '/c', agent: 't3' });
    expect(mcpOptions(['--agent', 'codex', '--claim-file', '/c'])).toEqual({ claimFile: '/c', agent: 'codex' });
    expect(mcpOptions(['--agent', 'nope'])).toEqual({});
    expect(mcpOptions(['--agent'])).toEqual({});
    expect(() => mcpOptions(['--other', 'x'])).toThrow(/Usage/);
  });
});

describe('the daemon', () => {
  async function start(): Promise<DaemonHandle> {
    const agents = new Agents({ env: { PATH: '' }, server: { command: 'node', args: [] } });
    daemon = await startDaemon({ port: 0, stateDir, agents });
    return daemon;
  }

  async function registerRaw(handle: DaemonHandle, extra: Record<string, unknown>): Promise<Record<string, unknown>> {
    const socket = new WebSocket(`ws://127.0.0.1:${handle.port}/`, { headers: { authorization: `Bearer ${handle.token}` } });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const reply = new Promise<Record<string, unknown>>((resolve) => socket.once('message', (data) => resolve(JSON.parse(data.toString()) as Record<string, unknown>)));
    socket.send(JSON.stringify({ type: 'control.request', protocolVersion: PROTOCOL_VERSION, requestId: 'register', method: 'session.register', clientName: 'Agent', ...extra }));
    return await reply;
  }

  it('records the agent an MCP server started with --agent names when its session registers', async () => {
    await start();
    const session = new DaemonSession({ XDG_STATE_HOME: root, HOME: root, PATH: '' }, undefined, undefined, 'codex');
    session.setClientName('some client');
    await session.register();
    await vi.waitFor(async () => expect((await saved()).agents.codex).toEqual(expect.any(String)));
    expect(Date.now() - Date.parse((await saved()).agents.codex ?? '')).toBeLessThan(60_000);
  });

  it('registers a session whose agent is unknown and records only its client name', async () => {
    const handle = await start();
    const response = await registerRaw(handle, { agent: '../evil', clientName: 'Odd\u001bClient' });
    expect(response.ok).toBe(true);
    await vi.waitFor(async () => expect(Object.keys((await saved()).clients)).toEqual(['Odd Client']));
    expect((await saved()).agents).toEqual({});
  });
});
