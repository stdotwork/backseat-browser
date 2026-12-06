import { homedir } from 'node:os';
import path from 'node:path';

import type { McpCommand } from './install-config.js';

export type Platform = 'linux' | 'darwin' | 'win32';

/** The machine a command runs on. Tests pass their own; the commands pass the real one. */
export interface Host {
  platform: Platform;
  home: string;
  env: NodeJS.ProcessEnv;
}

export function homeDirectoryOf(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const isWindows = platform === 'win32';
  const named = (isWindows ? (env.USERPROFILE ?? env.HOME) : env.HOME)?.trim();
  return named === undefined || named === '' ? homedir() : named;
}

export function currentHost(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Host {
  return { platform: platform === 'win32' || platform === 'darwin' ? platform : 'linux', home: homeDirectoryOf(env, platform), env };
}

/** The path functions of the host's own platform, so Windows paths can be built and checked on any machine. */
export function pathsOf(host: Pick<Host, 'platform'>): typeof path.posix {
  return host.platform === 'win32' ? path.win32 : path.posix;
}

/** Where the installed helper lives: one stable folder per user, outside any checkout or package cache. */
export interface HelperLayout {
  root: string;
  /** The bundled program, `backseat-browser` itself. */
  cli: string;
  /** Starts `cli` with the Node that installed it. Agents' MCP entries point here (on Windows they use Node and `cli`). */
  launcher: string;
  /** The program the browser starts for native messaging. */
  hostLauncher: string;
  /** Marks the folder's `cli.js` as an ES module, so Node versions that do not detect module syntax can run it. */
  packageJson: string;
  /** What setup installed, and every file and registry key it added, so uninstall can remove exactly that. */
  marker: string;
  /** Windows keeps the native host manifest here; the registry points at it. */
  windowsManifest: string;
}

export function helperLayout(host: Host): HelperLayout {
  const p = pathsOf(host);
  let root: string;
  if (host.platform === 'darwin') root = p.join(host.home, 'Library', 'Application Support', 'Backseat Browser');
  else if (host.platform === 'win32') root = p.join(nonEmpty(host.env.LOCALAPPDATA) ?? p.join(host.home, 'AppData', 'Local'), 'Backseat Browser');
  else root = p.join(nonEmpty(host.env.XDG_DATA_HOME) ?? p.join(host.home, '.local', 'share'), 'backseat-browser');
  const script = host.platform === 'win32' ? '.cmd' : '';
  return {
    root,
    cli: p.join(root, 'cli.js'),
    launcher: p.join(root, `backseat-browser${script}`),
    hostLauncher: p.join(root, `native-host${script}`),
    packageJson: p.join(root, 'package.json'),
    marker: p.join(root, 'install.json'),
    windowsManifest: p.join(root, 'com.backseatbrowser.native.json'),
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

/**
 * A launcher script. It runs `cli` with the Node that wrote it and, when that Node is gone (an upgrade moved it), with
 * the first `node` on PATH. The native host launcher passes no arguments on: the browser adds its own.
 */
export function launcherScript(host: Pick<Host, 'platform'>, node: string, cli: string, kind: 'cli' | 'host'): string {
  if (host.platform === 'win32') {
    const rest = kind === 'host' ? 'native-host' : '%*';
    // `(goto) 2>nul` leaves the batch file context before Node starts, so `cmd.exe` never re-reads the `.cmd` file
    // after `uninstall` deletes it (which otherwise prints "The system cannot find the path specified." and exits 1).
    // `%NODE%` is expanded before `endlocal` restores the caller's environment, and Node's own exit code becomes the
    // launcher's exit code without needing `enabledelayedexpansion` (which would strip `!` from arguments).
    return `@echo off\r\nsetlocal\r\nset "NODE=${cmdEscapePercent(node)}"\r\nif not exist "%NODE%" set "NODE=node"\r\n(goto) 2>nul & endlocal & "%NODE%" "${cmdEscapePercent(cli)}" ${rest}\r\n`;
  }
  const rest = kind === 'host' ? 'native-host' : '"$@"';
  return `#!/bin/sh\nNODE=${shellQuote(node)}\n[ -x "$NODE" ] || NODE=node\nexec "$NODE" ${shellQuote(cli)} ${rest}\n`;
}

function cmdEscapePercent(value: string): string {
  return value.replaceAll('%', '%%');
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The command an agent's MCP entry runs. When `cli` is the installed helper it is the launcher on POSIX, so the entry
 * names no Node and no package folder; on Windows MCP clients spawn commands directly without a shell (where Node 20+
 * rejects `.cmd` wrappers with `EINVAL`), so it names Node and the installed `cli.js`. From a checkout it is the
 * running Node and that checkout's built file.
 */
export function mcpCommand(host: Host, cli: string, node: string, installed: boolean): McpCommand {
  if (!installed) return { command: node, args: [cli, 'mcp'] };
  const layout = helperLayout(host);
  return host.platform === 'win32' ? { command: node, args: [layout.cli, 'mcp'] } : { command: layout.launcher, args: ['mcp'] };
}
