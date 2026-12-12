import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EXTENSION_ID, NATIVE_HOST_NAME, PROTOCOL_VERSION } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { currentHost, helperLayout, launcherScript, mcpCommand } from '../src/helper-layout.js';
import { NOT_BUNDLED, setupHelper, uninstallHelper } from '../src/helper-setup.js';
import {
  applyRegistrations,
  findBrowsers,
  hostManifest,
  installProfiles,
  planRegistrations,
  removeRegistrations,
  runningProfiles,
  userDataDirFromArguments,
  userDataDirectory,
  type FindBrowsersDeps,
  type ProcessDeps,
} from '../src/install-native-host.js';

const daemonStops = vi.hoisted(() => ({ calls: [] as string[], onStop: undefined as undefined | (() => Promise<boolean>) }));
vi.mock('../src/client.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/client.js')>()),
  stopDaemon: async (directory: string) => {
    daemonStops.calls.push(directory);
    return (await daemonStops.onStop?.()) ?? false;
  },
}));

const none: FindBrowsersDeps = { exists: async () => false, onPath: async () => false };
const noProcesses: ProcessDeps = { readCommandLines: async () => [], psOutput: async () => '' };

describe('where the helper lives', () => {
  it('is one folder per user on each system, outside any checkout', () => {
    expect(helperLayout(currentHost({ HOME: '/home/ada' }, 'linux')).root).toBe('/home/ada/.local/share/backseat-browser');
    expect(helperLayout(currentHost({ HOME: '/home/ada', XDG_DATA_HOME: '/data' }, 'linux')).root).toBe('/data/backseat-browser');
    expect(helperLayout(currentHost({ HOME: '/Users/ada' }, 'darwin')).root).toBe('/Users/ada/Library/Application Support/Backseat Browser');
    const windows = helperLayout(currentHost({ USERPROFILE: 'C:\\Users\\ada', LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local' }, 'win32'));
    expect(windows.root).toBe('C:\\Users\\ada\\AppData\\Local\\Backseat Browser');
    expect(windows.launcher).toBe('C:\\Users\\ada\\AppData\\Local\\Backseat Browser\\backseat-browser.cmd');
    expect(windows.hostLauncher).toBe('C:\\Users\\ada\\AppData\\Local\\Backseat Browser\\native-host.cmd');
  });

  it('writes launchers that fall back to the Node on PATH and pass the browser no extra arguments to the program', () => {
    const unix = launcherScript({ platform: 'linux' }, "/opt/it's/node", '/h/cli.js', 'cli');
    expect(unix).toContain(`NODE='/opt/it'\\''s/node'`);
    expect(unix).toContain('[ -x "$NODE" ] || NODE=node');
    expect(unix).toContain(`exec "$NODE" '/h/cli.js' "$@"`);
    expect(launcherScript({ platform: 'linux' }, '/n', '/h/cli.js', 'host')).toContain(`'/h/cli.js' native-host\n`);
    const windows = launcherScript({ platform: 'win32' }, 'C:\\node\\node.exe', 'C:\\h\\cli.js', 'host');
    expect(windows).toBe('@echo off\r\nsetlocal\r\nset "NODE=C:\\node\\node.exe"\r\nif not exist "%NODE%" set "NODE=node"\r\n(goto) 2>nul & endlocal & "%NODE%" "C:\\h\\cli.js" native-host\r\n');
    const percent = launcherScript({ platform: 'win32' }, 'C:\\100%\\node.exe', 'C:\\a%b\\cli.js', 'cli');
    expect(percent).toContain('set "NODE=C:\\100%%\\node.exe"');
    expect(percent).toContain('(goto) 2>nul & endlocal & "%NODE%" "C:\\a%%b\\cli.js" %*\r\n');
  });

  it('detaches the Windows batch file before running Node, so uninstall can delete the script and keep Node exit codes', () => {
    for (const kind of ['cli', 'host'] as const) {
      const script = launcherScript({ platform: 'win32' }, 'C:\\n\\node.exe', 'C:\\h\\cli.js', kind);
      const lines = script.split('\r\n');
      expect(lines.at(-1)).toBe('');
      const last = lines.at(-2) ?? '';
      // `(goto) 2>nul` closes batch context before Node runs, `endlocal` avoids leaking NODE, and Node's exit code flows straight out.
      expect(last.startsWith('(goto) 2>nul & endlocal & "%NODE%" ')).toBe(true);
      expect(script).not.toMatch(/enabledelayedexpansion|exit\s+\/b/i);
    }
  });

  it('points an agent entry at the launcher once installed, and at the checkout otherwise', () => {
    const linux = currentHost({ HOME: '/home/ada' }, 'linux');
    expect(mcpCommand(linux, '/home/ada/.local/share/backseat-browser/cli.js', '/n/node', true)).toEqual({ command: '/home/ada/.local/share/backseat-browser/backseat-browser', args: ['mcp'] });
    expect(mcpCommand(linux, '/repo/dist/cli.js', '/n/node', false)).toEqual({ command: '/n/node', args: ['/repo/dist/cli.js', 'mcp'] });
    const windows = currentHost({ USERPROFILE: 'C:\\U\\a' }, 'win32');
    expect(mcpCommand(windows, '', 'C:\\n\\node.exe', true)).toEqual({ command: 'C:\\n\\node.exe', args: ['C:\\U\\a\\AppData\\Local\\Backseat Browser\\cli.js', 'mcp'] });
  });
});

describe('native host registration on each system (planned, not run on macOS or Windows)', () => {
  it('Linux: a manifest in each browser profile folder, which follows XDG_CONFIG_HOME', () => {
    const host = currentHost({ HOME: '/home/ada' }, 'linux');
    expect(planRegistrations(['chromium', 'chrome', 'brave', 'edge', 'vivaldi'], host).map((entry) => entry.manifestPath)).toEqual([
      '/home/ada/.config/chromium/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/home/ada/.config/google-chrome/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/home/ada/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/home/ada/.config/microsoft-edge/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/home/ada/.config/vivaldi/NativeMessagingHosts/com.backseatbrowser.native.json',
    ]);
    expect(userDataDirectory('brave', currentHost({ HOME: '/h', XDG_CONFIG_HOME: '/cfg' }, 'linux'))).toBe('/cfg/BraveSoftware/Brave-Browser');
  });

  it('Linux: also the profile folder of a browser running with its own --user-data-dir, once', () => {
    const host = currentHost({ HOME: '/home/ada' }, 'linux');
    const plan = planRegistrations(['brave'], host, ['/work/test-profile', '/work/test-profile', '/home/ada/.config/BraveSoftware/Brave-Browser']);
    expect(plan.map((entry) => entry.manifestPath)).toEqual([
      '/home/ada/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/work/test-profile/NativeMessagingHosts/com.backseatbrowser.native.json',
    ]);
  });

  it('macOS: a manifest under Application Support', () => {
    const host = currentHost({ HOME: '/Users/ada' }, 'darwin');
    expect(planRegistrations(['chrome', 'brave', 'edge'], host).map((entry) => entry.manifestPath)).toEqual([
      '/Users/ada/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/Users/ada/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.backseatbrowser.native.json',
      '/Users/ada/Library/Application Support/Microsoft Edge/NativeMessagingHosts/com.backseatbrowser.native.json',
    ]);
  });

  it('Windows: one manifest file in the helper folder and deduplicated HKCU keys (Brave and Vivaldi share Chrome)', () => {
    const host = currentHost({ USERPROFILE: 'C:\\Users\\ada', LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local' }, 'win32');
    const manifestPath = 'C:\\Users\\ada\\AppData\\Local\\Backseat Browser\\com.backseatbrowser.native.json';
    expect(planRegistrations(['brave'], host)).toEqual([
      { kind: 'registry', browser: 'brave', key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, manifestPath },
    ]);
    expect(planRegistrations(['vivaldi'], host)).toEqual([
      { kind: 'registry', browser: 'vivaldi', key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, manifestPath },
    ]);
    expect(planRegistrations(['chrome', 'edge', 'brave', 'vivaldi', 'chromium'], host, ['D:\\ignored'])).toEqual([
      { kind: 'registry', browser: 'chrome', key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, manifestPath },
      { kind: 'registry', browser: 'edge', key: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, manifestPath },
      { kind: 'registry', browser: 'chromium', key: `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, manifestPath },
    ]);
  });

  it('runs reg.exe to add and delete the Windows keys, writing the manifest the registry points at', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'backseat-browser-reg-'));
    try {
      const manifestPath = join(dir, 'com.backseatbrowser.native.json');
      const calls: string[][] = [];
      const entry = { kind: 'registry' as const, browser: 'chrome' as const, key: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.backseatbrowser.native', manifestPath };
      await applyRegistrations([entry], 'C:\\h\\native-host.cmd', async (args) => void calls.push(args));
      expect(calls).toEqual([['add', entry.key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']]);
      expect(JSON.parse(await readFile(manifestPath, 'utf8')).path).toBe('C:\\h\\native-host.cmd');
      expect(await removeRegistrations([entry], async (args) => void calls.push(args))).toEqual([entry]);
      expect(calls[1]).toEqual(['delete', entry.key, '/f']);
      await expect(stat(manifestPath)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('allows the extension id, and no other, in the manifest', () => {
    expect(hostManifest('/h/native-host')).toMatchObject({ name: NATIVE_HOST_NAME, type: 'stdio', path: '/h/native-host', allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] });
  });

  it('finds the browsers of each system by program or profile folder', async () => {
    const exists = (present: string[]): FindBrowsersDeps => ({ exists: async (path) => present.includes(path), onPath: async () => false });
    expect(await findBrowsers(currentHost({ HOME: '/Users/ada' }, 'darwin'), exists(['/Applications/Brave Browser.app', '/Users/ada/Library/Application Support/Google/Chrome']))).toEqual(['chrome', 'brave']);
    expect(await findBrowsers(currentHost({ HOME: '/Users/ada' }, 'darwin'), exists(['/Applications/Arc.app', '/Applications/Opera.app']))).toEqual(['arc', 'opera']);
    const windows = currentHost({ USERPROFILE: 'C:\\U', LOCALAPPDATA: 'C:\\U\\L', ProgramFiles: 'C:\\Program Files' }, 'win32');
    expect(await findBrowsers(windows, exists(['C:\\U\\L\\Microsoft\\Edge\\User Data']))).toEqual(['edge']);
    expect(await findBrowsers(windows, exists(['C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe']))).toEqual(['brave']);
    expect(await findBrowsers(currentHost({ HOME: '/h' }, 'linux'), { exists: async () => false, onPath: async (names) => names.includes('brave-browser') })).toEqual(['brave']);
    expect(await findBrowsers(currentHost({ HOME: '/h' }, 'linux'), exists(['/h/snap/chromium/common/chromium']))).toEqual(['chromium']);
    expect(await findBrowsers(currentHost({ HOME: '/h' }, 'linux'), none)).toEqual([]);
  });
});

describe('browsers running with their own profile folder', () => {
  it('reads --user-data-dir from a browser main process only', () => {
    expect(userDataDirFromArguments(['/opt/brave.com/brave/brave', '--user-data-dir=/work/p', '--x'])).toBe('/work/p');
    expect(userDataDirFromArguments(['/usr/bin/chromium', '--user-data-dir', '/work/q'])).toBe('/work/q');
    expect(userDataDirFromArguments(['/usr/bin/chromium', '--type=renderer', '--user-data-dir=/work/p'])).toBeUndefined();
    expect(userDataDirFromArguments(['/usr/bin/vim', '--user-data-dir=/work/p'])).toBeUndefined();
    expect(userDataDirFromArguments(['/usr/bin/chromium'])).toBeUndefined();
  });

  it('collects them from /proc on Linux and from ps on macOS', async () => {
    const linux = await runningProfiles(currentHost({ HOME: '/h' }, 'linux'), {
      ...noProcesses,
      readCommandLines: async () => [['/x/chrome', '--user-data-dir=/a'], ['/x/chrome', '--type=gpu-process', '--user-data-dir=/a'], ['/bin/sh']],
    });
    expect(linux).toEqual(['/a']);
    const mac = await runningProfiles(currentHost({ HOME: '/h' }, 'darwin'), {
      ...noProcesses,
      psOutput: async () =>
        [
          '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser --user-data-dir=/Users/a/My Profile --flag',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir /Users/a/Chrome Work https://example.com',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --user-data-dir=/Users/a/Edge Work -psn_0_12345',
          '/Applications/Arc.app/Contents/MacOS/Arc --user-data-dir=/Users/a/Arc Work',
          '/bin/zsh',
        ].join('\n'),
    });
    expect(mac).toEqual(['/Users/a/My Profile', '/Users/a/Chrome Work', '/Users/a/Edge Work', '/Users/a/Arc Work']);
    expect(await runningProfiles(currentHost({ HOME: '/h' }, 'win32'), noProcesses)).toEqual([]);
  });

  it('leaves out browsers running headless, whichever way the flag is spelled', async () => {
    const profiles = await runningProfiles(currentHost({ HOME: '/h' }, 'linux'), {
      ...noProcesses,
      readCommandLines: async () => [
        ['/x/chrome', '--headless', '--user-data-dir=/work/a'],
        ['/x/chrome', '--headless=new', '--user-data-dir=/work/b'],
        ['/x/chrome', '--user-data-dir=/work/c', '--headless=old'],
        ['/x/chrome', '--user-data-dir=/work/live', '--remote-debugging-port=0'],
      ],
    });
    expect(profiles).toEqual(['/work/live']);
  });

  it('leaves out profiles under a temporary folder, compared by path segments', async () => {
    const running = (folders: string[]): ProcessDeps => ({ ...noProcesses, readCommandLines: async () => folders.map((folder) => ['/x/chrome', `--user-data-dir=${folder}`]) });
    const linux = currentHost({ HOME: '/h', TMPDIR: '/scratch/t' }, 'linux');
    expect(
      await runningProfiles(linux, running(['/tmp/p', '/tmp', '/var/tmp/a/b', '/dev/shm/x', '/scratch/t/p', '/scratch/t/../keep', '/tmpfoo/p', '/var/tmpx/p', '/work/p', 'relative/p', '/private/tmp/p', '/var/folders/zz/T/p'])),
    ).toEqual(['/scratch/t/../keep', '/tmpfoo/p', '/var/tmpx/p', '/work/p', 'relative/p', '/private/tmp/p', '/var/folders/zz/T/p']);
    const mac = currentHost({ HOME: '/Users/a' }, 'darwin');
    const ps = (folders: string[]): ProcessDeps => ({ ...noProcesses, psOutput: async () => folders.map((folder) => `/Applications/Brave Browser.app/Contents/MacOS/Brave Browser --user-data-dir=${folder}`).join('\n') });
    expect(await runningProfiles(mac, ps(['/private/tmp/p', '/var/folders/zz/T/p', '/private/var/folders/zz/p', '/tmp/p', '/Users/a/Profiles/p']))).toEqual(['/Users/a/Profiles/p']);
    // A TMPDIR of the root folder does not make every profile temporary.
    expect(await runningProfiles(currentHost({ HOME: '/h', TMPDIR: '/' }, 'linux'), running(['/work/p']))).toEqual(['/work/p']);
  });

  it('serves the same running profiles for `install` and `install --print`, and none when no browser is found', async () => {
    const host = currentHost({ HOME: '/h' }, 'linux');
    const deps: ProcessDeps = { ...noProcesses, readCommandLines: async () => [['/x/chrome', '--user-data-dir=/work/live']] };
    expect(await installProfiles(['chromium'], host, deps)).toEqual(['/work/live']);
    expect(await installProfiles([], host, deps)).toEqual([]);
  });
});

// Plays the Linux case on the real file system with POSIX paths (a Windows temporary folder is not a POSIX one), so it is not run on Windows;
// the Windows case is `scripts/ci-install-check.mjs` in CI.
describe.skipIf(process.platform === 'win32')('setup and uninstall on Linux (run in a temporary home)', () => {
  let home: string;
  let bundle: string;
  const lines: string[] = [];
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'backseat-browser-setup-'));
    bundle = join(home, 'npx-cache', 'cli.js');
    await mkdir(join(home, 'npx-cache'), { recursive: true });
    await writeFile(bundle, '#!/usr/bin/env node\nconsole.log("bundle");\n');
    lines.length = 0;
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });
  const options = (extra: Partial<Parameters<typeof setupHelper>[0]> = {}): Parameters<typeof setupHelper>[0] => ({
    host: currentHost({ HOME: home }, 'linux'),
    node: '/fake/node',
    bundle,
    version: '9.9.9',
    stateDir: join(home, '.local', 'state', 'backseat-browser'),
    say: (line) => void lines.push(line),
    findDeps: { exists: async (path) => path.endsWith('/.config/chromium'), onPath: async () => false },
    // The folder is named, as `setup --user-data-dir` does; a browser running under this temporary home would be skipped.
    userDataDirs: [join(home, 'elsewhere')],
    processDeps: { ...noProcesses, readCommandLines: async () => [['/x/chrome', `--user-data-dir=${join(home, 'running-in-temp')}`], ['/x/chrome', '--headless', '--user-data-dir=/work/headless']] },
    ...extra,
  });

  it('refuses to run from an unbundled build', async () => {
    await expect(setupHelper(options({ bundle: undefined, version: undefined }))).rejects.toThrow(NOT_BUNDLED);
  });

  it('copies the program, writes launchers, registers every browser found and the named profile folder, not test browsers, and records it', async () => {
    const result = await setupHelper(options());
    const layout = helperLayout(currentHost({ HOME: home }, 'linux'));
    expect(await readFile(layout.cli, 'utf8')).toContain('console.log("bundle")');
    expect(await readFile(layout.launcher, 'utf8')).toContain(`exec "$NODE" '${layout.cli}' "$@"`);
    // Node 20 before 20.19 runs the ES module bundle only when the folder's package.json says `module`.
    expect(JSON.parse(await readFile(layout.packageJson, 'utf8'))).toEqual({ type: 'module' });
    expect((await stat(layout.hostLauncher)).mode & 0o111).not.toBe(0);
    const manifestPaths = result.registrations.map((entry) => entry.manifestPath);
    expect(manifestPaths).toEqual([
      join(home, '.config/chromium/NativeMessagingHosts/com.backseatbrowser.native.json'),
      join(home, 'elsewhere/NativeMessagingHosts/com.backseatbrowser.native.json'),
    ]);
    for (const path of manifestPaths) expect(JSON.parse(await readFile(path, 'utf8')).path).toBe(layout.hostLauncher);
    const marker = JSON.parse(await readFile(layout.marker, 'utf8'));
    expect(marker).toMatchObject({ name: 'backseat-browser', version: '9.9.9', protocolVersion: PROTOCOL_VERSION });
    expect(marker.registrations).toHaveLength(2);
  });

  it('tries every agent found: one that fails is reported and the next still gets its entry', async () => {
    // Claude Code comes first and its config path is a folder, so writing it fails; Cursor comes later.
    await mkdir(join(home, '.claude.json'), { recursive: true });
    await mkdir(join(home, '.cursor'), { recursive: true });
    const result = await setupHelper(options({ agents: true }));
    expect(result.failedAgents).toEqual(['claude']);
    expect(lines.some((line) => line.startsWith('Claude Code: could not add Backseat Browser ('))).toBe(true);
    expect(lines).toContain(`Cursor: added Backseat Browser in ${join(home, '.cursor', 'mcp.json')}`);
    expect(JSON.parse(await readFile(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers['backseat-browser']).toBeDefined();
    expect(result.registrations).toHaveLength(2);
  });

  it('describes what it would do and changes nothing with --print', async () => {
    await setupHelper(options({ print: true }));
    expect(lines.join('\n')).toContain('Would install Backseat Browser 9.9.9');
    await expect(readdir(join(home, '.local'))).rejects.toThrow();
  });

  it('is repeatable, and an update replaces the program', async () => {
    await setupHelper(options());
    await writeFile(bundle, 'console.log("newer");\n');
    await setupHelper(options({ version: '10.0.0' }));
    const layout = helperLayout(currentHost({ HOME: home }, 'linux'));
    expect(await readFile(layout.cli, 'utf8')).toContain('newer');
    expect(JSON.parse(await readFile(layout.marker, 'utf8')).version).toBe('10.0.0');
  });

  it('stops a running daemon of the same version when the program changed, and leaves it when the program is the same', async () => {
    const stateDir = join(home, '.local', 'state', 'backseat-browser');
    await setupHelper(options());
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'daemon.json'), JSON.stringify({ protocolVersion: PROTOCOL_VERSION, pid: 1, port: 1, token: 'x', helperVersion: '9.9.9' }));
    daemonStops.calls.length = 0;
    await setupHelper(options());
    expect(daemonStops.calls).toEqual([]);
    await writeFile(bundle, 'console.log("rebuilt");\n');
    await setupHelper(options());
    expect(daemonStops.calls).toEqual([stateDir]);
  });

  it('uninstall removes the program, launchers, manifests (also in the named profile folder) and state, and nothing else', async () => {
    await setupHelper(options());
    const stateDir = join(home, '.local', 'state', 'backseat-browser');
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'daemon.json'), '{}');
    const neighbour = join(home, '.config', 'chromium', 'NativeMessagingHosts', 'com.other.host.json');
    await writeFile(neighbour, JSON.stringify({ name: 'com.other.host', type: 'stdio' }));
    await uninstallHelper({ host: currentHost({ HOME: home }, 'linux'), stateDir, agents: [], say: () => undefined, processDeps: noProcesses, removeAgent: async () => '' });
    const layout = helperLayout(currentHost({ HOME: home }, 'linux'));
    await expect(readdir(layout.root)).rejects.toThrow();
    await expect(stat(join(home, 'elsewhere/NativeMessagingHosts/com.backseatbrowser.native.json'))).rejects.toThrow();
    await expect(stat(join(home, '.config/chromium/NativeMessagingHosts/com.backseatbrowser.native.json'))).rejects.toThrow();
    await expect(stat(join(home, 'elsewhere/NativeMessagingHosts'))).rejects.toThrow();
    await expect(stat(stateDir)).rejects.toThrow();
    expect(await readFile(neighbour, 'utf8')).toContain('com.other.host');
  });

  it('uninstall takes the browser link away before it stops the daemon, and stops one started in between', async () => {
    await setupHelper(options());
    const host = currentHost({ HOME: home }, 'linux');
    const layout = helperLayout(host);
    const stateDir = join(home, '.local', 'state', 'backseat-browser');
    await mkdir(stateDir, { recursive: true });
    const manifests = [join(home, '.config/chromium/NativeMessagingHosts/com.backseatbrowser.native.json'), join(home, 'elsewhere/NativeMessagingHosts/com.backseatbrowser.native.json')];
    const present = async (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
    const events: string[] = [];
    let stops = 0;
    daemonStops.calls.length = 0;
    daemonStops.onStop = async () => {
      stops += 1;
      events.push(`stop ${stops}: manifests ${(await Promise.all(manifests.map(present))).some(Boolean) ? 'present' : 'gone'}, host launcher ${(await present(layout.hostLauncher)) ? 'present' : 'gone'}, program ${(await present(layout.cli)) ? 'present' : 'gone'}, state ${(await present(stateDir)) ? 'present' : 'gone'}`);
      // The first stop finds the daemon; the browser had already started another by the second, which is the last.
      return stops <= 2;
    };
    try {
      await uninstallHelper({ host, stateDir, agents: [], say: () => undefined, processDeps: noProcesses, removeAgent: async () => '', pause: async (stage) => void events.push(`pause ${stage}`) });
    } finally {
      daemonStops.onStop = undefined;
    }
    expect(events).toEqual([
      'pause browser link',
      'stop 1: manifests gone, host launcher gone, program present, state present',
      'pause daemon',
      'stop 2: manifests gone, host launcher gone, program gone, state present',
      'stop 3: manifests gone, host launcher gone, program gone, state present',
    ]);
    await expect(stat(stateDir)).rejects.toThrow();
  });

  it('uninstall with agents named removes only their entries and keeps the helper, state, browser links and daemon', async () => {
    await setupHelper(options());
    const host = currentHost({ HOME: home }, 'linux');
    const layout = helperLayout(host);
    const stateDir = join(home, '.local', 'state', 'backseat-browser');
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'daemon.json'), '{}');
    const removedFrom: string[] = [];
    lines.length = 0;
    await uninstallHelper({
      host,
      stateDir,
      agents: ['codex'],
      say: (line) => void lines.push(line),
      processDeps: noProcesses,
      removeAgent: async (agent) => (removedFrom.push(agent), `removed ${agent}`),
    });
    expect(removedFrom).toEqual(['codex']);
    expect((await readdir(layout.root)).sort()).toEqual(['backseat-browser', 'cli.js', 'install.json', 'native-host', 'package.json']);
    await stat(join(home, '.config/chromium/NativeMessagingHosts/com.backseatbrowser.native.json'));
    await stat(join(home, 'elsewhere/NativeMessagingHosts/com.backseatbrowser.native.json'));
    await stat(join(stateDir, 'daemon.json'));
    expect(lines).toEqual(['removed codex', 'Kept the helper, the browser link and the background program; only the Codex entry was removed.']);
  });

  it('uninstall continues removing the helper even when one agent removal fails', async () => {
    await setupHelper(options());
    const host = currentHost({ HOME: home }, 'linux');
    const stateDir = join(home, '.local', 'state', 'backseat-browser');
    await mkdir(stateDir, { recursive: true });
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex', 'config.toml'), 'model = "x"\n');
    lines.length = 0;
    await uninstallHelper({
      host,
      stateDir,
      say: (line) => void lines.push(line),
      processDeps: noProcesses,
      removeAgent: async () => {
        throw new Error('corrupt config');
      },
    });
    expect(lines.some((line) => line.includes('could not remove entry (corrupt config)'))).toBe(true);
    await expect(stat(helperLayout(host).root)).rejects.toThrow();
    await expect(stat(stateDir)).rejects.toThrow();
  });
});
