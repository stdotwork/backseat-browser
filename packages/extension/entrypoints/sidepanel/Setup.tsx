import type { SetupAgent } from '@backseat-browser/protocol';
import { Check, Copy, Plug } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { detectPlatform, helperCommandFor, HELPER_REQUIREMENT, helperTerminalName, type Platform } from '../../src/helper-command';
import { classifyHelperProblem } from '../../src/helper-problem';
import { agentStatus } from './lib/agent-status';
import { errorText, panel } from './lib/api';
import { EXTENSION_OLDER_TEXT, extensionVersion, HELPER_OLDER_TEXT, helperVersionNote } from './lib/helper-version';
import type { LiveState } from './lib/store';
import { refreshSetup, useFreshSetup } from './lib/store';
import { connectT3, type T3Connect } from './lib/t3-connect';
import type { T3State } from './lib/t3-client';
import { ProviderIcon, Spinner, T3Mark, ICON } from './ui';

const Ready = ({ text = 'Ready' }: { text?: string }): ReactNode => (
  <span className="state-ready">
    <Check size={ICON.sm} aria-hidden="true" />
    {text}
  </span>
);

export function CommandLine({ command = helperCommandFor() }: { command?: string } = {}): ReactNode {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="command-line">
      <code>
        {command.split(/(?<=[/|])/).map((part, index) => (
          // A long command breaks after a slash, not in the middle of a word. Copy still copies the whole command.
          <span key={index}>
            {index > 0 ? <wbr /> : null}
            {part}
          </span>
        ))}
      </code>
      <button
        type="button"
        aria-label={copied ? 'Copied' : 'Copy command'}
        title={copied ? 'Copied' : 'Copy'}
        onClick={() => {
          void navigator.clipboard
            .writeText(command)
            .then(() => {
              clearTimeout(timer.current);
              setCopied(true);
              timer.current = setTimeout(() => setCopied(false), 1500);
            })
            .catch(() => undefined);
        }}
      >
        {copied ? <Check size={ICON.sm} aria-hidden="true" /> : <Copy size={ICON.sm} aria-hidden="true" />}
      </button>
    </div>
  );
}

/** What the helper row says and does. `command`: show the setup command; `detail`: what the browser reported. */
export interface HelperNote {
  text: string;
  /** A few words for the banner on other screens. */
  short: string;
  command: boolean;
  /** Something is under way and nothing is asked of the owner. */
  waiting?: boolean;
  detail?: string;
}

/**
 * What the panel tells the owner about the helper, and the one thing to do: the setup command, or one browser page.
 * It names the error the connection last hit; the plain "run this" text is only for a helper the browser has no record of.
 */
export function helperNote(live: LiveState, platform: Platform = detectPlatform()): HelperNote {
  const { helper } = live;
  if (live.build === 'stuck') {
    return { text: 'This extension is still an old build and could not reload itself. Reload Backseat Browser on your browser’s extensions page.', short: 'the extension is an old build', command: false };
  }
  if (live.build === 'reloading') return { text: 'Updating the extension', short: 'updating the extension', command: false, waiting: true };
  if (helper.connected) return { text: 'Running', short: '', command: false };
  if (!live.loaded) return { text: 'Looking for the helper', short: 'looking for it', command: false, waiting: true };
  const problem = helper.problem ?? classifyHelperProblem(helper.error);
  const detail = helper.error;
  switch (problem) {
    case 'pending':
      return { text: 'Connecting to the helper', short: 'connecting', command: false, waiting: true };
    case 'extension-outdated':
      return { text: EXTENSION_OLDER_TEXT, short: 'the extension is out of date', command: false, ...(detail === undefined ? {} : { detail }) };
    case 'helper-outdated':
      return { text: HELPER_OLDER_TEXT, short: 'the helper is out of date', command: true, ...(detail === undefined ? {} : { detail }) };
    case 'blocked':
      return { text: 'The helper on this machine does not know this extension. Run this again to update it:', short: 'it does not know this extension', command: true, ...(detail === undefined ? {} : { detail }) };
    case 'failed':
      return { text: `The browser started the helper and it stopped. ${HELPER_REQUIREMENT} Run this again:`, short: 'it would not start', command: true, ...(detail === undefined ? {} : { detail }) };
    case 'connection':
      return { text: 'The helper is installed, but the browser could not connect to it. Running this again restarts it:', short: 'the browser could not reach it', command: true, ...(detail === undefined ? {} : { detail }) };
    case 'unknown':
      return { text: 'The browser reported a problem with the helper. Running this again usually fixes it:', short: detail ?? 'the browser reported a problem', command: true, ...(detail === undefined ? {} : { detail }) };
    default:
      // The usual first run: nothing has failed, so the browser's "host not found" is not worth showing.
      return { text: `It connects this browser to your agents. Run this once in ${helperTerminalName(platform)}, from any folder. ${HELPER_REQUIREMENT}`, short: 'it is not installed', command: true };
  }
}

/**
 * The helper's row and, while it is not connected and a command helps, the command to copy. A connected helper's row shows
 * its version, and the update command when it is older than this extension: it works, so no banner or setup card comes of that.
 */
export function HelperStep({ live, icon = true }: { live: LiveState; icon?: boolean }): ReactNode {
  const ready = live.helper.connected && live.build !== 'stuck' && live.build !== 'reloading';
  const base = helperNote(live);
  const note = ready ? { ...base, ...helperVersionNote(live.setup?.helperVersion, extensionVersion()) } : base;
  return (
    <>
      <div className={note.command ? 'setup-row helper-row' : 'setup-row'}>
        {icon ? (
          <span className="setup-icon">
            <Plug size={ICON.lg} aria-hidden="true" />
          </span>
        ) : null}
        <span className="setup-text">
          <strong>Backseat Browser helper</strong>
          <small>{note.text}</small>
          {note.detail === undefined ? null : <small className="helper-detail">The browser said: {note.detail}</small>}
        </span>
        {ready ? <Ready /> : note.waiting === true ? <Spinner /> : null}
      </div>
      {note.command ? <CommandLine /> : null}
    </>
  );
}

export const AGENT_NAMES: Record<SetupAgent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  vscode: 'VS Code',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity',
  t3: 'T3 Code',
};

export function AgentRow({ id, live }: { id: SetupAgent; live: LiveState }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const agent = live.setup?.agents.find((entry) => entry.id === id);
  const name = AGENT_NAMES[id];
  const status = agentStatus(agent, name, live.setup?.recordsConnections === true);
  const add = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await panel({ type: 'panel.addAgent', agent: id });
      await refreshSetup(true);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="setup-row">
      <span className="setup-icon">
        <ProviderIcon driver={id} size={ICON.lg} />
      </span>
      <span className="setup-text">
        <strong>{name}</strong>
        <small>{error ?? status.text}</small>
      </span>
      {status.ready ? (
        <Ready />
      ) : status.add ? (
        <button type="button" className="row-btn" disabled={busy} onClick={() => void add()}>
          {busy ? <Spinner /> : 'Add'}
        </button>
      ) : null}
    </div>
  );
}

export function T3Row({ live, state }: { live: LiveState; state: T3State }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const found = live.setup?.t3.state;
  const connect = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await connectT3();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const connected = state.status === 'ready';
  const directNames = (live.setup?.agents ?? [])
    .filter((entry) => (entry.id === 'claude' || entry.id === 'codex') && entry.found)
    .map((entry) => AGENT_NAMES[entry.id]);
  const directNote = directNames.length > 0 ? ` Threads use ${directNames.join(' or ')} directly.` : '';
  const note =
    error ??
    state.error ??
    (connected
      ? (state.origin ?? 'Connected')
      : found === 'running'
        ? 'Found on this machine'
        : found === 'stopped'
          ? `Installed, not running.${directNote}`
          : found === 'missing'
            ? `Not installed.${directNote}`
            : live.helper.connected
              ? 'Looking for T3 Code'
              : 'Checked once the helper is running');
  return (
    <div className="setup-row">
      <span className="setup-icon">
        <T3Mark size={ICON.lg} />
      </span>
      <span className="setup-text">
        <strong>T3 Code</strong>
        <small>{note}</small>
      </span>
      {connected ? (
        <Ready text="Connected" />
      ) : found === 'running' ? (
        <button type="button" className="row-btn" disabled={busy || state.status === 'connecting'} onClick={() => void connect()}>
          {busy || state.status === 'connecting' ? <Spinner /> : 'Connect'}
        </button>
      ) : null}
    </div>
  );
}

/** Nothing is left for the setup card to say: the helper is connected and the worker is this panel's build. */
export const helperReady = (live: LiveState): boolean => live.helper.connected && live.build !== 'stuck' && live.build !== 'reloading';

/**
 * The new-thread screen's setup card while the helper is not connected: why, the command with Copy, and the live state.
 * The composer under it stays usable, so the owner can write the task while the helper installs, and the card goes by
 * itself once the helper connects.
 */
/** The setup card's line saying Send waits for the helper; the composer's Send points to it while the card shows. */
export const SETUP_WAIT = { text: 'Send works once the helper connects', describedBy: 'setup-card-wait' } as const;

export function SetupCard({ live }: { live: LiveState }): ReactNode {
  useFreshSetup();
  const note = helperNote(live);
  return (
    <section className="setup-card" aria-label="Backseat Browser helper" data-setup-card>
      <Plug size={14} className="setup-card-icon" aria-hidden="true" />
      <div className="setup-card-main">
        <div className="setup-card-head">
          <strong>Backseat Browser helper</strong>
          {note.waiting === true ? <Spinner /> : null}
        </div>
        <p className="setup-card-text">{note.text}</p>
        {note.detail === undefined ? null : <p className="setup-card-text helper-detail">The browser said: {note.detail}</p>}
        {note.command ? <CommandLine /> : null}
        {note.command ? (
          <p className="setup-card-wait" id={SETUP_WAIT.describedBy} role="status">
            <Spinner />
            Waiting for the helper. Send works once it connects.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** One row on the new-thread screen while T3 Code runs on this machine and the panel is not connected to it: Connect starts threads there. */
export function T3ConnectRow({ connect }: { connect: T3Connect }): ReactNode {
  return (
    <section className="setup-card connect-row" aria-label="T3 Code" title="Connect to start threads in T3 Code">
      <span className="setup-card-icon">
        <T3Mark size={14} />
      </span>
      <div className="setup-card-main">
        <strong className="setup-card-line">T3 Code is running</strong>
        {connect.error === undefined ? null : <p className="setup-card-text problem">{connect.error}</p>}
      </div>
      <button type="button" className="answer-btn" disabled={connect.busy} onClick={connect.connect}>
        {connect.busy ? <Spinner /> : 'Connect'}
      </button>
    </section>
  );
}
