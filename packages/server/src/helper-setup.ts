import { randomBytes } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';

import { PROTOCOL_VERSION } from '@backseat-browser/protocol';

import { helperLayout, launcherScript, mcpCommand, pathsOf, type Host } from './helper-layout.js';
import { isRecord } from './install-config.js';
import {
  BROWSERS,
  applyRegistrations,
  findBrowsers,
  planRegistrations,
  removeRegistrations,
  runningProfiles,
  sandboxBrowserProfiles,
  type FindBrowsersDeps,
  type HostRegistration,
  type ProcessDeps,
  type RegistryRunner,
  type SupportedBrowser,
} from './install-native-host.js';
import { agentConfigPath, agentName, findAgents, installAgent, type Agent } from './install.js';
import { stopDaemon } from './client.js';
import { readRawDaemonState } from './state.js';

/** What setup records so `uninstall` can remove exactly what setup added. */
export interface InstallMarker {
  name: 'backseat-browser';
  version: string;
  protocolVersion: number;
  installedAt: string;
  node: string;
  registrations: HostRegistration[];
}

export interface SetupOptions {
  host: Host;
  /** The Node that runs this command; the launchers use it. */
  node: string;
  /** The bundled program running now, or undefined when this is an unbundled build from a checkout. */
  bundle: string | undefined;
  version: string | undefined;
  /** Browsers to serve; every one found when omitted. */
  browsers?: readonly SupportedBrowser[];
  /** Extra browser profile folders to serve, besides those of browsers running now. */
  userDataDirs?: readonly string[];
  /** Also add Backseat Browser to Claude Code and Codex when found. */
  agents?: boolean;
  /** Say what would be done and change nothing. */
  print?: boolean;
  stateDir: string;
  say(line: string): void;
  findDeps?: FindBrowsersDeps;
  processDeps?: ProcessDeps;
  run?: RegistryRunner;
}

export interface SetupResult {
  layout: ReturnType<typeof helperLayout>;
  registrations: HostRegistration[];
  browsers: SupportedBrowser[];
  stoppedDaemon: boolean;
  /** Agents found whose entry could not be written; each one is reported on a line and the rest were still tried. */
  failedAgents: Agent[];
}

export const NO_BROWSER = `No Chromium-family browser found. Name one with --browser <${BROWSERS.join('|')}>, or the profile folder of one that is running with --user-data-dir <folder>, and run this command again.`;

export const NOT_BUNDLED =
  'This is not the packed helper, so `setup` has nothing to install. Run `npx backseat-browser@latest setup`, or use `backseat-browser install` from a checkout.';

/**
 * Installs the helper in the user's own folder, from the packed program that is running: the program and its launchers,
 * and the native host registration for every browser found, which a browser that is already open picks up on its next
 * connection attempt. A running daemon of another version, or one an install of different program bytes left running, is
 * stopped so the next connection starts this one.
 */
export async function setupHelper(options: SetupOptions): Promise<SetupResult> {
  const { host, say } = options;
  const layout = helperLayout(host);
  if (options.bundle === undefined || options.version === undefined) throw new Error(NOT_BUNDLED);

  const browsers = options.browsers === undefined ? await findBrowsers(host, options.findDeps) : [...options.browsers];
  const sandboxProfiles = await sandboxBrowserProfiles(browsers, host, options.findDeps);
  const profiles = [...new Set([...(options.userDataDirs ?? []), ...sandboxProfiles, ...(await runningProfiles(host, options.processDeps))])];
  const plan = planRegistrations(browsers, host, profiles);

  if (options.print === true) {
    say(`Would install Backseat Browser ${options.version} in ${layout.root}`);
    for (const entry of plan) say(`Would register the browser link: ${entry.kind === 'registry' ? entry.key : entry.manifestPath}`);
    if (plan.length === 0) say(NO_BROWSER);
    if (options.agents === true) {
      const foundAgents = await findAgents(host.home, host.env);
      if (foundAgents.length === 0) say('No supported agent CLI found.');
      for (const agent of foundAgents) say(`${agentName(agent)}: would add Backseat Browser in ${agentConfigPath(agent, host.home, host.env)}`);
    }
    return { layout, registrations: plan, browsers, stoppedDaemon: false, failedAgents: [] };
  }

  await mkdir(layout.root, { recursive: true, mode: 0o700 });
  // Test builds and rebuilds keep the same version number, so the program's bytes, not only its version, say whether a
  // running daemon has old code.
  const programChanged = options.bundle !== layout.cli && !(await sameContent(options.bundle, layout.cli));
  if (options.bundle !== layout.cli) {
    const staged = `${layout.cli}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await copyFile(options.bundle, staged);
      await chmod(staged, 0o755);
      await rename(staged, layout.cli);
    } finally {
      await unlink(staged).catch(() => undefined);
    }
  }
  // The bundle is an ES module. Node 20.19 and 22.7 and newer detect that on their own; older Node 20 and 22 only run a `.js`
  // file as a module when the nearest package.json says so, and fail with "Cannot use import statement outside a module".
  await writeFile(layout.packageJson, `${JSON.stringify({ type: 'module' })}\n`, { mode: 0o644 });
  await writeFile(layout.launcher, launcherScript(host, options.node, layout.cli, 'cli'), { mode: 0o755 });
  await writeFile(layout.hostLauncher, launcherScript(host, options.node, layout.cli, 'host'), { mode: 0o755 });
  await chmod(layout.launcher, 0o755).catch(() => undefined);
  await chmod(layout.hostLauncher, 0o755).catch(() => undefined);
  say(`Installed Backseat Browser ${options.version} in ${layout.root}`);

  const registrations = await applyRegistrations(plan, layout.hostLauncher, options.run, {
    skipped: (entry, reason) => say(`Skipped the browser link: ${entry.manifestPath} (${reason})`),
  });
  for (const entry of registrations) say(`Registered the browser link: ${entry.kind === 'registry' ? entry.key : entry.manifestPath}`);
  // With a plan but nothing written, the lines above say why; "no browser found" would be wrong.
  if (plan.length === 0) say(NO_BROWSER);

  const marker: InstallMarker = {
    name: 'backseat-browser',
    version: options.version,
    protocolVersion: PROTOCOL_VERSION,
    installedAt: new Date().toISOString(),
    node: options.node,
    registrations,
  };
  await writeFile(layout.marker, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o644 });

  // A daemon from an older install keeps old code running; stop it so the next connection starts this program.
  const raw = await readRawDaemonState(options.stateDir);
  let stoppedDaemon = false;
  if (raw !== null && (programChanged || raw.helperVersion !== options.version || raw.protocolVersion !== PROTOCOL_VERSION)) {
    stoppedDaemon = await stopDaemon(options.stateDir);
    if (stoppedDaemon) say('Stopped the older background program. Agents that were using it need to be restarted.');
  }

  const failedAgents: Agent[] = [];
  if (options.agents === true) {
    const server = mcpCommand(host, layout.cli, options.node, true);
    const foundAgents = await findAgents(host.home, host.env);
    if (foundAgents.length === 0) say('No supported agent CLI found.');
    for (const agent of foundAgents) {
      try {
        const result = await installAgent({ agent, home: host.home, env: host.env, server });
        say(`${agentName(agent)}: added Backseat Browser in ${result.configPath}`);
      } catch (error) {
        failedAgents.push(agent);
        say(`${agentName(agent)}: could not add Backseat Browser (${error instanceof Error ? error.message : String(error)})`);
      }
    }
  }
  return { layout, registrations, browsers, stoppedDaemon, failedAgents };
}

export interface UninstallOptions {
  host: Host;
  stateDir: string;
  agents?: readonly Agent[] | undefined;
  say(line: string): void;
  processDeps?: ProcessDeps;
  run?: RegistryRunner;
  /** Removes the entry from one agent's config and says what happened, in one line. */
  removeAgent(agent: Agent): Promise<string>;
  /** Called after each stage of a full uninstall; tests use it to widen the gaps between stages. */
  pause?(stage: 'browser link' | 'daemon'): Promise<void>;
}

/**
 * Removes everything setup (or the developer `install`) added, in this order: the browser link (registrations and the
 * host launcher), the daemon, agent entries, the program, the daemon again, and its state. With agents named it removes only their entries: the helper, state, browser links and daemon stay, because the
 * other agent's entry, and the browser, still use them.
 */
export async function uninstallHelper(options: UninstallOptions): Promise<void> {
  const { host, say } = options;
  const layout = helperLayout(host);
  const p = pathsOf(host);

  if (options.agents !== undefined && options.agents.length > 0) {
    for (const agent of options.agents) say(await options.removeAgent(agent));
    const names = options.agents.map(agentName);
    const list = names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    say(`Kept the helper, the browser link and the background program; only the ${list} ${options.agents.length === 1 ? 'entry was' : 'entries were'} removed.`);
    return;
  }

  // The browser link goes first. While it stands, the browser can reconnect through the native host and start a new
  // daemon right after the old one is stopped, which would leave one running.
  // What setup wrote down, plus every usual place, so an older or hand-made install is found too.
  const recorded = (await readMarker(layout.marker))?.registrations ?? [];
  const usual = planRegistrations(BROWSERS, host, await runningProfiles(host, options.processDeps));
  const seen = new Set<string>();
  const candidates = [...recorded, ...usual].filter((entry) => {
    const id = entry.kind === 'registry' ? entry.key : entry.manifestPath;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const removed = await removeRegistrations(candidates, options.run);
  if (removed.length === 0) say('Browser link: nothing registered.');
  for (const entry of removed) say(`Removed the browser link: ${entry.kind === 'registry' ? entry.key : entry.manifestPath}`);

  // What a browser would run to start the helper goes with the registrations.
  let removedFiles = 0;
  const removeFiles = async (files: string[]): Promise<void> => {
    for (const file of files) {
      if (await unlink(file).then(() => true, () => false)) removedFiles += 1;
    }
  };
  await removeFiles([layout.hostLauncher, layout.windowsManifest]);
  await options.pause?.('browser link');

  if (await stopDaemon(options.stateDir)) say('Stopped the background program.');
  await options.pause?.('daemon');

  for (const agent of options.agents ?? (await findAgents(host.home, host.env))) {
    try {
      say(await options.removeAgent(agent));
    } catch (error) {
      say(`${agentName(agent)}: could not remove entry (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  await removeFiles([layout.cli, layout.launcher, layout.marker, layout.packageJson, p.join(layout.root, 'cli.js.map')]);
  await rmdir(layout.root).catch(() => undefined);
  say(removedFiles === 0 ? `Helper: nothing installed in ${layout.root}.` : `Removed the helper from ${layout.root}`);

  // A native host the browser had already started can still have started a daemon between the stop and now.
  for (let attempt = 0; attempt < 5 && (await stopDaemon(options.stateDir)); attempt += 1) say('Stopped the background program.');

  if (await rm(options.stateDir, { recursive: true, force: true }).then(() => true, () => false)) say(`Removed ${options.stateDir}`);
}

/** True when both files exist and hold the same bytes. */
async function sameContent(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([readFile(left), readFile(right)]);
    return a.equals(b);
  } catch {
    return false;
  }
}

/** What setup recorded, or undefined when the file is missing or is not a Backseat Browser marker. */
export async function readMarker(path: string): Promise<InstallMarker | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!isRecord(value) || value.name !== 'backseat-browser' || !Array.isArray(value.registrations)) return undefined;
    return value as unknown as InstallMarker;
  } catch {
    return undefined;
  }
}
