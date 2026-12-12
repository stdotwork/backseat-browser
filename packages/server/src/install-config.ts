import { parse as parseToml } from 'smol-toml';

import { tomlString } from './toml.js';

export interface McpCommand {
  command: string;
  args: string[];
}

export const SERVER_NAME = 'backseat-browser';
export const CLAUDE_SERVER_NAME = SERVER_NAME;
export const CODEX_SERVER_NAME = SERVER_NAME;
/**
 * How long Codex waits for one Backseat Browser tool call. Its default is 60 seconds and a browser prompt waits up to 300, so the
 * entry sets 330, as direct runs do (`agents/commands.ts`): longer than Backseat Browser's own 310-second wait, so its error comes first.
 */
export const CODEX_TOOL_TIMEOUT_SEC = 330;

export type JsonConfigFormat = 'claude' | 'mcpServers' | 'vscode' | 'opencode';

interface JsonFormatSpec {
  containerKey: string;
  entry: (server: McpCommand) => Record<string, unknown>;
}

const JSON_FORMATS: Record<JsonConfigFormat, JsonFormatSpec> = {
  claude: {
    containerKey: 'mcpServers',
    entry: (server) => ({
      type: 'stdio',
      command: server.command,
      args: server.args,
      env: {},
    }),
  },
  mcpServers: {
    containerKey: 'mcpServers',
    entry: (server) => ({
      command: server.command,
      args: server.args,
    }),
  },
  vscode: {
    containerKey: 'servers',
    entry: (server) => ({
      type: 'stdio',
      command: server.command,
      args: server.args,
    }),
  },
  opencode: {
    containerKey: 'mcp',
    entry: (server) => ({
      type: 'local',
      command: [server.command, ...server.args],
      enabled: true,
    }),
  },
};

export function addJsonServer(
  source: string,
  server: McpCommand,
  format: JsonConfigFormat,
  clientLabel = 'Agent',
): string {
  const spec = JSON_FORMATS[format];
  const config = parseJsonConfig(source, clientLabel);
  const container = ensureObjectKey(config, spec.containerKey);
  container[SERVER_NAME] = spec.entry(server);
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function removeJsonServer(
  source: string,
  format: JsonConfigFormat,
  clientLabel = 'Agent',
): string {
  const spec = JSON_FORMATS[format];
  const config = parseJsonConfig(source, clientLabel);
  const container = config[spec.containerKey];
  if (!isRecord(container) || !Object.hasOwn(container, SERVER_NAME)) return source;
  delete container[SERVER_NAME];
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function hasJsonServer(
  source: string,
  format: JsonConfigFormat,
  clientLabel = 'Agent',
): boolean {
  const spec = JSON_FORMATS[format];
  const config = parseJsonConfig(source, clientLabel);
  const container = config[spec.containerKey];
  return isRecord(container) && Object.hasOwn(container, SERVER_NAME);
}

/**
 * The arguments the `backseat-browser` entry passes to its command, or `undefined` when there is no entry or its
 * arguments cannot be read. OpenCode keeps the command and its arguments in one list; the others keep `args`.
 */
export function jsonServerArgs(source: string, format: JsonConfigFormat, clientLabel = 'Agent'): string[] | undefined {
  const spec = JSON_FORMATS[format];
  const container = parseJsonConfig(source, clientLabel)[spec.containerKey];
  if (!isRecord(container) || !Object.hasOwn(container, SERVER_NAME)) return undefined;
  const entry = container[SERVER_NAME];
  if (!isRecord(entry)) return undefined;
  const list = format === 'opencode' ? entry.command : entry.args;
  if (!Array.isArray(list) || !list.every((item): item is string => typeof item === 'string')) return undefined;
  return format === 'opencode' ? list.slice(1) : list;
}

export function addClaudeServer(source: string, server: McpCommand): string {
  return addJsonServer(source, server, 'claude', 'Claude Code');
}

export function removeClaudeServer(source: string): string {
  return removeJsonServer(source, 'claude', 'Claude Code');
}

export function parseClaudeConfig(source: string): Record<string, unknown> {
  return parseJsonConfig(source, 'Claude Code');
}

export function parseJsonConfig(source: string, clientLabel = 'Agent'): Record<string, unknown> {
  const parsed: unknown = source.trim() === '' ? {} : JSON.parse(source);
  if (!isRecord(parsed)) throw new Error(`${clientLabel} config must contain a JSON object`);
  return parsed;
}

function ensureObjectKey(config: Record<string, unknown>, key: string): Record<string, unknown> {
  const existing = config[key];
  if (existing === undefined) {
    const created: Record<string, unknown> = {};
    config[key] = created;
    return created;
  }
  if (!isRecord(existing)) throw new Error(`${key} must be an object`);
  return existing;
}

export function addCodexServer(source: string, server: McpCommand): string {
  const eol = lineEnding(source);
  const block = codexServerBlock(server, eol);
  const range = findCodexServerRange(source);
  if (range === undefined) return appendCodexServer(source, block, eol);
  const before = ensureLineEnd(source.slice(0, range.start), eol);
  const after = removeCodexServer(source.slice(range.end));
  return `${before}${block}${ensureBlankLineAfter(after, eol)}`;
}

/**
 * Adds `tool_timeout_sec` to the `backseat-browser` table `codex mcp add` wrote, after its last key, and changes nothing else. A
 * table that already has the key, or no table, comes back as it was.
 */
export function ensureCodexToolTimeout(source: string): string {
  const range = findCodexServerRange(source);
  if (range === undefined) return source;
  const eol = lineEnding(source);
  let inMain = false;
  let insertAt: number | undefined;
  for (const line of scanTomlLines(source.slice(range.start, range.end))) {
    const key = line.inMultiline ? undefined : tableKey(line.text);
    if (key !== undefined) {
      if (inMain) break;
      inMain = key.replace(/["'\s]/g, '') === `mcp_servers.${CODEX_SERVER_NAME}`;
      if (inMain) insertAt = range.start + line.start + line.text.length;
    } else if (inMain) {
      if (line.inMultiline) {
        insertAt = range.start + line.start + line.text.length;
      } else {
        const text = line.text.trim();
        if (/^tool_timeout_sec\s*=/.test(text)) return source;
        if (text !== '' && !text.startsWith('#')) insertAt = range.start + line.start + line.text.length;
      }
    }
  }
  if (insertAt === undefined) return source;
  const before = source.slice(0, insertAt);
  const prefix = before.endsWith('\n') ? '' : eol;
  return `${before}${prefix}tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}${eol}${source.slice(insertAt)}`;
}

/** The `args` of the `[mcp_servers.backseat-browser]` table, or `undefined` when there is none or the table cannot be read. */
export function codexServerArgs(source: string): string[] | undefined {
  const range = findCodexServerRange(source);
  if (range === undefined) return undefined;
  try {
    const servers = (parseToml(source.slice(range.start, range.end)) as Record<string, unknown>).mcp_servers;
    const entry = isRecord(servers) ? servers[CODEX_SERVER_NAME] : undefined;
    const args = isRecord(entry) ? entry.args : undefined;
    return Array.isArray(args) && args.every((item): item is string => typeof item === 'string') ? args : undefined;
  } catch {
    return undefined;
  }
}

export function removeCodexServer(source: string): string {
  let current = source;
  for (;;) {
    const range = findCodexServerRange(current);
    if (range === undefined) return current;
    const before = current.slice(0, range.start);
    const after = current.slice(range.end);
    current = after.length === 0 ? before.replace(/(\r?\n)\1$/, '$1') : `${before}${after}`;
  }
}

function codexServerBlock(server: McpCommand, eol: string): string {
  const args = server.args.map(tomlString).join(', ');
  return `[mcp_servers.${CODEX_SERVER_NAME}]${eol}command = ${tomlString(server.command)}${eol}args = [${args}]${eol}tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}${eol}`;
}

export function findCodexServerRange(source: string): { start: number; end: number } | undefined {
  const lines = scanTomlLines(source);
  const first = lines.findIndex((line) => {
    if (line.inMultiline) return false;
    const key = tableKey(line.text);
    return key !== undefined && isBackseatBrowserHeader(key);
  });
  if (first === -1) return undefined;

  let boundary = lines.length;
  for (let index = first + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.inMultiline) continue;
    const key = tableKey(line.text);
    if (key !== undefined && !isBackseatBrowserHeader(key)) {
      boundary = index;
      while (
        boundary > first + 1 &&
        !(lines[boundary - 1]?.inMultiline ?? false) &&
        (lines[boundary - 1]?.text.trimStart().startsWith('#') ?? false)
      ) {
        boundary -= 1;
      }
      break;
    }
  }

  return {
    start: lines[first]?.start ?? 0,
    end: boundary < lines.length ? (lines[boundary]?.start ?? source.length) : source.length,
  };
}

function lineEnding(source: string): '\r\n' | '\n' {
  return source.includes('\r\n') ? '\r\n' : '\n';
}

function appendCodexServer(source: string, block: string, eol: string): string {
  if (source === '') return block;
  return `${ensureBlankLineBefore(source, eol)}${block}`;
}

function ensureLineEnd(value: string, eol: string): string {
  if (value === '' || value.endsWith('\n')) return value;
  return `${value}${eol}`;
}

function ensureBlankLineBefore(value: string, eol: string): string {
  if (value === '') return '';
  if (value.endsWith('\r\n\r\n') || value.endsWith('\n\n')) return value;
  return value.endsWith('\n') ? `${value}${eol}` : `${value}${eol}${eol}`;
}

function ensureBlankLineAfter(value: string, eol: string): string {
  if (value === '') return '';
  return value.startsWith('\r\n') || value.startsWith('\n') ? value : `${eol}${value}`;
}

type MultilineQuote = '"""' | "'''";

interface TomlLine {
  text: string;
  start: number;
  inMultiline: boolean;
}

function scanTomlLines(source: string): TomlLine[] {
  const raw = linesWithOffsets(source);
  const lines: TomlLine[] = [];
  let multiline: MultilineQuote | undefined;
  for (const entry of raw) {
    lines.push({ text: entry.text, start: entry.start, inMultiline: multiline !== undefined });
    multiline = advanceTomlMultiline(entry.text, multiline);
  }
  return lines;
}

function advanceTomlMultiline(line: string, state: MultilineQuote | undefined): MultilineQuote | undefined {
  let multiline = state;
  let index = 0;
  while (index < line.length) {
    const ch = line[index];
    if (multiline === '"""') {
      if (ch === '\\') {
        index += 2;
        continue;
      }
      if (line.startsWith('"""', index)) {
        let end = index + 3;
        while (end < line.length && line[end] === '"' && end - index < 5) end += 1;
        multiline = undefined;
        index = end;
        continue;
      }
      index += 1;
      continue;
    }
    if (multiline === "'''") {
      if (line.startsWith("'''", index)) {
        let end = index + 3;
        while (end < line.length && line[end] === "'" && end - index < 5) end += 1;
        multiline = undefined;
        index = end;
        continue;
      }
      index += 1;
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', index)) {
      multiline = '"""';
      index += 3;
      continue;
    }
    if (line.startsWith("'''", index)) {
      multiline = "'''";
      index += 3;
      continue;
    }
    if (ch === '"') {
      index += 1;
      while (index < line.length) {
        if (line[index] === '\\') index += 2;
        else if (line[index] === '"') {
          index += 1;
          break;
        } else {
          index += 1;
        }
      }
      continue;
    }
    if (ch === "'") {
      index += 1;
      while (index < line.length) {
        if (line[index] === "'") {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return multiline;
}

function linesWithOffsets(source: string): Array<{ text: string; start: number }> {
  const lines: Array<{ text: string; start: number }> = [];
  let start = 0;
  while (start < source.length) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline + 1;
    lines.push({ text: source.slice(start, end), start });
    start = end;
  }
  return lines;
}

function tableKey(line: string): string | undefined {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('[') || trimmed.startsWith('[[')) return undefined;
  let quote: '"' | "'" | undefined;
  let escaped = false;
  for (let index = 1; index < trimmed.length; index += 1) {
    const character = trimmed[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = undefined;
    } else if (quote === "'") {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ']') {
      return trimmed.slice(1, index).trim();
    } else if (character === '#') {
      return undefined;
    }
  }
  return undefined;
}

function isBackseatBrowserHeader(key: string): boolean {
  return /^(?:"mcp_servers"|'mcp_servers'|mcp_servers)\s*\.\s*(?:"backseat-browser"|'backseat-browser'|backseat-browser)(?:\s*\.|$)/.test(
    key,
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
