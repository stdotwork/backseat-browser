import { randomUUID } from 'node:crypto';

import {
  PROTOCOL_VERSION,
  type ControlCancelMessage,
  type ControlResponse,
  type ToolMethod,
  type ToolSession,
} from '@backseat-browser/protocol';
import { WebSocket, type RawData } from 'ws';

import type { AgentConnections } from './agent-connections.js';
import { CLAIM_CODE } from './agents/claim-file.js';
import type { Agents } from './agents/conversations.js';
import { t3ThreadOfPeer, type ControlPeer } from './agents/t3-thread-identity.js';
import { withSignal, type BrowserConnection } from './browser-link.js';
import {
  isControlRequest,
  makeSessionName,
  parseClaimFileProblem,
  parseJson,
  sendControlError,
  validSession,
} from './daemon-messages.js';
import { answerPrompt, type TrackedPrompt } from './daemon-prompts.js';
import { runTool } from './tools.js';

const TOOL_METHODS: ReadonlySet<string> = new Set<ToolMethod>(['tabs', 'read', 'screenshot', 'act', 'run_js']);
// The browser's answer for a code it will never honour, as opposed to a moment it could not answer.
const CLAIM_REFUSED = /^Unknown claim code/;

/** What the daemon holds for one control connection: its session, and a claim code it registered with. */
export interface ControlState {
  sessions: Map<WebSocket, ToolSession>;
  /** The specific browser connection each control session is bound to, so a second browser does not hijack it. */
  sessionBrowsers: Map<WebSocket, BrowserConnection>;
  claims: Map<WebSocket, string>;
  /** The redemption running for a connection, so simultaneous first tool calls share it. */
  redeeming: Map<WebSocket, Promise<void>>;
  /** Permission prompts told to a session, by prompt id, so only that session can answer them. */
  prompts: Map<string, TrackedPrompt>;
  /** Both ends of each control connection, from the socket the daemon accepted. */
  peers: Map<WebSocket, ControlPeer>;
  /** The T3 thread each connection's process was shown to run for, settled once per connection. */
  t3Threads: Map<WebSocket, Promise<string | undefined>>;
  /** The tool calls each connection is waiting on, by its request id, so it can cancel them. */
  calls: Map<WebSocket, Map<string, AbortController>>;
  /** Why the extension's last connection was refused (another protocol version), until one is accepted. */
  browserRefused?: { reason: string; at: number };
  /** Where each registered session's agent is recorded as last connected. */
  connections?: Pick<AgentConnections, 'record'>;
}

/** How long a refused extension connection is still named in a tool call's error. */
const REFUSAL_SHOWN_MS = 60_000;

/** Why the extension's last connection was refused, while that is recent enough to name; undefined otherwise. */
export function shownRefusal(refused: ControlState['browserRefused'], now = Date.now()): string | undefined {
  return refused !== undefined && now - refused.at <= REFUSAL_SHOWN_MS ? refused.reason : undefined;
}

/** The error for a tool call with no browser: why the extension could not connect, when the daemon saw it refused. */
export function noBrowserError(refused: ControlState['browserRefused'], now = Date.now()): string {
  const reason = shownRefusal(refused, now);
  if (reason !== undefined) {
    return `No browser is connected: the Backseat Browser extension tried and was refused. ${reason} Ask the owner to update Backseat Browser.`;
  }
  return 'No browser is connected. Open the browser with the Backseat Browser extension.';
}

/** Picks the browser bound to this control session if still connected, else falls back to the latest connected browser. */
export function resolveSessionBrowser(
  webSocket: WebSocket,
  browsers: Map<WebSocket, BrowserConnection>,
  control: ControlState,
): BrowserConnection | undefined {
  const bound = control.sessionBrowsers.get(webSocket);
  if (bound !== undefined) {
    for (const live of browsers.values()) {
      if (live === bound) return bound;
    }
    control.sessionBrowsers.delete(webSocket);
  }
  const latest = [...browsers.values()].at(-1);
  if (latest !== undefined) control.sessionBrowsers.set(webSocket, latest);
  return latest;
}
export function handleControlMessage(
  webSocket: WebSocket,
  browsers: Map<WebSocket, BrowserConnection>,
  control: ControlState,
  agents: Agents,
  data: RawData,
): void {
  const { sessions } = control;
  const value = parseJson(data);
  if (isControlCancel(value)) {
    // The MCP server stopped waiting: the browser withdraws a prompt still waiting for this call.
    control.calls.get(webSocket)?.get(value.requestId)?.abort();
    return;
  }
  if (!isControlRequest(value)) {
    sendControlError(webSocket, null, 'Invalid control request');
    return;
  }

  const request = value;
  if (request.method === 'session.register') {
    if (sessions.has(webSocket)) {
      sendControlError(webSocket, request.requestId, 'Control connection is already registered');
      return;
    }
    if (typeof request.clientName !== 'string' || request.clientName.length > 160) {
      sendControlError(webSocket, request.requestId, 'Invalid client name');
      return;
    }
    if (request.claim !== undefined && (typeof request.claim !== 'string' || !CLAIM_CODE.test(request.claim))) {
      sendControlError(webSocket, request.requestId, 'Invalid claim code');
      return;
    }
    const claimFileProblem = parseClaimFileProblem(request.claimFileProblem);
    if (request.claimFileProblem !== undefined && claimFileProblem === undefined) {
      sendControlError(webSocket, request.requestId, 'Invalid claim file report');
      return;
    }
    const id = randomUUID();
    const session: ToolSession = { id, name: makeSessionName(request.clientName, id) };
    sessions.set(webSocket, session);
    // An `agent` that is no setup agent id is ignored there, never stored. A failed write loses one time, not the session.
    void control.connections?.record(request.agent, request.clientName).catch(() => undefined);
    if (claimFileProblem !== undefined) agents.claimFileFailed(claimFileProblem.file, claimFileProblem.problem);
    // Applied with the session's first tool call, once a browser is sure to have registered it.
    if (typeof request.claim === 'string') control.claims.set(webSocket, request.claim);
    const peer = control.peers.get(webSocket);
    const thread =
      peer !== undefined && Number.isInteger(request.pid)
        ? t3ThreadOfPeer(request.pid as number, peer, process.env).catch(() => undefined)
        : Promise.resolve(undefined);
    control.t3Threads.set(webSocket, thread);
    const connection = resolveSessionBrowser(webSocket, browsers, control);
    if (connection !== undefined) {
      void thread
        .then(async (t3ThreadId) => {
          if (!control.sessions.has(webSocket)) return;
          await connection.ensureSessionRegistered(session, t3ThreadId);
        })
        .catch(() => undefined);
    }
    webSocket.send(
      JSON.stringify({
        type: 'control.response',
        protocolVersion: PROTOCOL_VERSION,
        requestId: request.requestId,
        ok: true,
        result: { session },
      } satisfies ControlResponse),
    );
    return;
  }
  if (request.method === 'status') {
    // Needs no session: `backseat-browser status` asks over a connection that never registers one.
    const refused = shownRefusal(control.browserRefused);
    const response: ControlResponse = {
      type: 'control.response',
      protocolVersion: PROTOCOL_VERSION,
      requestId: request.requestId,
      ok: true,
      result: { browsers: [...browsers.values()].map((connection) => connection.status), ...(refused === undefined ? {} : { browserRefused: refused }) },
    };
    webSocket.send(JSON.stringify(response));
    return;
  }
  if (request.method === 'prompt.answer') {
    void answerPrompt(webSocket, browsers, control, request);
    return;
  }
  if (!TOOL_METHODS.has(request.method)) {
    sendControlError(webSocket, request.requestId, `Unknown method: ${String(request.method)}`);
    return;
  }
  void answerTool(webSocket, browsers, control, agents, request);
}

async function answerTool(
  webSocket: WebSocket,
  browsers: Map<WebSocket, BrowserConnection>,
  control: ControlState,
  agents: Agents,
  request: { requestId: string; method: string; session?: unknown; params?: unknown },
): Promise<void> {
  const call = new AbortController();
  const calls = control.calls.get(webSocket) ?? new Map<string, AbortController>();
  control.calls.set(webSocket, calls);
  calls.set(request.requestId, call);
  try {
    const registered = control.sessions.get(webSocket);
    if (registered === undefined) throw new Error('Session is not registered on this control connection');
    const claimed = validSession(request.session);
    if (claimed === undefined || claimed.id !== registered.id) {
      throw new Error('Session does not match this control connection');
    }
    if (typeof request.params !== 'object' || request.params === null || Array.isArray(request.params)) {
      throw new Error('Invalid params');
    }
    // Stay on the browser this session registered with while it is still connected; fall back to the latest if it went away.
    const connection = resolveSessionBrowser(webSocket, browsers, control);
    if (connection === undefined) throw new Error(noBrowserError(control.browserRefused));
    // Register only the session making this request, once per connection + T3 thread. A new extension connection never learns other sessions.
    await connection.ensureSessionRegistered(registered, await control.t3Threads.get(webSocket));
    await redeemClaim(webSocket, connection, registered, control, agents);
    const content = await runTool(withSignal(connection, call.signal), registered, request.method as ToolMethod, request.params as Record<string, unknown>);
    if (webSocket.readyState !== WebSocket.OPEN) return;
    const response: ControlResponse = {
      type: 'control.response',
      protocolVersion: PROTOCOL_VERSION,
      requestId: request.requestId,
      ok: true,
      result: { content },
    };
    webSocket.send(JSON.stringify(response));
  } catch (error) {
    if (webSocket.readyState === WebSocket.OPEN) {
      sendControlError(webSocket, request.requestId, error instanceof Error ? error.message : String(error));
    }
  } finally {
    calls.delete(request.requestId);
    if (calls.size === 0 && control.calls.get(webSocket) === calls) control.calls.delete(webSocket);
  }
}

function isControlCancel(value: unknown): value is ControlCancelMessage {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.type === 'control.cancel' && candidate.protocolVersion === PROTOCOL_VERSION && typeof candidate.requestId === 'string';
}

/**
 * Redeems the code a direct run's MCP server carries. The tool still runs when the claim fails: the owner sees why
 * in the conversation, and a failure the browser may recover from is tried on the next call. Calls that arrive
 * during a redemption wait for it, so one session never redeems its code twice.
 */
async function redeemClaim(
  webSocket: WebSocket,
  connection: BrowserConnection,
  session: ToolSession,
  control: ControlState,
  agents: Agents,
): Promise<void> {
  const running = control.redeeming.get(webSocket);
  if (running !== undefined) {
    await running;
    return;
  }
  const claim = control.claims.get(webSocket);
  if (claim === undefined) return;
  const redemption = (async () => {
    try {
      await connection.request(session, 'session.claim', { code: claim, route: 'launch' });
      control.claims.delete(webSocket);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (CLAIM_REFUSED.test(reason)) control.claims.delete(webSocket);
      agents.claimFailed(claim, reason);
    } finally {
      control.redeeming.delete(webSocket);
    }
  })();
  control.redeeming.set(webSocket, redemption);
  await redemption;
}
