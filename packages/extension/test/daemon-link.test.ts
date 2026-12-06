import { EXTENSION_OUTDATED, HELPER_OUTDATED, PROTOCOL_MISMATCH, PROTOCOL_VERSION } from '@backseat-browser/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  askDaemon,
  daemonLinkState,
  noteDaemonClose,
  noteDaemonProblem,
  noteSocketClosed,
  sendPromptNotice,
  setDaemonConnector,
  setDaemonSocket,
} from '../src/daemon-link';

afterEach(() => {
  setDaemonSocket(undefined);
  noteDaemonClose(1000, '');
  setDaemonConnector(() => undefined);
});

/** A socket that is open and records what is sent. */
function openSocket(): { socket: WebSocket; sent: string[] } {
  const sent: string[] = [];
  return { socket: { readyState: WebSocket.OPEN, send: (data: string) => void sent.push(data) } as unknown as WebSocket, sent };
}

describe('a daemon of another protocol version', () => {
  it.each([
    ['Invalid protocol message', HELPER_OUTDATED],
    [PROTOCOL_MISMATCH, PROTOCOL_MISMATCH],
    [HELPER_OUTDATED, HELPER_OUTDATED],
    [EXTENSION_OUTDATED, EXTENSION_OUTDATED],
  ])('fails a request with the version problem when it closes with %j', async (reason, said) => {
    noteDaemonClose(1008, reason);
    await expect(askDaemon('agents.list', {})).rejects.toThrow(said);
  });

  it('keeps the plain message for another kind of close', async () => {
    noteDaemonClose(1008, 'Invalid tab count');
    await expect(askDaemon('agents.list', {})).rejects.toThrow('not connected to its helper');
  }, 8_000);
});

describe('the helper state the panel asks for', () => {
  it('is connected while the link is open', async () => {
    setDaemonSocket(openSocket().socket);
    expect(await daemonLinkState(0)).toEqual({ connected: true });
  });

  it('answers with no link at all, tries to connect, and says what is wrong', async () => {
    const connector = vi.fn();
    setDaemonConnector(connector);
    // No attempt has failed yet, so nothing is said to be missing.
    expect(await daemonLinkState(0)).toEqual({ connected: false, problem: 'pending' });
    expect(connector).toHaveBeenCalled();
    noteDaemonProblem(new Error('Specified native messaging host not found.'));
    expect(await daemonLinkState(0)).toEqual({ connected: false, error: 'Specified native messaging host not found.', problem: 'missing' });
  });

  it.each([
    ['Access to the specified native messaging host is forbidden.', 'blocked'],
    ['Native host has exited.', 'failed'],
    ['Error when communicating with the native messaging host.', 'failed'],
    [HELPER_OUTDATED, 'helper-outdated'],
    [EXTENSION_OUTDATED, 'extension-outdated'],
    ['Native host protocol mismatch', 'helper-outdated'],
    ['something else', 'unknown'],
  ])('names the problem for %j', async (message, problem) => {
    noteDaemonProblem(new Error(message));
    expect(await daemonLinkState(0)).toEqual({ connected: false, error: message, problem });
  });

  it('names a WebSocket that never opened, or that the helper closed, with its reason', async () => {
    noteSocketClosed(1006, '', false);
    expect(await daemonLinkState(0)).toEqual({ connected: false, error: "The browser could not connect to the helper's background program (code 1006).", problem: 'connection' });
    noteSocketClosed(1008, 'Unauthorized', true);
    expect(await daemonLinkState(0)).toEqual({ connected: false, error: "The helper's background program closed the connection (Unauthorized, code 1008).", problem: 'connection' });
    noteDaemonProblem(new Error('Specified native messaging host not found.'));
    expect((await daemonLinkState(0)).problem).toBe('missing');
  });

  it('says which side is behind when the link was closed for a version mismatch', async () => {
    noteDaemonClose(1008, EXTENSION_OUTDATED);
    noteSocketClosed(1008, EXTENSION_OUTDATED, true);
    expect(await daemonLinkState(0)).toEqual({ connected: false, error: EXTENSION_OUTDATED, problem: 'extension-outdated' });
    noteDaemonClose(1008, 'Invalid protocol message');
    expect(await daemonLinkState(0)).toEqual({ connected: false, error: HELPER_OUTDATED, problem: 'helper-outdated' });
  });

  it('forgets the problem once a link opens', async () => {
    noteDaemonProblem(new Error('Native host has exited.'));
    setDaemonSocket(openSocket().socket);
    setDaemonSocket(undefined);
    expect(await daemonLinkState(0)).toEqual({ connected: false, problem: 'pending' });
  });
});

describe('telling the background program about a prompt', () => {
  const closed = { type: 'browser.promptClosed', protocolVersion: PROTOCOL_VERSION, promptId: 'p' } as const;

  it('sends it over the open link, and drops it when there is none', () => {
    const { socket, sent } = openSocket();
    setDaemonSocket(socket);
    sendPromptNotice(closed);
    expect(sent.map((message) => JSON.parse(message))).toEqual([closed]);
    setDaemonSocket(undefined);
    expect(() => sendPromptNotice(closed)).not.toThrow();
    expect(sent).toHaveLength(1);
  });
});

describe('fast failure and send error cleanup', () => {
  it('bails out immediately from daemonLinkState and askDaemon when nativeConfiguration records a terminal problem', async () => {
    setDaemonConnector(() => {
      noteDaemonProblem(new Error('Specified native messaging host not found.'));
    });
    const started = Date.now();
    expect(await daemonLinkState(5_000)).toEqual({
      connected: false,
      error: 'Specified native messaging host not found.',
      problem: 'missing',
    });
    await expect(askDaemon('agents.list', {})).rejects.toThrow('Specified native messaging host not found.');
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('cleans up pending request if socket.send throws synchronously', async () => {
    const throwingSocket = {
      readyState: WebSocket.OPEN,
      send: () => {
        throw new Error('socket send exploded');
      },
    } as unknown as WebSocket;
    setDaemonSocket(throwingSocket);
    await expect(askDaemon('agents.list', {})).rejects.toThrow('socket send exploded');
  });
});
