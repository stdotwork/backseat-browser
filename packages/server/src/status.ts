import { PROTOCOL_VERSION, type BrowserStatus, type SetupStatus } from '@backseat-browser/protocol';

import { AgentConnections } from './agent-connections.js';
import { askDaemonStatus, daemonIsHealthy } from './client.js';
import { helperLayout, type Host } from './helper-layout.js';
import { readMarker } from './helper-setup.js';
import { agentName } from './install.js';
import { agentRows, type AgentRowsOptions } from './setup.js';
import { readRawDaemonState, type DaemonState } from './state.js';

/** What a version is called when the running program is an unbundled build from a checkout. */
export const DEVELOPMENT_BUILD = 'development build';

export const SETUP_COMMAND = 'npx backseat-browser@latest setup';

/** What `status` knows, and what `status --json` prints. A version of null is a development build. */
export interface StatusReport {
  helper: {
    installed: boolean;
    /** The helper folder, when installed. */
    folder?: string;
    /** The version setup recorded in the helper folder. */
    installedVersion?: string;
    /** The version of the program that ran this command. */
    version: string | null;
  };
  daemon: {
    running: boolean;
    /** The running background program's version. */
    version?: string | null;
    protocolVersion?: number;
    /** Whether it is the installed helper's version and speaks this program's protocol; absent when no helper is installed. */
    matchesHelper?: boolean;
  };
  browsers: {
    /** False when the background program could not be asked: it is not running, speaks another protocol, or did not answer. */
    known: boolean;
    connected: Array<{ name: string; tabCount: number }>;
    /** Why the extension's last connection was refused, while that is recent. */
    refused?: string;
    /** Why the background program could not be asked, when it is running. */
    error?: string;
  };
  agents: Array<SetupStatus['agents'][number] & { name: string }>;
}

export interface StatusOptions {
  host: Host;
  stateDir: string;
  /** The running program's version; undefined for a development build. */
  version: string | undefined;
  /** Where the agent CLIs are looked for; tests pass their own. */
  find?: AgentRowsOptions['find'];
  /** Tests replace these two; the command uses the real ones. */
  isHealthy?: (state: DaemonState) => Promise<boolean>;
  askBrowsers?: typeof askDaemonStatus;
}

/**
 * Reads what is installed and what is connected. It writes nothing, starts and stops nothing, and runs no agent command:
 * the helper folder's marker, `daemon.json` (and a health check and a `status` question to the daemon it names), and the
 * agents' config files and `agent-connections.json` are only read.
 */
export async function collectStatus(options: StatusOptions): Promise<StatusReport> {
  const { host, stateDir } = options;
  const layout = helperLayout(host);
  const marker = await readMarker(layout.marker);
  const helper: StatusReport['helper'] = {
    installed: marker !== undefined,
    ...(marker === undefined ? {} : { folder: layout.root, installedVersion: marker.version }),
    version: options.version ?? null,
  };

  const raw = await readRawDaemonState(stateDir);
  const running = raw !== null && (await (options.isHealthy ?? daemonIsHealthy)(raw as DaemonState));
  const daemon: StatusReport['daemon'] = { running };
  const browsers: StatusReport['browsers'] = { known: false, connected: [] };
  if (running) {
    daemon.version = raw.helperVersion ?? null;
    daemon.protocolVersion = raw.protocolVersion;
    if (marker !== undefined) daemon.matchesHelper = (raw.helperVersion ?? null) === marker.version && raw.protocolVersion === PROTOCOL_VERSION;
    if (raw.protocolVersion !== PROTOCOL_VERSION) {
      browsers.error = `it speaks protocol ${raw.protocolVersion}, this program ${PROTOCOL_VERSION}`;
    } else {
      try {
        const reply = await (options.askBrowsers ?? askDaemonStatus)(raw as DaemonState);
        browsers.known = true;
        browsers.connected = reply.browsers.map((browser: BrowserStatus) => ({ name: browser.name, tabCount: browser.tabCount }));
        if (reply.browserRefused !== undefined) browsers.refused = reply.browserRefused;
      } catch (error) {
        browsers.error = error instanceof Error ? error.message : String(error);
      }
    }
  }

  const rows = await agentRows({
    env: host.env,
    connections: new AgentConnections(stateDir),
    ...(options.find === undefined ? {} : { find: options.find }),
  });
  const agents = rows.filter((row) => row.found || row.registered).map(({ id, ...rest }) => ({ id, name: agentName(id), ...rest }));
  return { helper, daemon, browsers, agents };
}

/** The lines `status` prints, one fact per line. */
export function statusLines(report: StatusReport, now: number = Date.now()): string[] {
  const lines: string[] = [];
  const { helper, daemon, browsers } = report;
  const own = helper.version ?? DEVELOPMENT_BUILD;
  if (!helper.installed) {
    lines.push(`Helper: not installed. Run the setup command: \`${SETUP_COMMAND}\` (the side panel shows the command for your build).`);
  } else {
    lines.push(`Helper: version ${own}, installed in ${helper.folder}`);
    if (helper.installedVersion !== helper.version) lines.push(`Installed helper: version ${helper.installedVersion}`);
  }

  if (!daemon.running) {
    lines.push('Background program: not running');
  } else {
    const version = daemon.version ?? DEVELOPMENT_BUILD;
    if (daemon.matchesHelper === false) {
      lines.push(`Background program: running, version ${version}, not the installed helper's version ${helper.installedVersion}`);
      lines.push('Run setup again: it stops the older background program, and the browser starts the new one. Restart agents that were using it.');
    } else {
      lines.push(`Background program: running, version ${version}`);
    }
  }

  if (!daemon.running) {
    lines.push('No browser connected. The background program is not running; the browser starts it when it is open with Backseat Browser turned on.');
  } else if (!browsers.known) {
    lines.push(`Browsers: could not ask the background program (${browsers.error ?? 'no answer'})`);
  } else {
    if (browsers.connected.length === 0) lines.push('No browser connected.');
    for (const browser of browsers.connected) lines.push(`Browser connected: ${browser.name}, ${browser.tabCount === 1 ? '1 tab' : `${browser.tabCount} tabs`}`);
    if (browsers.refused !== undefined) lines.push(`The extension tried to connect and was refused: ${browsers.refused}`);
  }

  if (report.agents.length === 0) lines.push('No supported agent found.');
  for (const agent of report.agents) lines.push(`${agent.name}: ${agentText(agent, now)}`);
  return lines;
}

/** What one agent's line says after its name. The same cases as the side panel's Connections row, in the words of `setup`'s output. */
export function agentText(agent: StatusReport['agents'][number], now: number): string {
  if (!agent.registered) return 'found, not added; run setup or press Add in the side panel';
  if (agent.lastConnectedAt !== undefined) return `added, connected ${since(Date.parse(agent.lastConnectedAt), now)}`;
  if (agent.tagged !== true) return 'added by an older setup; run setup again to see when it connects';
  return `added, no session since; restart ${agent.name}`;
}

/** "just now", "5 min ago", "2 hours ago", "yesterday", "3 days ago", or the date for anything older than a week. */
export function since(at: number, now: number): string {
  const seconds = (now - at) / 1000;
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const days = calendarDays(at, now);
  if (days === 0) {
    const hours = Math.floor(minutes / 60);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return `on ${new Date(at).toISOString().slice(0, 10)}`;
}

/** Midnights between the two times, in the local time zone. */
function calendarDays(at: number, now: number): number {
  const day = (time: number): number => {
    const date = new Date(time);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  };
  return day(now) - day(at);
}
