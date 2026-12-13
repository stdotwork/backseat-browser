import { randomUUID } from 'node:crypto';

import {
  PROTOCOL_VERSION,
  type BrowserCancelMessage,
  type BrowserMethod,
  type BrowserMethods,
  type BrowserRequestMessage,
  type BrowserResponseMessage,
  type BrowserStatus,
  type ToolSession,
} from '@backseat-browser/protocol';
import type { WebSocket } from 'ws';

import { TabState } from './reader/page.js';

/** How long the browser may work on a request while no permission prompt of it is waiting. */
const REQUEST_TIMEOUT_MS = 30_000;
/**
 * For `page.act` and `session.claim`, which can wait on a question only the side panel asks and the daemon is not told
 * about: a value only the owner enters, and whether a session is the T3 thread whose code it presented.
 */
const ACT_REQUEST_TIMEOUT_MS = 300_000;
/**
 * The longest any request may take, its prompts' waits included: under the MCP server's 310 seconds
 * (`TOOL_TIMEOUT_MS` in `client.ts`), so the daemon's own error comes first.
 */
const MAX_REQUEST_MS = 300_000;
const MAX_TABS_HELD = 200;

/** What the tool code needs from a browser: ask it something, and look up what is held for a tab. */
export interface BrowserLink {
  request<M extends BrowserMethod>(
    session: ToolSession,
    method: M,
    params: BrowserMethods[M]['params'],
    /** Aborted when the caller stops waiting: the request fails at once and the browser is told to drop it. */
    signal?: AbortSignal,
  ): Promise<BrowserMethods[M]['result']>;
  tabState(tabId: number): TabState;
  forgetTab(tabId: number): void;
}

interface Pending {
  method: BrowserMethod;
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
  /** When the request fails whatever it waits on (`MAX_REQUEST_MS` after it was sent). */
  deadline: number;
  /** The permission prompts of this request that are waiting; while any is, only the deadline runs. */
  prompts: Set<string>;
  /** Stops listening to the caller's signal. */
  release(): void;
}

/** One connected browser: its socket, what it reported about itself, and the requests waiting on it. */
export class BrowserConnection implements BrowserLink {
  readonly status: BrowserStatus;
  private readonly pending = new Map<string, Pending>();
  /** Which request each waiting prompt holds up, by prompt id. */
  private readonly promptRequests = new Map<string, string>();
  private readonly tabs = new Map<number, TabState>();
  /** Sessions already registered on this browser socket, keyed by session id + proven T3 thread id. */
  private readonly registeredSessions = new Map<string, Promise<void>>();

  constructor(private readonly socket: WebSocket) {
    this.status = { id: `pending-${randomUUID()}`, name: 'Chromium', tabCount: 0 };
  }

  request<M extends BrowserMethod>(
    session: ToolSession,
    method: M,
    params: BrowserMethods[M]['params'],
    signal?: AbortSignal,
  ): Promise<BrowserMethods[M]['result']> {
    if (signal?.aborted === true) return Promise.reject(cancelled());
    if (this.socket.readyState !== this.socket.OPEN) return Promise.reject(new Error('The browser is not connected'));
    const requestId = randomUUID();
    const message = {
      type: 'browser.request',
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      method,
      session,
      params,
    } as BrowserRequestMessage;
    return new Promise((resolve, reject) => {
      const onAbort = (): void => this.giveUp(requestId, cancelled());
      signal?.addEventListener('abort', onAbort, { once: true });
      const waiting: Pending = {
        method,
        resolve: resolve as (result: unknown) => void,
        reject,
        deadline: Date.now() + MAX_REQUEST_MS,
        prompts: new Set(),
        release: () => signal?.removeEventListener('abort', onAbort),
      };
      this.pending.set(requestId, waiting);
      this.startTimer(requestId, waiting);
      this.socket.send(JSON.stringify(message), (error?: Error | null) => {
        if (error === undefined || error === null) return;
        const failed = this.take(requestId);
        failed?.reject(error);
      });
    });
  }

  handleResponse(message: BrowserResponseMessage): void {
    const waiting = this.take(message.requestId);
    if (waiting === undefined) return;
    if (message.ok) waiting.resolve(message.result);
    else waiting.reject(new Error(message.error));
  }

  /**
   * A permission prompt opened for one of this connection's requests: the request's own timeout stops while it waits,
   * and only its deadline still runs, so the owner has the prompt's whole time to answer.
   */
  promptOpened(requestId: unknown, promptId: unknown): void {
    if (typeof requestId !== 'string' || typeof promptId !== 'string') return;
    const waiting = this.pending.get(requestId);
    if (waiting === undefined) return;
    waiting.prompts.add(promptId);
    this.promptRequests.set(promptId, requestId);
    this.startTimer(requestId, waiting);
  }

  /** The prompt is over, however it ended: the request's own timeout starts again once none of its prompts waits. */
  promptClosed(promptId: unknown): void {
    if (typeof promptId !== 'string') return;
    const requestId = this.promptRequests.get(promptId);
    if (requestId === undefined) return;
    this.promptRequests.delete(promptId);
    const waiting = this.pending.get(requestId);
    if (waiting === undefined) return;
    waiting.prompts.delete(promptId);
    this.startTimer(requestId, waiting);
  }

  /** Registers a session on this browser socket once per (session, t3ThreadId) pair; concurrent callers share the in-flight request. */
  ensureSessionRegistered(session: ToolSession, t3ThreadId: string | undefined): Promise<void> {
    const key = `${session.id}\0${t3ThreadId ?? ''}`;
    const existing = this.registeredSessions.get(key);
    if (existing !== undefined) return existing;
    const params = t3ThreadId === undefined ? {} : { t3ThreadId };
    const pending = this.request(session, 'session.register', params).then(
      () => undefined,
      (error: unknown) => {
        if (this.registeredSessions.get(key) === pending) this.registeredSessions.delete(key);
        throw error;
      },
    );
    this.registeredSessions.set(key, pending);
    return pending;
  }

  /** Fails everything still waiting; called when the browser goes away. */
  close(): void {
    for (const requestId of this.pending.keys()) this.take(requestId)?.reject(new Error('The browser disconnected'));
    this.promptRequests.clear();
    this.tabs.clear();
    this.registeredSessions.clear();
  }

  /** Runs the request's own timeout, or, while one of its prompts waits, only its deadline. */
  private startTimer(requestId: string, waiting: Pending): void {
    clearTimeout(waiting.timer);
    const limitMs = waiting.method === 'page.act' || waiting.method === 'session.claim' ? ACT_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    const toDeadline = Math.max(0, waiting.deadline - Date.now());
    const prompting = waiting.prompts.size > 0;
    const delay = prompting ? toDeadline : Math.min(limitMs, toDeadline);
    const seconds = (prompting || toDeadline <= limitMs ? MAX_REQUEST_MS : limitMs) / 1_000;
    waiting.timer = setTimeout(() => {
      this.giveUp(requestId, new Error(`The browser did not answer ${waiting.method} within ${seconds} seconds`));
    }, delay);
  }

  /** Stops waiting for a request and tells the browser, which withdraws a prompt still waiting for it. */
  private giveUp(requestId: string, error: Error): void {
    const waiting = this.take(requestId);
    if (waiting === undefined) return;
    if (this.socket.readyState === this.socket.OPEN) {
      const cancel: BrowserCancelMessage = { type: 'browser.cancel', protocolVersion: PROTOCOL_VERSION, requestId };
      this.socket.send(JSON.stringify(cancel));
    }
    waiting.reject(error);
  }

  /** Removes a request from those waiting, with its timer, its prompts and its signal listener. */
  private take(requestId: string): Pending | undefined {
    const waiting = this.pending.get(requestId);
    if (waiting === undefined) return undefined;
    this.pending.delete(requestId);
    clearTimeout(waiting.timer);
    for (const promptId of waiting.prompts) this.promptRequests.delete(promptId);
    waiting.release();
    return waiting;
  }

  tabState(tabId: number): TabState {
    let state = this.tabs.get(tabId);
    if (state === undefined) {
      if (this.tabs.size >= MAX_TABS_HELD) {
        const oldest = this.tabs.keys().next().value;
        if (oldest !== undefined) this.tabs.delete(oldest);
      }
      state = new TabState();
      this.tabs.set(tabId, state);
    }
    return state;
  }

  forgetTab(tabId: number): void {
    this.tabs.delete(tabId);
  }
}

/** The same browser, with every request tied to one tool call's signal. */
export function withSignal(link: BrowserLink, signal: AbortSignal): BrowserLink {
  return {
    request: async (session, method, params) => await link.request(session, method, params, signal),
    tabState: (tabId) => link.tabState(tabId),
    forgetTab: (tabId) => link.forgetTab(tabId),
  };
}

function cancelled(): Error {
  return new Error('The tool call was cancelled');
}
