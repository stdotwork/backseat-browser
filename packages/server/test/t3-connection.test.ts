import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

import { describe, expect, it } from 'vitest';

import {
  confirmedFetch,
  darwinProcessHoldsConnection,
  darwinProcessStartMs,
  parseHostPort,
  parseLsofOwnsConnection,
  parseNetstatOwnerPid,
  parsePsLstartUtc,
  parseWindowsStartTime,
  T3ConnectionError,
  win32ConnectionOwnerPid,
  win32ProcessStartMs,
  type CommandRunner,
} from '../src/agents/t3-connection.js';

// Live connection verification runs on Linux (/proc), macOS (lsof + ps), and Windows (netstat + PowerShell).
describe.skipIf(!['linux', 'darwin', 'win32'].includes(process.platform))('the checked connection to T3', () => {
  async function listening(host: string, handler: Parameters<typeof createServer>[1]): Promise<{ port: number; close(): Promise<void> }> {
    const server = createServer(handler);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, host, () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('The test server has no TCP address');
    return {
      port: address.port,
      close: async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      },
    };
  }

  /** A real separate process listening on loopback, so its start time in `/proc` is the moment it was spawned. */
  async function serverProcess(): Promise<{ pid: number; origin: string; requests(): number; stop(): void }> {
    const script =
      "require('http').createServer((q,r)=>{process.stdout.write('request\\n');r.end('answered')})" +
      ".listen(0,'127.0.0.1',function(){process.stdout.write('port '+this.address().port+'\\n')})";
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    const port = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        const found = /^port (\d+)$/m.exec(output);
        if (found !== null) resolve(Number(found[1]));
      });
    });
    return {
      pid: child.pid as number,
      origin: `http://127.0.0.1:${port}`,
      requests: () => output.split('\n').filter((line) => line === 'request').length,
      stop: () => child.kill('SIGKILL'),
    };
  }

  it('sends nothing to a process that started 1.5 seconds after the recorded start', async () => {
    // Above the at most 1.01 s by which the start time read from /proc can come out early.
    const recorded = Date.now() - 1_500;
    const server = await serverProcess();
    try {
      const send = confirmedFetch(server.origin, { pid: server.pid, startedAt: recorded });
      await expect(send(`${server.origin}/check`)).rejects.toThrow('could not confirm');
      expect(server.requests()).toBe(0);
    } finally {
      server.stop();
    }
  });

  it('accepts a process whose record was written right after it started', async () => {
    const server = await serverProcess();
    try {
      const response = await confirmedFetch(server.origin, { pid: server.pid, startedAt: Date.now() })(`${server.origin}/check`);
      expect(await response.text()).toBe('answered');
      expect(server.requests()).toBe(1);
    } finally {
      server.stop();
    }
  });

  // T3 with no host set listens on every address and records 127.0.0.1, so its side of the connection is IPv4-mapped.
  it.each([
    ['every address, reached over 127.0.0.1', '::', 'http://127.0.0.1'],
    ['the IPv6 loopback address', '::1', 'http://[::1]'],
    ['127.0.0.1, reached as localhost', '127.0.0.1', 'http://localhost'],
  ])('accepts this process listening on %s', async (_name, host, base) => {
    const server = await listening(host, (_request, response) => response.end('answered'));
    try {
      const origin = `${base}:${server.port}`;
      const response = await confirmedFetch(origin, { pid: process.pid, startedAt: Date.now() })(`${origin}/check`);
      expect(await response.text()).toBe('answered');
    } finally {
      await server.close();
    }
  });

  it('refuses a redirect and another origin', async () => {
    let requests = 0;
    const elsewhere = await listening('127.0.0.1', (_request, response) => {
      requests += 1;
      response.end('followed');
    });
    const server = await listening('127.0.0.1', (_request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:${elsewhere.port}/stolen` });
      response.end();
    });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const send = confirmedFetch(origin, { pid: process.pid, startedAt: Date.now() });
      await expect(send(`${origin}/mcp`, { headers: { authorization: 'Bearer generated-at-runtime' } })).rejects.toThrow('redirect');
      await expect(send(`http://127.0.0.1:${elsewhere.port}/mcp`)).rejects.toThrow('could not confirm');
      expect(requests).toBe(0);
    } finally {
      await server.close();
      await elsewhere.close();
    }
  });
});

describe('cross-platform T3 connection parsers and verifiers', () => {
  it('parses IPv4, IPv6 and IPv4-mapped IPv6 host:port endpoints', () => {
    expect(parseHostPort('127.0.0.1:3773')).toEqual({ address: '127.0.0.1', port: 3773 });
    expect(parseHostPort('[::1]:3773')).toEqual({ address: '::1', port: 3773 });
    expect(parseHostPort('[::ffff:127.0.0.1]:3773')).toEqual({ address: '127.0.0.1', port: 3773 });
    expect(parseHostPort('127.0.0.1:0')).toBeUndefined();
    expect(parseHostPort('127.0.0.1:99999')).toBeUndefined();
    expect(parseHostPort('not-an-endpoint')).toBeUndefined();
  });

  it('parses macOS lsof -Fn output for IPv4, IPv6 and IPv4-mapped connections', () => {
    const output = [
      'p4242',
      'f18',
      'n127.0.0.1:3773->127.0.0.1:54321',
      'f19',
      'n[::1]:3773->[::1]:54322',
      'f20',
      'n[::ffff:127.0.0.1]:3773->[::ffff:127.0.0.1]:54323',
      'p9999',
      'f5',
      'n127.0.0.1:3773->127.0.0.1:54324',
    ].join('\n');
    expect(parseLsofOwnsConnection(output, 4242, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 })).toBe(true);
    expect(parseLsofOwnsConnection(output, 4242, { address: '::1', port: 3773 }, { address: '::1', port: 54322 })).toBe(true);
    expect(parseLsofOwnsConnection(output, 4242, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54323 })).toBe(true);
    // Owned by pid 9999, not 4242.
    expect(parseLsofOwnsConnection(output, 4242, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54324 })).toBe(false);
    // Reversed direction does not match.
    expect(parseLsofOwnsConnection(output, 4242, { address: '127.0.0.1', port: 54321 }, { address: '127.0.0.1', port: 3773 })).toBe(false);
    // Missing pid header fails closed.
    expect(parseLsofOwnsConnection('f18\nn127.0.0.1:3773->127.0.0.1:54321\n', 4242, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 })).toBe(false);
  });

  it('parses macOS ps -o lstart= UTC timestamps and rejects malformed dates', () => {
    expect(parsePsLstartUtc('Sun Dec  6 10:29:35 2026\n')).toBe(Date.UTC(2026, 11, 6, 10, 29, 35));
    expect(parsePsLstartUtc('  Mon Jan 15 00:00:00 2024  ')).toBe(Date.UTC(2024, 0, 15, 0, 0, 0));
    expect(parsePsLstartUtc('Thu Feb 30 10:00:00 2026')).toBeUndefined();
    expect(parsePsLstartUtc('not a date')).toBeUndefined();
    expect(parsePsLstartUtc('')).toBeUndefined();
  });

  it('runs macOS lsof and ps with UTC/C locale and fails closed on errors', async () => {
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv | undefined }> = [];
    const runner: CommandRunner = async (file, args, options) => {
      calls.push({ file, args, env: options?.env });
      if (file === '/usr/sbin/lsof') {
        return { code: 0, stdout: 'p4242\nf18\nn127.0.0.1:3773->127.0.0.1:54321\n' };
      }
      return { code: 0, stdout: 'Sun Dec  6 10:29:35 2026\n' };
    };
    expect(
      await darwinProcessHoldsConnection(4242, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 }, runner),
    ).toBe(true);
    expect(await darwinProcessStartMs(4242, runner)).toBe(Date.UTC(2026, 11, 6, 10, 29, 35));
    expect(calls[0]).toEqual({ file: '/usr/sbin/lsof', args: ['-nP', '-a', '-p', '4242', '-iTCP', '-sTCP:ESTABLISHED', '-Fn'], env: undefined });
    expect(calls[1]?.file).toBe('/bin/ps');
    expect(calls[1]?.args).toEqual(['-o', 'lstart=', '-p', '4242']);
    expect(calls[1]?.env?.LC_ALL).toBe('C');
    expect(calls[1]?.env?.TZ).toBe('UTC');

    const failing: CommandRunner = async () => ({ code: 1, stdout: '' });
    expect(
      await darwinProcessHoldsConnection(4242, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 }, failing),
    ).toBe(false);
    await expect(darwinProcessStartMs(4242, failing)).rejects.toBeInstanceOf(T3ConnectionError);
    await expect(darwinProcessStartMs(0, runner)).rejects.toBeInstanceOf(T3ConnectionError);
  });

  it('parses Windows netstat -ano output across locales and ignores listening/PID 0 rows', () => {
    const output = [
      '',
      'Aktive Verbindungen',
      '',
      '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
      '  TCP    127.0.0.1:3773         0.0.0.0:0              ABHÖREN          4242',
      '  TCP    127.0.0.1:3773         127.0.0.1:54321        HERGESTELLT      4242',
      '  TCP    127.0.0.1:3773         127.0.0.1:54322        WARTEND          0',
      '  TCP    [::1]:3773             [::1]:54323            ÉTABLI           7777',
    ].join('\r\n');
    expect(parseNetstatOwnerPid(output, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 })).toBe(4242);
    expect(parseNetstatOwnerPid(output, { address: '::1', port: 3773 }, { address: '::1', port: 54323 })).toBe(7777);
    expect(parseNetstatOwnerPid(output, { address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54322 })).toBeUndefined();
    expect(parseNetstatOwnerPid(output, { address: '127.0.0.1', port: 54321 }, { address: '127.0.0.1', port: 3773 })).toBeUndefined();
  });

  it('parses Windows PowerShell UTC start times and fails closed on invalid output', () => {
    expect(parseWindowsStartTime('2026-12-06T10:29:35.1234567Z\r\n')).toBe(Date.parse('2026-12-06T10:29:35.123Z'));
    expect(parseWindowsStartTime('2026-12-06T10:29:35Z')).toBe(Date.UTC(2026, 11, 6, 10, 29, 35));
    expect(parseWindowsStartTime('2026-12-06T10:29:35+02:00')).toBeUndefined();
    expect(parseWindowsStartTime('')).toBeUndefined();
  });

  it('runs Windows netstat (-p TCP / TCPv6) and PowerShell Get-Process and fails closed on errors', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const runner: CommandRunner = async (file, args) => {
      calls.push({ file, args });
      if (file.endsWith('netstat.exe')) {
        return {
          code: 0,
          stdout:
            args[2] === 'TCPv6'
              ? '  TCP    [::1]:3773    [::1]:54323    ESTABLISHED    7777\r\n'
              : '  TCP    127.0.0.1:3773    127.0.0.1:54321    ESTABLISHED    4242\r\n',
        };
      }
      return { code: 0, stdout: '2026-12-06T10:29:35.5000000Z\r\n' };
    };
    expect(await win32ConnectionOwnerPid({ address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 }, runner)).toBe(4242);
    expect(await win32ConnectionOwnerPid({ address: '::1', port: 3773 }, { address: '::1', port: 54323 }, runner)).toBe(7777);
    expect(await win32ProcessStartMs(4242, runner)).toBe(Date.UTC(2026, 11, 6, 10, 29, 35, 500));
    expect(calls[0]?.args).toEqual(['-ano', '-p', 'TCP']);
    expect(calls[1]?.args).toEqual(['-ano', '-p', 'TCPv6']);
    expect(calls[2]?.file.toLowerCase()).toContain('powershell.exe');

    const failing: CommandRunner = async () => ({ code: 1, stdout: '' });
    expect(await win32ConnectionOwnerPid({ address: '127.0.0.1', port: 3773 }, { address: '127.0.0.1', port: 54321 }, failing)).toBeUndefined();
    await expect(win32ProcessStartMs(4242, failing)).rejects.toBeInstanceOf(T3ConnectionError);
    await expect(win32ProcessStartMs(-1, runner)).rejects.toBeInstanceOf(T3ConnectionError);
  });
});
