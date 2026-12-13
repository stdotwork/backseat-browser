import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  darwinProcessHoldsConnection,
  darwinProcessStartMs,
  endpoint,
  execCommand,
  isLoopback,
  isValidPid,
  peerSocketInode,
  processHoldsSocket,
  processStartMs,
  win32ConnectionOwnerPid,
  win32ProcessStartMs,
  type CommandRunner,
  type T3Process,
} from './t3-connection.js';
import { recordedT3Process } from './t3-environment.js';

/** The variable T3 Code sets for the provider processes of a thread, and through them their MCP servers. */
const THREAD_VARIABLE = 'T3CODE_THREAD_ID=';
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:%-]{0,255}$/;
/** Further than any real provider, wrapper and MCP server chain. */
const MAX_ANCESTORS = 32;

/** Both ends of a control connection, as the daemon's accepted socket reports them. */
export interface ControlPeer {
  address: string | undefined;
  port: number | undefined;
  localAddress: string | undefined;
  localPort: number | undefined;
}

/** What the check reads about processes. Tests pass their own. */
export interface ProcessView {
  holdsPeerSocket(pid: number, peer: ControlPeer): Promise<boolean>;
  environ(pid: number): Promise<string>;
  parent(pid: number): Promise<number>;
  startMs(pid: number): Promise<number>;
}

const procView: ProcessView = {
  holdsPeerSocket: async (pid, peer) => {
    const inode = await peerSocketInode(
      { address: peer.address, port: peer.port },
      { address: peer.localAddress, port: peer.localPort },
    );
    return inode !== undefined && (await processHoldsSocket(pid, inode));
  },
  environ: async (pid) => await readFile(`/proc/${pid}/environ`, 'latin1'),
  parent: async (pid) => {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    // The command name, field 2, may hold spaces and brackets; the parent pid is the second field after it.
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  },
  startMs: processStartMs,
};

/** Parses `/bin/ps -o ppid= -p <pid>` output into a non-negative integer parent pid. */
export function parsePsPpid(output: string): number | undefined {
  const trimmed = output.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const pid = Number(trimmed);
  return Number.isSafeInteger(pid) ? pid : undefined;
}

/**
 * Extracts `\0`-separated `KEY=VALUE` entries from macOS `ps eww -o command= -p <pid>` by stripping the command-line
 * prefix reported by `ps ww -o command= -p <pid>`.
 *
 * Returns `undefined` (fail closed) if the command prefix does not match or if `ps eww` printed no environment (which
 * happens when the process's environment is unreadable).
 */
export function parsePsEnviron(commandOutput: string, commandWithEnvOutput: string): string | undefined {
  const cmd = commandOutput.replace(/[\r\n]+$/, '');
  const cmdWithEnv = commandWithEnvOutput.replace(/[\r\n]+$/, '');
  if (cmd === '' || !cmdWithEnv.startsWith(`${cmd} `)) return undefined;
  const envPart = cmdWithEnv.slice(cmd.length + 1).trim();
  if (envPart === '') return undefined;
  const entries: string[] = [];
  for (const token of envPart.split(' ')) {
    if (token.includes('=')) {
      entries.push(token);
    } else if (entries.length > 0) {
      entries[entries.length - 1] = `${entries[entries.length - 1]} ${token}`;
    } else {
      return undefined;
    }
  }
  return entries.join('\0');
}

export function darwinProcessView(runCommand: CommandRunner = execCommand): ProcessView {
  return {
    holdsPeerSocket: async (pid, peer) => {
      const peerEnd = endpoint(peer.address, peer.port);
      const localEnd = endpoint(peer.localAddress, peer.localPort);
      if (peerEnd === undefined || localEnd === undefined || !isLoopback(peerEnd.address)) return false;
      return await darwinProcessHoldsConnection(pid, peerEnd, localEnd, runCommand);
    },
    environ: async (pid) => {
      if (!isValidPid(pid)) throw new Error('Invalid pid');
      const [cmd, cmdWithEnv] = await Promise.all([
        runCommand('/bin/ps', ['ww', '-o', 'command=', '-p', String(pid)]),
        runCommand('/bin/ps', ['eww', '-o', 'command=', '-p', String(pid)]),
      ]);
      if (cmd.code !== 0 || cmdWithEnv.code !== 0) throw new Error('Could not read process environment');
      const parsed = parsePsEnviron(cmd.stdout, cmdWithEnv.stdout);
      if (parsed === undefined) throw new Error('Could not read process environment');
      return parsed;
    },
    parent: async (pid) => {
      if (!isValidPid(pid)) throw new Error('Invalid pid');
      const result = await runCommand('/bin/ps', ['-o', 'ppid=', '-p', String(pid)]);
      if (result.code !== 0) throw new Error('Could not read parent pid');
      const ppid = parsePsPpid(result.stdout);
      if (ppid === undefined) throw new Error('Could not parse parent pid');
      return ppid;
    },
    startMs: async (pid) => await darwinProcessStartMs(pid, runCommand),
  };
}

/** Parses PowerShell `Win32_Process` `ParentProcessId` output into a non-negative integer pid. */
export function parseWindowsParentPid(output: string): number | undefined {
  const trimmed = output.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const pid = Number(trimmed);
  return Number.isSafeInteger(pid) ? pid : undefined;
}

/**
 * Windows process view. Socket ownership, parent pid and start time use `netstat.exe` and PowerShell.
 *
 * Windows does not expose another process's environment block without native memory reading (`ReadProcessMemory` on
 * the target's PEB), so `environ` fails closed: no session is proven to run for a T3 thread. Instead, when a session
 * presents a panel-started thread's claim code, the extension asks the owner in the side panel, once, whether that
 * session is the thread; only a session the owner confirms gets the tabs with their origins approved and the thread's
 * Full access.
 */
export function win32ProcessView(runCommand: CommandRunner = execCommand): ProcessView {
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return {
    holdsPeerSocket: async (pid, peer) => {
      if (!isValidPid(pid)) return false;
      const peerEnd = endpoint(peer.address, peer.port);
      const localEnd = endpoint(peer.localAddress, peer.localPort);
      if (peerEnd === undefined || localEnd === undefined || !isLoopback(peerEnd.address)) return false;
      const ownerPid = await win32ConnectionOwnerPid(peerEnd, localEnd, runCommand);
      return ownerPid === pid;
    },
    environ: async () => {
      throw new Error('Reading another process environment is not supported on Windows');
    },
    parent: async (pid) => {
      if (!isValidPid(pid)) throw new Error('Invalid pid');
      const result = await runCommand(powershell, [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction Stop).ParentProcessId`,
      ]);
      if (result.code !== 0) throw new Error('Could not read parent pid');
      const ppid = parseWindowsParentPid(result.stdout);
      if (ppid === undefined) throw new Error('Could not parse parent pid');
      return ppid;
    },
    startMs: async (pid) => await win32ProcessStartMs(pid, runCommand),
  };
}

export function platformProcessView(platform: NodeJS.Platform = process.platform): ProcessView | undefined {
  if (platform === 'linux') return procView;
  if (platform === 'darwin') return darwinProcessView();
  if (platform === 'win32') return win32ProcessView();
  return undefined;
}

const threadIdsIn = (environ: string): string[] =>
  environ
    .split('\0')
    .filter((entry) => entry.startsWith(THREAD_VARIABLE))
    .map((entry) => entry.slice(THREAD_VARIABLE.length));

/**
 * The T3 thread a control connection's process runs for, or undefined when that cannot be shown.
 *
 * The process must hold the connection's socket and carry one valid `T3CODE_THREAD_ID`. Walking up its parents must
 * reach the T3 server T3 recorded, which must not have started after its record, without passing through this daemon
 * (a direct run from the panel inherits whatever the daemon was started with), and no process on the way may name
 * another thread. So a command an agent starts with another thread's id is refused: its own shell still names the
 * real one. Codex's shared app-server carries no id, which is why a process with none does not break the chain.
 */
export async function provenT3Thread(
  input: { pid: number; peer: ControlPeer; daemonPid: number; t3: T3Process },
  view: ProcessView = procView,
): Promise<string | undefined> {
  const { pid, peer, daemonPid, t3 } = input;
  if (pid <= 1 || pid === daemonPid || pid === t3.pid) return undefined;
  try {
    const own = threadIdsIn(await view.environ(pid));
    const thread = own[0];
    if (own.length !== 1 || thread === undefined || !THREAD_ID.test(thread)) return undefined;
    // Read after the environment, so a pid reused in between cannot lend its socket to another process's variables.
    if (!(await view.holdsPeerSocket(pid, peer))) return undefined;
    let current = await view.parent(pid);
    for (let depth = 0; depth < MAX_ANCESTORS; depth += 1) {
      if (!Number.isInteger(current) || current <= 1 || current === daemonPid) return undefined;
      if (current === t3.pid) return (await view.startMs(current)) <= t3.startedAt ? thread : undefined;
      if (threadIdsIn(await view.environ(current)).some((id) => id !== thread)) return undefined;
      current = await view.parent(current);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * The check against the T3 server this daemon's T3 home records. Works on Linux (`/proc`) and macOS (`lsof` + `ps`);
 * fails closed (returns `undefined`) on Windows (no safe cross-process environment read) and unsupported platforms.
 */
export async function t3ThreadOfPeer(pid: number, peer: ControlPeer, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const view = platformProcessView();
  if (view === undefined) return undefined;
  const t3 = await recordedT3Process(env);
  return t3 === undefined ? undefined : await provenT3Thread({ pid, peer, daemonPid: process.pid, t3 }, view);
}
