import { randomBytes } from 'node:crypto';
import {
  access,
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
  constants as fsConstants,
} from 'node:fs/promises';
import path, { dirname } from 'node:path';

import { SETUP_AGENTS, isSetupAgent, type SetupAgent } from '@backseat-browser/protocol';

import { candidateNames, pathDirectories } from './agents/locate.js';
import { spawnCommand, stopProcess } from './agents/process.js';
import { pathsOf, type Platform } from './helper-layout.js';
import {
  CLAUDE_SERVER_NAME,
  CODEX_SERVER_NAME,
  addCodexServer,
  addJsonServer,
  codexServerArgs,
  ensureCodexToolTimeout,
  findCodexServerRange,
  hasJsonServer,
  jsonServerArgs,
  removeCodexServer,
  removeJsonServer,
  type JsonConfigFormat,
  type McpCommand,
} from './install-config.js';

export type Agent = SetupAgent;
export type InstallMethod = 'cli' | 'file';

export const AGENTS: readonly Agent[] = SETUP_AGENTS;
export const isAgent = isSetupAgent;

export interface InstallAgentOptions {
  agent: Agent;
  home: string;
  env: NodeJS.ProcessEnv;
  server: McpCommand;
  platform?: NodeJS.Platform;
  /** Optional resolved CLI path when the caller located it outside PATH (e.g. desktop native-host daemon). */
  executable?: string | undefined;
}

export interface UninstallAgentOptions {
  agent: Agent;
  home: string;
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  executable?: string | undefined;
}

export interface AgentInstallResult {
  agent: Agent;
  configPath: string;
  method: InstallMethod;
}

export interface AgentUninstallResult {
  agent: Agent;
  configPath: string;
  method: InstallMethod;
  removed: boolean;
}

export interface AgentDetectOptions {
  find?: (name: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  exists?: (path: string) => Promise<boolean>;
  platform?: NodeJS.Platform;
}

interface AgentSpec {
  id: Agent;
  name: string;
  format: 'codex' | JsonConfigFormat;
  /** CLI executable used for `mcp add` / `mcp remove`, when the client has one. */
  mcpCli?: 'claude' | 'codex';
  /** CLI executables whose presence on PATH indicates this client is installed. */
  executables: readonly string[];
  configPath: (home: string, env: NodeJS.ProcessEnv, platform: Platform) => string;
  /** Files or directories whose presence indicates this client is installed. */
  detectPaths: (home: string, env: NodeJS.ProcessEnv, platform: Platform) => string[];
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function toPlatform(platform: NodeJS.Platform = process.platform): Platform {
  return platform === 'win32' || platform === 'darwin' ? platform : 'linux';
}

function appDataDir(home: string, env: NodeJS.ProcessEnv, platform: Platform): string {
  const p = pathsOf({ platform });
  if (platform === 'darwin') return p.join(home, 'Library', 'Application Support');
  if (platform === 'win32') return nonEmpty(env.APPDATA) ?? p.join(home, 'AppData', 'Roaming');
  return nonEmpty(env.XDG_CONFIG_HOME) ?? p.join(home, '.config');
}

function xdgConfigDir(home: string, env: NodeJS.ProcessEnv, platform: Platform): string {
  const p = pathsOf({ platform });
  return nonEmpty(env.XDG_CONFIG_HOME) ?? p.join(home, '.config');
}

function macAppPaths(home: string, appName: string, platform: Platform): string[] {
  if (platform !== 'darwin') return [];
  const p = pathsOf({ platform });
  return [p.join(home, 'Applications', appName), `/Applications/${appName}`];
}

const AGENT_SPECS: Record<Agent, AgentSpec> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    format: 'claude',
    mcpCli: 'claude',
    executables: ['claude'],
    configPath: (home, env, platform) => {
      const p = pathsOf({ platform });
      const dir = nonEmpty(env.CLAUDE_CONFIG_DIR);
      return p.join(dir ?? home, '.claude.json');
    },
    detectPaths: (home, env, platform) => {
      const p = pathsOf({ platform });
      const dir = nonEmpty(env.CLAUDE_CONFIG_DIR);
      return [dir ?? p.join(home, '.claude'), p.join(dir ?? home, '.claude.json')];
    },
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    format: 'codex',
    mcpCli: 'codex',
    executables: ['codex'],
    configPath: (home, env, platform) => {
      const p = pathsOf({ platform });
      const dir = nonEmpty(env.CODEX_HOME) ?? p.join(home, '.codex');
      return p.join(dir, 'config.toml');
    },
    detectPaths: (home, env, platform) => {
      const p = pathsOf({ platform });
      const dir = nonEmpty(env.CODEX_HOME) ?? p.join(home, '.codex');
      return [dir, p.join(dir, 'config.toml')];
    },
  },
  'claude-desktop': {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    format: 'mcpServers',
    executables: [],
    configPath: (home, env, platform) => {
      const p = pathsOf({ platform });
      return p.join(appDataDir(home, env, platform), 'Claude', 'claude_desktop_config.json');
    },
    detectPaths: (home, env, platform) => {
      const p = pathsOf({ platform });
      return [p.join(appDataDir(home, env, platform), 'Claude'), ...macAppPaths(home, 'Claude.app', platform)];
    },
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    format: 'mcpServers',
    executables: ['cursor'],
    configPath: (home, _env, platform) => pathsOf({ platform }).join(home, '.cursor', 'mcp.json'),
    detectPaths: (home, _env, platform) => [
      pathsOf({ platform }).join(home, '.cursor'),
      ...macAppPaths(home, 'Cursor.app', platform),
    ],
  },
  windsurf: {
    id: 'windsurf',
    name: 'Windsurf',
    format: 'mcpServers',
    executables: ['windsurf'],
    configPath: (home, _env, platform) => pathsOf({ platform }).join(home, '.codeium', 'windsurf', 'mcp_config.json'),
    detectPaths: (home, _env, platform) => [
      pathsOf({ platform }).join(home, '.codeium', 'windsurf'),
      ...macAppPaths(home, 'Windsurf.app', platform),
    ],
  },
  vscode: {
    id: 'vscode',
    name: 'VS Code',
    format: 'vscode',
    executables: ['code'],
    configPath: (home, env, platform) => {
      const p = pathsOf({ platform });
      return p.join(appDataDir(home, env, platform), 'Code', 'User', 'mcp.json');
    },
    detectPaths: (home, env, platform) => {
      const p = pathsOf({ platform });
      return [
        p.join(appDataDir(home, env, platform), 'Code', 'User'),
        ...macAppPaths(home, 'Visual Studio Code.app', platform),
      ];
    },
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    format: 'opencode',
    executables: ['opencode'],
    configPath: (home, env, platform) => {
      const p = pathsOf({ platform });
      return p.join(xdgConfigDir(home, env, platform), 'opencode', 'opencode.json');
    },
    detectPaths: (home, env, platform) => {
      const p = pathsOf({ platform });
      return [p.join(xdgConfigDir(home, env, platform), 'opencode')];
    },
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini CLI',
    format: 'mcpServers',
    executables: ['gemini'],
    configPath: (home, _env, platform) => pathsOf({ platform }).join(home, '.gemini', 'settings.json'),
    detectPaths: (home, _env, platform) => [pathsOf({ platform }).join(home, '.gemini', 'settings.json')],
  },
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    format: 'mcpServers',
    executables: ['agy', 'antigravity'],
    configPath: (home, _env, platform) => pathsOf({ platform }).join(home, '.gemini', 'antigravity', 'mcp_config.json'),
    detectPaths: (home, _env, platform) => [pathsOf({ platform }).join(home, '.gemini', 'antigravity')],
  },
  // T3 Code gives the servers in its settings to every agent it runs (Settings → Tools), including those it starts
  // with a config folder of their own, such as Antigravity, which never read the user configs above.
  t3: {
    id: 't3',
    name: 'T3 Code',
    format: 'mcpServers',
    executables: ['t3'],
    configPath: (home, env, platform) => pathsOf({ platform }).join(t3HomeOf(home, env, platform), 'userdata', 'settings.json'),
    detectPaths: (home, env, platform) => [pathsOf({ platform }).join(t3HomeOf(home, env, platform), 'userdata')],
  },
};

/** T3 Code's home folder: `T3CODE_HOME`, or `~/.t3`. */
function t3HomeOf(home: string, env: NodeJS.ProcessEnv, platform: Platform): string {
  return nonEmpty(env.T3CODE_HOME) ?? pathsOf({ platform }).join(home, '.t3');
}

/**
 * The command one agent's entry runs: the MCP command with `--agent <id>`, so the helper knows which agent's entry
 * started it. Clients keep one server per name, so an entry with other arguments (T3 Code's, an older one without the
 * flag) replaces this one rather than adding a second.
 */
export function agentServer(agent: Agent, server: McpCommand): McpCommand {
  return { command: server.command, args: [...server.args, '--agent', agent] };
}

export async function installAgent(options: InstallAgentOptions): Promise<AgentInstallResult> {
  const spec = AGENT_SPECS[options.agent];
  const server = agentServer(options.agent, options.server);
  const configPath = agentConfigPath(options.agent, options.home, options.env, options.platform);
  const executable =
    spec.mcpCli === undefined
      ? undefined
      : (options.executable ?? (await executableOnPath(spec.mcpCli, options.env, options.platform)));
  if (executable === undefined || spec.mcpCli === undefined) {
    await editAgentConfig(options.agent, configPath, server, 'install');
    return { agent: options.agent, configPath, method: 'file' };
  }

  if (await hasAgentServer(options.agent, configPath)) {
    await removeAgentWithCli(spec.mcpCli, executable, options.env);
  }
  await addAgentWithCli(spec.mcpCli, executable, server, options.env);
  if (!(await hasAgentServer(options.agent, configPath))) {
    throw new Error(`${spec.name} did not write backseat-browser to ${configPath}`);
  }
  if (spec.mcpCli === 'codex') await setCodexToolTimeout(configPath);
  return { agent: options.agent, configPath, method: 'cli' };
}

export async function uninstallAgent(options: UninstallAgentOptions): Promise<AgentUninstallResult> {
  const spec = AGENT_SPECS[options.agent];
  const configPath = agentConfigPath(options.agent, options.home, options.env, options.platform);
  const executable =
    spec.mcpCli === undefined
      ? undefined
      : (options.executable ?? (await executableOnPath(spec.mcpCli, options.env, options.platform)));
  const present = await hasAgentServer(options.agent, configPath);
  if (executable !== undefined && spec.mcpCli !== undefined) {
    if (present) await removeAgentWithCli(spec.mcpCli, executable, options.env);
    return { agent: options.agent, configPath, method: 'cli', removed: present };
  }

  const removed = await editAgentConfig(options.agent, configPath, undefined, 'uninstall');
  return { agent: options.agent, configPath, method: 'file', removed };
}

/** Where the agent keeps its user MCP config. */
export function agentConfigPath(
  agent: Agent,
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  return AGENT_SPECS[agent].configPath(home, env, toPlatform(platform));
}

export function agentName(agent: Agent): string {
  return AGENT_SPECS[agent].name;
}

export async function agentInstallMethod(
  agent: Agent,
  env: NodeJS.ProcessEnv,
): Promise<InstallMethod> {
  const cli = AGENT_SPECS[agent].mcpCli;
  if (cli === undefined) return 'file';
  return (await executableOnPath(cli, env)) === undefined ? 'file' : 'cli';
}

/** True when this agent's CLI executable, app bundle, or config directory/file is present on this machine. */
export async function isAgentFound(
  agent: Agent,
  home: string,
  env: NodeJS.ProcessEnv,
  options: AgentDetectOptions = {},
): Promise<boolean> {
  const spec = AGENT_SPECS[agent];
  const find = options.find ?? ((name: string, env: NodeJS.ProcessEnv) => executableOnPath(name, env, options.platform));
  const exists = options.exists ?? fileExists;
  const platform = toPlatform(options.platform);

  for (const executable of spec.executables) {
    if ((await find(executable, env)) !== undefined) return true;
  }
  for (const path of spec.detectPaths(home, env, platform)) {
    if (await exists(path)) return true;
  }
  return false;
}

export async function findAgents(
  home: string,
  env: NodeJS.ProcessEnv,
  options: AgentDetectOptions = {},
): Promise<Agent[]> {
  const found: Agent[] = [];
  for (const agent of AGENTS) {
    if (await isAgentFound(agent, home, env, options)) {
      found.push(agent);
    }
  }
  return found;
}

async function editAgentConfig(
  agent: Agent,
  configPath: string,
  server: McpCommand | undefined,
  action: 'install' | 'uninstall',
): Promise<boolean> {
  const spec = AGENT_SPECS[agent];
  const source = await readOptional(configPath);
  const current = source ?? '';
  let updated: string;
  if (spec.format === 'codex') {
    updated =
      action === 'install'
        ? addCodexServer(current, requireServer(server))
        : removeCodexServer(current);
  } else {
    updated =
      action === 'install'
        ? addJsonServer(current, requireServer(server), spec.format, spec.name)
        : removeJsonServer(current, spec.format, spec.name);
  }
  if (updated === current && (source !== undefined || updated === '')) return false;
  await writeConfig(configPath, updated);
  return action === 'uninstall';
}

/** True when the agent's user config already holds the `backseat-browser` MCP entry. It reads the file; it starts no agent command. */
export async function hasAgentServer(agent: Agent, configPath: string): Promise<boolean> {
  return (await agentEntry(agent, configPath)) !== undefined;
}

/**
 * The agent's `backseat-browser` entry as far as setup needs it, or `undefined` when there is none. `tagged` is true when
 * the entry's arguments hold `--agent <this agent's id>`: an entry from an older setup lacks it, and sessions from most
 * agents then cannot be told from other clients. It reads the file; it starts no agent command.
 */
export async function agentEntry(agent: Agent, configPath: string): Promise<{ tagged: boolean } | undefined> {
  const spec = AGENT_SPECS[agent];
  const source = await readOptional(configPath);
  if (source === undefined) return undefined;
  if (!(spec.format === 'codex' ? findCodexServerRange(source) !== undefined : hasJsonServer(source, spec.format, spec.name))) return undefined;
  const args = spec.format === 'codex' ? codexServerArgs(source) : jsonServerArgs(source, spec.format, spec.name);
  return { tagged: args?.some((arg, index) => arg === '--agent' && args[index + 1] === agent) ?? false };
}

/** `codex mcp add` takes no timeout option, so the key goes into the table it wrote, and nothing else in the file changes. */
async function setCodexToolTimeout(configPath: string): Promise<void> {
  const source = await readOptional(configPath);
  if (source === undefined) return;
  const updated = ensureCodexToolTimeout(source);
  if (updated !== source) await writeConfig(configPath, updated);
}

async function addAgentWithCli(
  cli: 'claude' | 'codex',
  executable: string,
  server: McpCommand,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const args =
    cli === 'claude'
      ? ['mcp', 'add', '--scope', 'user', CLAUDE_SERVER_NAME, '--', server.command, ...server.args]
      : ['mcp', 'add', CODEX_SERVER_NAME, '--', server.command, ...server.args];
  await runCommand(executable, args, env);
}

async function removeAgentWithCli(
  cli: 'claude' | 'codex',
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const args =
    cli === 'claude'
      ? ['mcp', 'remove', '--scope', 'user', CLAUDE_SERVER_NAME]
      : ['mcp', 'remove', CODEX_SERVER_NAME];
  await runCommand(executable, args, env);
}

const AGENT_CLI_TIMEOUT_MS = 30_000;

export async function executableOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const candidates = candidateNames(name, env, platform);
  for (const directory of pathDirectories(env, platform)) {
    for (const candidateName of candidates) {
      const candidate = p.join(directory, candidateName);
      try {
        await access(candidate, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {
        // Keep looking for another PATH entry.
      }
    }
  }
  return undefined;
}

async function runCommand(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawnCommand(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== undefined) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      const error = new Error(`${executable} ${args.join(' ')} did not finish within ${AGENT_CLI_TIMEOUT_MS / 1_000} seconds`);
      void stopProcess(child, 2_000).finally(() => finish(error));
    }, AGENT_CLI_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (error) => finish(error));
    child.once('close', (code) => {
      if (code === 0) finish();
      else {
        const details = stderr.trim() || stdout.trim();
        finish(new Error(`${executable} ${args.join(' ')} exited ${code ?? 'without a status'}${details ? `: ${details}` : ''}`));
      }
    });
  });
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) return undefined;
    throw error;
  }
}

async function writeConfig(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let mode = 0o600;
  try {
    mode = (await stat(path)).mode & 0o777;
  } catch {
    // A new agent config is private to the user.
  }
  try {
    await writeFile(temporary, content, { mode });
    await chmod(temporary, mode);
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === code;
}

function requireServer(server: McpCommand | undefined): McpCommand {
  if (server === undefined) throw new Error('An MCP server command is required');
  return server;
}
