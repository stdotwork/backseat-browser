import { constants as fsConstants } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { homeDirectoryOf } from '../helper-layout.js';

const DEFAULT_WINDOWS_PATHEXT = ['.exe', '.cmd', '.bat', '.com'];

/**
 * Finds the agent CLIs the side panel and installer can run. The daemon is often started by the browser's native host,
 * whose PATH is the desktop session's and may lack the folders a terminal adds, so a few usual install folders are
 * searched after PATH.
 */
export async function findExecutable(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  const candidates = candidateNames(name, env, platform);
  const p = platform === 'win32' ? path.win32 : path.posix;
  for (const directory of [...pathDirectories(env, platform), ...usualDirectories(env, platform)]) {
    for (const candidateName of candidates) {
      const candidate = p.join(directory, candidateName);
      if (await isExecutable(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/** Looks up an environment variable case-insensitively on Windows (e.g. `Path` vs `PATH`). */
export function envVar(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  if (platform !== 'win32') return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

/** Candidate filenames to probe in a directory: bare name on POSIX; PATHEXT suffixes on Windows. */
export function candidateNames(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32') return [name];
  const raw = envVar(env, 'PATHEXT', platform) ?? '';
  const fromEnv = raw
    .split(';')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.startsWith('.'));
  const extensions = fromEnv.length > 0 ? fromEnv : DEFAULT_WINDOWS_PATHEXT;
  const lower = name.toLowerCase();
  if (extensions.some((ext) => lower.endsWith(ext))) return [name];
  const ordered = [
    ...extensions.filter((ext) => ext === '.exe' || ext === '.cmd' || ext === '.bat' || ext === '.com'),
    ...extensions.filter((ext) => ext !== '.exe' && ext !== '.cmd' && ext !== '.bat' && ext !== '.com'),
  ];
  return [...ordered.map((ext) => `${name}${ext}`), name];
}

/**
 * Finds the `t3` command. In order: `BACKSEAT_BROWSER_T3` when set, `t3` on PATH or in the usual folders, the launchers T3
 * records in `<T3 home>/runtime/launchers`, `<T3 home>/runtime/bin/t3`, the desktop app's `<T3 home>/bin/t3`, and
 * the newest fully installed `<T3 home>/runtime/versions/<v>/t3`.
 * The T3 home is `T3CODE_HOME`, or `~/.t3`. Only these paths are read, never T3's data or settings.
 */
export async function findT3(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const override = env.BACKSEAT_BROWSER_T3?.trim();
  if (override !== undefined && override !== '') return (await isExecutable(override, platform)) ? override : undefined;
  const onPath = await findExecutable('t3', env, platform);
  if (onPath !== undefined) return onPath;
  const home = t3Home(env, platform);
  const runtime = p.join(home, 'runtime');
  const launchers = await readFile(p.join(runtime, 'launchers'), 'utf8').catch(() => '');
  for (const launcher of launchers.split(/\r?\n/)) {
    const trimmed = launcher.trim();
    if (trimmed !== '' && p.isAbsolute(trimmed) && (await isExecutable(trimmed, platform))) return trimmed;
  }
  const bin = await findInDirectory(p.join(runtime, 'bin'), 't3', env, platform);
  if (bin !== undefined) return bin;
  // T3 Code's desktop app writes its CLI launcher here (e.g. `~/.t3/bin/t3` or `t3.cmd` on Windows).
  const desktop = await findInDirectory(p.join(home, 'bin'), 't3', env, platform);
  if (desktop !== undefined) return desktop;
  return await newestVersion(p.join(runtime, 'versions'), env, platform);
}

/** T3 Code's home folder: `T3CODE_HOME`, or `~/.t3`. */
export function t3Home(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return env.T3CODE_HOME?.trim() || p.join(homeDirectoryOf(env, platform), '.t3');
}

async function findInDirectory(
  directory: string,
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  for (const candidateName of candidateNames(name, env, platform)) {
    const candidate = p.join(directory, candidateName);
    if (await isExecutable(candidate, platform)) return candidate;
  }
  return undefined;
}

async function newestVersion(versionsDir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<string | undefined> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const names = await readdir(versionsDir).catch(() => [] as string[]);
  const installed: Array<{ path: string; mtime: number; name: string }> = [];
  for (const name of names) {
    const binary = await findInDirectory(p.join(versionsDir, name), 't3', env, platform);
    if (binary === undefined) continue;
    // A version still downloading has no marker yet.
    const marker = await stat(p.join(versionsDir, name, '.install-complete')).catch(() => undefined);
    if (marker !== undefined) installed.push({ path: binary, mtime: marker.mtimeMs, name });
  }
  installed.sort((left, right) => compareVersions(right.name, left.name) || right.mtime - left.mtime);
  return installed[0]?.path;
}

/** Compares dotted versions such as `0.1.11` vs `0.1.11-nightly.20261119.4928` (stable > prerelease, numbers as numbers). */
export function compareVersions(left: string, right: string): number {
  const [leftCore = '', leftPre = ''] = splitPrerelease(left);
  const [rightCore = '', rightPre = ''] = splitPrerelease(right);
  const core = compareIdentifiers(leftCore.split('.'), rightCore.split('.'));
  if (core !== 0) return core;
  if (leftPre === '' && rightPre === '') return 0;
  if (leftPre === '') return 1;
  if (rightPre === '') return -1;
  return compareIdentifiers(leftPre.split(/[.-]/), rightPre.split(/[.-]/));
}

function splitPrerelease(version: string): [string, string] {
  const dash = version.indexOf('-');
  return dash < 0 ? [version, ''] : [version.slice(0, dash), version.slice(dash + 1)];
}

function compareIdentifiers(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? '';
    const y = b[index] ?? '';
    if (x === y) continue;
    const nx = /^\d+$/.test(x) ? Number(x) : undefined;
    const ny = /^\d+$/.test(y) ? Number(y) : undefined;
    if (nx !== undefined && ny !== undefined) return nx - ny;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function pathDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const sep = platform === 'win32' ? ';' : ':';
  return (envVar(env, 'PATH', platform) ?? '')
    .split(sep)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((directory) => directory !== '' && p.isAbsolute(directory));
}

function usualDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeDirectoryOf(env, platform);
  if (platform === 'win32') {
    const appData = envVar(env, 'APPDATA', platform)?.trim() || p.join(home, 'AppData', 'Roaming');
    const localAppData = envVar(env, 'LOCALAPPDATA', platform)?.trim() || p.join(home, 'AppData', 'Local');
    return [
      p.join(appData, 'npm'),
      p.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      p.join(localAppData, 'pnpm'),
      p.join(home, '.local', 'bin'),
      p.join(home, '.claude', 'local'),
      p.join(home, '.volta', 'bin'),
      p.join(home, '.bun', 'bin'),
      p.join(home, '.cargo', 'bin'),
      p.join(home, 'scoop', 'shims'),
    ];
  }
  return [
    p.join(home, '.local', 'bin'),
    p.join(home, '.claude', 'local'),
    p.join(home, '.npm-global', 'bin'),
    p.join(home, '.local', 'share', 'mise', 'shims'),
    p.join(home, '.volta', 'bin'),
    p.join(home, '.bun', 'bin'),
    p.join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
  ];
}

async function isExecutable(candidate: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    await access(candidate, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return (await stat(candidate)).isFile();
  } catch {
    return false;
  }
}
