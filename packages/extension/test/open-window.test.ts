import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { initCdp } from '../src/cdp';
import { ClaimStore } from '../src/claims';
import { SessionStore } from '../src/sessions';
import { openSessionTab } from '../src/tabs';
import { FakeBrowser } from './fake-browser';

vi.mock('../src/settle', () => ({
  sleep: async () => undefined,
  settlePage: async () => ({ settled: true, timedOut: false, elapsedMs: 0 }),
}));

const browser = new FakeBrowser();

beforeAll(() => {
  browser.install();
  initCdp();
});

// A fresh stand-in each time, so the group one test makes is not found by the next, which would skip making a group.
beforeEach(() => {
  browser.reset();
  browser.install();
});

/** Opens a page for a session the way `tabs open`, `tabs goto` in an empty session and `read {url}` do. */
async function open(): Promise<{ tabId: number; windowId: number | undefined; grouped: boolean }> {
  const sessions = new SessionStore();
  await sessions.register({ id: 's', name: 'Agent' });
  const session = await sessions.get('s');
  if (session === undefined) throw new Error('not registered');
  const { tabId } = await openSessionTab(session, 'http://a.test/page', sessions, new ClaimStore());
  const tab = browser.tabs.get(tabId);
  return { tabId, windowId: tab?.windowId, grouped: (tab?.groupId ?? -1) !== -1 };
}

describe('the window a session tab opens in', () => {
  it('is the last focused window when that is a normal window', async () => {
    const second = browser.addWindow('normal', true);
    expect(await open()).toMatchObject({ windowId: second, grouped: true });
  });

  it('is a normal window, and not the popup the browser last focused, so the tab can join the session group', async () => {
    browser.addWindow('popup', true);
    const { windowId, grouped } = await open();
    expect(browser.windowType(windowId ?? -1)).toBe('normal');
    expect(grouped).toBe(true);
  });

  it('is the normal window the owner is in, when an app window or a popup took the focus after it', async () => {
    browser.addWindow('app', true);
    browser.addWindow('popup', true);
    expect(await open()).toMatchObject({ windowId: 1, grouped: true });
  });

  it('is the normal window whose front tab the owner used last, when a popup holds the focus and two normal windows are open', async () => {
    browser.addTab({ id: 10, url: 'https://old.test/', active: true, windowId: 1, lastAccessed: 1_000 });
    const second = browser.addWindow('normal');
    browser.addTab({ id: 11, url: 'https://recent.test/', active: true, windowId: second, lastAccessed: 5_000 });
    browser.addWindow('popup', true);
    expect(await open()).toMatchObject({ windowId: second, grouped: true });
  });

  it('is a new normal window when every window is a popup', async () => {
    browser.noDefaultWindow = true;
    const popup = browser.addWindow('popup', true);
    const { windowId, grouped } = await open();
    expect(windowId).not.toBe(popup);
    expect(browser.windowType(windowId ?? -1)).toBe('normal');
    expect(grouped).toBe(true);
  });

  it('never leaves a tab of the session in a window that is not a normal one', async () => {
    browser.addWindow('popup', true);
    await open();
    await open();
    const types = [...browser.tabs.values()].map((tab) => browser.windowType(tab.windowId ?? 1));
    expect(types.length).toBeGreaterThan(0);
    expect(types.every((type) => type === 'normal')).toBe(true);
  });

  it('opens subsequent session tabs in the existing group window even when another normal window is focused', async () => {
    const sessions = new SessionStore();
    await sessions.register({ id: 's', name: 'Agent' });
    const claims = new ClaimStore();
    const first = await openSessionTab((await sessions.get('s'))!, 'http://a.test/1', sessions, claims);
    const firstWindow = browser.tabs.get(first.tabId)?.windowId;
    const firstGroup = browser.tabs.get(first.tabId)?.groupId;

    // Focus a different normal window; the next tab for the same session should stay in the group's window.
    browser.addWindow('normal', true);
    const second = await openSessionTab((await sessions.get('s'))!, 'http://a.test/2', sessions, claims);
    expect(browser.tabs.get(second.tabId)?.windowId).toBe(firstWindow);
    expect(browser.tabs.get(second.tabId)?.groupId).toBe(firstGroup);
  });
});
