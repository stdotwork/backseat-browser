export const PROTOCOL_VERSION = 7 as const;
/** Shown when the extension and the background program speak different protocol versions. It is also a WebSocket close reason, so at most 123 bytes. */
/**
 * A line the owner may add to their agents' own instructions (AGENTS.md, CLAUDE.md) so agents reach for these tools when
 * a task needs the owner's browser without being told each time. `setup` prints it; the side panel offers to copy it.
 */
export const AGENTS_MD_TIP =
  "Use Backseat Browser when a task needs the user's own browser: a site they are signed in to, a tab they have open, or when they ask for their browser.";

export const PROTOCOL_MISMATCH = 'The Backseat Browser extension and helper are different versions.';
/** The close reason and error text that say which side is behind. Each fits a WebSocket close reason. */
export const HELPER_OUTDATED = 'The Backseat Browser helper is older than the extension.';
export const EXTENSION_OUTDATED = 'The Backseat Browser extension is older than the helper.';
/** What a side that speaks `PROTOCOL_VERSION` says about a peer that spoke `theirs`. */
export function mismatchReason(theirs: number): string {
  return theirs > PROTOCOL_VERSION ? HELPER_OUTDATED : EXTENSION_OUTDATED;
}
export const DEFAULT_DAEMON_PORT = 8765;
export const NATIVE_HOST_NAME = 'com.backseatbrowser.native';
/**
 * The extension's ID. The manifest `key` (`EXTENSION_KEY` in the extension) fixes it, so an unpacked build gets the
 * same ID on every machine.
 */
export const EXTENSION_ID = 'gggnknbjooockcnnocejdolfdpjifebm';
/**
 * STORE ID: the ID the browser store assigns once the extension is published. Fill it in then (the store's dashboard
 * also shows the public key to put in `EXTENSION_KEY`, which makes unpacked builds use this ID too). Until then it is
 * undefined and only `EXTENSION_ID` is allowed.
 */
export const STORE_EXTENSION_ID: string | undefined = undefined;
/** Every ID the native host manifest and the daemon accept. */
export const EXTENSION_IDS: readonly string[] = STORE_EXTENSION_ID === undefined ? [EXTENSION_ID] : [...new Set([EXTENSION_ID, STORE_EXTENSION_ID])];
export const EXTENSION_ORIGINS: readonly string[] = EXTENSION_IDS.map((id) => `chrome-extension://${id}`);
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/** Default long edge, in pixels, of a screenshot. */
export const DEFAULT_SCREENSHOT_MAX_EDGE = 1280;

export interface BrowserHelloMessage {
  type: 'browser.hello';
  protocolVersion: typeof PROTOCOL_VERSION;
  browserId: string;
  browserName: string;
}

export interface BrowserPingMessage {
  type: 'browser.ping';
  protocolVersion: typeof PROTOCOL_VERSION;
}

export interface BrowserPongMessage {
  type: 'browser.pong';
  protocolVersion: typeof PROTOCOL_VERSION;
}

export interface BrowserTabCountMessage {
  type: 'browser.tabCount';
  protocolVersion: typeof PROTOCOL_VERSION;
  tabCount: number;
}

/** Sent when a tab is closed, so the background program can drop what it holds for it. */
export interface BrowserTabClosedMessage {
  type: 'browser.tabClosed';
  protocolVersion: typeof PROTOCOL_VERSION;
  tabId: number;
}

/** Sent when a permission prompt opens, so the daemon can show it in the thread of the session that asked. */
export interface BrowserPromptOpenedMessage {
  type: 'browser.promptOpened';
  protocolVersion: typeof PROTOCOL_VERSION;
  /** The session the prompt belongs to; only that session's control connection is told. */
  session: ToolSession;
  prompt: PromptNotice;
  /**
   * The browser request the prompt holds up. The daemon does not count the time it waits against that request's
   * timeout; an older extension leaves it out.
   */
  requestId?: string;
  /**
   * `false` when the owner turned off answering in the agent's chat: the daemon does not pass the prompt on to the
   * session's thread, so no question is asked there. Left out, as an older extension does, the prompt is passed on. The
   * extension refuses a chat answer while the setting is off whatever the daemon does, so this only spares the owner a
   * question that would do nothing.
   */
  chatAnswers?: false;
}

/** Sent when a permission prompt is decided, times out or is cancelled, wherever it was answered. */
export interface BrowserPromptClosedMessage {
  type: 'browser.promptClosed';
  protocolVersion: typeof PROTOCOL_VERSION;
  promptId: string;
}

export interface ToolSession {
  /** Issued by the daemon and bound to the control connection that registered it. */
  id: string;
  /** The MCP client's name plus a short id, shown in the tab group and side panel. */
  name: string;
}

export interface TabInfo {
  id: number;
  title: string;
  url: string;
  /** True for the session's current tab, the default target of the page tools: the last it opened or switched to. */
  active: boolean;
  /** Chromium's tab group id, when the tab is grouped. */
  groupId?: number;
  /**
   * Set when the session has not approved the origin the tab now shows: `title` is empty and `url` is
   * only that origin, until a read, an action or the owner approves it.
   */
  needsApproval?: true;
  /** Set, in `tabs.list` only, while the owner marked the tab as theirs in the side panel: act, run_js and loads refuse. */
  ownerUsing?: true;
}

/** One accessibility node, trimmed in the extension to what the page reader needs. */
export interface AxNode {
  id: string;
  /** Empty for ignored nodes. */
  role: string;
  name: string;
  value?: string;
  ignored?: true;
  /** Properties the reader uses, such as `checked`, `disabled`, `expanded`, `level`, a link's `url` and `live`. */
  props?: Record<string, string | number | boolean>;
  children: string[];
  /** Stable for the life of one document; the key of a ref. */
  backendId?: number;
  /**
   * The element is laid out as a box of its own (its computed `display` is block-level: a block, a flex or grid item, a
   * float, a table part), so its text never runs on from the text beside it. Inline elements, inline blocks included,
   * have none.
   */
  box?: true;
}

export interface PageReadResult {
  tab: number;
  title: string;
  url: string;
  /** Changes when the tab's document is replaced; held refs are void then. */
  epoch: number;
  /** Root first. */
  nodes: AxNode[];
}

export interface ActClickStep {
  click: { ref: string };
}

export interface ActTypeStep {
  type: { ref?: string | undefined; text: string };
}

/**
 * `secret` asks the owner for the value in the side panel instead: the extension types what the owner enters, and the value
 * never leaves the browser.
 */
export interface ActFillStep {
  fill: { ref: string; value: string } | { ref: string; secret: true };
}

export interface ActPressStep {
  press: { key: string };
}

export interface ActSelectStep {
  select: { ref: string; value: string };
}

export interface ActScrollStep {
  scroll: { ref?: string | undefined; dx?: number | undefined; dy?: number | undefined };
}

export interface ActHoverStep {
  hover: { ref: string };
}

export interface ActWaitStep {
  wait: { ms: number } | { for: string };
}

/** One action in an ordered `act` batch. */
export type ActStep =
  | ActClickStep
  | ActTypeStep
  | ActFillStep
  | ActPressStep
  | ActSelectStep
  | ActScrollStep
  | ActHoverStep
  | ActWaitStep;

/** Returns the target element ref of an `act` step, when the step names one. */
export function actStepRef(step: ActStep): string | undefined {
  if ('click' in step) return step.click.ref;
  if ('type' in step) return step.type.ref;
  if ('fill' in step) return step.fill.ref;
  if ('select' in step) return step.select.ref;
  if ('scroll' in step) return step.scroll.ref;
  if ('hover' in step) return step.hover.ref;
  return undefined;
}

export type ActAction = 'click' | 'type' | 'fill' | 'press' | 'select' | 'scroll' | 'hover' | 'wait';

export interface ActFailure {
  /** One-based position in the batch. */
  step: number;
  action: ActAction;
  error: string;
}

export interface PageActionResult extends PageReadResult {
  /** Set when the batch stopped before its last step. */
  failure?: ActFailure;
  /** What the agent is told when the tab is waiting on a JavaScript dialog; `nodes` is empty then. */
  dialog?: string;
}

/**
 * What a batch did beyond its own tab. `opened` lists the tabs its steps opened that joined the session, each as a load
 * describes it: only the origin and `needsApproval` until the session may read it, and its page when a read would need no
 * prompt. `openedElsewhere` counts new tabs opened from the batch's tab that this session does not hold.
 */
export interface ActFollowThrough {
  opened?: TabLoadResult[];
  openedElsewhere?: number;
}

export interface ScreenshotResult {
  tab: number;
  /** Base64 JPEG. */
  data: string;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

/** How a claim code reaches the session that redeems it. */
export type ClaimRoute = 'launch' | 'message';

/** Why an MCP server could not take the claim code from the private file a direct run named. */
export type ClaimFileProblem = 'missing' | 'not-private' | 'wrong-owner' | 'not-a-file' | 'invalid' | 'unreadable';

/** Moves an existing tab: to an address, through its history, or by loading its page again. */
export type TabNavigation = 'goto' | 'back' | 'forward' | 'reload';

/**
 * Where a load ended. `redirectedFrom` is the origin asked for, set when the page ended up on another one. `page` is the
 * page as `page.read` gives it, read once the load arrived, when the session may read the tab without a prompt;
 * otherwise `unread` says why it was not read when that is not a redirect to an origin the session holds no approval for.
 */
export interface TabLoadResult {
  tab: TabInfo;
  redirectedFrom?: string;
  page?: PageReadResult;
  unread?: string;
  /** Set instead of `page` when the load asked for `skipReadOver` and the page's text is longer: it was not read. */
  textLength?: number;
}

/**
 * What a load asks of its reply. With `skipReadOver`, a page whose text is longer than that many characters is not read:
 * its reply could not carry it whole, and the agent reads it anyway.
 */
export interface LoadOptions {
  skipReadOver?: number;
}

/** What a tool that needs a tab says when the session has none. */
export const NO_TAB_MESSAGE =
  'No tab in this session. read or tabs open with a url opens one, or ask the owner to share one from the Backseat Browser panel.';

/** What act, run_js and a load that moves a tab say while the owner marked that tab as theirs in the side panel. */
export function ownerUsingMessage(tabId: number): string {
  return `The owner is using tab ${tabId}; ask them to hand it back, or work in another tab.`;
}

/** Requests the background program sends to the extension, with their params and results. */
export interface BrowserMethods {
  /** `t3ThreadId` is set only when the daemon proved which T3 thread the session's process runs for. */
  'session.register': { params: { t3ThreadId?: string }; result: { registered: true } };
  /**
   * Shares with the calling session the tabs the owner picked in the side panel when it started an agent. The
   * extension issued `code` and holds the tabs it names; the daemon only passes it on. `route` says how the code
   * arrived: `launch` from a direct run's private file, `message` from the `tabs` tool. A code works on one route.
   */
  'session.claim': { params: { code: string; route: ClaimRoute }; result: { shared: number[] } };
  'session.unregister': { params: Record<string, never>; result: { unregistered: true } };
  'tabs.list': { params: Record<string, never>; result: { tabs: TabInfo[] } };
  /**
   * With `reuse`, a tab of the session already at that address (the fragment aside, and only `tab` when it is given) is
   * read instead, as `page.read` reads it, and the result says `reused`; otherwise a new tab is opened as without it.
   */
  'tabs.open': { params: LoadOptions & { url: string; reuse?: true; tab?: number }; result: TabLoadResult & { reused?: true } };
  /** A `goto` with no `tab` in a session that has no tab opens one, asking as `tabs.open` does, and says `opened`. */
  'tabs.navigate': {
    params: LoadOptions & { tab?: number; action: TabNavigation; url?: string };
    result: TabLoadResult & { opened?: true };
  };
  'tabs.switch': { params: { tab: number }; result: { tab: TabInfo } };
  'tabs.close': { params: { tab: number }; result: { closed: number } };
  /**
   * With `ifReadable`, the page is read only when the session may read it without a prompt (an origin it holds on the
   * tab, or a site set to `read` or `allow`); otherwise the request fails and nobody is asked.
   */
  'page.read': { params: { tab?: number; ifReadable?: true }; result: PageReadResult };
  'page.screenshot': { params: { tab?: number; maxEdge: number }; result: ScreenshotResult };
  /** `skipReadOver` is for the tabs the batch opened, as for a load. */
  'page.act': {
    /**
     * `summary` is what the batch does in the owner's words, one entry per step: built by the MCP server from each step's
     * action and the element the session's reads printed for its ref, never from text the agent wrote. A prompt shows it.
     */
    params: LoadOptions & { tab?: number; steps: ActStep[]; backendIds: Array<number | null>; epoch: number; summary?: ActStepSummary[] };
    result: PageActionResult & ActFollowThrough;
  };
  'page.eval': { params: { tab?: number; expression: string }; result: { value: unknown } };
  /**
   * Answers one waiting permission prompt on behalf of the session that owns it, from that session's own thread
   * (an MCP elicitation). Only these two answers are possible this way: never a lasting site setting.
   */
  'prompt.decide': { params: { promptId: string; decision: ElicitedDecision }; result: { decided: true } };
}

/** What an agent's own thread may answer a permission prompt with. */
export type ElicitedDecision = 'allow-once' | 'decline';

/** A permission prompt as the daemon and the owning session's MCP server see it. */
export interface PromptNotice {
  id: string;
  /** What the agent asked to do: the same four kinds the side panel's prompt names. */
  tool: 'read' | 'act' | 'run_js' | 'open';
  origin: string;
  /**
   * The tab it concerns. A page being opened has none until the owner says yes. Its title is the one `tabs list` shows the
   * session, its secrets taken out, and `''` for a tab the session may not read yet; the side panel's card alone has the
   * title the browser reports.
   */
  tab?: { id: number; title: string };
  /**
   * The address being opened or gone to, without credentials or fragment, its secrets taken out: only one the agent sent
   * (`open`, `goto`), never a history entry's or the tab's own address.
   */
  url?: string;
  /** For `act`: what the batch does, as `page.act`'s `summary` (checked by `cleanActSummary`). */
  steps?: ActStepSummary[];
}

export type BrowserMethod = keyof BrowserMethods;

export type BrowserRequestMessage = {
  [M in BrowserMethod]: {
    type: 'browser.request';
    protocolVersion: typeof PROTOCOL_VERSION;
    requestId: string;
    method: M;
    session: ToolSession;
    params: BrowserMethods[M]['params'];
  };
}[BrowserMethod];

export interface BrowserResponseOkMessage {
  type: 'browser.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: true;
  result: unknown;
}

export interface BrowserResponseErrorMessage {
  type: 'browser.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: false;
  error: string;
}

export type BrowserResponseMessage = BrowserResponseOkMessage | BrowserResponseErrorMessage;

/**
 * Sent by the daemon when it no longer waits for a browser request: it timed out, or the tool call it was for was
 * cancelled. The extension withdraws any prompt the request is waiting on, so a later answer runs nothing. No reply.
 */
export interface BrowserCancelMessage {
  type: 'browser.cancel';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
}

/** How a side-panel conversation runs: as a T3 Code thread, or as Claude Code or Codex started directly. */
export type AgentVia = 't3' | 'claude' | 'codex';

export type AgentStatus = 'running' | 'waiting' | 'idle' | 'failed';

export interface AgentMessage {
  role: 'user' | 'assistant' | 'error';
  text: string;
}

/** One entry of a conversation's thread view: a message, the agent's reasoning, or a tool call with its result. */
export type AgentItem =
  | {
      id: string;
      kind: 'user' | 'assistant' | 'reasoning' | 'error';
      text: string;
      /** True while the agent is still writing this text. */
      streaming?: boolean;
      /** When the item was added, in milliseconds since the epoch. */
      at?: number;
    }
  | {
      id: string;
      kind: 'tool';
      /** The tool's name without its server prefix, such as `read`, `act` or `tabs`. */
      name: string;
      /** What was asked, in one short line. */
      summary?: string;
      output?: string;
      status: 'running' | 'done' | 'failed';
    };

/** One conversation the side panel started. The daemon holds it in memory. */
export interface AgentConversation {
  id: string;
  via: AgentVia;
  title: string;
  status: AgentStatus;
  /** The T3 thread id, or the Claude Code or Codex session id once the CLI reported it. */
  threadId?: string;
  /** For a T3 thread: the project id or path. For a direct run: the working folder. */
  project?: string;
  provider?: string;
  model?: string;
  messages: AgentMessage[];
  /**
   * The thread view of a direct run, in order. A T3 thread shows no items: its thread is in T3 Code, which the panel
   * reads itself.
   */
  items: AgentItem[];
  /** When the current (or last) direct turn started, in milliseconds since the epoch. */
  startedAt?: number;
  /** When the last direct turn ended; absent while one is running. */
  finishedAt?: number;
  error?: string;
  updatedAt: number;
}

export type T3State = 'running' | 'stopped' | 'missing' | 'error';

export interface AgentsStatus {
  t3: { state: T3State; path?: string; detail?: string };
  /** Paths of the agent CLIs a direct run would use, when found. */
  claude?: string;
  codex?: string;
}

export const SETUP_AGENTS = [
  'claude',
  'codex',
  'claude-desktop',
  'cursor',
  'windsurf',
  'vscode',
  'opencode',
  'gemini',
  'antigravity',
  't3',
] as const;

export type SetupAgent = (typeof SETUP_AGENTS)[number];

export function isSetupAgent(value: unknown): value is SetupAgent {
  return typeof value === 'string' && (SETUP_AGENTS as readonly string[]).includes(value);
}

/** What the panel's setup steps show: which agents are installed and wired to Backseat Browser, and whether T3 Code is around. */
export interface SetupStatus {
  agents: Array<{
    id: SetupAgent;
    /** The agent's CLI, app or config folder was found on this computer. */
    found: boolean;
    /** The `backseat-browser` MCP entry is in that agent's user config. */
    registered: boolean;
    /** That entry names its agent (`--agent <id>` in its arguments); false when its arguments do not (an entry from an older setup); absent when there is no entry or the helper does not report it. */
    tagged?: boolean;
    /** When a session from this agent last connected to the helper (ISO 8601); absent when none has. */
    lastConnectedAt?: string;
  }>;
  /** True when the helper records agents' connections, so a missing `lastConnectedAt` means none yet. Older helpers leave it out. */
  recordsConnections?: boolean;
  /** The version of the helper's background program (`1.2.3` or `1.2.3-rc.1`). Absent in a development build from a checkout, and in a helper from before this field existed. The extension treats it as untrusted text. */
  helperVersion?: string;
  t3: {
    state: T3State;
    /** T3 Code's address, such as `http://127.0.0.1:3773`, when it is running and the address is one Backseat Browser can use. */
    origin?: string;
  };
  /** The `backseat-browser mcp` command for manual MCP client setup. */
  server?: {
    command: string;
    args: string[];
  };
}

/** The panel's new T3 session. The pairing credential behind it stays in the background program. */
export interface T3Pairing {
  origin: string;
  accessToken: string;
  /** Seconds until T3 ends this access token. */
  expiresIn: number;
}

/** What T3 answered to a session request the background program sent on a connection it checked. */
export type T3SessionReply =
  | { outcome: 'token'; accessToken: string; expiresIn: number }
  | { outcome: 'ticket'; ticket: string }
  /** T3's local voice transcription: whether it is available, and why not. */
  | { outcome: 'voice'; voice: T3VoiceStatus }
  /** T3 answered with this HTTP error. */
  | { outcome: 'refused'; status: number }
  /** T3 now runs at another address, so nothing was sent. */
  | { outcome: 'moved' };

/** What T3's `/api/voice/status` said, cut down to what the panel shows. */
export type T3VoiceStatus = { supported: false; reason: string } | { supported: true; state: 'ready' | 'missing-model' | 'transcribing' | 'other' };

export interface T3SessionParams {
  /** `ticket` is for T3's RPC socket, `media-ticket` for its voice socket. */
  kind: 'renew' | 'ticket' | 'media-ticket' | 'voice-status';
  origin: string;
  accessToken: string;
  /** A DPoP proof the panel signed for this request's method and address. */
  dpop: string;
}

/** The label Backseat Browser's panel gives T3 for its pairing and for the session it opens, so a sign-out finds exactly those. */
export const T3_PANEL_CLIENT_LABEL = 'Backseat Browser panel';

const CLAIM_NOTE_MARK = '\n\n[Backseat Browser] ';

/**
 * The line added to a T3 thread's first message. A T3 thread's agent starts its MCP servers from its own
 * config, so nothing but the message can tell its session which tabs the owner picked.
 */
export function claimNote(code: string): string {
  return `${CLAIM_NOTE_MARK}The owner shared browser tabs with this thread. Before other browser tools, call the backseat-browser \`tabs\` tool with {"claim": "${code}"}.`;
}

/** The message as the owner wrote it, without the claim note. */
export function withoutClaimNote(text: string): string {
  const index = text.indexOf(`${CLAIM_NOTE_MARK}The owner shared browser tabs`);
  return index === -1 ? text : text.slice(0, index);
}

/** An image that goes with a direct run's message: PNG, JPEG, GIF or WebP, base64-encoded. */
export interface AgentImage {
  name: string;
  mimeType: string;
  data: string;
}

export interface AgentStartParams {
  via: AgentVia;
  message: string;
  /** Direct runs only. */
  images?: AgentImage[];
  project?: string;
  provider?: string;
  model?: string;
  /** Issued by the extension for the tabs the owner shares with this conversation. */
  claim: string;
}

/** Requests the extension sends to the background program for the side panel, with their params and results. */
export interface DaemonMethods {
  'agents.status': { params: { refresh?: boolean }; result: AgentsStatus };
  'agents.list': { params: Record<string, never>; result: { conversations: AgentConversation[] } };
  'agents.start': { params: AgentStartParams; result: { conversation: AgentConversation } };
  'agents.send': { params: { id: string; message: string; claim?: string; images?: AgentImage[] }; result: { conversation: AgentConversation } };
  /** Which agents are installed and wired to Backseat Browser, and whether T3 Code is running. */
  'setup.status': { params: { refresh?: boolean }; result: SetupStatus };
  /** Registers Backseat Browser's MCP server in one agent's user config, as `backseat-browser install --<agent>` does. */
  'setup.addAgent': { params: { agent: SetupAgent }; result: SetupStatus };
  /** Mints a pairing credential and exchanges it with the panel's proof on a connection checked to be T3's. */
  't3.pair': { params: { origin: string; dpop: string }; result: T3Pairing };
  /** Renews the panel's session or gets its WebSocket ticket, on a connection checked to be T3's. */
  't3.session': { params: T3SessionParams; result: T3SessionReply };
  /** The thread's runtime mode, as T3 reports it now. */
  't3.threadMode': { params: { threadId: string }; result: { runtimeMode: string } };
  /** Ends every T3 session the panel opened (those labelled `T3_PANEL_CLIENT_LABEL`). */
  't3.unpair': { params: Record<string, never>; result: { revoked: number } };
  /** One conversation, with its thread view. */
  'agents.get': { params: { id: string }; result: { conversation: AgentConversation } };
  /** Stops a direct run's current turn; the conversation goes back to idle. */
  'agents.stop': { params: { id: string }; result: { conversation: AgentConversation } };
}

export type DaemonMethod = keyof DaemonMethods;

export type BrowserDaemonRequestMessage = {
  [M in DaemonMethod]: {
    type: 'browser.daemonRequest';
    protocolVersion: typeof PROTOCOL_VERSION;
    requestId: string;
    method: M;
    params: DaemonMethods[M]['params'];
  };
}[DaemonMethod];

export type DaemonReplyMessage =
  | { type: 'daemon.reply'; protocolVersion: typeof PROTOCOL_VERSION; requestId: string; ok: true; result: unknown }
  | { type: 'daemon.reply'; protocolVersion: typeof PROTOCOL_VERSION; requestId: string; ok: false; error: string };

export type BrowserMessage =
  | BrowserHelloMessage
  | BrowserDaemonRequestMessage
  | BrowserPingMessage
  | BrowserPongMessage
  | BrowserTabCountMessage
  | BrowserTabClosedMessage
  | BrowserPromptOpenedMessage
  | BrowserPromptClosedMessage
  | BrowserResponseMessage;

export interface BrowserStatus {
  id: string;
  name: string;
  tabCount: number;
}

export interface ControlSessionRegisterRequest {
  type: 'control.request';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  method: 'session.register';
  clientName: string;
  /** A side-panel claim code the MCP process read from its private file, for a direct run. */
  claim?: string;
  /** Set instead of `claim` when the MCP process was given a claim file and could not use it. */
  claimFileProblem?: { file: string; problem: ClaimFileProblem };
  /** The MCP process's pid. The daemon believes it only if that process holds this connection's socket. */
  pid?: number;
  /** The setup agent whose MCP entry started this process (`backseat-browser mcp --agent <id>`). The daemon keeps only a known id. */
  agent?: SetupAgent;
}

export interface ControlStatusRequest {
  type: 'control.request';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  method: 'status';
}

/** Answers a permission prompt of this connection's own session from its thread. */
export interface ControlPromptAnswerRequest {
  type: 'control.request';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  method: 'prompt.answer';
  promptId: string;
  decision: ElicitedDecision;
}

/** Told to a session's MCP server, unasked, about its own permission prompts. */
export type ControlEvent =
  | { type: 'control.event'; protocolVersion: typeof PROTOCOL_VERSION; event: 'prompt.opened'; prompt: PromptNotice }
  | { type: 'control.event'; protocolVersion: typeof PROTOCOL_VERSION; event: 'prompt.closed'; promptId: string };

export type ToolMethod = 'tabs' | 'read' | 'screenshot' | 'act' | 'run_js';

/** A browser tool call from an MCP server. `session` is the calling MCP process and owns its tabs. */
export interface ControlToolRequest {
  type: 'control.request';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  method: ToolMethod;
  session: ToolSession;
  params: Record<string, unknown>;
}

/**
 * Sent by an MCP server when it stops waiting for one of its tool calls (the agent's client cancelled it, or it timed
 * out). `requestId` is the tool call's own. No reply.
 */
export interface ControlCancelMessage {
  type: 'control.cancel';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ControlStatusResponse {
  type: 'control.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: true;
  result: {
    browsers: BrowserStatus[];
    /** Why the extension's last connection was refused (another protocol version), while that is still recent. Absent when none was. */
    browserRefused?: string;
  };
}

export interface ControlToolResponse {
  type: 'control.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: true;
  result: {
    content: ToolContent[];
  };
}

export interface ControlErrorResponse {
  type: 'control.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string | null;
  ok: false;
  error: string;
}

export interface ControlSessionRegisterResponse {
  type: 'control.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: true;
  result: {
    session: ToolSession;
  };
}

export type ControlRequest =
  | ControlSessionRegisterRequest
  | ControlStatusRequest
  | ControlToolRequest
  | ControlPromptAnswerRequest;
export interface ControlPromptAnswerResponse {
  type: 'control.response';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: true;
  result: { answered: true };
}

export type ControlResponse =
  | ControlPromptAnswerResponse
  | ControlSessionRegisterResponse
  | ControlStatusResponse
  | ControlToolResponse
  | ControlErrorResponse;

export interface NativeDaemonRequest {
  type: 'native.daemon';
  protocolVersion: typeof PROTOCOL_VERSION;
}

export interface NativeDaemonResponse {
  type: 'native.daemon';
  protocolVersion: typeof PROTOCOL_VERSION;
  port: number;
  token: string;
}

export interface NativeErrorResponse {
  type: 'native.error';
  protocolVersion: typeof PROTOCOL_VERSION;
  error: string;
}

export type NativeResponse = NativeDaemonResponse | NativeErrorResponse;

export { actStepsText, AGENT_NAME_MAX, cleanActSummary, cleanName, fieldWords, isolate, namedKey, plainName, summaryForSteps, type ActStepSummary, type ActTarget } from './act-words.js';
import type { ActStepSummary } from './act-words.js';
