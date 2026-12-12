import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, mkdir, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import {
  PROTOCOL_VERSION,
  type ClaimFileProblem,
  type ControlCancelMessage,
  type ControlEvent,
  type ControlRequest,
  type BrowserStatus,
  type ControlResponse,
  type ElicitedDecision,
  type SetupAgent,
  type ToolContent,
  type ToolMethod,
  type ToolSession,
} from '@backseat-browser/protocol';
import WebSocket from 'ws';

import { runningCliPath } from './version.js';
import { readDaemonState, readRawDaemonState, stateDirectory, type DaemonState } from './state.js';

const START_TIMEOUT_MS = 10_000;
const LOCK_STALE_MS = 15_000;
const CONTROL_TIMEOUT_MS = 5_000;
// Longer than the daemon waits on the browser, so the daemon's own error arrives first.
export const TOOL_TIMEOUT_MS = 310_000;
const TOOL_CANCELLED = 'The tool call was cancelled';
const CONNECTION_CLOSED =
  'The Backseat Browser session connection closed, so this call did not finish and its result is unknown. The next tool call starts a new session.';

export async function ensureDaemon(env: NodeJS.ProcessEnv = process.env): Promise<DaemonState> {
  const directory = stateDirectory(env);
  const existing = await readDaemonState(directory);
  if (existing !== null && (await daemonIsHealthy(existing))) return existing;

  const releaseLock = await acquireStartLock(directory);
  try {
    const running = await readDaemonState(directory);
    if (running !== null && (await daemonIsHealthy(running))) return running;

    const child = startDaemonProcess(env);
    let exitedEarly: string | undefined;
    child.once('error', (error) => {
      exitedEarly = error.message;
    });
    child.once('exit', (code, signal) => {
      exitedEarly = `exited with ${code !== null ? `code ${code}` : `signal ${signal ?? 'unknown'}`}`;
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const started = await readDaemonState(directory);
      if (started !== null && (await daemonIsHealthy(started))) return started;
      if (exitedEarly !== undefined) {
        throw new Error(`Backseat Browser daemon failed to start (${exitedEarly})`);
      }
      await sleep(100);
    }
    throw new Error(`Backseat Browser daemon did not start within ${START_TIMEOUT_MS / 1_000} seconds`);
  } finally {
    await releaseLock();
  }
}

interface PendingControl {
  resolve(response: ControlResponse): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** One long-lived control connection. The daemon issues its session id, which only this socket may use. */
export class DaemonSession {
  private socket: WebSocket | undefined;
  private session: ToolSession | undefined;
  private registration: Promise<ToolSession> | undefined;
  /** True from the moment a registered session's connection closes until a new session registers. */
  private ended = false;
  /** Set when a new session registered after an earlier one ended; the next tool reply tells the agent once. */
  private reconnected = false;
  private claim: string | undefined;
  private claimFileProblem: { file: string; problem: ClaimFileProblem } | undefined;
  private readonly pending = new Map<string, PendingControl>();
  private clientName = 'MCP client';
  private eventListener: ((event: ControlEvent) => void) | undefined;

  /**
   * `claim` is the side-panel code a direct run's MCP server read from its private file; `claimFileProblem` says
   * why it could not, so the daemon can warn in that conversation. Both go to the daemon with the first
   * registration that succeeds and never again: a code works once, so a session that starts after the first one
   * ended has no tabs until it opens some or the owner shares one.
   */
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    claim?: string,
    claimFileProblem?: { file: string; problem: ClaimFileProblem },
    /** The setup agent whose entry started this process (`--agent`); sent with every registration. */
    private readonly agent?: SetupAgent,
  ) {
    this.claim = claim;
    this.claimFileProblem = claimFileProblem;
  }

  /** This server's own link to the daemon. */
  link(): 'connected' | 'not-started' | 'ended' {
    if (this.session !== undefined && this.socket?.readyState === WebSocket.OPEN) return 'connected';
    return this.ended ? 'ended' : 'not-started';
  }

  /** True once after a new session registered because the earlier one ended. */
  takeReconnected(): boolean {
    const was = this.reconnected;
    this.reconnected = false;
    return was;
  }

  /** Called with what the daemon tells this session unasked: its permission prompts opening and closing. */
  onEvent(listener: (event: ControlEvent) => void): void {
    this.eventListener = listener;
  }

  /** Answers one of this session's own permission prompts from its thread. The daemon refuses another session's. */
  async answerPrompt(promptId: string, decision: ElicitedDecision): Promise<void> {
    if (this.ended || this.session === undefined || this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error('The session for this permission prompt has already ended.');
    }
    const response = await this.request(
      { type: 'control.request', protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), method: 'prompt.answer', promptId, decision },
      CONTROL_TIMEOUT_MS,
    );
    if (!response.ok) throw new Error(response.error);
  }

  setClientName(name: string | undefined): void {
    if (name !== undefined && name !== '') this.clientName = name;
  }

  async register(): Promise<ToolSession> {
    if (this.session !== undefined) return this.session;
    if (this.registration !== undefined) return await this.registration;
    // A session whose connection closed is not resumed: the daemon forgot it. This one registers a new session.
    const registration = this.connectAndRegister();
    this.registration = registration;
    try {
      return await registration;
    } catch (error) {
      if (!this.ended) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`The earlier Backseat Browser session ended and a new one could not be started: ${reason}`);
    } finally {
      if (this.registration === registration) this.registration = undefined;
    }
  }

  /**
   * Runs a browser tool. When `signal` aborts (the agent's client cancelled the call) or the call times out, the daemon
   * is told, so the browser withdraws a prompt still waiting for it.
   */
  async callTool(method: ToolMethod, params: Record<string, unknown>, signal?: AbortSignal): Promise<ToolContent[]> {
    const session = await this.register();
    if (signal?.aborted === true) throw new Error(TOOL_CANCELLED);
    const response = await this.request(
      {
        type: 'control.request',
        protocolVersion: PROTOCOL_VERSION,
        requestId: randomUUID(),
        method,
        session,
        params,
      },
      TOOL_TIMEOUT_MS,
      { signal },
    );
    if (!response.ok) throw new Error(response.error);
    if (!('content' in response.result)) throw new Error('Backseat Browser daemon returned an unexpected reply');
    return response.result.content;
  }

  private async connectAndRegister(): Promise<ToolSession> {
    const state = await ensureDaemon(this.env);
    const socket = new WebSocket(`ws://127.0.0.1:${state.port}/`, {
      headers: { authorization: `Bearer ${state.token}` },
    });
    this.socket = socket;
    try {
      // A socket that is no longer this session's link must not end the session that replaced it.
      socket.on('message', (data) => {
        if (this.socket === socket) this.handleMessage(data);
      });
      socket.on('error', (error) => this.failAll(socket, error));
      socket.on('close', () => this.failAll(socket, new Error(CONNECTION_CLOSED)));
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const cleanup = (): void => {
          clearTimeout(timer);
          socket.off('open', onOpen);
          socket.off('error', onError);
          socket.off('close', onClose);
        };
        const onOpen = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const onError = (error: Error): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };
        const onClose = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error(CONNECTION_CLOSED));
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Timed out connecting to the Backseat Browser daemon'));
        }, CONTROL_TIMEOUT_MS);
        socket.once('open', onOpen);
        socket.once('error', onError);
        socket.once('close', onClose);
      });
      const response = await this.request(
        {
          type: 'control.request',
          protocolVersion: PROTOCOL_VERSION,
          requestId: randomUUID(),
          method: 'session.register',
          clientName: this.clientName,
          pid: process.pid,
          ...(this.agent === undefined ? {} : { agent: this.agent }),
          ...(this.claim === undefined ? {} : { claim: this.claim }),
          ...(this.claimFileProblem === undefined ? {} : { claimFileProblem: this.claimFileProblem }),
        },
        CONTROL_TIMEOUT_MS,
      );
      if (!response.ok) throw new Error(response.error);
      if (!('session' in response.result)) throw new Error('Backseat Browser daemon did not issue a session');
      const session = response.result.session;
      if (typeof session.id !== 'string' || typeof session.name !== 'string') {
        throw new Error('Backseat Browser daemon returned an invalid session');
      }
      this.session = session;
      this.claim = undefined;
      this.claimFileProblem = undefined;
      if (this.ended) this.reconnected = true;
      this.ended = false;
      return session;
    } catch (error) {
      if (this.socket === socket) this.socket = undefined;
      socket.terminate();
      throw error;
    }
  }

  /**
   * Sends a request and waits for its answer. With `cancellable`, a request this side stops waiting for (it timed out,
   * or the signal aborted) is cancelled at the daemon too.
   */
  private async request(
    request: ControlRequest,
    timeoutMs: number,
    cancellable?: { signal: AbortSignal | undefined },
  ): Promise<ControlResponse> {
    const socket = this.socket;
    if (socket === undefined || socket.readyState !== WebSocket.OPEN) {
      throw new Error(CONNECTION_CLOSED);
    }
    const signal = cancellable?.signal;
    return await new Promise<ControlResponse>((resolve, reject) => {
      const giveUp = (error: Error): void => {
        const waiting = this.pending.get(request.requestId);
        if (waiting === undefined) return;
        this.pending.delete(request.requestId);
        clearTimeout(waiting.timer);
        if (cancellable !== undefined && socket.readyState === WebSocket.OPEN) {
          const cancel: ControlCancelMessage = { type: 'control.cancel', protocolVersion: PROTOCOL_VERSION, requestId: request.requestId };
          socket.send(JSON.stringify(cancel));
        }
        waiting.reject(error);
      };
      const onAbort = (): void => giveUp(new Error(TOOL_CANCELLED));
      const timer = setTimeout(() => giveUp(new Error('Backseat Browser daemon did not answer the control request')), timeoutMs);
      const settled = (): void => signal?.removeEventListener('abort', onAbort);
      this.pending.set(request.requestId, {
        resolve: (response) => {
          settled();
          resolve(response);
        },
        reject: (error) => {
          settled();
          reject(error);
        },
        timer,
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      socket.send(JSON.stringify(request), (error?: Error | null) => {
        if (error === undefined || error === null) return;
        const waiting = this.pending.get(request.requestId);
        if (waiting === undefined) return;
        clearTimeout(timer);
        this.pending.delete(request.requestId);
        waiting.reject(error);
      });
    });
  }

  private handleMessage(data: WebSocket.RawData): void {
    let response: ControlResponse;
    try {
      response = JSON.parse(data.toString()) as ControlResponse;
    } catch {
      if (this.socket !== undefined) this.failAll(this.socket, new Error('Backseat Browser daemon returned invalid JSON'));
      return;
    }
    const event = response as unknown as ControlEvent;
    if (event.type === 'control.event' && event.protocolVersion === PROTOCOL_VERSION) {
      if (event.event === 'prompt.opened' || event.event === 'prompt.closed') this.eventListener?.(event);
      return;
    }
    if (response.type !== 'control.response' || typeof response.requestId !== 'string') return;
    const pending = this.pending.get(response.requestId);
    if (pending === undefined) return;
    this.pending.delete(response.requestId);
    clearTimeout(pending.timer);
    pending.resolve(response);
  }

  private failAll(socket: WebSocket, error: Error): void {
    if (this.socket !== socket) return;
    if (this.session !== undefined) this.ended = true;
    this.session = undefined;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.socket = undefined;
    socket.terminate();
  }
}

export async function daemonIsHealthy(state: DaemonState): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${state.port}/health`, {
      headers: { authorization: `Bearer ${state.token}` },
      signal: AbortSignal.timeout(1_000),
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && (body as Record<string, unknown>).ok === true;
  } catch {
    return false;
  }
}

/**
 * Asks a running daemon which browsers are connected, with the control token from `daemon.json` and the `status`
 * method. That method needs no session: this connection never sends `session.register`, so the daemon issues no session,
 * records no agent connection and starts nothing. It throws when the daemon does not answer in time.
 */
export async function askDaemonStatus(state: DaemonState, timeoutMs = CONTROL_TIMEOUT_MS): Promise<{ browsers: BrowserStatus[]; browserRefused?: string }> {
  const socket = new WebSocket(`ws://127.0.0.1:${state.port}/`, { headers: { authorization: `Bearer ${state.token}` } });
  const requestId = randomUUID();
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The background program did not answer')), timeoutMs);
      const fail = (error: Error): void => {
        clearTimeout(timer);
        reject(error);
      };
      socket.once('error', fail);
      socket.once('close', () => fail(new Error('The background program closed the connection')));
      socket.once('open', () => {
        const request: ControlRequest = { type: 'control.request', protocolVersion: PROTOCOL_VERSION, requestId, method: 'status' };
        socket.send(JSON.stringify(request), (error?: Error | null) => {
          if (error !== undefined && error !== null) fail(error);
        });
      });
      socket.on('message', (data) => {
        let response: ControlResponse;
        try {
          response = JSON.parse(data.toString()) as ControlResponse;
        } catch {
          return;
        }
        if (response.type !== 'control.response' || response.requestId !== requestId) return;
        clearTimeout(timer);
        if (!response.ok) reject(new Error(response.error));
        else if (!('browsers' in response.result) || !Array.isArray(response.result.browsers)) reject(new Error('The background program returned an unexpected reply'));
        else {
          const { browsers, browserRefused } = response.result;
          resolve({ browsers, ...(typeof browserRefused === 'string' ? { browserRefused } : {}) });
        }
      });
    });
  } finally {
    socket.terminate();
  }
}

/**
 * Stops the daemon the state folder names, if it answers its own token. A process that only reuses the number is left
 * alone. Prefers an authenticated `POST /shutdown` so Windows daemons run cleanup (closing child agents and removing
 * state files) instead of hard-exiting via `TerminateProcess`; falls back to `SIGTERM` for older daemons.
 */
export async function stopDaemon(directory: string): Promise<boolean> {
  const raw = await readRawDaemonState(directory);
  if (raw === null || !(await daemonIsHealthy(raw as DaemonState))) return false;
  const graceful = await requestDaemonShutdown(raw as DaemonState);
  if (graceful) {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (!(await daemonIsHealthy(raw as DaemonState))) return true;
      await sleep(50);
    }
  }
  try {
    process.kill(raw.pid, 'SIGTERM');
  } catch {
    return !(await daemonIsHealthy(raw as DaemonState));
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (!(await daemonIsHealthy(raw as DaemonState))) return true;
    await sleep(50);
  }
  return false;
}

async function requestDaemonShutdown(state: DaemonState): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${state.port}/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${state.token}` },
      signal: AbortSignal.timeout(1_500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function startDaemonProcess(env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(process.execPath, [runningCliPath(), 'daemon'], {
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child;
}

async function acquireStartLock(directory: string): Promise<() => Promise<void>> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = join(directory, 'start.lock');
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (true) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle.writeFile(`${process.pid}\n`);
      await handle.close();
      return async () => {
        await unlink(lockPath).catch(() => undefined);
      };
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      await removeStaleLock(lockPath);
      if (Date.now() >= deadline) throw new Error('Timed out waiting to start the Backseat Browser daemon');
      await sleep(50);
    }
  }
}

async function removeStaleLock(lockPath: string): Promise<void> {
  try {
    const info = await stat(lockPath);
    const expired = Date.now() - info.mtimeMs > LOCK_STALE_MS;
    if (!expired) {
      const pid = Number((await readFile(lockPath, 'utf8')).trim());
      if (!Number.isInteger(pid) || pid <= 0 || isProcessAlive(pid)) return;
      // Re-check mtime before unlinking so a fresh lock written concurrently is not removed.
      const recheck = await stat(lockPath);
      if (recheck.mtimeMs !== info.mtimeMs) return;
    }
    await unlink(lockPath);
  } catch {
    // Another process may have released the lock between stat and unlink.
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'EEXIST';
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
