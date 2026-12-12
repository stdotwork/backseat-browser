import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import {
  DEFAULT_DAEMON_PORT,
  mismatchReason,
  PROTOCOL_VERSION,
  type BrowserDaemonRequestMessage,
  type BrowserPongMessage,
  type DaemonReplyMessage,
  type ToolSession,
} from '@backseat-browser/protocol';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

import { AgentConnections } from './agent-connections.js';
import { Agents } from './agents/conversations.js';
import { removeStaleT3Credentials } from './agents/stale-t3-credential.js';
import { T3PanelPairing } from './agents/t3-pairing.js';
import { BrowserConnection } from './browser-link.js';
import { handleControlMessage, type ControlState } from './daemon-control.js';
import { isBrowserMessage, otherProtocolVersion, parseJson } from './daemon-messages.js';
import { browserPromptsGone, promptClosed, promptOpened } from './daemon-prompts.js';
import { connectionRole, tokensMatch, isLoopbackHostHeader, type ConnectionCredential, type ConnectionRole } from './security.js';
import { Setup } from './setup.js';
import { HELPER_VERSION, runningMcpCommand } from './version.js';
import { clearDaemonState, clearExtensionState, writeDaemonState, writeExtensionState, type DaemonState } from './state.js';

export interface DaemonOptions {
  /** A port the caller asked for. When omitted, the default port is tried first, then any free loopback port. */
  port?: number | undefined;
  stateDir?: string;
  /** The side panel's agent runs; tests pass their own. */
  agents?: Agents;
  /** The panel's first-run steps; tests pass their own. */
  setup?: Setup;
  /** The panel's own T3 pairing; tests pass their own. */
  pairing?: T3PanelPairing;
  /** Called when an authenticated client asks the daemon to shut down cleanly (`POST /shutdown`). */
  onShutdown?: () => void;
}

export interface DaemonHandle {
  readonly port: number;
  /** The control token in `daemon.json`, which every MCP server reads. */
  readonly token: string;
  /** The extension's own token, in `extension.json`, which the native host passes to the extension. */
  readonly extensionToken: string;
  readonly state: DaemonState;
  close(): Promise<void>;
}

const MAX_CONTROL_MESSAGE_BYTES = 1_024_000;
// A page's accessibility tree and a screenshot come back from the browser in one message.
const MAX_BROWSER_MESSAGE_BYTES = 16 * 1_024 * 1_024;

export async function startDaemon(options: DaemonOptions): Promise<DaemonHandle> {
  if (options.stateDir === undefined) throw new Error('A state directory is required');
  const stateDir = options.stateDir;
  // An older Backseat Browser kept a T3 token here that nothing reads now. It is not worth waiting for: a few directory entries.
  await removeStaleT3Credentials(stateDir);
  const token = randomBytes(32).toString('base64url');
  const extensionToken = randomBytes(32).toString('base64url');
  const roles = new WeakMap<IncomingMessage, ConnectionRole>();
  const browsers = new Map<WebSocket, BrowserConnection>();
  const sessions = new Map<WebSocket, ToolSession>();
  const connections = new AgentConnections(stateDir);
  const control: ControlState = {
    sessions,
    sessionBrowsers: new Map(),
    claims: new Map(),
    redeeming: new Map(),
    prompts: new Map(),
    peers: new Map(),
    t3Threads: new Map(),
    calls: new Map(),
    connections,
  };
  const server = runningMcpCommand();
  const agents = options.agents ?? new Agents({ env: process.env, stateDir, server });
  const setup = options.setup ?? new Setup({ env: process.env, server, agents, connections, version: HELPER_VERSION });
  const pairing = options.pairing ?? new T3PanelPairing({ env: process.env });
  const panel: PanelServices = { agents, setup, pairing };
  let closeDaemon: (() => Promise<void>) | undefined;
  const httpServer = createServer((request, response) =>
    handleHttpRequest(request, response, token, () => {
      if (options.onShutdown !== undefined) options.onShutdown();
      else void closeDaemon?.();
    }),
  );
  const sockets = {
    extension: new WebSocketServer({ noServer: true, maxPayload: MAX_BROWSER_MESSAGE_BYTES }),
    control: new WebSocketServer({ noServer: true, maxPayload: MAX_CONTROL_MESSAGE_BYTES }),
  };

  httpServer.on('upgrade', (request, socket, head) => {
    const host = singleHeader(request.headers.host);
    if (!isLoopbackHostHeader(host)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const url = requestUrl(request);
    const presented = requestToken(request, url);
    const credential: ConnectionCredential | undefined = tokensMatch(token, presented)
      ? 'control'
      : tokensMatch(extensionToken, presented)
        ? 'extension'
        : undefined;
    if (credential === undefined) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const role = connectionRole(singleHeader(request.headers.origin), credential);
    if (role === undefined) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    roles.set(request, role);
    const server = sockets[role];
    server.handleUpgrade(request, socket, head, (webSocket) => {
      server.emit('connection', webSocket, request);
    });
  });

  const onConnection = (webSocket: WebSocket, request: IncomingMessage): void => {
    const role = roles.get(request);
    let connection: BrowserConnection | undefined;
    if (role === 'extension') {
      connection = new BrowserConnection(webSocket);
      browsers.set(webSocket, connection);
    } else {
      const { remoteAddress, remotePort, localAddress, localPort } = request.socket;
      control.peers.set(webSocket, { address: remoteAddress, port: remotePort, localAddress, localPort });
    }

    webSocket.on('message', (data) => {
      if (role === 'extension') handleBrowserMessage(webSocket, browsers, control, panel, data);
      else if (role === 'control') handleControlMessage(webSocket, browsers, control, agents, data);
    });
    const forget = (): void => {
      // A control connection that closed waits for none of its tool calls: the browser drops what they wait on.
      for (const call of control.calls.get(webSocket)?.values() ?? []) call.abort();
      control.calls.delete(webSocket);
      browsers.delete(webSocket);
      connection?.close();
      browserPromptsGone(control, webSocket);
      const session = sessions.get(webSocket);
      const boundBrowser = control.sessionBrowsers.get(webSocket);
      sessions.delete(webSocket);
      control.sessionBrowsers.delete(webSocket);
      control.claims.delete(webSocket);
      control.peers.delete(webSocket);
      control.t3Threads.delete(webSocket);
      if (connection !== undefined) {
        for (const [controlSocket, assigned] of control.sessionBrowsers) {
          if (assigned === connection) control.sessionBrowsers.delete(controlSocket);
        }
      }
      if (session !== undefined) {
        const live = boundBrowser !== undefined && [...browsers.values()].includes(boundBrowser) ? boundBrowser : [...browsers.values()].at(-1);
        if (live !== undefined) void live.request(session, 'session.unregister', {}).catch(() => undefined);
      }
    };
    webSocket.on('close', forget);
    webSocket.on('error', forget);
  };
  sockets.extension.on('connection', onConnection);
  sockets.control.on('connection', onConnection);

  await listenOnLoopback(httpServer, options.port);
  const address = httpServer.address();
  if (address === null || typeof address === 'string') {
    await closeHttpServer(httpServer);
    throw new Error('Daemon did not bind to a TCP address');
  }

  const state: DaemonState = {
    protocolVersion: PROTOCOL_VERSION,
    pid: process.pid,
    port: address.port,
    token,
    ...(HELPER_VERSION === undefined ? {} : { helperVersion: HELPER_VERSION }),
  };
  try {
    // Written first: whoever finds this daemon in `daemon.json` can then find the extension's secret too.
    await writeExtensionState(stateDir, { pid: process.pid, port: address.port, token: extensionToken });
    await writeDaemonState(stateDir, state);
  } catch (error) {
    await clearExtensionState(stateDir, extensionToken);
    await closeServer(httpServer, sockets);
    throw error;
  }

  let closed = false;
  closeDaemon = async () => {
    if (closed) return;
    closed = true;
    await Promise.all([agents.close(), pairing.close()]);
    await clearDaemonState(stateDir, token);
    await clearExtensionState(stateDir, extensionToken);
    await closeServer(httpServer, sockets);
    // A session that registered just before closing may still be writing its time; leave nothing half-written behind.
    await connections.settled();
  };
  return {
    port: address.port,
    token,
    extensionToken,
    state,
    close: closeDaemon,
  };
}

function handleHttpRequest(request: IncomingMessage, response: ServerResponse, token: string, onShutdown: () => void): void {
  if (!isLoopbackHostHeader(singleHeader(request.headers.host))) {
    sendJson(response, 403, { error: 'Forbidden host' });
    return;
  }
  const url = requestUrl(request);
  if (!tokensMatch(token, bearerToken(request))) {
    sendJson(response, 401, { error: 'Unauthorized' });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    sendJson(response, 200, { ok: true });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/shutdown') {
    sendJson(response, 200, { ok: true });
    // Defer shutdown until after the HTTP response flushes so the caller observes 200 cleanly.
    setImmediate(onShutdown);
    return;
  }
  sendJson(response, 404, { error: 'Not found' });
}

interface PanelServices {
  agents: Agents;
  setup: Setup;
  pairing: T3PanelPairing;
}

function handleBrowserMessage(
  webSocket: WebSocket,
  browsers: Map<WebSocket, BrowserConnection>,
  control: ControlState,
  panel: PanelServices,
  data: RawData,
): void {
  const value = parseJson(data);
  if (!isBrowserMessage(value)) {
    const theirs = otherProtocolVersion(value);
    if (theirs !== undefined) control.browserRefused = { reason: mismatchReason(theirs), at: Date.now() };
    webSocket.close(1008, theirs === undefined ? 'Invalid protocol message' : mismatchReason(theirs));
    return;
  }

  const message = value;
  const connection = browsers.get(webSocket);
  if (connection === undefined) return;
  const browser = connection.status;
  if (message.type === 'browser.response') {
    connection.handleResponse(message);
  } else if (message.type === 'browser.daemonRequest') {
    void answerDaemonRequest(webSocket, panel, message);
  } else if (message.type === 'browser.ping') {
    const pong: BrowserPongMessage = { type: 'browser.pong', protocolVersion: PROTOCOL_VERSION };
    webSocket.send(JSON.stringify(pong));
  } else if (message.type === 'browser.pong') {
    // The activity itself keeps the extension's service worker alive.
  } else if (message.type === 'browser.promptOpened') {
    promptOpened(control, webSocket, message);
    // The request the prompt holds up waits as long as the prompt does.
    const prompt: unknown = message.prompt;
    connection.promptOpened(message.requestId, typeof prompt === 'object' && prompt !== null ? (prompt as { id?: unknown }).id : undefined);
  } else if (message.type === 'browser.promptClosed') {
    promptClosed(control, message.promptId);
    connection.promptClosed(message.promptId);
  } else if (message.type === 'browser.tabClosed') {
    if (Number.isInteger(message.tabId)) connection.forgetTab(message.tabId);
  } else if (message.type === 'browser.hello') {
    if (typeof message.browserId !== 'string' || typeof message.browserName !== 'string') {
      webSocket.close(1008, 'Invalid browser hello');
      return;
    }
    browser.id = message.browserId;
    browser.name = message.browserName;
    delete control.browserRefused;
  } else if (message.type === 'browser.tabCount') {
    if (!Number.isInteger(message.tabCount) || message.tabCount < 0) {
      webSocket.close(1008, 'Invalid tab count');
      return;
    }
    browser.tabCount = message.tabCount;
  }
}

/**
 * A side-panel request the extension passed on: start, continue, stop, read or list the panel's agent conversations,
 * set up an agent, run the panel's T3 session requests, or report a thread's mode. Pairing and session replies carry
 * the panel's own T3 token and nothing else; errors name what failed, not what was sent.
 */
async function answerDaemonRequest(
  webSocket: WebSocket,
  { agents, setup, pairing }: PanelServices,
  message: BrowserDaemonRequestMessage,
): Promise<void> {
  let reply: DaemonReplyMessage;
  try {
    const params = (typeof message.params === 'object' && message.params !== null ? message.params : {}) as Record<string, unknown>;
    let result: unknown;
    if (message.method === 'agents.status') result = await agents.status(params.refresh === true);
    else if (message.method === 'agents.list') result = { conversations: agents.list() };
    else if (message.method === 'agents.start') result = { conversation: await agents.start(params) };
    else if (message.method === 'agents.send') result = { conversation: await agents.send(params.id, params.message, params.claim, params.images) };
    else if (message.method === 'agents.get') result = { conversation: agents.get(params.id) };
    else if (message.method === 'agents.stop') result = { conversation: await agents.stop(params.id) };
    else if (message.method === 'setup.status') result = await setup.status(params.refresh === true);
    else if (message.method === 'setup.addAgent') result = await setup.addAgent(params.agent);
    else if (message.method === 't3.pair') result = await pairing.pair(params);
    else if (message.method === 't3.session') result = await pairing.session(params);
    else if (message.method === 't3.threadMode') result = await pairing.threadMode(params.threadId);
    else if (message.method === 't3.unpair') result = await pairing.unpair();
    else throw new Error(`Unknown method: ${String((message as { method?: unknown }).method)}`);
    reply = { type: 'daemon.reply', protocolVersion: PROTOCOL_VERSION, requestId: message.requestId, ok: true, result };
  } catch (error) {
    reply = {
      type: 'daemon.reply',
      protocolVersion: PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (webSocket.readyState === WebSocket.OPEN) webSocket.send(JSON.stringify(reply));
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function requestUrl(request: IncomingMessage): URL {
  return new URL(request.url ?? '/', 'http://127.0.0.1');
}

function bearerToken(request: IncomingMessage): string | undefined {
  const authorization = singleHeader(request.headers.authorization);
  return authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined;
}

function requestToken(request: IncomingMessage, url: URL): string | undefined {
  return bearerToken(request) ?? url.searchParams.get('token') ?? undefined;
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/**
 * Binds the daemon to 127.0.0.1. A requested port must be free. Without a requested port, the default port is
 * tried first and port 0 (any free port) is used when the default is taken; clients read the real port from daemon.json.
 */
async function listenOnLoopback(server: ReturnType<typeof createServer>, requestedPort: number | undefined): Promise<void> {
  if (requestedPort !== undefined) {
    try {
      await listen(server, requestedPort);
    } catch (error) {
      if (isAddressInUse(error)) {
        throw new Error(`Port ${requestedPort} on 127.0.0.1 is already in use. Choose another port with --port or BACKSEAT_BROWSER_PORT.`);
      }
      throw error;
    }
    return;
  }

  try {
    await listen(server, DEFAULT_DAEMON_PORT);
  } catch (error) {
    if (!isAddressInUse(error)) throw error;
    await listen(server, 0);
  }
}

function isAddressInUse(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
}

async function listen(server: ReturnType<typeof createServer>, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
}

async function closeServer(
  server: ReturnType<typeof createServer>,
  sockets: { extension: WebSocketServer; control: WebSocketServer },
): Promise<void> {
  for (const group of [sockets.extension, sockets.control]) {
    for (const socket of group.clients) socket.terminate();
    await new Promise<void>((resolve) => {
      group.close(() => resolve());
    });
  }
  await closeHttpServer(server);
}

async function closeHttpServer(server: ReturnType<typeof createServer>): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}
