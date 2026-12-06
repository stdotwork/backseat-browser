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
import path, { dirname, join } from 'node:path';

import { candidateNames, pathDirectories } from './agents/locate.js';
import { spawnCommand, stopProcess } from './agents/process.js';
import {
  CLAUDE_SERVER_NAME,
  CODEX_SERVER_NAME,
  addClaudeServer,
  addCodexServer,
  ensureCodexToolTimeout,
  findCodexServerRange,
  isRecord,
  parseClaudeConfig,
  removeClaudeServer,
  removeCodexServer,
  type McpCommand,
} from './install-config.js';

export type Agent = 'claude' | 'codex';
export type InstallMethod = 'cli' | 'file';

export interface InstallAgentOptions {
  agent: Agent;
  home: string;
  env: NodeJS.ProcessEnv;
  server: McpCommand;
  /** Optional resolved CLI path when the caller located it outside PATH (e.g. desktop native-host daemon). */
  executable?: string | undefined;
}

export interface UninstallAgentOptions {
  agent: Agent;
  home: string;
  env: NodeJS.ProcessEnv;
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

const AGENTS: readonly Agent[] = ['claude', 'codex'];
export async function installAgent(options: InstallAgentOptions): Promise<AgentInstallResult> {
  const configPath = agentConfigPath(options.agent, options.home, options.env);
  const executable = options.executable ?? (await executableOnPath(options.agent, options.env));
  if (executable === undefined) {
    await editAgentConfig(options.agent, configPath, options.server, 'install');
    return { agent: options.agent, configPath, method: 'file' };
  }

  if (await hasAgentServer(options.agent, configPath)) {
    await removeAgentWithCli(options.agent, executable, options.env);
  }
  await addAgentWithCli(options.agent, executable, options.server, options.env);
  if (!(await hasAgentServer(options.agent, configPath))) {
    throw new Error(`${agentName(options.agent)} did not write backseat-browser to ${configPath}`);
  }
  if (options.agent === 'codex') await setCodexToolTimeout(configPath);
  return { agent: options.agent, configPath, method: 'cli' };
}

export async function uninstallAgent(options: UninstallAgentOptions): Promise<AgentUninstallResult> {
  const configPath = agentConfigPath(options.agent, options.home, options.env);
  const executable = options.executable ?? (await executableOnPath(options.agent, options.env));
  const present = await hasAgentServer(options.agent, configPath);
  if (executable !== undefined) {
    if (present) await removeAgentWithCli(options.agent, executable, options.env);
    return { agent: options.agent, configPath, method: 'cli', removed: present };
  }

  const removed = await editAgentConfig(options.agent, configPath, undefined, 'uninstall');
  return { agent: options.agent, configPath, method: 'file', removed };
}

/**
 * Where the agent keeps its user config.
 * Claude Code uses `CLAUDE_CONFIG_DIR` when set and non-empty, else `~`.
 * Codex uses `CODEX_HOME` when set and non-empty, else `~/.codex`.
 */
export function agentConfigPath(agent: Agent, home: string, env: NodeJS.ProcessEnv): string {
  if (agent === 'claude') {
    const claudeDir = env.CLAUDE_CONFIG_DIR?.trim();
    return join(claudeDir === undefined || claudeDir === '' ? home : claudeDir, '.claude.json');
  }
  const codexHome = env.CODEX_HOME?.trim();
  return join(codexHome === undefined || codexHome === '' ? join(home, '.codex') : codexHome, 'config.toml');
}

export function agentName(agent: Agent): string {
  return agent === 'claude' ? 'Claude Code' : 'Codex';
}

export async function agentInstallMethod(
  agent: Agent,
  env: NodeJS.ProcessEnv,
): Promise<InstallMethod> {
  return (await executableOnPath(agent, env)) === undefined ? 'file' : 'cli';
}

export async function findAgents(home: string, env: NodeJS.ProcessEnv): Promise<Agent[]> {
  const found: Agent[] = [];
  for (const agent of AGENTS) {
    if ((await executableOnPath(agent, env)) !== undefined || (await fileExists(agentConfigPath(agent, home, env)))) {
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
  const source = await readOptional(configPath);
  const current = source ?? '';
  let updated: string;
  if (agent === 'claude') {
    updated =
      action === 'install'
        ? addClaudeServer(current, requireServer(server))
        : removeClaudeServer(current);
  } else {
    updated =
      action === 'install'
        ? addCodexServer(current, requireServer(server))
        : removeCodexServer(current);
  }
  if (updated === current && (source !== undefined || updated === '')) return false;
  await writeConfig(configPath, updated);
  return action === 'uninstall';
}

/** True when the agent's user config already holds the `backseat-browser` MCP entry. It reads the file; it starts no agent command. */
export async function hasAgentServer(agent: Agent, configPath: string): Promise<boolean> {
  const source = await readOptional(configPath);
  if (source === undefined) return false;
  if (agent === 'claude') {
    const config = parseClaudeConfig(source);
    return isRecord(config.mcpServers) && Object.hasOwn(config.mcpServers, CLAUDE_SERVER_NAME);
  }
  return findCodexServerRange(source) !== undefined;
}

/** `codex mcp add` takes no timeout option, so the key goes into the table it wrote, and nothing else in the file changes. */
async function setCodexToolTimeout(configPath: string): Promise<void> {
  const source = await readOptional(configPath);
  if (source === undefined) return;
  const updated = ensureCodexToolTimeout(source);
  if (updated !== source) await writeConfig(configPath, updated);
}

async function addAgentWithCli(
  agent: Agent,
  executable: string,
  server: McpCommand,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const args =
    agent === 'claude'
      ? ['mcp', 'add', '--scope', 'user', CLAUDE_SERVER_NAME, '--', server.command, ...server.args]
      : ['mcp', 'add', CODEX_SERVER_NAME, '--', server.command, ...server.args];
  await runCommand(executable, args, env);
}

async function removeAgentWithCli(
  agent: Agent,
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const args =
    agent === 'claude'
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
