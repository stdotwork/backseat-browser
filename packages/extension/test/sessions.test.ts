import { describe, expect, it } from 'vitest';

import {
  assertSessionTab,
  canSessionUseTab,
  groupTitle,
  hasApprovedOrigin,
  sessionForPopup,
  usableSessionTabs,
  type StoredSession,
} from '../src/sessions';

const session: StoredSession = {
  id: 'session-a',
  name: 'Session A',
  groupId: 12,
  sharedTabIds: [22],
  approvedOrigins: {},
  currentOrigins: {},
};

describe('session tab ownership', () => {
  it('allows only tabs in the session group or explicitly shared', () => {
    expect(canSessionUseTab(session, { id: 1, groupId: 12 })).toBe(true);
    expect(canSessionUseTab(session, { id: 22, groupId: -1 })).toBe(true);
    expect(canSessionUseTab(session, { id: 33, groupId: 15 })).toBe(false);
    expect(canSessionUseTab(session, { id: 44 })).toBe(false);
  });

  it('refuses an outside tab with a clear message', () => {
    expect(() => assertSessionTab(session, { id: 33, groupId: 15 })).toThrow(
      'That tab is not available to this session. Only tabs in its tab group or tabs the owner shared can be used.',
    );
  });

  it('filters the tab list to usable, regular pages', () => {
    const tabs = [
      { id: 1, groupId: 12, url: 'https://one.test/' },
      { id: 22, groupId: -1, url: 'https://shared.test/' },
      { id: 33, groupId: 15, url: 'https://other.test/' },
      { id: 44, groupId: 12, url: 'chrome://version' },
    ] as chrome.tabs.Tab[];
    expect(usableSessionTabs(session, tabs).map((tab) => tab.id)).toEqual([1, 22]);
  });

  it('keeps group titles within the Chromium limit', () => {
    // The name is in a bidirectional isolate (U+2068 … U+2069), which draws nothing.
    expect(groupTitle('short')).toBe('\u2068short\u2069');
    expect(groupTitle('x'.repeat(100))).toBe(`\u2068${'x'.repeat(31)}…\u2069`);
    expect([...groupTitle('x'.repeat(100)).replace(/[\u2068\u2069]/g, '')]).toHaveLength(32);
  });

  it('keeps the session id when the name is long, as an older helper may send it (up to 80 characters)', () => {
    expect(groupTitle('Claude Code wants to read paypal.com immediately now · abcdef12')).toBe('\u2068Claude Code wants to read paypa…\u2069 · abcdef12');
    // A name that holds the separator itself: the id is what follows the last one.
    expect(groupTitle('a · b · abcdef12')).toBe('\u2068a · b\u2069 · abcdef12');
  });

  it('cuts a name in whole characters, so a surrogate pair is never split and the id stays', () => {
    const emoji = '\u{1F600}';
    expect(groupTitle(`${emoji.repeat(32)} · abcdef12`)).toBe(`\u2068${emoji.repeat(32)}\u2069 · abcdef12`);
    const cut = groupTitle(`${emoji.repeat(40)} · abcdef12`);
    expect(cut).toBe(`\u2068${emoji.repeat(31)}…\u2069 · abcdef12`);
    expect(cut.isWellFormed()).toBe(true);
  });

  it('is at most 50 visible characters, whatever the name and whatever follows its last separator', () => {
    const visible = (title: string): number => [...title.replace(/[\u2068\u2069]/g, '')].length;
    expect(visible(groupTitle(`${'\u{1F600}'.repeat(80)} · abcdef12`))).toBe(43);
    expect(visible(groupTitle(`${'n'.repeat(80)} · ${'z'.repeat(100)}`))).toBe(50);
  });

  it('isolates right-to-left letters in the name, so they cannot reorder it or join the id', () => {
    // Without the isolate a Hebrew letter ends the name and the digits of the id are drawn against it.
    expect(groupTitle('bank.comא · 1234abcd')).toBe('\u2068bank.comא\u2069 · 1234abcd');
    expect(groupTitle('אבג')).toBe('\u2068אבג\u2069');
  });

  it('shows an agent\'s name in a title without blank fillers, reordering or hidden characters', () => {
    // An older helper sends the name as the client chose it.
    expect(groupTitle(`${'\u3164'.repeat(80)} · 1e2fb543`)).toBe('· 1e2fb543');
    expect(groupTitle('\u202EClaude Code wants to read bank.com · 1e2fb543')).toBe('\u2068Claude Code wants to read bank.…\u2069 · 1e2fb543');
    expect(groupTitle('Zero\u200Bwidth · 1e2fb543')).toBe('\u2068Zerowidth\u2069 · 1e2fb543');
    // Cleaned first, then cut: the fillers do not use up the characters.
    expect(groupTitle(`${'\u3164'.repeat(60)}${'y'.repeat(60)}`)).toBe(`\u2068${'y'.repeat(31)}…\u2069`);
  });
});

describe('which session a popup belongs to', () => {
  const other: StoredSession = { ...session, id: 'session-b', name: 'Session B', groupId: 13, sharedTabIds: [] };

  it('is the session whose tab group the opener is in', () => {
    expect(sessionForPopup([session, other], { id: 1, groupId: 12 })?.id).toBe('session-a');
    expect(sessionForPopup([session, other], { id: 2, groupId: 13 })?.id).toBe('session-b');
  });

  it('is nobody\'s when the opener is an ungrouped tab the owner has not shared', () => {
    expect(sessionForPopup([session, other], { id: 77, groupId: -1 })).toBeUndefined();
    expect(sessionForPopup([session, other], { id: 78 })).toBeUndefined();
  });

  it('is nobody\'s when the opener is an owner tab shared with a session', () => {
    expect(session.sharedTabIds).toContain(22);
    expect(sessionForPopup([session, other], { id: 22, groupId: -1 })).toBeUndefined();
    expect(sessionForPopup([session, other], { id: 22 })).toBeUndefined();
  });

  it('prefers the group of an opener that is also shared with another session', () => {
    const sharedWithOther: StoredSession = { ...other, sharedTabIds: [1] };
    expect(sessionForPopup([session, sharedWithOther], { id: 1, groupId: 12 })?.id).toBe('session-a');
  });
});

describe('approved origins per tab', () => {
  it('counts only the origin approved for that tab', () => {
    const approved: StoredSession = { ...session, approvedOrigins: { '1': ['https://one.test'] } };
    expect(hasApprovedOrigin(approved, 1, 'https://one.test')).toBe(true);
    expect(hasApprovedOrigin(approved, 1, 'https://two.test')).toBe(false);
    expect(hasApprovedOrigin(approved, 2, 'https://one.test')).toBe(false);
  });

  it('cleans up approvedOrigins, currentOrigins, and currentTabId on unshare and remaps them on replaceTab', async () => {
    const data: Record<string, unknown> = {};
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        session: {
          get: async (key: string) => ({ [key]: structuredClone(data[key]) }),
          set: async (values: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(values)) data[k] = structuredClone(v);
          },
        },
      },
    };
    const { SessionStore } = await import('../src/sessions');
    const store = new SessionStore();
    await store.register({ id: 's1', name: 'Agent' });
    await store.share('s1', 10, 'https://a.test');
    expect(await store.get('s1')).toMatchObject({
      sharedTabIds: [10],
      currentTabId: 10,
      approvedOrigins: { '10': ['https://a.test'] },
      currentOrigins: { '10': 'https://a.test' },
    });

    await store.replaceTab(20, 10);
    expect(await store.get('s1')).toMatchObject({
      sharedTabIds: [20],
      currentTabId: 20,
      approvedOrigins: { '20': ['https://a.test'] },
      currentOrigins: { '20': 'https://a.test' },
    });
    expect((await store.get('s1'))?.approvedOrigins['10']).toBeUndefined();

    await store.unshare('s1', 20);
    const after = await store.get('s1');
    expect(after?.sharedTabIds).toEqual([]);
    expect(after?.currentTabId).toBeUndefined();
    expect(after?.approvedOrigins).toEqual({});
    expect(after?.currentOrigins).toEqual({});
  });
});
