import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';

import type { ClaimFileProblem } from '@backseat-browser/protocol';

import { stateDirectory } from '../state.js';
import { windowsSystemExecutable } from './process.js';

export const CLAIM_CODE = /^[A-Za-z0-9_-]{16,64}$/;

export interface ClaimFile {
  path: string;
  remove(): Promise<void>;
}

/** The folder whose `run-` folders hold the claim files, under Backseat Browser's state folder. */
export function claimsFolder(stateDir: string): string {
  return join(stateDir, 'claims');
}

const execFileAsync = promisify(execFile);

/** Runs a Windows command (`whoami`, `icacls`); tests pass their own. */
export type WindowsCommand = (command: string, args: string[]) => Promise<string>;

const runWindowsCommand: WindowsCommand = async (command, args) => {
  const exe = command === 'whoami' || command === 'icacls' ? windowsSystemExecutable(`${command}.exe`) : command;
  return (await execFileAsync(exe, args, { windowsHide: true })).stdout;
};

let ownSid: Promise<string> | undefined;

/** The security identifier of the user this process runs as, from `whoami /user`, asked once. */
async function currentUserSid(run: WindowsCommand): Promise<string> {
  const ask = async (): Promise<string> => {
    const sid = /S-1-[0-9-]+/.exec(await run('whoami', ['/user', '/fo', 'csv', '/nh']))?.[0];
    if (sid === undefined) throw new Error('whoami named no security identifier for this user');
    return sid;
  };
  if (run !== runWindowsCommand) return await ask();
  ownSid ??= ask();
  return await ownSid.catch((error: unknown) => {
    ownSid = undefined;
    throw error;
  });
}

/**
 * On Windows file modes mean nothing, and a new folder may carry entries of its own besides what it inherits, so
 * `icacls /inheritance:r` is not enough. The run folder gets an exact access list instead, applied with
 * `icacls /restore` from a file in `icacls /save`'s format (UTF-16LE: the folder's name, then its security descriptor):
 * protected from inheritance, with one entry, full control for this user, for itself and what is made inside it.
 */
async function restrictToCurrentUser(folder: string, run: WindowsCommand): Promise<void> {
  const sid = await currentUserSid(run);
  const aclFile = `${folder}.acl`;
  await writeFile(aclFile, Buffer.from(`${basename(folder)}\r\nD:P(A;OICI;FA;;;${sid})\r\n`, 'utf16le'), { flag: 'wx' });
  try {
    await run('icacls', [dirname(folder), '/restore', aclFile]);
  } finally {
    await rm(aclFile, { force: true });
  }
}

/**
 * Writes a direct turn's claim code where only the owner can read it. The MCP server gets the path, which is
 * harmless on a command line, and deletes the file as it reads it.
 */
export async function writeClaimFile(
  stateDir: string,
  code: string,
  options: { platform?: NodeJS.Platform; run?: WindowsCommand } = {},
): Promise<ClaimFile> {
  const parent = claimsFolder(stateDir);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const folder = await mkdtemp(join(parent, 'run-'));
  const remove = async (): Promise<void> => await rm(folder, { recursive: true, force: true });
  if ((options.platform ?? process.platform) === 'win32') {
    try {
      await restrictToCurrentUser(folder, options.run ?? runWindowsCommand);
    } catch (error) {
      await remove();
      throw new Error(`Backseat Browser could not make the folder for this turn's tabs private: ${(error as Error).message}`);
    }
  }
  const path = join(folder, 'claim');
  await writeFile(path, code, { mode: 0o600, flag: 'wx' });
  return { path, remove };
}

const PROBLEM_TEXT: Record<ClaimFileProblem, string> = {
  missing: 'it was missing',
  'not-private': 'other users could read it',
  'wrong-owner': 'it belongs to another user',
  'not-a-file': 'it is not a regular file',
  invalid: 'it held no valid code',
  unreadable: 'it could not be opened',
};

export const CLAIM_FILE_PROBLEMS: ReadonlySet<string> = new Set(Object.keys(PROBLEM_TEXT));

/** The warning in the conversation whose turn could not use its claim file. */
export function claimFileWarning(problem: ClaimFileProblem): string {
  return `Backseat Browser could not use the private file for this turn's tabs: ${PROBLEM_TEXT[problem]}. The agent has no tabs from you this turn. Share a tab from Threads in the side panel if it needs one.`;
}

/** The line the agent's first browser tool reply starts with when its claim file could not be used. */
export function claimFileNotice(problem: ClaimFileProblem): string {
  return `Backseat Browser: the tabs the owner shared for this turn are not available (their private file: ${PROBLEM_TEXT[problem]}). You have no shared tabs. Ask the owner to share one from the Backseat Browser side panel.`;
}

export type ClaimFileResult = { code: string } | { problem: ClaimFileProblem };

/** Whether a claim file's real path is `claim` in a `run-` folder of the claims folder, with every link along it followed. */
async function inClaimsFolder(path: string, folder: string): Promise<boolean> {
  try {
    const where = relative(await realpath(folder), await realpath(path));
    if (where === '' || isAbsolute(where)) return false;
    const parts = where.split(sep);
    return parts.length === 2 && parts[0]?.startsWith('run-') === true && parts[1] === 'claim';
  } catch {
    return false;
  }
}

/**
 * Reads a claim file once and deletes it. Anything but a private regular file holding a code gives no code and
 * says why, so a turn that was meant to have tabs can tell the owner it has none. A pipe in its place must not
 * block the MCP server's start, so it is opened without waiting for a writer.
 *
 * Windows has no file modes (Node reports every file as readable by all) and no `O_NOFOLLOW`. There the file must
 * not be a link (`lstat`), its real path must be a run folder's `claim` in Backseat Browser's claims folder, whose run folders
 * the daemon makes private to the owner (`writeClaimFile`), and the file opened must be the one `lstat` saw.
 */
export async function takeClaimFile(
  path: string,
  options: { claimsFolder?: string; platform?: NodeJS.Platform } = {},
): Promise<ClaimFileResult> {
  const windows = (options.platform ?? process.platform) === 'win32';
  let seen;
  if (windows) {
    try {
      seen = await lstat(path, { bigint: true });
    } catch (error) {
      return { problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    if (!seen.isFile()) return { problem: 'not-a-file' };
    if (!(await inClaimsFolder(path, options.claimsFolder ?? claimsFolder(stateDirectory())))) return { problem: 'not-private' };
  }
  let file;
  try {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    file = await open(path, flags);
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code;
    return { problem: reason === 'ENOENT' ? 'missing' : reason === 'ELOOP' || reason === 'EMLINK' ? 'not-a-file' : 'unreadable' };
  }
  let result: ClaimFileResult;
  let shouldUnlink = false;
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) return { problem: 'not-a-file' };
    if (seen !== undefined && (info.dev !== seen.dev || info.ino !== seen.ino)) return { problem: 'not-a-file' };
    if (process.getuid !== undefined && info.uid !== BigInt(process.getuid())) return { problem: 'wrong-owner' };
    if (!windows && (info.mode & 0o077n) !== 0n) return { problem: 'not-private' };
    const code = (await file.readFile('utf8')).trim();
    shouldUnlink = true;
    result = CLAIM_CODE.test(code) ? { code } : { problem: 'invalid' };
  } catch {
    return { problem: 'unreadable' };
  } finally {
    await file.close();
  }
  // Unlink after closing the handle so Windows does not reject removal with EBUSY/EPERM.
  if (shouldUnlink) await unlink(path).catch(() => undefined);
  return result;
}
