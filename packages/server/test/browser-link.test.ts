import { PROTOCOL_VERSION } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';

import { BrowserConnection } from '../src/browser-link.js';

const session = { id: 'session-a', name: 'Session A' };

/** The extension's end of the link: records what the daemon sends it. */
class FakeSocket {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: Array<Record<string, unknown>> = [];

  send(data: string, done?: (error?: Error | null) => void): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
    done?.(null);
  }
}

function connect(): { socket: FakeSocket; browser: BrowserConnection } {
  const socket = new FakeSocket();
  return { socket, browser: new BrowserConnection(socket as unknown as WebSocket) };
}

/** The request the daemon sent, by method. */
function sentRequest(socket: FakeSocket, method: string): string {
  const request = socket.sent.find((message) => message.type === 'browser.request' && message.method === method);
  if (typeof request?.requestId !== 'string') throw new Error(`No ${method} request was sent`);
  return request.requestId;
}

const cancels = (socket: FakeSocket): unknown[] => socket.sent.filter((message) => message.type === 'browser.cancel');

/** Records how a request settled, so a test can look at it while time is frozen. */
function track(promise: Promise<unknown>): { state: () => string; error: () => string | undefined } {
  let state = 'pending';
  let error: string | undefined;
  promise.then(
    () => {
      state = 'resolved';
    },
    (failure: unknown) => {
      state = 'rejected';
      error = failure instanceof Error ? failure.message : String(failure);
    },
  );
  return { state: () => state, error: () => error };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a browser request that waits on a permission prompt', () => {
  it('waits as long as its prompt does, and then gets the answer', async () => {
    const { socket, browser } = connect();
    const read = track(browser.request(session, 'page.read', {}));
    const requestId = sentRequest(socket, 'page.read');
    await vi.advanceTimersByTimeAsync(1_000);
    browser.promptOpened(requestId, 'p1');
    // The prompt's own default timeout is 60 seconds; the owner answers near its end.
    await vi.advanceTimersByTimeAsync(58_000);
    expect(read.state()).toBe('pending');
    browser.promptClosed('p1');
    browser.handleResponse({ type: 'browser.response', protocolVersion: PROTOCOL_VERSION, requestId, ok: true, result: { text: 'page' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(read.state()).toBe('resolved');
    expect(cancels(socket)).toEqual([]);
  });

  it('counts its own 30 seconds again once the prompt is over, then gives up and tells the browser', async () => {
    const { socket, browser } = connect();
    const read = track(browser.request(session, 'page.read', {}));
    const requestId = sentRequest(socket, 'page.read');
    browser.promptOpened(requestId, 'p1');
    await vi.advanceTimersByTimeAsync(45_000);
    browser.promptClosed('p1');
    await vi.advanceTimersByTimeAsync(29_000);
    expect(read.state()).toBe('pending');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read.state()).toBe('rejected');
    expect(read.error()).toBe('The browser did not answer page.read within 30 seconds');
    expect(cancels(socket)).toEqual([{ type: 'browser.cancel', protocolVersion: PROTOCOL_VERSION, requestId }]);
  });

  it('gives up after 300 seconds in all, even while a prompt waits, and tells the browser to withdraw it', async () => {
    const { socket, browser } = connect();
    const read = track(browser.request(session, 'page.read', {}));
    const requestId = sentRequest(socket, 'page.read');
    browser.promptOpened(requestId, 'p1');
    await vi.advanceTimersByTimeAsync(299_000);
    expect(read.state()).toBe('pending');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read.error()).toBe('The browser did not answer page.read within 300 seconds');
    expect(cancels(socket)).toEqual([{ type: 'browser.cancel', protocolVersion: PROTOCOL_VERSION, requestId }]);
  });

  it('ignores a prompt notice for a request it is not waiting for', async () => {
    const { socket, browser } = connect();
    const read = track(browser.request(session, 'page.read', {}));
    browser.promptOpened('another-request', 'p1');
    browser.promptOpened(undefined, 'p2');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read.error()).toBe('The browser did not answer page.read within 30 seconds');
    expect(cancels(socket)).toHaveLength(1);
  });
});

describe('a claim, which can wait on a question only the side panel asks', () => {
  it('waits up to 300 seconds with no prompt notice, as an act does, and then gives up', async () => {
    const { socket, browser } = connect();
    const claim = track(browser.request(session, 'session.claim', { code: 'code', route: 'message' }));
    const requestId = sentRequest(socket, 'session.claim');
    // The owner's card times out after 60 seconds by default; the daemon does not cut it short at 30.
    await vi.advanceTimersByTimeAsync(299_000);
    expect(claim.state()).toBe('pending');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(claim.error()).toBe('The browser did not answer session.claim within 300 seconds');
    expect(cancels(socket)).toEqual([{ type: 'browser.cancel', protocolVersion: PROTOCOL_VERSION, requestId }]);
  });
});

describe('a browser request nobody waits for', () => {
  it('tells the browser when it times out without a prompt', async () => {
    const { socket, browser } = connect();
    const read = track(browser.request(session, 'page.read', {}));
    const requestId = sentRequest(socket, 'page.read');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read.error()).toBe('The browser did not answer page.read within 30 seconds');
    expect(cancels(socket)).toEqual([{ type: 'browser.cancel', protocolVersion: PROTOCOL_VERSION, requestId }]);
  });

  it('fails at once and tells the browser when its tool call is cancelled, and drops a late answer', async () => {
    const { socket, browser } = connect();
    const call = new AbortController();
    const read = track(browser.request(session, 'page.read', {}, call.signal));
    const requestId = sentRequest(socket, 'page.read');
    browser.promptOpened(requestId, 'p1');
    call.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(read.error()).toBe('The tool call was cancelled');
    expect(cancels(socket)).toEqual([{ type: 'browser.cancel', protocolVersion: PROTOCOL_VERSION, requestId }]);
    browser.handleResponse({ type: 'browser.response', protocolVersion: PROTOCOL_VERSION, requestId, ok: true, result: {} });
    expect(read.state()).toBe('rejected');
  });

  it('sends nothing for a call cancelled before it started', async () => {
    const { socket, browser } = connect();
    const call = new AbortController();
    call.abort();
    await expect(browser.request(session, 'page.read', {}, call.signal)).rejects.toThrow('The tool call was cancelled');
    expect(socket.sent).toEqual([]);
  });

  it('does not tell the browser about a request it answered', async () => {
    const { socket, browser } = connect();
    const call = new AbortController();
    const read = browser.request(session, 'page.read', {}, call.signal);
    const requestId = sentRequest(socket, 'page.read');
    browser.handleResponse({ type: 'browser.response', protocolVersion: PROTOCOL_VERSION, requestId, ok: true, result: {} });
    await read;
    call.abort();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(cancels(socket)).toEqual([]);
  });
});
