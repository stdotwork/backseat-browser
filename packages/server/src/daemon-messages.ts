import {
  AGENT_NAME_MAX,
  cleanName,
  plainName,
  PROTOCOL_VERSION,
  type BrowserMessage,
  type ClaimFileProblem,
  type ControlResponse,
  type ToolSession,
} from '@backseat-browser/protocol';
import type { RawData, WebSocket } from 'ws';

import { CLAIM_FILE_PROBLEMS } from './agents/claim-file.js';

const MAX_CLAIM_FILE_PATH = 4_096;

export function parseClaimFileProblem(value: unknown): { file: string; problem: ClaimFileProblem } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { file, problem } = value as Record<string, unknown>;
  if (typeof file !== 'string' || file === '' || file.length > MAX_CLAIM_FILE_PATH) return undefined;
  if (typeof problem !== 'string' || !CLAIM_FILE_PROBLEMS.has(problem)) return undefined;
  return { file, problem: problem as ClaimFileProblem };
}

export function isBrowserMessage(value: unknown): value is BrowserMessage {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.protocolVersion === PROTOCOL_VERSION &&
    (candidate.type === 'browser.hello' ||
      candidate.type === 'browser.ping' ||
      candidate.type === 'browser.pong' ||
      candidate.type === 'browser.tabCount' ||
      candidate.type === 'browser.tabClosed' ||
      candidate.type === 'browser.promptOpened' ||
      candidate.type === 'browser.promptClosed' ||
      (candidate.type === 'browser.daemonRequest' && typeof candidate.requestId === 'string' && typeof candidate.method === 'string') ||
      (candidate.type === 'browser.response' && typeof candidate.requestId === 'string' && typeof candidate.ok === 'boolean'))
  );
}

export function isOtherProtocolVersion(value: unknown): boolean {
  return otherProtocolVersion(value) !== undefined;
}

/** The protocol version a message carries when it is not this daemon's own. */
export function otherProtocolVersion(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const version = (value as Record<string, unknown>).protocolVersion;
  return typeof version === 'number' && version !== PROTOCOL_VERSION ? version : undefined;
}

export function isControlRequest(value: unknown): value is {
  type: 'control.request';
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  method: string;
  clientName?: unknown;
  claim?: unknown;
  claimFileProblem?: unknown;
  pid?: unknown;
  agent?: unknown;
  session?: unknown;
  params?: unknown;
  promptId?: unknown;
  decision?: unknown;
} {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.type === 'control.request' &&
    candidate.protocolVersion === PROTOCOL_VERSION &&
    typeof candidate.requestId === 'string' &&
    typeof candidate.method === 'string'
  );
}

/** A session's name: the client's name as `plainName` cuts it to `AGENT_NAME_MAX` characters, then a short id. The side panel and the tab group show it. */
export function makeSessionName(clientName: string, id: string): string {
  const base = plainName(visibleClientName(clientName), AGENT_NAME_MAX) || 'MCP client';
  return `${base} · ${id.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'session'}`;
}

/**
 * An MCP client's self-reported name, safe to show and store: cleaned as an element's name is (`cleanName`: one line, no
 * control, format, bidirectional or default-ignorable characters such as the Hangul fillers, no quote marks), at most 80
 * characters, '' when nothing is left. The client picks it, so it can be anything; a session's name is cut shorter.
 */
export function visibleClientName(clientName: string): string {
  return [...cleanName(clientName)].slice(0, 80).join('').trim();
}

export function validSession(value: unknown): ToolSession | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || candidate.id === '' || candidate.id.length > 128) return undefined;
  if (typeof candidate.name !== 'string' || candidate.name === '' || candidate.name.length > 160) return undefined;
  return { id: candidate.id, name: candidate.name };
}

export function sendControlError(webSocket: WebSocket, requestId: string | null, error: string): void {
  const response: ControlResponse = {
    type: 'control.response',
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    ok: false,
    error,
  };
  webSocket.send(JSON.stringify(response));
}

export function parseJson(data: RawData): unknown {
  try {
    return JSON.parse(data.toString());
  } catch {
    return null;
  }
}
