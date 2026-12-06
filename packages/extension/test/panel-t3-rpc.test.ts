import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcSocket } from '../entrypoints/sidepanel/lib/t3-rpc';

describe('RpcSocket.open', () => {
  const OriginalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.WebSocket = OriginalWebSocket;
  });

  it('rejects when the WebSocket closes before opening', async () => {
    class EarlyCloseWebSocket extends EventTarget {
      readyState = 0;
      close(): void {
        this.readyState = 3;
      }
      constructor(_url: string) {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('close')));
      }
    }
    globalThis.WebSocket = EarlyCloseWebSocket as unknown as typeof WebSocket;

    await expect(RpcSocket.open('ws://127.0.0.1:9999/ws', () => undefined, 1_000)).rejects.toThrow('Could not reach T3 Code.');
  });

  it('rejects and closes when the WebSocket handshake times out', async () => {
    let closed = false;
    class HangingWebSocket extends EventTarget {
      readyState = 0;
      close(): void {
        closed = true;
        this.readyState = 3;
      }
      constructor(_url: string) {
        super();
      }
    }
    globalThis.WebSocket = HangingWebSocket as unknown as typeof WebSocket;

    const opening = RpcSocket.open('ws://127.0.0.1:9999/ws', () => undefined, 500);
    const rejection = expect(opening).rejects.toThrow('Timed out connecting to T3 Code.');
    await vi.advanceTimersByTimeAsync(500);
    await rejection;
    expect(closed).toBe(true);
  });
});
