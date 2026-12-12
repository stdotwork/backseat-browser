import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EXTENSION_ORIGIN, PROTOCOL_VERSION } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { main } from '../src/cli.js';
import { askDaemonStatus } from '../src/client.js';
import { startDaemon, type DaemonHandle } from '../src/daemon.js';
import { currentHost, helperLayout } from '../src/helper-layout.js';
import { agentText, collectStatus, since, statusLines, type StatusReport } from '../src/status.js';

let root: string;
let home: string;
let stateDir: string;
let env: NodeJS.ProcessEnv;
let daemon: DaemonHandle | undefined;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backseat-browser-status-'));
  home = join(root, 'home');
  stateDir = join(root, 'state', 'backseat-browser');
  await mkdir(home, { recursive: true });
  env = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(root, 'state'), T3CODE_HOME: join(root, 't3') };
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await daemon?.close();
  daemon = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await rm(root, { recursive: true, force: true });
});

const host = () => currentHost(env, 'linux');
const nothingFound = async (): Promise<string | undefined> => undefined;
const collect = (extra: Partial<Parameters<typeof collectStatus>[0]> = {}) =>
  collectStatus({ host: host(), stateDir, version: undefined, find: nothingFound, ...extra });

async function installMarker(version = '1.2.3'): Promise<string> {
  const layout = helperLayout(host());
  await mkdir(layout.root, { recursive: true });
  await writeFile(layout.marker, JSON.stringify({ name: 'backseat-browser', version, protocolVersion: PROTOCOL_VERSION, installedAt: '2026-12-01T00:00:00.000Z', node: '/n/node', registrations: [] }));
  return layout.root;
}

async function writeState(state: { port: number; token: string; pid?: number; helperVersion?: string; protocolVersion?: number }): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, 'daemon.json'), JSON.stringify({ protocolVersion: PROTOCOL_VERSION, pid: 999_999, ...state }));
}

async function closedPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function tree(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.map((entry) => join(entry.parentPath, entry.name)).sort();
}

async function openSocket(handle: DaemonHandle, token: string, origin?: string): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${handle.port}/`, { headers: { authorization: `Bearer ${token}`, ...(origin === undefined ? {} : { origin }) } });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return socket;
}

describe('status: the helper', () => {
  it('says the helper is not installed and names the setup command, and the command exits 1', async () => {
    const report = await collect();
    expect(report.helper).toEqual({ installed: false, version: null });
    expect(statusLines(report)[0]).toBe('Helper: not installed. Run the setup command: `npx backseat-browser@latest setup` (the side panel shows the command for your build).');

    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value ?? '');
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true));
    await main(['status']);
    expect(written.join('')).toContain('Helper: not installed.');
    expect(process.exitCode).toBe(1);
  });

  // The command itself uses this machine's own folders, which only match the Linux layout the other tests build on Linux.
  it.skipIf(process.platform !== 'linux')('says where the helper is installed and its version, and the command exits 0', async () => {
    const folder = await installMarker('1.2.3');
    const report = await collect();
    expect(report.helper).toEqual({ installed: true, folder, installedVersion: '1.2.3', version: null });
    expect(statusLines(report).slice(0, 2)).toEqual([`Helper: version development build, installed in ${folder}`, 'Installed helper: version 1.2.3']);
    expect(statusLines(await collect({ version: '1.2.3' }))[0]).toBe(`Helper: version 1.2.3, installed in ${folder}`);
    expect(statusLines(await collect({ version: '1.2.3' }))[1]).toMatch(/^Background program:/);

    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value ?? '');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await main(['status']);
    expect(process.exitCode).toBeUndefined();
  });

  it('does not count a marker that is not Backseat Browser\'s as an install', async () => {
    const layout = helperLayout(host());
    await mkdir(layout.root, { recursive: true });
    await writeFile(layout.marker, JSON.stringify({ name: 'something-else', registrations: [] }));
    expect((await collect()).helper.installed).toBe(false);
  });
});

describe('status: the background program', () => {
  it('is not running with no daemon.json, and says the browser starts it', async () => {
    await installMarker();
    const report = await collect();
    expect(report.daemon).toEqual({ running: false });
    expect(report.browsers).toEqual({ known: false, connected: [] });
    const lines = statusLines(report);
    expect(lines).toContain('Background program: not running');
    expect(lines).toContain('No browser connected. The background program is not running; the browser starts it when it is open with Backseat Browser turned on.');
  });

  it('is not running when daemon.json is left over from a process that is gone, and is not asked anything', async () => {
    await installMarker();
    await writeState({ port: await closedPort(), token: 'left-over' });
    const askBrowsers = vi.fn();
    const report = await collect({ askBrowsers });
    expect(report.daemon).toEqual({ running: false });
    expect(askBrowsers).not.toHaveBeenCalled();
  });

  it('is running with the installed helper\'s version: no restart is asked for', async () => {
    await installMarker('1.2.3');
    await writeState({ port: 1, token: 't', helperVersion: '1.2.3' });
    const report = await collect({ version: '1.2.3', isHealthy: async () => true, askBrowsers: async () => ({ browsers: [{ id: 'b1', name: 'Brave', tabCount: 4 }] }) });
    expect(report.daemon).toEqual({ running: true, version: '1.2.3', protocolVersion: PROTOCOL_VERSION, matchesHelper: true });
    expect(report.browsers).toEqual({ known: true, connected: [{ name: 'Brave', tabCount: 4 }] });
    const lines = statusLines(report);
    expect(lines).toContain('Background program: running, version 1.2.3');
    expect(lines).toContain('Browser connected: Brave, 4 tabs');
    expect(lines.join('\n')).not.toContain('Run setup again');
  });

  it('is running another version than the installed helper: says to run setup again, and does not stop it', async () => {
    await installMarker('1.2.3');
    await writeState({ port: 1, token: 't', helperVersion: '1.0.0' });
    const report = await collect({ isHealthy: async () => true, askBrowsers: async () => ({ browsers: [] }) });
    expect(report.daemon.matchesHelper).toBe(false);
    const lines = statusLines(report);
    expect(lines).toContain("Background program: running, version 1.0.0, not the installed helper's version 1.2.3");
    expect(lines).toContain('Run setup again: it stops the older background program, and the browser starts the new one. Restart agents that were using it.');
    expect(lines).toContain('No browser connected.');
  });

  it('does not ask a background program that speaks another protocol, and says so', async () => {
    await installMarker('1.2.3');
    await writeState({ port: 1, token: 't', helperVersion: '1.2.3', protocolVersion: PROTOCOL_VERSION - 1 });
    const askBrowsers = vi.fn();
    const report = await collect({ isHealthy: async () => true, askBrowsers });
    expect(askBrowsers).not.toHaveBeenCalled();
    expect(report.daemon.matchesHelper).toBe(false);
    expect(statusLines(report)).toContain(`Browsers: could not ask the background program (it speaks protocol ${PROTOCOL_VERSION - 1}, this program ${PROTOCOL_VERSION})`);
  });

  it('says a running background program that does not answer could not be asked, and shows a refusal', async () => {
    await installMarker('1.2.3');
    await writeState({ port: 1, token: 't', helperVersion: '1.2.3' });
    const silent = await collect({ isHealthy: async () => true, askBrowsers: async () => Promise.reject(new Error('The background program did not answer')) });
    expect(silent.browsers).toEqual({ known: false, connected: [], error: 'The background program did not answer' });
    expect(statusLines(silent)).toContain('Browsers: could not ask the background program (The background program did not answer)');

    const refused = await collect({ isHealthy: async () => true, askBrowsers: async () => ({ browsers: [], browserRefused: 'The Backseat Browser extension is older than the helper.' }) });
    expect(statusLines(refused)).toContain('The extension tried to connect and was refused: The Backseat Browser extension is older than the helper.');
  });
});

describe('status: a real background program', () => {
  it('lists the connected browsers over the control socket without registering a session or recording a connection', async () => {
    await installMarker();
    daemon = await startDaemon({ port: 0, stateDir });
    const browser = await openSocket(daemon, daemon.extensionToken, EXTENSION_ORIGIN);
    browser.send(JSON.stringify({ type: 'browser.hello', protocolVersion: PROTOCOL_VERSION, browserId: 'b1', browserName: 'Brave' }));
    browser.send(JSON.stringify({ type: 'browser.tabCount', protocolVersion: PROTOCOL_VERSION, tabCount: 3 }));
    await vi.waitFor(async () => expect((await collect()).browsers.connected).toEqual([{ name: 'Brave', tabCount: 3 }]));

    const report = await collect();
    expect(report.daemon).toMatchObject({ running: true, version: null, protocolVersion: PROTOCOL_VERSION, matchesHelper: false });
    expect(statusLines(report)).toContain('Browser connected: Brave, 3 tabs');
    // No session was registered: the daemon recorded no connection for any agent or client.
    expect(existsSync(join(stateDir, 'agent-connections.json'))).toBe(false);
    expect(JSON.stringify(report)).not.toContain(daemon.token);
    expect(JSON.stringify(report)).not.toContain(daemon.extensionToken);
  });

  it('says there is no browser when none is connected, and names why the extension was refused', async () => {
    daemon = await startDaemon({ port: 0, stateDir });
    expect((await collect()).browsers).toEqual({ known: true, connected: [] });

    const browser = await openSocket(daemon, daemon.extensionToken, EXTENSION_ORIGIN);
    browser.send(JSON.stringify({ type: 'browser.hello', protocolVersion: PROTOCOL_VERSION + 1, browserId: 'b1', browserName: 'Brave' }));
    await vi.waitFor(async () => expect((await collect()).browsers.refused).toBe('The Backseat Browser helper is older than the extension.'));
    expect(statusLines(await collect())).toContain('The extension tried to connect and was refused: The Backseat Browser helper is older than the extension.');
  });

  it('refuses a wrong token and answers only the status method on a connection with no session', async () => {
    daemon = await startDaemon({ port: 0, stateDir });
    await expect(askDaemonStatus({ protocolVersion: PROTOCOL_VERSION, pid: 1, port: daemon.port, token: 'wrong' }, 2_000)).rejects.toThrow();
    const socket = await openSocket(daemon, daemon.token);
    const reply = new Promise<Record<string, unknown>>((resolve) => socket.once('message', (data) => resolve(JSON.parse(data.toString()) as Record<string, unknown>)));
    socket.send(JSON.stringify({ type: 'control.request', protocolVersion: PROTOCOL_VERSION, requestId: 'x', method: 'tabs', session: { id: 'a', name: 'b' }, params: {} }));
    expect(await reply).toMatchObject({ ok: false, error: 'Session is not registered on this control connection' });
  });
});

describe('status: the agents', () => {
  async function configure(): Promise<void> {
    const entry = (agent: string | undefined) => ({ command: '/h/backseat-browser', args: agent === undefined ? ['mcp'] : ['mcp', '--agent', agent] });
    await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'backseat-browser': entry('claude') } }));
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex', 'config.toml'), '[mcp_servers.backseat-browser]\ncommand = "/h/backseat-browser"\nargs = ["mcp", "--agent", "codex"]\n');
    await mkdir(join(home, '.cursor'), { recursive: true });
    await writeFile(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { 'backseat-browser': entry(undefined) } }));
    await mkdir(join(home, '.gemini'), { recursive: true });
    await writeFile(join(home, '.gemini', 'settings.json'), '{}');
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'agent-connections.json'), JSON.stringify({ agents: { claude: CONNECTED }, clients: {} }));
  }
  const CONNECTED = new Date(Date.now() - 24 * 60 * 60_000).toISOString();

  it('says for each agent found or added whether it is added and when it last connected, and leaves the others out', async () => {
    await configure();
    const report = await collect();
    expect(report.agents.map((agent) => agent.id)).toEqual(['claude', 'codex', 'cursor', 'gemini']);
    const now = Date.parse(CONNECTED) + 150_000;
    expect(statusLines(report, now).slice(-4)).toEqual([
      'Claude Code: added, connected 2 min ago',
      'Codex: added, no session since; restart Codex',
      'Cursor: added by an older setup; run setup again to see when it connects',
      'Gemini CLI: found, not added; run setup or press Add in the side panel',
    ]);
  });

  it('keeps the same data as the daemon\'s setup status for each row, and adds the agent\'s name', async () => {
    await configure();
    const report = await collect();
    expect(report.agents.find((agent) => agent.id === 'claude')).toEqual({ id: 'claude', name: 'Claude Code', found: true, registered: true, tagged: true, lastConnectedAt: CONNECTED });
    expect(report.agents.find((agent) => agent.id === 'codex')).toEqual({ id: 'codex', name: 'Codex', found: true, registered: true, tagged: true });
    expect(report.agents.find((agent) => agent.id === 'cursor')).toEqual({ id: 'cursor', name: 'Cursor', found: true, registered: true, tagged: false });
    expect(report.agents.find((agent) => agent.id === 'gemini')).toEqual({ id: 'gemini', name: 'Gemini CLI', found: true, registered: false });
  });

  it('says no agent was found when there is none', async () => {
    expect(statusLines(await collect()).at(-1)).toBe('No supported agent found.');
  });

  it('words an agent\'s time the way the side panel does', () => {
    const at = Date.parse('2026-12-10T12:00:00.000Z');
    expect(since(at, at + 10_000)).toBe('just now');
    expect(since(at, at + 5 * 60_000)).toBe('5 min ago');
    expect(since(at, at + 2 * 3_600_000 + 1)).toMatch(/hours ago$|yesterday$/);
    expect(since(at, at + 20 * 86_400_000)).toBe('on 2026-12-10');
    expect(agentText({ id: 'claude', name: 'Claude Code', found: true, registered: true, tagged: false, lastConnectedAt: new Date(at).toISOString() }, at)).toBe('added, connected just now');
  });
});

describe('status: changes nothing', () => {
  it('writes no file, starts no agent and no daemon', async () => {
    await installMarker();
    await mkdir(join(home, '.codex'), { recursive: true });
    await mkdir(stateDir, { recursive: true });
    const bin = join(root, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'claude'), `#!/bin/sh\necho ran >> "${join(root, 'ran')}"\n`);
    await chmod(join(bin, 'claude'), 0o755);
    const before = await tree(root);
    const report = await collectStatus({ host: currentHost({ ...env, PATH: bin }, 'linux'), stateDir, version: undefined });
    expect(report.agents.find((agent) => agent.id === 'claude')).toMatchObject({ found: true, registered: false });
    expect(await tree(root)).toEqual(before);
    expect(existsSync(join(root, 'ran'))).toBe(false);
    expect(existsSync(join(stateDir, 'daemon.json'))).toBe(false);
  });
});

describe('status --json', () => {
  // As above: `main` finds the helper and state folders of this machine's platform.
  it.skipIf(process.platform !== 'linux')('prints the report as one JSON object with a small, fixed set of keys and no secrets', async () => {
    await installMarker('1.2.3');
    daemon = await startDaemon({ port: 0, stateDir });
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value ?? '');
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true));
    await main(['status', '--json']);
    const output = written.join('');
    expect(output.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(output) as StatusReport;
    expect(Object.keys(parsed)).toEqual(['helper', 'daemon', 'browsers', 'agents']);
    expect(Object.keys(parsed.helper)).toEqual(['installed', 'folder', 'installedVersion', 'version']);
    expect(parsed.helper.installedVersion).toBe('1.2.3');
    expect(parsed.daemon).toEqual({ running: true, version: null, protocolVersion: PROTOCOL_VERSION, matchesHelper: false });
    expect(parsed.browsers).toEqual({ known: true, connected: [] });
    // Which agent CLIs this machine has is not the test's to say: the lookup also checks the usual install folders.
    for (const agent of parsed.agents) expect(Object.keys(agent).sort()).toEqual(['found', 'id', 'name', 'registered']);
    expect(output).not.toContain(daemon.token);
    expect(output).not.toContain(daemon.extensionToken);
    expect(output).not.toContain('PATH');
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 1 with the JSON too when the helper is not installed, and refuses an argument it does not know', async () => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value ?? '');
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true));
    await main(['status', '--json']);
    expect((JSON.parse(written.join('')) as StatusReport).helper).toEqual({ installed: false, version: null });
    expect(process.exitCode).toBe(1);
    await expect(main(['status', '--bogus'])).rejects.toThrow('Usage: backseat-browser status [--json]');
  });
});
