import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import { endianness } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

/** The process T3 recorded in `server-runtime.json`. */
export interface T3Process {
  pid: number;
  /** When T3 wrote its record, in milliseconds since the epoch. */
  startedAt: number;
}

export type T3Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface Endpoint {
  address: string;
  port: number;
}

export interface CommandOutput {
  stdout: string;
  code: number | null;
}

export type CommandRunner = (
  file: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<CommandOutput>;

const UNCONFIRMED = 'Backseat Browser could not confirm that the running T3 Code owns its address, so it sent nothing.';
const CONNECT_TIMEOUT_MS = 5_000;
const ACCEPT_TIMEOUT_MS = 2_000;
const ACCEPT_POLL_MS = 10;
const SUBPROCESS_POLL_MS = 50;
const EXEC_TIMEOUT_MS = 5_000;
const EXEC_MAX_BUFFER = 4 * 1_024 * 1_024;
const READLINK_BATCH = 64;
// Linux reports process start times in units of 1/100 s on every architecture Node.js supports.
const MS_PER_TICK = 10;
const ESTABLISHED = '01';
const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

/** Thrown with one fixed message before anything is written to the connection. */
export class T3ConnectionError extends Error {
  constructor() {
    super(UNCONFIRMED);
  }
}

/**
 * A `fetch` for one T3 origin that sends a request only on a connection the recorded T3 process accepted.
 *
 * Each request opens its own TCP connection. Before a byte is written, the server's end of that exact connection is
 * verified to belong to the recorded pid (via `/proc` on Linux, `lsof` on macOS, or `netstat.exe` on Windows), and that
 * process must not have started after T3 wrote its record. The request then goes out on the same socket, so no name is
 * resolved again between the check and the send. On unsupported platforms nothing is sent. Redirects are refused.
 */
export function confirmedFetch(origin: string, owner: T3Process): T3Fetch {
  return async (url, init = {}) => {
    const target = new URL(url);
    if (target.origin !== origin || target.protocol !== 'http:') throw new T3ConnectionError();
    init.signal?.throwIfAborted();
    const socket = await openConfirmed(target, owner, init.signal ?? undefined);
    try {
      return await send(socket, target, init);
    } catch (error) {
      socket.destroy();
      throw error;
    }
  };
}

function isSupportedPlatform(platform: NodeJS.Platform): boolean {
  return platform === 'linux' || platform === 'darwin' || platform === 'win32';
}

async function openConfirmed(target: URL, owner: T3Process, signal: AbortSignal | undefined): Promise<Socket> {
  if (!isSupportedPlatform(process.platform)) throw new T3ConnectionError();
  const socket = await open(target, signal);
  try {
    await confirmOwner(socket, owner, signal);
    return socket;
  } catch (error) {
    socket.destroy();
    if (signal?.aborted === true) throw error;
    throw new T3ConnectionError();
  }
}

async function open(target: URL, signal: AbortSignal | undefined): Promise<Socket> {
  const socket = connect({ host: target.hostname.replace(/^\[|\]$/g, ''), port: Number(target.port || 80) });
  // The request takes over error reporting once it is sent; until then a failure is reported by the steps below.
  socket.on('error', () => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new T3ConnectionError()), CONNECT_TIMEOUT_MS);
      const finish = (error?: unknown): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error === undefined) resolve();
        else reject(error instanceof Error ? error : new T3ConnectionError());
      };
      const onAbort = (): void => finish(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      socket.once('connect', () => finish());
      socket.once('error', () => finish(new T3ConnectionError()));
    });
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function confirmOwner(socket: Socket, owner: T3Process, signal: AbortSignal | undefined): Promise<void> {
  const server = endpoint(socket.remoteAddress, socket.remotePort);
  const client = endpoint(socket.localAddress, socket.localPort);
  if (server === undefined || client === undefined || !isLoopback(server.address)) throw new T3ConnectionError();
  if (!isValidPid(owner.pid)) throw new T3ConnectionError();

  if (process.platform === 'linux') {
    await confirmOwnerLinux(server, client, owner, signal);
    return;
  }
  if (process.platform === 'darwin') {
    await confirmOwnerDarwin(server, client, owner, signal);
    return;
  }
  if (process.platform === 'win32') {
    await confirmOwnerWin32(server, client, owner, signal);
    return;
  }
  throw new T3ConnectionError();
}

async function confirmOwnerLinux(server: Endpoint, client: Endpoint, owner: T3Process, signal: AbortSignal | undefined): Promise<void> {
  const deadline = Date.now() + ACCEPT_TIMEOUT_MS;
  for (;;) {
    signal?.throwIfAborted();
    // A connection still waiting to be accepted has inode 0: it belongs to no process yet.
    const inode = await serverSocketInode(server, client);
    if (inode !== undefined && inode !== '0') {
      if (!(await processHoldsSocket(owner.pid, inode))) throw new T3ConnectionError();
      if ((await linuxProcessStartMs(owner.pid)) > owner.startedAt) throw new T3ConnectionError();
      return;
    }
    if (Date.now() >= deadline) throw new T3ConnectionError();
    await new Promise((resolve) => setTimeout(resolve, ACCEPT_POLL_MS));
  }
}

async function confirmOwnerDarwin(server: Endpoint, client: Endpoint, owner: T3Process, signal: AbortSignal | undefined): Promise<void> {
  const deadline = Date.now() + ACCEPT_TIMEOUT_MS;
  for (;;) {
    signal?.throwIfAborted();
    if (await darwinProcessHoldsConnection(owner.pid, server, client, execCommand, signal)) {
      if ((await darwinProcessStartMs(owner.pid, execCommand, signal)) > owner.startedAt) throw new T3ConnectionError();
      return;
    }
    if (Date.now() >= deadline) throw new T3ConnectionError();
    await new Promise((resolve) => setTimeout(resolve, SUBPROCESS_POLL_MS));
  }
}

async function confirmOwnerWin32(server: Endpoint, client: Endpoint, owner: T3Process, signal: AbortSignal | undefined): Promise<void> {
  const deadline = Date.now() + ACCEPT_TIMEOUT_MS;
  for (;;) {
    signal?.throwIfAborted();
    const ownerPid = await win32ConnectionOwnerPid(server, client, execCommand, signal);
    if (ownerPid !== undefined) {
      if (ownerPid !== owner.pid) throw new T3ConnectionError();
      if ((await win32ProcessStartMs(owner.pid, execCommand, signal)) > owner.startedAt) throw new T3ConnectionError();
      return;
    }
    if (Date.now() >= deadline) throw new T3ConnectionError();
    await new Promise((resolve) => setTimeout(resolve, SUBPROCESS_POLL_MS));
  }
}

export function isValidPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0;
}

export function endpoint(address: string | undefined, port: number | undefined): Endpoint | undefined {
  if (address === undefined || port === undefined || !Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  return { address: address.toLowerCase().replace(/^::ffff:(?=\d+\.)/, ''), port };
}

export function isLoopback(address: string): boolean {
  return address === '::1' || /^127\.\d+\.\d+\.\d+$/.test(address);
}

/** Parses `127.0.0.1:3773`, `[::1]:3773`, or `[::ffff:127.0.0.1]:3773` into a normalized Endpoint. */
export function parseHostPort(text: string): Endpoint | undefined {
  const trimmed = text.trim();
  const ipv6 = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed);
  if (ipv6 !== null) {
    return endpoint(ipv6[1], Number(ipv6[2]));
  }
  const ipv4 = /^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(trimmed);
  if (ipv4 !== null) {
    return endpoint(ipv4[1], Number(ipv4[2]));
  }
  return undefined;
}

function sameParsedEndpoint(actual: Endpoint | undefined, expected: Endpoint): boolean {
  return actual !== undefined && actual.address === expected.address && actual.port === expected.port;
}

export async function execCommand(
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
): Promise<CommandOutput> {
  return await new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: EXEC_MAX_BUFFER,
        windowsHide: true,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      (error, stdout) => {
        if (error === null) {
          resolve({ stdout, code: 0 });
          return;
        }
        if (options.signal?.aborted === true) {
          reject(options.signal.reason ?? error);
          return;
        }
        if (typeof error.code === 'number') {
          resolve({ stdout, code: error.code });
          return;
        }
        reject(error);
      },
    );
  });
}

/**
 * Parses `lsof -nP -a -p <pid> -iTCP -sTCP:ESTABLISHED -Fn` output and confirms that `pid` holds the established TCP
 * socket whose local end is `local` and remote end is `remote`.
 */
export function parseLsofOwnsConnection(output: string, pid: number, local: Endpoint, remote: Endpoint): boolean {
  if (!isValidPid(pid)) return false;
  let currentPid: number | undefined;
  for (const rawLine of output.split(/\r?\n/)) {
    if (rawLine.length < 2) continue;
    const tag = rawLine[0];
    const value = rawLine.slice(1);
    if (tag === 'p') {
      const parsed = Number(value);
      currentPid = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
    } else if (tag === 'n' && currentPid === pid) {
      const parts = value.split('->');
      if (parts.length !== 2) continue;
      const actualLocal = parseHostPort(parts[0] as string);
      const actualRemote = parseHostPort(parts[1] as string);
      if (sameParsedEndpoint(actualLocal, local) && sameParsedEndpoint(actualRemote, remote)) return true;
    }
  }
  return false;
}

export async function darwinProcessHoldsConnection(
  pid: number,
  local: Endpoint,
  remote: Endpoint,
  runCommand: CommandRunner = execCommand,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!isValidPid(pid)) return false;
  const result = await runCommand(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:ESTABLISHED', '-Fn'],
    signal === undefined ? undefined : { signal },
  );
  if (result.code !== 0) return false;
  return parseLsofOwnsConnection(result.stdout, pid, local, remote);
}

/**
 * Parses `LC_ALL=C TZ=UTC /bin/ps -o lstart= -p <pid>` output (e.g. `Thu Dec  6 10:29:35 2026`) into UTC epoch ms.
 *
 * `ps -o lstart=` truncates sub-second precision to whole seconds, so the returned timestamp is rounded down by at most
 * 1.0 s before the real start and never after it.
 */
export function parsePsLstartUtc(output: string): number | undefined {
  const match = /^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(output.trim());
  if (match === null) return undefined;
  const month = MONTHS[match[1] as string];
  const day = Number(match[2]);
  const hour = Number(match[3]);
  const minute = Number(match[4]);
  const second = Number(match[5]);
  const year = Number(match[6]);
  if (month === undefined || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return undefined;
  const ms = Date.UTC(year, month, day, hour, minute, second);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return undefined;
  }
  return ms;
}

export async function darwinProcessStartMs(
  pid: number,
  runCommand: CommandRunner = execCommand,
  signal?: AbortSignal,
): Promise<number> {
  if (!isValidPid(pid)) throw new T3ConnectionError();
  const result = await runCommand('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0) throw new T3ConnectionError();
  const ms = parsePsLstartUtc(result.stdout);
  if (ms === undefined) throw new T3ConnectionError();
  return ms;
}

/**
 * Parses `netstat.exe -ano -p TCP` (or `-p TCPv6`) output and returns the PID owning the TCP connection whose local end
 * is `local` and foreign end is `remote`, or `undefined` if not present. Ignores PID 0 (e.g. TIME_WAIT / system) and
 * works regardless of Windows display language (does not rely on localized state names).
 */
export function parseNetstatOwnerPid(output: string, local: Endpoint, remote: Endpoint): number | undefined {
  for (const rawLine of output.split(/\r?\n/)) {
    const fields = rawLine.trim().split(/\s+/);
    if (fields.length < 5 || fields[0] !== 'TCP') continue;
    const actualLocal = parseHostPort(fields[1] as string);
    const actualRemote = parseHostPort(fields[2] as string);
    if (!sameParsedEndpoint(actualLocal, local) || !sameParsedEndpoint(actualRemote, remote)) continue;
    const pidField = fields[fields.length - 1];
    if (pidField === undefined || !/^\d+$/.test(pidField)) continue;
    const pid = Number(pidField);
    if (isValidPid(pid)) return pid;
  }
  return undefined;
}

function windowsSystem32(exe: string): string {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);
}

export async function win32ConnectionOwnerPid(
  local: Endpoint,
  remote: Endpoint,
  runCommand: CommandRunner = execCommand,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const proto = local.address.includes(':') ? 'TCPv6' : 'TCP';
  const result = await runCommand(
    windowsSystem32('netstat.exe'),
    ['-ano', '-p', proto],
    signal === undefined ? undefined : { signal },
  );
  if (result.code !== 0) return undefined;
  return parseNetstatOwnerPid(result.stdout, local, remote);
}

/** Parses PowerShell `(Get-Process -Id <pid>).StartTime.ToUniversalTime().ToString('o')` output into UTC epoch ms. */
export function parseWindowsStartTime(output: string): number | undefined {
  const trimmed = output.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(trimmed)) return undefined;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : undefined;
}

export async function win32ProcessStartMs(
  pid: number,
  runCommand: CommandRunner = execCommand,
  signal?: AbortSignal,
): Promise<number> {
  if (!isValidPid(pid)) throw new T3ConnectionError();
  const powershell = windowsSystem32(join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const result = await runCommand(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
    signal === undefined ? undefined : { signal },
  );
  if (result.code !== 0) throw new T3ConnectionError();
  const ms = parseWindowsStartTime(result.stdout);
  if (ms === undefined) throw new T3ConnectionError();
  return ms;
}

/** The inode of the server's end of this connection: the row whose local end is the server and remote end is us. */
async function serverSocketInode(server: Endpoint, client: Endpoint): Promise<string | undefined> {
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const rows = await readFile(table, 'utf8').catch(() => '');
    for (const row of rows.split('\n').slice(1)) {
      const fields = row.trim().split(/\s+/);
      if (fields.length < 10 || fields[3] !== ESTABLISHED) continue;
      if (sameEndpoint(fields[1], server) && sameEndpoint(fields[2], client)) return fields[9];
    }
  }
  return undefined;
}

function sameEndpoint(field: string | undefined, expected: Endpoint): boolean {
  const [address, port] = (field ?? '').split(':');
  return address !== undefined && port !== undefined && Number.parseInt(port, 16) === expected.port && procAddress(address) === expected.address;
}

/** `/proc/net/tcp` prints an address as 32-bit words in host byte order; only loopback forms are named here. */
function procAddress(hex: string): string | undefined {
  const words = hex.match(/.{8}/g) ?? [];
  const bytes = words.flatMap((word) => {
    const value = Buffer.from(word, 'hex');
    return [...(endianness() === 'LE' ? value.reverse() : value)];
  });
  if (bytes.length === 4) return bytes.join('.');
  if (bytes.length !== 16) return undefined;
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return '::1';
  const mapped = bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  return mapped ? bytes.slice(12).join('.') : undefined;
}

/** The inode of a client's end of a loopback connection to this process, or undefined when it has none. */
export async function peerSocketInode(
  peer: { address: string | undefined; port: number | undefined },
  local: { address: string | undefined; port: number | undefined },
): Promise<string | undefined> {
  const peerEnd = endpoint(peer.address, peer.port);
  const localEnd = endpoint(local.address, local.port);
  if (peerEnd === undefined || localEnd === undefined || !isLoopback(peerEnd.address)) return undefined;
  const inode = await serverSocketInode(peerEnd, localEnd);
  return inode === '0' ? undefined : inode;
}

export async function processHoldsSocket(pid: number, inode: string): Promise<boolean> {
  const directory = `/proc/${pid}/fd`;
  const expected = `socket:[${inode}]`;
  const entries = await readdir(directory);
  for (let index = 0; index < entries.length; index += READLINK_BATCH) {
    const links = await Promise.all(
      entries.slice(index, index + READLINK_BATCH).map((entry) => readlink(`${directory}/${entry}`).catch(() => undefined)),
    );
    if (links.includes(expected)) return true;
  }
  return false;
}

/**
 * When the process started on Linux, rounded down: the boot time in `/proc/stat` drops its fraction of a second and the
 * start time drops its fraction of a tick, so the result is at most 1.01 s before the real start and never after it.
 */
async function linuxProcessStartMs(pid: number): Promise<number> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
  // The command name, field 2, may hold spaces and brackets; field 22 is the start time in ticks after boot.
  const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
  const bootSeconds = Number(/^btime (\d+)$/m.exec(await readFile('/proc/stat', 'utf8'))?.[1]);
  if (!Number.isFinite(ticks) || !Number.isFinite(bootSeconds)) throw new T3ConnectionError();
  return bootSeconds * 1_000 + ticks * MS_PER_TICK;
}

/**
 * When the process started, in UTC milliseconds since the epoch.
 *
 * - Linux: `/proc/stat` + `/proc/<pid>/stat`, rounded down by at most 1.01 s and never after the real start.
 * - macOS: `/bin/ps -o lstart=` in UTC, rounded down to whole seconds (at most 1.0 s early, never after).
 * - Windows: PowerShell `(Get-Process -Id <pid>).StartTime` in UTC (sub-millisecond precision).
 *
 * T3 writes its record after it starts, so the real T3 passes with no tolerance, and a process that started more than
 * the platform's rounding window after the record is refused.
 */
export async function processStartMs(pid: number): Promise<number> {
  if (process.platform === 'linux') return await linuxProcessStartMs(pid);
  if (process.platform === 'darwin') return await darwinProcessStartMs(pid);
  if (process.platform === 'win32') return await win32ProcessStartMs(pid);
  throw new T3ConnectionError();
}

async function send(socket: Socket, target: URL, init: RequestInit): Promise<Response> {
  const headers: Record<string, string> = { host: target.host, ...Object.fromEntries(new Headers(init.headers)) };
  if (init.body !== undefined && init.body !== null && typeof init.body !== 'string') throw new TypeError('Only text bodies are sent to T3');
  const body = init.body ?? undefined;
  if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));
  return await new Promise<Response>((resolve, reject) => {
    const request = httpRequest(
      {
        createConnection: () => socket,
        method: init.method ?? 'GET',
        path: `${target.pathname}${target.search}`,
        headers,
        ...(init.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
      },
      (message) => {
        const status = message.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          request.destroy();
          reject(new TypeError('T3 Code answered with a redirect'));
          return;
        }
        try {
          const answer = new Headers();
          for (let index = 0; index + 1 < message.rawHeaders.length; index += 2) {
            answer.append(message.rawHeaders[index] as string, message.rawHeaders[index + 1] as string);
          }
          const empty = status === 204 || status === 205 || (init.method ?? 'GET') === 'HEAD';
          if (empty) message.resume();
          const stream = empty ? null : (Readable.toWeb(message) as NodeReadableStream<Uint8Array> as ReadableStream<Uint8Array>);
          resolve(new Response(stream, { status, statusText: message.statusMessage ?? '', headers: answer }));
        } catch (error) {
          request.destroy();
          reject(error instanceof Error ? error : new TypeError('T3 Code sent an answer Backseat Browser cannot read'));
        }
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}
