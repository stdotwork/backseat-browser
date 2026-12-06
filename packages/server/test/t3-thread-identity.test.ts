import { describe, expect, it } from 'vitest';

import type { CommandRunner } from '../src/agents/t3-connection.js';
import {
  darwinProcessView,
  parsePsEnviron,
  parsePsPpid,
  parseWindowsParentPid,
  provenT3Thread,
  win32ProcessView,
  type ControlPeer,
  type ProcessView,
} from '../src/agents/t3-thread-identity.js';

const T3_PID = 100;
const DAEMON_PID = 50;
const STARTED_AT = 1_000_000;
const peer: ControlPeer = { address: '127.0.0.1', port: 40_000, localAddress: '127.0.0.1', localPort: 8765 };

interface FakeProcess {
  parent: number;
  thread?: string | string[];
}

function view(processes: Record<number, FakeProcess>, options: { holder?: number; t3StartMs?: number } = {}): ProcessView {
  const known = (pid: number): FakeProcess => {
    const entry = processes[pid];
    if (entry === undefined) throw new Error(`no process ${pid}`);
    return entry;
  };
  return {
    holdsPeerSocket: async (pid) => pid === (options.holder ?? 300),
    environ: async (pid) => {
      const { thread } = known(pid);
      const ids = thread === undefined ? [] : Array.isArray(thread) ? thread : [thread];
      return ['PATH=/bin', ...ids.map((id) => `T3CODE_THREAD_ID=${id}`), ''].join('\0');
    },
    parent: async (pid) => known(pid).parent,
    startMs: async () => options.t3StartMs ?? STARTED_AT - 5_000,
  };
}

const prove = async (processes: Record<number, FakeProcess>, options?: { holder?: number; t3StartMs?: number }, pid = 300): Promise<string | undefined> =>
  await provenT3Thread({ pid, peer, daemonPid: DAEMON_PID, t3: { pid: T3_PID, startedAt: STARTED_AT } }, view(processes, options));

const t3: FakeProcess = { parent: 1 };

describe('proving which T3 thread a control connection runs for', () => {
  it('accepts an MCP server under a provider that carries the same thread', async () => {
    expect(await prove({ 300: { parent: 200, thread: 'th-a' }, 200: { parent: T3_PID, thread: 'th-a' }, [T3_PID]: t3 })).toBe('th-a');
  });

  it("accepts Codex's shared app-server, which carries no thread id", async () => {
    expect(await prove({ 300: { parent: 200, thread: 'th-a' }, 200: { parent: T3_PID }, [T3_PID]: t3 })).toBe('th-a');
  });

  it("ignores an id on the T3 server itself, as when T3 was started from another T3's thread", async () => {
    expect(await prove({ 300: { parent: T3_PID, thread: 'th-a' }, [T3_PID]: { parent: 1, thread: 'outer' } })).toBe('th-a');
  });

  it('refuses a command that claims another thread than its own shell', async () => {
    expect(
      await prove({ 300: { parent: 250, thread: 'th-full' }, 250: { parent: 200, thread: 'th-supervised' }, 200: { parent: T3_PID, thread: 'th-supervised' }, [T3_PID]: t3 }),
    ).toBeUndefined();
  });

  it('refuses a process that does not hold the socket', async () => {
    expect(await prove({ 300: { parent: T3_PID, thread: 'th-a' }, [T3_PID]: t3 }, { holder: 301 })).toBeUndefined();
  });

  it('refuses a process with no id, several ids or a malformed id', async () => {
    expect(await prove({ 300: { parent: T3_PID }, [T3_PID]: t3 })).toBeUndefined();
    expect(await prove({ 300: { parent: T3_PID, thread: ['a', 'b'] }, [T3_PID]: t3 })).toBeUndefined();
    expect(await prove({ 300: { parent: T3_PID, thread: 'bad id' }, [T3_PID]: t3 })).toBeUndefined();
  });

  it('refuses a chain that never reaches the T3 server', async () => {
    expect(await prove({ 300: { parent: 200, thread: 'th-a' }, 200: { parent: 1, thread: 'th-a' } })).toBeUndefined();
  });

  it("refuses a direct run under this daemon, even with the id the daemon inherited", async () => {
    expect(
      await prove({ 300: { parent: 200, thread: 'th-a' }, 200: { parent: DAEMON_PID, thread: 'th-a' }, [DAEMON_PID]: { parent: T3_PID, thread: 'th-a' }, [T3_PID]: t3 }),
    ).toBeUndefined();
  });

  it('refuses a T3 pid whose process started after the record', async () => {
    expect(await prove({ 300: { parent: T3_PID, thread: 'th-a' }, [T3_PID]: t3 }, { t3StartMs: STARTED_AT + 1 })).toBeUndefined();
  });

  it('refuses the T3 server or the daemon as the connection itself', async () => {
    expect(await prove({ [T3_PID]: { parent: 1, thread: 'th-a' } }, { holder: T3_PID }, T3_PID)).toBeUndefined();
    expect(await prove({ [DAEMON_PID]: { parent: T3_PID, thread: 'th-a' }, [T3_PID]: t3 }, { holder: DAEMON_PID }, DAEMON_PID)).toBeUndefined();
  });

  it('refuses when a process cannot be read, and on a parent loop', async () => {
    expect(await prove({ 300: { parent: 200, thread: 'th-a' } })).toBeUndefined();
    expect(await prove({ 300: { parent: 200, thread: 'th-a' }, 200: { parent: 300, thread: 'th-a' } })).toBeUndefined();
  });
});

describe('macOS and Windows thread identity views and parsers', () => {
  it('parses ps ppid and Windows parent pid outputs', () => {
    expect(parsePsPpid('  200\n')).toBe(200);
    expect(parsePsPpid('1')).toBe(1);
    expect(parsePsPpid('abc')).toBeUndefined();
    expect(parsePsPpid('')).toBeUndefined();

    expect(parseWindowsParentPid('  200\r\n')).toBe(200);
    expect(parseWindowsParentPid('')).toBeUndefined();
    expect(parseWindowsParentPid('-5')).toBeUndefined();
  });

  it('parses macOS ps eww environments after stripping argv and fails closed when env is unreadable', () => {
    expect(parsePsEnviron('/usr/bin/node /app/mcp.js', '/usr/bin/node /app/mcp.js PATH=/usr/bin T3CODE_THREAD_ID=th-a HOME=/Users/a\n')).toBe(
      'PATH=/usr/bin\0T3CODE_THREAD_ID=th-a\0HOME=/Users/a',
    );
    // Preserves spaces in values while keeping separate KEY=VALUE entries split.
    expect(parsePsEnviron('node mcp.js', 'node mcp.js NOTE=hello world T3CODE_THREAD_ID=bad id PATH=/bin')).toBe(
      'NOTE=hello world\0T3CODE_THREAD_ID=bad id\0PATH=/bin',
    );
    // Ignores T3CODE_THREAD_ID passed only on the command line.
    expect(parsePsEnviron('node mcp.js T3CODE_THREAD_ID=spoof', 'node mcp.js T3CODE_THREAD_ID=spoof PATH=/bin')).toBe('PATH=/bin');
    // Fails closed when ps eww returned no environment (unreadable / SIP / other user).
    expect(parsePsEnviron('/usr/bin/node /app/mcp.js', '/usr/bin/node /app/mcp.js')).toBeUndefined();
    // Fails closed when argv changed between ps ww and ps eww.
    expect(parsePsEnviron('/usr/bin/node a', '/usr/bin/node b PATH=/bin')).toBeUndefined();
  });

  it('verifies a full macOS process chain via lsof and ps, and fails closed on spoofed argv or unreadable env', async () => {
    interface DarwinProc {
      ppid: number;
      cmd: string;
      env?: string;
      lstart?: string;
    }
    const mkRunner = (procs: Record<number, DarwinProc>, socketHolder = 300): CommandRunner => {
      return async (file, args) => {
        if (file === '/usr/sbin/lsof') {
          const pid = Number(args[args.indexOf('-p') + 1]);
          if (pid === socketHolder) {
            return { code: 0, stdout: `p${pid}\nf10\nn127.0.0.1:40000->127.0.0.1:8765\n` };
          }
          return { code: 1, stdout: '' };
        }
        const pid = Number(args[args.indexOf('-p') + 1]);
        const proc = procs[pid];
        if (proc === undefined) return { code: 1, stdout: '' };
        if (args.includes('ppid=')) return { code: 0, stdout: `${proc.ppid}\n` };
        if (args.includes('lstart=')) return { code: 0, stdout: `${proc.lstart ?? 'Thu Jan  1 00:10:00 1970'}\n` };
        if (args[0] === 'ww') return { code: 0, stdout: `${proc.cmd}\n` };
        if (args[0] === 'eww') return { code: 0, stdout: proc.env === undefined ? `${proc.cmd}\n` : `${proc.cmd} ${proc.env}\n` };
        return { code: 1, stdout: '' };
      };
    };

    // Happy path: MCP server (300) -> Codex app-server without thread id (200) -> T3 server (100).
    const okView = darwinProcessView(
      mkRunner({
        300: { ppid: 200, cmd: 'node mcp.js', env: 'PATH=/usr/bin T3CODE_THREAD_ID=th-mac' },
        200: { ppid: T3_PID, cmd: 'codex app-server', env: 'PATH=/usr/bin HOME=/Users/a' },
        [T3_PID]: { ppid: 1, cmd: 't3', env: 'PATH=/usr/bin', lstart: 'Thu Jan  1 00:10:00 1970' },
      }),
    );
    expect(await provenT3Thread({ pid: 300, peer, daemonPid: DAEMON_PID, t3: { pid: T3_PID, startedAt: STARTED_AT } }, okView)).toBe('th-mac');

    // Spoofed T3CODE_THREAD_ID only in argv, not in env -> refused.
    const spoofedView = darwinProcessView(
      mkRunner({
        300: { ppid: T3_PID, cmd: 'node mcp.js T3CODE_THREAD_ID=th-mac', env: 'PATH=/usr/bin' },
        [T3_PID]: { ppid: 1, cmd: 't3', env: 'PATH=/usr/bin' },
      }),
    );
    expect(await provenT3Thread({ pid: 300, peer, daemonPid: DAEMON_PID, t3: { pid: T3_PID, startedAt: STARTED_AT } }, spoofedView)).toBeUndefined();

    // Ancestor env unreadable (eww === ww) -> fails closed.
    const unreadableAncestor = darwinProcessView(
      mkRunner({
        300: { ppid: 200, cmd: 'node mcp.js', env: 'PATH=/usr/bin T3CODE_THREAD_ID=th-mac' },
        200: { ppid: T3_PID, cmd: 'provider' },
        [T3_PID]: { ppid: 1, cmd: 't3', env: 'PATH=/usr/bin' },
      }),
    );
    expect(
      await provenT3Thread({ pid: 300, peer, daemonPid: DAEMON_PID, t3: { pid: T3_PID, startedAt: STARTED_AT } }, unreadableAncestor),
    ).toBeUndefined();

    // T3 started after STARTED_AT -> refused.
    const restartedT3 = darwinProcessView(
      mkRunner({
        300: { ppid: T3_PID, cmd: 'node mcp.js', env: 'PATH=/usr/bin T3CODE_THREAD_ID=th-mac' },
        [T3_PID]: { ppid: 1, cmd: 't3', env: 'PATH=/usr/bin', lstart: 'Thu Jan  1 00:20:00 1970' },
      }),
    );
    expect(await provenT3Thread({ pid: 300, peer, daemonPid: DAEMON_PID, t3: { pid: T3_PID, startedAt: STARTED_AT } }, restartedT3)).toBeUndefined();
  });

  it('implements Windows socket, parent and startMs checks while failing closed on cross-process environ', async () => {
    const runner: CommandRunner = async (file, args) => {
      if (file.endsWith('netstat.exe')) {
        return { code: 0, stdout: '  TCP    127.0.0.1:40000    127.0.0.1:8765    ESTABLISHED    300\r\n' };
      }
      const command = args[args.length - 1] ?? '';
      if (command.includes('ParentProcessId')) return { code: 0, stdout: '200\r\n' };
      if (command.includes('StartTime')) return { code: 0, stdout: '2026-12-06T10:00:00.0000000Z\r\n' };
      return { code: 1, stdout: '' };
    };
    const winView = win32ProcessView(runner);
    expect(await winView.holdsPeerSocket(300, peer)).toBe(true);
    expect(await winView.holdsPeerSocket(301, peer)).toBe(false);
    expect(await winView.parent(300)).toBe(200);
    expect(await winView.startMs(100)).toBe(Date.UTC(2026, 11, 6, 10, 0, 0));
    await expect(winView.environ(300)).rejects.toThrow('not supported on Windows');
    // provenT3Thread fails closed on Windows rather than bypassing the environment check.
    expect(await provenT3Thread({ pid: 300, peer, daemonPid: DAEMON_PID, t3: { pid: T3_PID, startedAt: STARTED_AT } }, winView)).toBeUndefined();
  });
});
