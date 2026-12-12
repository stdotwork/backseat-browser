import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, open, readFile, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { EXTENSION_IDS, NATIVE_HOST_NAME } from '@backseat-browser/protocol';

import { envVar } from './agents/locate.js';
import { windowsSystemExecutable } from './agents/process.js';
import { helperLayout, launcherScript, pathsOf, type Host } from './helper-layout.js';
import { isRecord } from './install-config.js';

export type SupportedBrowser = 'chromium' | 'chrome' | 'brave' | 'edge' | 'vivaldi' | 'arc' | 'opera';

export const BROWSERS: readonly SupportedBrowser[] = ['chromium', 'chrome', 'brave', 'edge', 'vivaldi', 'arc', 'opera'];

export function isSupportedBrowser(value: string | undefined): value is SupportedBrowser {
  return BROWSERS.includes(value as SupportedBrowser);
}

/** Where a browser keeps its profile on Linux (under the config folder) and macOS (under Application Support). */
const PROFILE_FOLDERS: Record<'linux' | 'darwin', Record<SupportedBrowser, string>> = {
  linux: {
    chromium: 'chromium',
    chrome: 'google-chrome',
    brave: 'BraveSoftware/Brave-Browser',
    edge: 'microsoft-edge',
    vivaldi: 'vivaldi',
    arc: 'arc',
    opera: 'opera',
  },
  darwin: {
    chromium: 'Chromium',
    chrome: 'Google/Chrome',
    brave: 'BraveSoftware/Brave-Browser',
    edge: 'Microsoft Edge',
    vivaldi: 'Vivaldi',
    arc: 'Arc/User Data',
    opera: 'com.operasoftware.Opera',
  },
};
/**
 * Windows: the vendor folder under %LOCALAPPDATA% (profile), %APPDATA% (Opera), executable subpaths, and the HKCU key
 * (native hosts). Chromium's `launch_context_win.cc` reads `Software\Google\Chrome\NativeMessagingHosts` (plus
 * `Software\Chromium` for Chromium-branded builds); Brave, Vivaldi, Arc, and Opera read Chrome's key on Windows.
 */
const WINDOWS: Record<SupportedBrowser, { profile: string; roamingProfile?: string; registry: string; binaries: readonly string[] }> = {
  chromium: {
    profile: 'Chromium\\User Data',
    registry: 'Software\\Chromium',
    binaries: ['Chromium\\Application\\chrome.exe'],
  },
  chrome: {
    profile: 'Google\\Chrome\\User Data',
    registry: 'Software\\Google\\Chrome',
    binaries: ['Google\\Chrome\\Application\\chrome.exe'],
  },
  brave: {
    profile: 'BraveSoftware\\Brave-Browser\\User Data',
    registry: 'Software\\Google\\Chrome',
    binaries: ['BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
  },
  edge: {
    profile: 'Microsoft\\Edge\\User Data',
    registry: 'Software\\Microsoft\\Edge',
    binaries: ['Microsoft\\Edge\\Application\\msedge.exe'],
  },
  vivaldi: {
    profile: 'Vivaldi\\User Data',
    registry: 'Software\\Google\\Chrome',
    binaries: ['Vivaldi\\Application\\vivaldi.exe'],
  },
  arc: {
    profile: 'Packages\\TheBrowserCompany.Arc_ttt1ap7aakyb4\\LocalCache\\Local\\Arc\\User Data',
    registry: 'Software\\Google\\Chrome',
    binaries: [],
  },
  opera: {
    profile: 'Programs\\Opera',
    roamingProfile: 'Opera Software\\Opera Stable',
    registry: 'Software\\Google\\Chrome',
    binaries: ['Programs\\Opera\\opera.exe', 'Opera\\opera.exe'],
  },
};
const LINUX_EXECUTABLES: Record<SupportedBrowser, readonly string[]> = {
  chromium: ['chromium', 'chromium-browser'],
  chrome: ['google-chrome', 'google-chrome-stable'],
  brave: ['brave', 'brave-browser', 'brave-browser-stable'],
  edge: ['microsoft-edge', 'microsoft-edge-stable'],
  vivaldi: ['vivaldi', 'vivaldi-stable'],
  arc: [],
  opera: ['opera', 'opera-stable'],
};
/** Linux Snap & Flatpak profile directories where sandboxed browsers read `NativeMessagingHosts`. */
const LINUX_SANDBOX_PROFILES: Record<SupportedBrowser, readonly string[]> = {
  chromium: ['snap/chromium/common/chromium', '.var/app/org.chromium.Chromium/config/chromium'],
  chrome: ['.var/app/com.google.Chrome/config/google-chrome'],
  brave: ['snap/brave/current/.config/BraveSoftware/Brave-Browser', '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser'],
  edge: ['.var/app/com.microsoft.Edge/config/microsoft-edge'],
  vivaldi: ['.var/app/com.vivaldi.Vivaldi/config/vivaldi'],
  arc: [],
  opera: ['snap/opera/current/.config/opera'],
};
const MAC_APPS: Record<SupportedBrowser, string> = {
  chromium: 'Chromium.app',
  chrome: 'Google Chrome.app',
  brave: 'Brave Browser.app',
  edge: 'Microsoft Edge.app',
  vivaldi: 'Vivaldi.app',
  arc: 'Arc.app',
  opera: 'Opera.app',
};

/** The browser's own profile folder (its "user data dir"). A browser reads native host manifests from `NativeMessagingHosts` in it. */
export function userDataDirectory(browser: SupportedBrowser, host: Host): string {
  const p = pathsOf(host);
  if (host.platform === 'win32') {
    const local = host.env.LOCALAPPDATA?.trim();
    return p.join(local === undefined || local === '' ? p.join(host.home, 'AppData', 'Local') : local, WINDOWS[browser].profile);
  }
  if (host.platform === 'darwin') return p.join(host.home, 'Library', 'Application Support', PROFILE_FOLDERS.darwin[browser]);
  // Chromium reads XDG_CONFIG_HOME, not HOME, for its profile folder.
  const config = host.env.XDG_CONFIG_HOME?.trim();
  return p.join(config === undefined || config === '' ? p.join(host.home, '.config') : config, PROFILE_FOLDERS.linux[browser]);
}

/** One place the helper is registered so a browser can start it. */
export type HostRegistration =
  | { kind: 'file'; browser: SupportedBrowser | undefined; manifestPath: string }
  | { kind: 'registry'; browser: SupportedBrowser; key: string; manifestPath: string };

/**
 * Where to register for these browsers. Linux and macOS: a manifest in the browser's profile folder, plus one in the
 * profile folder of every browser process running with its own `--user-data-dir` (`extraProfiles`), which a browser reads
 * instead of its usual one. Windows: an HKCU registry key per browser that points at one manifest file.
 */
export function planRegistrations(browsers: readonly SupportedBrowser[], host: Host, extraProfiles: readonly string[] = []): HostRegistration[] {
  const p = pathsOf(host);
  if (host.platform === 'win32') {
    const manifestPath = helperLayout(host).windowsManifest;
    const plan: HostRegistration[] = [];
    const seen = new Set<string>();
    for (const browser of browsers) {
      const key = `HKCU\\${WINDOWS[browser].registry}\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;
      if (seen.has(key)) continue;
      seen.add(key);
      plan.push({ kind: 'registry', browser, key, manifestPath });
    }
    return plan;
  }
  const plan: HostRegistration[] = browsers.map((browser) => ({ kind: 'file', browser, manifestPath: manifestIn(userDataDirectory(browser, host), p.join) }));
  for (const profile of extraProfiles) {
    const manifestPath = manifestIn(profile, p.join);
    if (!plan.some((entry) => entry.manifestPath === manifestPath)) plan.push({ kind: 'file', browser: undefined, manifestPath });
  }
  return plan;
}

function manifestIn(profile: string, join: (...parts: string[]) => string): string {
  return join(profile, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`);
}

export function hostManifest(launcherPath: string): Record<string, unknown> {
  return {
    name: NATIVE_HOST_NAME,
    description: 'Backseat Browser browser link',
    path: launcherPath,
    type: 'stdio',
    allowed_origins: EXTENSION_IDS.map((id) => `chrome-extension://${id}/`),
  };
}

const execFileAsync = promisify(execFile);
/** Runs `reg.exe` (Windows only); tests pass their own. */
export type RegistryRunner = (args: string[]) => Promise<void>;
const runReg: RegistryRunner = async (args) => {
  await execFileAsync(windowsSystemExecutable('reg.exe'), args, { windowsHide: true });
};

export interface ApplyOptions {
  /** The user id that must own each manifest folder (POSIX). Defaults to this process's; tests pass another. */
  uid?: number | undefined;
  /** Called for each registration left out, with the reason; `setup` prints it on one line. */
  skipped?(entry: HostRegistration, reason: string): void;
}

/** A manifest folder or file that must not be written: the reason is what `setup` prints. */
class RefusedWrite extends Error {}

/**
 * Writes the manifest without following a link an attacker could have planted: the folder must be a real folder owned
 * by the user (POSIX), the file is opened with `O_NOFOLLOW`, and its mode is set on the open handle, not by path.
 */
async function writeManifest(manifestPath: string, manifest: string, uid: number | undefined): Promise<void> {
  const folder = directoryOf(manifestPath);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    const info = await lstat(folder);
    if (info.isSymbolicLink()) throw new RefusedWrite(`${path.basename(folder)} is a symbolic link`);
    if (uid !== undefined && info.uid !== uid) throw new RefusedWrite(`${path.basename(folder)} belongs to another user`);
  }
  let handle;
  try {
    handle = await open(manifestPath, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o644);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // `O_NOFOLLOW` on a link fails with ELOOP (EMLINK on FreeBSD).
    if (code === 'ELOOP' || code === 'EMLINK') throw new RefusedWrite('the manifest file is a symbolic link');
    throw error;
  }
  try {
    await handle.writeFile(manifest);
    await handle.chmod(0o644).catch(() => undefined);
  } finally {
    await handle.close();
  }
}

/**
 * Writes the manifests (and registry keys) in `plan`, pointing at `launcherPath`. Returns what it wrote. A profile that
 * cannot be written (a link where a folder or file should be, a folder of another user, no permission) is reported
 * through `options.skipped` and left out; the others are still written.
 */
export async function applyRegistrations(
  plan: readonly HostRegistration[],
  launcherPath: string,
  run: RegistryRunner = runReg,
  options: ApplyOptions = {},
): Promise<HostRegistration[]> {
  const { uid = process.getuid?.(), skipped } = options;
  const manifest = `${JSON.stringify(hostManifest(launcherPath), null, 2)}\n`;
  const written: HostRegistration[] = [];
  const outcomes = new Map<string, string | undefined>();
  for (const entry of plan) {
    if (!outcomes.has(entry.manifestPath)) {
      try {
        await writeManifest(entry.manifestPath, manifest, uid);
        outcomes.set(entry.manifestPath, undefined);
      } catch (error) {
        const reason = error instanceof RefusedWrite ? error.message : `could not write it (${error instanceof Error ? error.message : String(error)})`;
        outcomes.set(entry.manifestPath, reason);
        skipped?.(entry, reason);
        continue;
      }
    }
    if (outcomes.get(entry.manifestPath) !== undefined) continue;
    if (entry.kind === 'registry') await run(['add', entry.key, '/ve', '/t', 'REG_SZ', '/d', entry.manifestPath, '/f']);
    written.push(entry);
  }
  return written;
}

/** Removes what `applyRegistrations` wrote. A manifest that is not Backseat Browser's is left alone. */
export async function removeRegistrations(entries: readonly HostRegistration[], run: RegistryRunner = runReg): Promise<HostRegistration[]> {
  const removed: HostRegistration[] = [];
  const manifestsToRemove = new Set<string>();
  const removedManifests = new Set<string>();
  for (const entry of entries) {
    let gone = false;
    if (entry.kind === 'registry') {
      await run(['delete', entry.key, '/f']).then(() => (gone = true), () => undefined);
    }
    manifestsToRemove.add(entry.manifestPath);
    if (entry.kind === 'file' && (await isOurManifest(entry.manifestPath))) {
      await unlink(entry.manifestPath).then(() => (gone = true), () => undefined);
      await rmdir(directoryOf(entry.manifestPath)).catch(() => undefined);
      removedManifests.add(entry.manifestPath);
    }
    if (gone) removed.push(entry);
  }
  for (const manifestPath of manifestsToRemove) {
    if (removedManifests.has(manifestPath)) continue;
    if (await isOurManifest(manifestPath)) {
      await unlink(manifestPath).catch(() => undefined);
      await rmdir(directoryOf(manifestPath)).catch(() => undefined);
    }
  }
  return removed;
}

async function isOurManifest(manifestPath: string): Promise<boolean> {
  try {
    const value: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    return isRecord(value) && value.name === NATIVE_HOST_NAME && value.type === 'stdio';
  } catch {
    return false;
  }
}

function directoryOf(file: string): string {
  const cut = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  if (cut < 0) return '.';
  if (cut === 0) return file.slice(0, 1);
  return file.slice(0, cut);
}

export interface FindBrowsersDeps {
  /** True when the path exists. */
  exists(path: string): Promise<boolean>;
  /** The first folder on PATH that holds one of these programs, or undefined. */
  onPath(names: readonly string[]): Promise<boolean>;
}

export function realFindDeps(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): FindBrowsersDeps {
  const exists = async (target: string): Promise<boolean> => access(target).then(() => true, () => false);
  const sep = platform === 'win32' ? ';' : ':';
  return {
    exists,
    onPath: async (names) => {
      if (names.length === 0) return false;
      for (const directory of (envVar(env, 'PATH', platform) ?? '').split(sep).filter(Boolean)) {
        for (const name of names) if (await exists(`${directory}/${name}`)) return true;
      }
      return false;
    },
  };
}

/** Existing Linux Snap or Flatpak profile folders that need their own NativeMessagingHosts manifest. */
export async function sandboxBrowserProfiles(
  browsers: readonly SupportedBrowser[],
  host: Host,
  deps: FindBrowsersDeps = realFindDeps(host.env, host.platform),
): Promise<string[]> {
  if (host.platform !== 'linux') return [];
  const p = pathsOf(host);
  const found: string[] = [];
  for (const browser of browsers) {
    for (const rel of LINUX_SANDBOX_PROFILES[browser]) {
      const folder = p.join(host.home, rel);
      if (await deps.exists(folder)) found.push(folder);
    }
  }
  return found;
}

/** Every browser whose program or profile folder is on this machine. */
export async function findBrowsers(host: Host, deps: FindBrowsersDeps = realFindDeps(host.env, host.platform)): Promise<SupportedBrowser[]> {
  const found: SupportedBrowser[] = [];
  const p = pathsOf(host);
  for (const browser of BROWSERS) {
    let present = await deps.exists(userDataDirectory(browser, host));
    if (!present && host.platform === 'linux') {
      present = await deps.onPath(LINUX_EXECUTABLES[browser]);
      if (!present) {
        for (const rel of LINUX_SANDBOX_PROFILES[browser]) {
          if (await deps.exists(p.join(host.home, rel))) {
            present = true;
            break;
          }
        }
      }
    }
    if (!present && host.platform === 'darwin') {
      present = (await deps.exists(p.join('/Applications', MAC_APPS[browser]))) || (await deps.exists(p.join(host.home, 'Applications', MAC_APPS[browser])));
    }
    if (!present && host.platform === 'win32') {
      const win = WINDOWS[browser];
      if (win.roamingProfile !== undefined) {
        const appData = envVar(host.env, 'APPDATA', 'win32')?.trim() || p.join(host.home, 'AppData', 'Roaming');
        present = await deps.exists(p.join(appData, win.roamingProfile));
      }
      if (!present && win.binaries.length > 0) {
        const roots = [
          envVar(host.env, 'ProgramFiles', 'win32')?.trim(),
          envVar(host.env, 'ProgramFiles(x86)', 'win32')?.trim(),
          envVar(host.env, 'LOCALAPPDATA', 'win32')?.trim(),
        ].filter((entry): entry is string => entry !== undefined && entry !== '');
        outer: for (const root of roots) {
          for (const rel of win.binaries) {
            if (await deps.exists(p.join(root, rel))) {
              present = true;
              break outer;
            }
          }
        }
      }
    }
    if (present) found.push(browser);
  }
  return found;
}

const BROWSER_PROGRAM = /(chrom|brave|vivaldi|msedge|microsoft[- ]edge|\barc\b|opera)/i;

/**
 * The `--user-data-dir` of a browser's main process, from its command line; undefined for helpers, other programs and
 * browsers running headless (`--headless`, `--headless=new`, `--headless=old`), which are test browsers, not the user's.
 */
export function userDataDirFromArguments(argv: readonly string[]): string | undefined {
  const [program, ...rest] = argv;
  if (program === undefined || !BROWSER_PROGRAM.test(program.slice(program.lastIndexOf('/') + 1))) return undefined;
  if (rest.some((argument) => argument.startsWith('--type=') || argument === '--headless' || argument.startsWith('--headless='))) return undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index] ?? '';
    if (argument.startsWith('--user-data-dir=')) return argument.slice('--user-data-dir='.length) || undefined;
    if (argument === '--user-data-dir') return rest[index + 1] || undefined;
  }
  return undefined;
}

/** A process as the process list shows it: who owns it and its command line. */
export interface RunningProcess {
  uid: number;
  argv: string[];
}

export interface ProcessDeps {
  /** The user id this program runs as; undefined where there is none, which trusts no process. */
  uid: number | undefined;
  /** Linux: every process in /proc with its owner. */
  readCommandLines(): Promise<RunningProcess[]>;
  /** macOS: the output of `ps -axo uid=,args=`, one process per line with its owner first. */
  psOutput(): Promise<string>;
}

export function realProcessDeps(): ProcessDeps {
  return {
    uid: process.getuid?.(),
    readCommandLines: async () => {
      const lines: RunningProcess[] = [];
      for (const entry of await readdir('/proc').catch(() => [] as string[])) {
        if (!/^\d+$/.test(entry)) continue;
        // The owner of /proc/<pid> is the process's user. It is read before and after the command line, so a process
        // number reused in between does not lend its command line to another owner.
        const before = await stat(`/proc/${entry}`).then((info) => info.uid, () => undefined);
        if (before === undefined) continue;
        const raw = await readFile(`/proc/${entry}/cmdline`, 'utf8').catch(() => '');
        const after = await stat(`/proc/${entry}`).then((info) => info.uid, () => undefined);
        if (raw !== '' && after === before) lines.push({ uid: before, argv: raw.split('\0').filter((part, index, all) => part !== '' || index < all.length - 1) });
      }
      return lines;
    },
    psOutput: async () => (await execFileAsync('ps', ['-axo', 'uid=,args='], { maxBuffer: 16 * 1024 * 1024 })).stdout,
  };
}

/** The folders temporary files live in. A profile under one of them belongs to a test or a throwaway browser. */
function temporaryFolders(host: Host): string[] {
  const folders = [tmpdir(), host.env.TMPDIR?.trim() ?? '', '/tmp', '/var/tmp', '/dev/shm'];
  if (host.platform === 'darwin') folders.push('/private/tmp', '/var/folders', '/private/var/folders');
  // A TMPDIR of `/` would make every profile count as temporary.
  return folders.filter((folder) => path.posix.normalize(folder) !== '/' && folder !== '');
}

/** True when `folder` is `root` or inside it, compared by path segments: `/tmpfoo` is not under `/tmp`. */
function isUnder(folder: string, root: string): boolean {
  const base = path.posix.normalize(root).split('/').filter(Boolean);
  const parts = path.posix.normalize(folder).split('/').filter(Boolean);
  return path.posix.isAbsolute(folder) && base.every((segment, index) => parts[index] === segment);
}

/**
 * Profile folders of browsers running now with their own `--user-data-dir`. Such a browser reads native host manifests
 * from that folder only, so the usual one would leave the helper "not found" there. Only processes of the user running
 * this program count (the program name is whatever the process that started it says, so another user could name a
 * folder), and only an absolute folder (a relative one would resolve against this program's folder, not the browser's).
 * Browsers running headless and profiles under a temporary folder are left out: they are test browsers, and nothing is
 * written into them unless the user names the folder. Windows reads its registry instead, so nothing is looked for there.
 */
export async function runningProfiles(host: Host, deps: ProcessDeps = realProcessDeps()): Promise<string[]> {
  const found = new Set<string>();
  try {
    if (host.platform === 'linux') {
      for (const { uid, argv } of await deps.readCommandLines()) {
        if (deps.uid === undefined || uid !== deps.uid) continue;
        const profile = userDataDirFromArguments(argv);
        if (profile !== undefined) found.add(profile);
      }
    } else if (host.platform === 'darwin') {
      for (const line of (await deps.psOutput()).split('\n')) {
        const owned = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (owned === null || deps.uid === undefined || Number(owned[1]) !== deps.uid) continue;
        const profile = userDataDirFromArguments(splitMacCommand(owned[2] ?? ''));
        if (profile !== undefined) found.add(profile);
      }
    }
  } catch {
    // No process list: the usual profile folders still get the helper.
  }
  const temporary = temporaryFolders(host);
  return [...found].filter((profile) => path.posix.isAbsolute(profile) && !temporary.some((root) => isUnder(profile, root)));
}

/**
 * The running browsers' profile folders that `install` and `install --print` both act on: only when a browser was
 * found (or named), as the usual folders are the reason to look at all.
 */
export async function installProfiles(browsers: readonly SupportedBrowser[], host: Host, deps?: ProcessDeps): Promise<string[]> {
  return browsers.length > 0 ? await runningProfiles(host, deps) : [];
}

/** `ps` joins the arguments with spaces, so a path with spaces is cut at the next ` --` or ` -` flag. Best effort. */
export function splitMacCommand(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed === '') return [];
  // macOS app binaries inside `.app/Contents/MacOS/` often contain spaces (e.g. `Google Chrome`, `Microsoft Edge`).
  const appMatch = /^(.*?\.app\/Contents\/MacOS\/.+?)(?=\s+-|$)/.exec(trimmed);
  const program = appMatch?.[1] ?? /^\S+/.exec(trimmed)?.[0];
  if (program === undefined) return [];
  const rest = trimmed.slice(program.length).trim();
  if (rest === '') return [program];
  const flags: string[] = [];
  for (const raw of rest.split(/\s+(?=--|-psn_)/)) {
    const part = raw.trim();
    if (part === '') continue;
    if (part.startsWith('--user-data-dir ')) {
      flags.push('--user-data-dir', stripTrailingPositional(part.slice('--user-data-dir '.length)));
    } else if (part.startsWith('--user-data-dir=')) {
      flags.push(`--user-data-dir=${stripTrailingPositional(part.slice('--user-data-dir='.length))}`);
    } else {
      flags.push(part);
    }
  }
  return [program, ...flags];
}

function stripTrailingPositional(value: string): string {
  // Drop a trailing URL or `about:` argument that `ps` glued after `--user-data-dir` with no `--` separator.
  return value.replace(/\s+(?:https?:\/\/|file:\/\/|about:|chrome:\/\/)\S*$/i, '').trim();
}

// -- Developer path: a launcher that runs a checkout's built `dist/cli.js`. --

/**
 * The browsers `native-host install` serves: the one asked for, else every browser found. When none is found it keeps
 * the old default, Chromium, so the command still installs something.
 */
export async function nativeHostBrowsers(
  requested: SupportedBrowser | undefined,
  host: Host,
  deps?: FindBrowsersDeps,
): Promise<{ browsers: SupportedBrowser[]; found: boolean }> {
  if (requested !== undefined) return { browsers: [requested], found: true };
  const found = await findBrowsers(host, deps);
  return found.length === 0 ? { browsers: ['chromium'], found: false } : { browsers: found, found: true };
}

export interface InstallNativeHostOptions {
  browsers: readonly SupportedBrowser[];
  host: Host;
  cliPath: string;
  /** Profile folders of browsers running with their own `--user-data-dir`. */
  profiles?: readonly string[];
  /** Called for each manifest left out, with the reason. */
  skipped?: ApplyOptions['skipped'];
}

/** Installs the native host for these browsers, running `cliPath` with the running Node. For development from a checkout. Returns the manifests written. */
export async function installNativeHost(options: InstallNativeHostOptions): Promise<string[]> {
  const layout = helperLayout(options.host);
  await mkdir(layout.root, { recursive: true, mode: 0o700 });
  await writeFile(layout.hostLauncher, launcherScript(options.host, process.execPath, options.cliPath, 'host'), { mode: 0o755 });
  await chmod(layout.hostLauncher, 0o755).catch(() => undefined);
  const written = await applyRegistrations(planRegistrations(options.browsers, options.host, options.profiles), layout.hostLauncher, undefined, options.skipped === undefined ? undefined : { skipped: options.skipped });
  return written.map((entry) => entry.manifestPath);
}
