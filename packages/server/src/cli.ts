#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AGENTS_MD_TIP, isSetupAgent, type SetupAgent } from '@backseat-browser/protocol';

import { helpFor } from './help.js';
import { homeDirectoryOf } from './helper-layout.js';
import type { Agent } from './install.js';
import type { SupportedBrowser } from './install-native-host.js';
import { HELPER_VERSION } from './version.js';

export async function main(args: string[] = process.argv.slice(2)): Promise<void> {
  const [command, ...rest] = args;
  const help = helpFor(args);
  if (help !== undefined) {
    process.stdout.write(help);
    return;
  }
  switch (command) {
    case 'daemon':
      await runDaemon(rest);
      return;
    case 'setup':
      await runSetup(rest);
      return;
    case 'status':
      await runStatus(rest);
      return;
    case 'install':
      await runAgentInstall(rest);
      return;
    case 'uninstall':
      await runAgentUninstall(rest);
      return;
    case 'native-host':
      if (rest[0] === 'install') {
        await runInstall(rest.slice(1));
      } else if (rest.length === 0) {
        const { runNativeHost } = await import('./native-host.js');
        await runNativeHost();
      } else {
        const { BROWSERS } = await import('./install-native-host.js');
        throw new UsageError(`Usage: backseat-browser native-host [install [--browser ${BROWSERS.join('|')}]]`);
      }
      return;
    case 'mcp': {
      const options = mcpOptions(rest);
      const { runMcpServer } = await import('./mcp.js');
      await runMcpServer(options);
      return;
    }
    case '--version':
    case 'version':
      process.stdout.write(`${HELPER_VERSION ?? 'development build'}\n`);
      return;
    default:
      throw new UsageError('Usage: backseat-browser <setup|status|uninstall|daemon|native-host|mcp|version>   (developers also: install)\nRun `backseat-browser --help` for what each does.');
  }
}

/**
 * `mcp`'s options. `--agent` names the setup agent whose entry started this server; a value that is no setup agent id
 * is ignored rather than refused, so a wrong entry still gives the agent its tools.
 */
export function mcpOptions(args: string[]): { claimFile?: string; agent?: SetupAgent } {
  const options: { claimFile?: string; agent?: SetupAgent } = {};
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (flag === '--claim-file' && options.claimFile === undefined && value !== undefined && value !== '') options.claimFile = value;
    else if (flag === '--agent') {
      if (isSetupAgent(value)) options.agent = value;
    } else throw new UsageError('Usage: backseat-browser mcp [--claim-file <path>] [--agent <id>]');
  }
  return options;
}

async function runDaemon(args: string[]): Promise<void> {
  const port = daemonPort(args);
  const [{ startDaemon }, { readDaemonState, stateDirectory }, { daemonIsHealthy }] = await Promise.all([
    import('./daemon.js'),
    import('./state.js'),
    import('./client.js'),
  ]);
  const stateDir = stateDirectory();
  const running = await readDaemonState(stateDir);
  if (running !== null && (await daemonIsHealthy(running))) {
    throw new UsageError(`A Backseat Browser daemon is already running on 127.0.0.1:${running.port} for ${stateDir}.`);
  }
  let stopping = false;
  let handle: Awaited<ReturnType<typeof startDaemon>> | undefined;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await handle?.close();
    process.exit(0);
  };
  handle = await startDaemon({ port, stateDir, onShutdown: () => void stop() });
  process.stderr.write(`Backseat Browser daemon listening on 127.0.0.1:${handle.port}\n`);
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

interface AgentInstallArguments {
  agents: Agent[] | undefined;
  browser: SupportedBrowser | undefined;
  print: boolean;
}

/** `backseat-browser status`: says what is installed and what is connected, and changes nothing. Exits 1 when the helper is not installed. */
async function runStatus(args: string[]): Promise<void> {
  const json = args.length === 1 && args[0] === '--json';
  if (args.length > 0 && !json) throw new UsageError('Usage: backseat-browser status [--json]');
  const [{ currentHost }, { collectStatus, statusLines }, { stateDirectory }] = await Promise.all([
    import('./helper-layout.js'),
    import('./status.js'),
    import('./state.js'),
  ]);
  const report = await collectStatus({ host: currentHost(), stateDir: stateDirectory(), version: HELPER_VERSION });
  if (json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else for (const line of statusLines(report)) process.stdout.write(`${line}\n`);
  if (!report.helper.installed) process.exitCode = 1;
}

async function runAgentInstall(args: string[]): Promise<void> {
  const [
    { currentHost },
    { AGENTS, agentConfigPath, agentInstallMethod, agentName, findAgents, installAgent, isAgent },
    { BROWSERS, findBrowsers, installNativeHost, installProfiles, isSupportedBrowser, planRegistrations },
    { runningCliPath, runningMcpCommand },
  ] = await Promise.all([
    import('./helper-layout.js'),
    import('./install.js'),
    import('./install-native-host.js'),
    import('./version.js'),
  ]);
  const cliPath = runningCliPath();
  const parsed = parseAgentInstallArguments(args, AGENTS, isAgent, BROWSERS, isSupportedBrowser);
  const home = homeDirectory();
  const host = currentHost();
  const server = runningMcpCommand(host, cliPath);
  const agents = parsed.agents ?? (await findAgents(home, process.env));
  const browsers = parsed.browser === undefined ? await findBrowsers(host) : [parsed.browser];

  if (parsed.print) {
    if (agents.length === 0) process.stdout.write('No supported agent installation found.\n');
    for (const agent of agents) {
      const method = await agentInstallMethod(agent, process.env);
      const configPath = agentConfigPath(agent, home, process.env);
      const action = method === 'cli' ? `${agent} mcp add` : 'file edit';
      process.stdout.write(
        `${agentName(agent)}: would register backseat-browser in ${configPath} with ${action} (${server.command} ${server.args.join(' ')})\n`,
      );
    }
    if (browsers.length === 0) process.stdout.write('No supported browser installation found.\n');
    for (const entry of planRegistrations(browsers, host, await installProfiles(browsers, host))) {
      process.stdout.write(`Native host (${entry.browser ?? 'profile'}): would install ${entry.manifestPath}\n`);
    }
    return;
  }

  for (const agent of agents) {
    const result = await installAgent({ agent, home, env: process.env, server });
    const action = result.method === 'cli' ? `${agent} mcp add` : 'file edit';
    process.stdout.write(`${agentName(agent)}: registered backseat-browser in ${result.configPath} with ${action}\n`);
  }
  if (browsers.length > 0) {
    const skipped = (entry: { manifestPath: string }, reason: string): void => void process.stderr.write(`Skipped the browser link: ${entry.manifestPath} (${reason})\n`);
    const manifests = await installNativeHost({ browsers, host, cliPath, profiles: await installProfiles(browsers, host), skipped });
    for (const manifest of manifests) process.stdout.write(`Native host: installed ${manifest}\n`);
  }
  if (agents.length === 0 && browsers.length === 0) {
    process.stdout.write('No supported agent or browser installation found.\n');
  }
}

async function runAgentUninstall(args: string[]): Promise<void> {
  const [{ currentHost }, { uninstallHelper }, { AGENTS, agentName, isAgent, uninstallAgent }, { stateDirectory }] = await Promise.all([
    import('./helper-layout.js'),
    import('./helper-setup.js'),
    import('./install.js'),
    import('./state.js'),
  ]);
  const selectedAgents = parseAgentUninstallArguments(args, AGENTS, isAgent);
  await uninstallHelper({
    host: currentHost(),
    stateDir: stateDirectory(),
    agents: selectedAgents,
    say: (line) => process.stdout.write(`${line}\n`),
    // Only the end-to-end run sets this, to hold each stage open long enough for the browser to act in the gap.
    pause: async () => {
      const ms = Number(process.env.BACKSEAT_BROWSER_TEST_UNINSTALL_PAUSE_MS);
      if (Number.isFinite(ms) && ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    },
    removeAgent: async (agent) => {
      const result = await uninstallAgent({ agent, home: homeDirectory(), env: process.env });
      const detail = result.removed ? 'removed backseat-browser from' : 'no backseat-browser entry in';
      const action = result.method === 'cli' ? `${agent} mcp remove` : 'file edit';
      return `${agentName(agent)}: ${detail} ${result.configPath} with ${action}`;
    },
  });
}

interface SetupArguments {
  browsers: SupportedBrowser[];
  userDataDirs: string[];
  agents: boolean;
  print: boolean;
}

export function parseSetupArguments(
  args: string[],
  browsers: readonly SupportedBrowser[],
  isSupportedBrowser: (value: string | undefined) => value is SupportedBrowser,
): SetupArguments {
  const setupUsage = `Usage: backseat-browser setup [--print] [--no-agents] [--browser ${browsers.join('|')}]... [--user-data-dir <folder>]...`;
  const parsed: SetupArguments = { browsers: [], userDataDirs: [], agents: true, print: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? '';
    const value = (): string => {
      const inline = argument.indexOf('=');
      if (inline >= 0) return argument.slice(inline + 1);
      index += 1;
      return args[index] ?? '';
    };
    if (argument === '--print') parsed.print = true;
    // Agents found on this machine are added by default; `--agents` is still accepted from older instructions.
    else if (argument === '--agents') parsed.agents = true;
    else if (argument === '--no-agents') parsed.agents = false;
    else if (argument === '--browser' || argument.startsWith('--browser=')) {
      const browser = value();
      if (!isSupportedBrowser(browser)) throw new UsageError(`--browser must be ${browsers.join(', ')}`);
      parsed.browsers.push(browser);
    } else if (argument === '--user-data-dir' || argument.startsWith('--user-data-dir=')) {
      const folder = value();
      if (folder === '') throw new UsageError('--user-data-dir needs a folder');
      parsed.userDataDirs.push(folder);
    } else throw new UsageError(setupUsage);
  }
  return parsed;
}

/** `backseat-browser setup`: installs the packed helper for this user and registers it with every browser found. */
async function runSetup(args: string[]): Promise<void> {
  const [{ currentHost }, { setupHelper }, { BROWSERS, isSupportedBrowser }, { stateDirectory }, { runningCliPath }] = await Promise.all([
    import('./helper-layout.js'),
    import('./helper-setup.js'),
    import('./install-native-host.js'),
    import('./state.js'),
    import('./version.js'),
  ]);
  const parsed = parseSetupArguments(args, BROWSERS, isSupportedBrowser);
  const say = (line: string): void => void process.stdout.write(`${line}\n`);
  const host = currentHost();
  const result = await setupHelper({
    host,
    node: process.execPath,
    bundle: HELPER_VERSION === undefined ? undefined : runningCliPath(),
    version: HELPER_VERSION,
    ...(parsed.browsers.length > 0 ? { browsers: parsed.browsers } : {}),
    userDataDirs: parsed.userDataDirs,
    agents: parsed.agents,
    print: parsed.print,
    stateDir: stateDirectory(),
    say,
  });
  // The helper is installed either way, but with no browser link written the browser cannot find it: that is a failure.
  if (!parsed.print && result.registrations.length === 0) process.exitCode = 1;
  // The other agents were still tried and the browser link is written; the failure shows in the exit code.
  if (result.failedAgents.length > 0) process.exitCode = 1;
  if (!parsed.print && result.registrations.length > 0) {
    say('Done. Open the Backseat Browser side panel in your browser: it finds the helper by itself, with no reload.');
    if (!parsed.agents) say('Add your agents from the panel, or run this again without --no-agents.');
    say('');
    say("Optional: to have agents use your browser without being asked each time, add this line to their instructions (your global AGENTS.md or CLAUDE.md):");
    say(`  ${AGENTS_MD_TIP}`);
  }
}

function agentFlags(agents: readonly Agent[]): string {
  return agents.map((agent) => `--${agent}`).join('] [');
}

function agentFromFlag(argument: string | undefined, isAgent: (value: string) => value is Agent): Agent | undefined {
  if (argument === undefined || !argument.startsWith('--')) return undefined;
  const name = argument.slice(2);
  return isAgent(name) ? name : undefined;
}

function parseAgentInstallArguments(
  args: string[],
  knownAgents: readonly Agent[],
  isAgent: (value: string) => value is Agent,
  browsers: readonly SupportedBrowser[],
  isSupportedBrowser: (value: string | undefined) => value is SupportedBrowser,
): AgentInstallArguments {
  const agents = new Set<Agent>();
  let browser: SupportedBrowser | undefined;
  let print = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const agent = agentFromFlag(argument, isAgent);
    if (agent !== undefined) agents.add(agent);
    else if (argument === '--print') print = true;
    else if (argument === '--browser') {
      const value = args[index + 1];
      if (!isSupportedBrowser(value)) throw new UsageError(`--browser must be ${browsers.join(', ')}`);
      browser = value;
      index += 1;
    } else if (argument?.startsWith('--browser=')) {
      const value = argument.slice('--browser='.length);
      if (!isSupportedBrowser(value)) throw new UsageError(`--browser must be ${browsers.join(', ')}`);
      browser = value;
    } else {
      throw new UsageError(
        `Usage: backseat-browser install [${agentFlags(knownAgents)}] [--browser ${browsers.join('|')}] [--print]   (developer path: use \`backseat-browser setup\`)`,
      );
    }
  }
  return { agents: agents.size === 0 ? undefined : [...agents], browser, print };
}

function parseAgentUninstallArguments(
  args: string[],
  knownAgents: readonly Agent[],
  isAgent: (value: string) => value is Agent,
): Agent[] | undefined {
  const agents = new Set<Agent>();
  for (const argument of args) {
    const agent = agentFromFlag(argument, isAgent);
    if (agent !== undefined) agents.add(agent);
    else throw new UsageError(`Usage: backseat-browser uninstall [${agentFlags(knownAgents)}]`);
  }
  return agents.size === 0 ? undefined : [...agents];
}

function homeDirectory(): string {
  return homeDirectoryOf(process.env);
}

async function runInstall(args: string[]): Promise<void> {
  const [{ currentHost }, { BROWSERS, installNativeHost, isSupportedBrowser, nativeHostBrowsers, runningProfiles }, { runningCliPath }] = await Promise.all([
    import('./helper-layout.js'),
    import('./install-native-host.js'),
    import('./version.js'),
  ]);
  let browser: SupportedBrowser | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--browser') {
      const value = args[index + 1];
      if (!isSupportedBrowser(value)) throw new UsageError(`--browser must be ${BROWSERS.join(', ')}`);
      browser = value;
      index += 1;
    } else if (argument?.startsWith('--browser=')) {
      const value = argument.slice('--browser='.length);
      if (!isSupportedBrowser(value)) throw new UsageError(`--browser must be ${BROWSERS.join(', ')}`);
      browser = value;
    } else {
      throw new UsageError(`Usage: backseat-browser native-host install [--browser ${BROWSERS.join('|')}]`);
    }
  }

  const host = currentHost();
  // Without --browser, every browser found gets the native host, and so does the profile folder of any browser running with its own.
  const { browsers, found } = await nativeHostBrowsers(browser, host);
  if (!found) process.stderr.write('No supported browser installation found; installing for Chromium. Use --browser to choose another.\n');
  const profiles = await runningProfiles(host);
  const skipped = (entry: { manifestPath: string }, reason: string): void => void process.stderr.write(`Skipped the browser link: ${entry.manifestPath} (${reason})\n`);
  const written = await installNativeHost({ browsers, host, cliPath: runningCliPath(), profiles, skipped });
  for (const manifest of written) process.stdout.write(`${manifest}\n`);
  // As setup: with no browser link written the browser cannot find the helper.
  if (written.length === 0) process.exitCode = 1;
}

/** The port the user asked for with --port or BACKSEAT_BROWSER_PORT, or undefined when neither was given. */
function daemonPort(args: string[]): number | undefined {
  let value = process.env.BACKSEAT_BROWSER_PORT?.trim();
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--port') {
      const next = args[index + 1];
      if (next === undefined || next.startsWith('--')) throw new UsageError('--port requires a number');
      value = next;
      index += 1;
    } else if (argument?.startsWith('--port=')) {
      value = argument.slice('--port='.length);
    } else {
      throw new UsageError('Usage: backseat-browser daemon [--port 1-65535]');
    }
  }
  if (value === undefined || value === '') return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new UsageError('Port must be 1-65535');
  return port;
}

class UsageError extends Error {}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === '') return false;
  if (HELPER_VERSION !== undefined) return true;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
