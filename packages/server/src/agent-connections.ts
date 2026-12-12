import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isSetupAgent, type SetupAgent } from '@backseat-browser/protocol';

import { visibleClientName } from './daemon-messages.js';
import { writePrivateJson } from './state.js';

/** The file, next to `daemon.json`, that keeps when each agent last connected. Local only: nothing reads it but the daemon. */
export const CONNECTIONS_FILE = 'agent-connections.json';

/** How many MCP client names that match no setup agent are kept; the oldest go first. */
export const MAX_CLIENT_NAMES = 20;

/**
 * MCP client names (`clientInfo.name` in the MCP handshake) that tell which setup agent connected, for an entry that
 * does not name its agent with `--agent`: one written before the flag, by hand, or by a direct run.
 */
const CLIENT_AGENTS: Readonly<Record<string, SetupAgent>> = {
  'claude-code': 'claude',
  'codex-mcp-client': 'codex',
  codex: 'codex',
};

interface ConnectionsFile {
  /** Setup agent id to the ISO time of its last connection. */
  agents: Partial<Record<SetupAgent, string>>;
  /** Other MCP clients by their cleaned-up name, newest last. */
  clients: Record<string, string>;
}

/** The setup agent a session came from: the entry's `--agent` when it is a known id, else the client name when it is one of the known ones. */
export function connectedAgent(agent: unknown, clientName: string): SetupAgent | undefined {
  if (isSetupAgent(agent)) return agent;
  return Object.hasOwn(CLIENT_AGENTS, clientName) ? CLIENT_AGENTS[clientName] : undefined;
}

/**
 * When each agent last started a Backseat Browser session, kept across daemon restarts in `agent-connections.json`
 * (0600 on Linux and macOS, written whole through a temporary file). An MCP client that is no setup agent is kept by its cleaned-up name,
 * at most `MAX_CLIENT_NAMES` of them.
 */
export class AgentConnections {
  private loaded: Promise<ConnectionsFile> | undefined;
  /** Writes run one after another, so an older one never lands last. */
  private writing: Promise<void> = Promise.resolve();
  /** Every `record` still running, from reading the file to writing it. */
  private readonly recording = new Set<Promise<void>>();

  constructor(
    private readonly stateDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Records a session that just registered. `agent` is what the MCP server's `--agent` said; anything but a setup agent id is ignored. */
  async record(agent: unknown, clientName: string): Promise<void> {
    const run = this.recordNow(agent, clientName);
    this.recording.add(run);
    try {
      await run;
    } finally {
      this.recording.delete(run);
    }
  }

  private async recordNow(agent: unknown, clientName: string): Promise<void> {
    const file = await this.load();
    const at = this.now().toISOString();
    const known = connectedAgent(agent, clientName);
    if (known !== undefined) {
      file.agents[known] = at;
    } else {
      const name = visibleClientName(clientName);
      if (name === '') return;
      delete file.clients[name];
      file.clients[name] = at;
      const names = Object.keys(file.clients);
      for (const old of names.slice(0, Math.max(0, names.length - MAX_CLIENT_NAMES))) delete file.clients[old];
    }
    const snapshot = JSON.parse(JSON.stringify(file)) as ConnectionsFile;
    const write = this.writing.then(() => writePrivateJson(this.stateDir, join(this.stateDir, CONNECTIONS_FILE), process.pid, snapshot));
    this.writing = write.catch(() => undefined);
    await write;
  }

  /** Resolves once every `record` called so far has finished (or failed), so the folder can be removed after it. */
  async settled(): Promise<void> {
    while (this.recording.size > 0) await Promise.allSettled(this.recording);
  }

  /** The last connection of each setup agent that has connected, as ISO times. */
  async lastConnected(): Promise<Partial<Record<SetupAgent, string>>> {
    return { ...(await this.load()).agents };
  }

  private load(): Promise<ConnectionsFile> {
    this.loaded ??= readConnections(join(this.stateDir, CONNECTIONS_FILE), this.now().getTime());
    return this.loaded;
  }
}

/** The file as far as it can be trusted: unknown ids, bad or future times and extra client names are dropped; a missing or broken file is empty. */
async function readConnections(path: string, now: number): Promise<ConnectionsFile> {
  const file: ConnectionsFile = { agents: {}, clients: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return file;
  }
  if (typeof parsed !== 'object' || parsed === null) return file;
  const { agents, clients } = parsed as Record<string, unknown>;
  if (typeof agents === 'object' && agents !== null) {
    for (const [id, at] of Object.entries(agents)) {
      if (isSetupAgent(id) && isTime(at, now)) file.agents[id] = at;
    }
  }
  if (typeof clients === 'object' && clients !== null) {
    const kept = Object.entries(clients)
      .filter((entry): entry is [string, string] => isTime(entry[1], now) && visibleClientName(entry[0]) === entry[0] && entry[0] !== '')
      .slice(-MAX_CLIENT_NAMES);
    for (const [name, at] of kept) file.clients[name] = at;
  }
  return file;
}

/** A time as `toISOString` writes it, not more than `FUTURE_TOLERANCE_MS` after `now` (a clock that was set back, or a file edited by hand). */
function isTime(value: unknown, now: number): value is string {
  if (typeof value !== 'string' || !ISO_TIME.test(value)) return false;
  const time = Date.parse(value);
  // `Date.parse` rolls an impossible date over (31 February becomes 3 March); `toISOString` never writes one.
  return !Number.isNaN(time) && new Date(time).toISOString() === value && time <= now + FUTURE_TOLERANCE_MS;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const FUTURE_TOLERANCE_MS = 5 * 60_000;
