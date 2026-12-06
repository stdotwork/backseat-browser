// Installs the packed helper the way a user does, on whatever platform and Node this runs on, and checks what it
// wrote and that `uninstall` takes it away. CI runs it on Linux (Node 20, 22), macOS and Windows after `pnpm build`.
//
//   node scripts/ci-install-check.mjs
//
// It packs packages/helper with `npm pack`, then runs `npx --package <tarball> backseat-browser ...` from a folder outside the
// repository with a temporary HOME (and LOCALAPPDATA / APPDATA on Windows, where the browser link is a key under
// HKCU, which no environment variable moves: the key is removed again by `uninstall`, and CI runners are throwaway).
// Never run it on a machine whose browser registrations you want to keep.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { platform } = process;
const windows = platform === 'win32';
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
  return condition;
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'backseat-browser-ci-')));
const home = join(tmp, 'home');
const profile = join(tmp, 'profile');
const runDir = join(tmp, 'run');
const packDir = join(tmp, 'pack');
for (const folder of [home, profile, runDir, packDir]) mkdirSync(folder, { recursive: true });

// The user's environment: the temporary HOME, no XDG overrides, no T3 variables, a cache of its own.
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(T3CODE_|BACKSEAT_BROWSER_|XDG_)/i.test(key)) delete env[key];
}
const localAppData = join(home, 'AppData', 'Local');
const set = (name, value) => {
  for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
  env[name] = value;
};
set('HOME', home);
set('npm_config_cache', join(tmp, 'npm-cache'));
set('npm_config_update_notifier', 'false');
set('npm_config_fund', 'false');
if (windows) {
  set('USERPROFILE', home);
  set('LOCALAPPDATA', localAppData);
  set('APPDATA', join(home, 'AppData', 'Roaming'));
  mkdirSync(localAppData, { recursive: true });
}

const quote = (value) => `"${value}"`;
/**
 * Runs a program; on Windows through the shell, because `npm` and `npx` are `.cmd` files there. A path with a space
 * (the helper folder, `%LOCALAPPDATA%\Backseat Browser`) is quoted so the shell does not split it.
 */
function run(command, args, options = {}) {
  const result = windows
    ? spawnSync([command.includes(' ') ? quote(command) : command, ...args.map(quote)].join(' '), { cwd: options.cwd ?? runDir, env, shell: true, encoding: 'utf8', timeout: 180_000 })
    : spawnSync(command, args, { cwd: options.cwd ?? runDir, env, encoding: 'utf8', timeout: 180_000 });
  return { code: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}`, error: result.error };
}

function must(result, what) {
  if (result.code !== 0) {
    console.log(result.out, result.error ?? '');
    throw new Error(`${what} exited ${result.code}`);
  }
  return result.out;
}

function registryHas(key) {
  const result = run('reg', ['query', key, '/ve']);
  return result.code === 0 ? result.out : undefined;
}

const exists = (path) => existsSync(path);

try {
  const version = JSON.parse(readFileSync(join(repo, 'packages', 'helper', 'package.json'), 'utf8')).version;
  check(exists(join(repo, 'packages', 'helper', 'dist', 'cli.js')), 'the helper is built (packages/helper/dist/cli.js)');
  console.log(`node ${process.version} on ${platform}, helper ${version}`);

  must(run('npm', ['pack', '--silent', '--pack-destination', packDir], { cwd: join(repo, 'packages', 'helper') }), 'npm pack');
  const tarball = join(packDir, `backseat-browser-${version}.tgz`);
  check(exists(tarball), `npm pack made ${tarball}`);
  const backseatbrowser = (args) => run('npx', ['--yes', `--package=${tarball}`, 'backseat-browser', ...args]);

  // The files and the key setup is expected to write, per platform.
  const root = windows ? join(localAppData, 'Backseat Browser') : platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Backseat Browser') : join(home, '.local', 'share', 'backseat-browser');
  const script = windows ? '.cmd' : '';
  const launcher = join(root, `backseat-browser${script}`);
  const hostLauncher = join(root, `native-host${script}`);
  const registryKey = 'HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.backseatbrowser.native';
  const windowsManifest = join(root, 'com.backseatbrowser.native.json');
  const browserProfile = platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Chromium') : join(home, '.config', 'chromium');
  const manifests = windows ? [windowsManifest] : [join(browserProfile, 'NativeMessagingHosts', 'com.backseatbrowser.native.json'), join(profile, 'NativeMessagingHosts', 'com.backseatbrowser.native.json')];
  const browserArguments = ['--browser', 'chromium', ...(windows ? [] : ['--user-data-dir', profile])];
  const linkWritten = () => (windows ? registryHas(registryKey) !== undefined : manifests.some(exists));

  if (windows) check(registryHas(registryKey) === undefined, 'no Chromium browser link in HKCU before setup');

  // --help
  for (const args of [['--help'], ['setup', '--help'], ['uninstall', '--help']]) {
    const result = backseatbrowser(args);
    check(result.code === 0 && result.out.includes('backseat-browser'), `backseat-browser ${args.join(' ')} prints usage and exits 0 (exit ${result.code})`);
  }

  // setup --print writes nothing.
  const printed = backseatbrowser(['setup', '--print', ...browserArguments]);
  check(printed.code === 0 && printed.out.includes(`Would install Backseat Browser ${version} in ${root}`), `setup --print says it would install in ${root}\n${printed.out}`);
  check(printed.out.includes('Would register the browser link'), 'setup --print names the browser link');
  check(!exists(root) && !linkWritten(), 'setup --print wrote nothing');

  // setup
  const installed = backseatbrowser(['setup', ...browserArguments]);
  check(installed.code === 0 && installed.out.includes(`Installed Backseat Browser ${version} in ${root}`) && installed.out.includes('Registered the browser link'), `setup installs and registers\n${installed.out}`);
  for (const file of ['cli.js', 'package.json', `backseat-browser${script}`, `native-host${script}`, 'install.json']) check(exists(join(root, file)), `setup wrote ${join(root, file)}`);
  check(!installed.out.includes('_npx') && !readFileSafe(launcher).includes('_npx'), 'the install does not depend on the npx cache');
  const marker = JSON.parse(readFileSafe(join(root, 'install.json')) || '{}');
  check(marker.name === 'backseat-browser' && marker.version === version && typeof marker.node === 'string' && exists(marker.node), `install.json records the version and an existing Node (${marker.node})`);
  check(readFileSafe(launcher).includes(marker.node) && readFileSafe(launcher).includes(join(root, 'cli.js')), 'the launcher names that Node and the installed program');
  if (windows) {
    const entry = registryHas(registryKey);
    check(entry !== undefined && entry.includes(windowsManifest), `HKCU key ${registryKey} points at ${windowsManifest}\n${entry ?? '(key missing)'}`);
  }
  for (const manifestPath of manifests) {
    const manifest = JSON.parse(readFileSafe(manifestPath) || '{}');
    check(manifest.name === 'com.backseatbrowser.native' && manifest.type === 'stdio' && manifest.path === hostLauncher && Array.isArray(manifest.allowed_origins) && manifest.allowed_origins.length > 0, `native host manifest ${manifestPath} names ${hostLauncher}`);
  }
  const launched = run(launcher, ['--help']);
  check(launched.code === 0 && launched.out.includes('backseat-browser'), `the installed launcher runs (exit ${launched.code})`);

  // uninstall
  const removed = backseatbrowser(['uninstall']);
  check(removed.code === 0 && removed.out.includes('Removed the helper'), `uninstall removes the helper\n${removed.out}`);
  check(!exists(join(root, 'cli.js')) && !exists(launcher) && !exists(hostLauncher) && !exists(join(root, 'install.json')), 'uninstall removed the program, launchers and install.json');
  check(!exists(root), `uninstall removed ${root}`);
  check(!linkWritten(), 'uninstall removed the browser link');
  if (windows) check(!exists(windowsManifest), 'uninstall removed the Windows manifest');
} catch (error) {
  failures.push(String(error?.stack ?? error));
  console.log(`FAIL ${error?.message ?? error}`);
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

function readFileSafe(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
