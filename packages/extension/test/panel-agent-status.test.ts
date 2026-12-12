import { describe, expect, it } from 'vitest';

import { agentStatus, sinceText } from '../entrypoints/sidepanel/lib/agent-status';

const now = new Date(2026, 11, 12, 15, 0, 0).getTime();
const at = (hour: number, minute = 0, day = 12): string => new Date(2026, 11, day, hour, minute).toISOString();

describe('an agent row', () => {
  it('says Connected with the time once a session connected, and to restart until then, for an entry that names its agent', () => {
    expect(agentStatus({ id: 'claude', found: true, registered: true, lastConnectedAt: at(14, 58) }, 'Claude Code', true, now)).toEqual({
      text: 'Connected 2 min ago',
      ready: true,
      add: false,
    });
    expect(agentStatus({ id: 'claude', found: true, registered: true, tagged: true }, 'Claude Code', true, now)).toEqual({
      text: 'Added. Restart Claude Code to use this browser',
      ready: false,
      add: false,
    });
  });

  it('keeps the old text for an entry that does not name its agent and has not connected', () => {
    const ready = { text: 'Sessions you start in Cursor can use this browser', ready: true, add: false };
    expect(agentStatus({ id: 'cursor', found: true, registered: true, tagged: false }, 'Cursor', true, now)).toEqual(ready);
    // A helper that does not report `tagged` at all is treated the same way.
    expect(agentStatus({ id: 'cursor', found: true, registered: true }, 'Cursor', true, now)).toEqual(ready);
    // Any entry with a time says Connected.
    expect(agentStatus({ id: 'cursor', found: true, registered: true, tagged: false, lastConnectedAt: at(14, 58) }, 'Cursor', true, now).text).toBe('Connected 2 min ago');
  });

  it('does not show a time far ahead of the clock as a connection, and keeps one slightly ahead', () => {
    const ahead = (ms: number): string => new Date(now + ms).toISOString();
    const row = (lastConnectedAt: string, tagged: boolean) => agentStatus({ id: 'claude', found: true, registered: true, tagged, lastConnectedAt }, 'Claude Code', true, now);
    expect(row(ahead(4 * 60_000), true)).toEqual({ text: 'Connected just now', ready: true, add: false });
    expect(row(ahead(5 * 60_000 + 1), true)).toEqual({ text: 'Added. Restart Claude Code to use this browser', ready: false, add: false });
    expect(row('2999-01-01T00:00:00.000Z', false)).toEqual({ text: 'Sessions you start in Claude Code can use this browser', ready: true, add: false });
    expect(row('not a time', true).text).toBe('Added. Restart Claude Code to use this browser');
    // Strings an older helper kept because `Date.parse` reads them: not as `toISOString` writes a time.
    expect(row('2026', true).text).toBe('Added. Restart Claude Code to use this browser');
    expect(row('2026-02-31T00:00:00.000Z', true).text).toBe('Added. Restart Claude Code to use this browser');
  });

  it('offers Add for an installed agent without the entry, even one that connected another way', () => {
    expect(agentStatus({ id: 'codex', found: true, registered: false, lastConnectedAt: at(14) }, 'Codex', true, now)).toEqual({
      text: 'Add to use this browser from sessions you start in Codex',
      ready: false,
      add: true,
    });
    expect(agentStatus({ id: 'cursor', found: false, registered: false }, 'Cursor', true, now)).toEqual({ text: 'Not installed', ready: false, add: false });
    expect(agentStatus(undefined, 'Cursor', true, now).text).toBe('Waiting for the helper');
  });

  it('keeps the old text for a helper that does not record connections', () => {
    expect(agentStatus({ id: 'claude', found: true, registered: true }, 'Claude Code', false, now)).toEqual({
      text: 'Sessions you start in Claude Code can use this browser',
      ready: true,
      add: false,
    });
  });
});

describe('the time since', () => {
  it('reads as words', () => {
    expect(sinceText(Date.parse(at(14, 59, 12)) + 30_000, now)).toBe('just now');
    expect(sinceText(Date.parse(at(14, 15)), now)).toBe('45 min ago');
    expect(sinceText(Date.parse(at(14, 0)), now)).toBe('1 hour ago');
    expect(sinceText(Date.parse(at(1, 0)), now)).toBe('14 hours ago');
    expect(sinceText(Date.parse(at(23, 0, 11)), now)).toBe('yesterday');
    expect(sinceText(Date.parse(at(12, 0, 9)), now)).toBe('3 days ago');
    expect(sinceText(now + 60_000, now)).toBe('just now');
  });
});
