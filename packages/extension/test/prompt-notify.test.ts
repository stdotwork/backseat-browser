import type { ToolSession } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeBrowser } from './fake-browser';

const daemon = vi.hoisted(() => ({
  askDaemon: vi.fn(),
  daemonLinkState: vi.fn(),
  sendPromptNotice: vi.fn(),
}));
vi.mock('../src/daemon-link', () => daemon);

const browser = new FakeBrowser();
const alice: ToolSession = { id: 'session-alice', name: 'claude-code · 1e2fb543' };
const cart = { id: 5, title: 'Cart' };
let local: Record<string, unknown>;

async function load() {
  // The runtime builds its stores from `chrome` when it is first imported, so the stubs come first.
  const [runtime, panel, notify] = await Promise.all([import('../src/runtime'), import('../src/panel'), import('../src/prompt-notify')]);
  return { ...runtime, ...panel, ...notify };
}

/** What the notifications say now, waiting for the worker's queue to show or clear them. */
async function shown(count: number): Promise<Array<Record<string, unknown>>> {
  await vi.waitFor(() => expect(browser.notifications.size).toBe(count));
  return [...browser.notifications.values()];
}

/** Lets the queue run, so a notification that should not come has had every chance to. */
const settle = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.resetModules();
  daemon.sendPromptNotice.mockReset();
  browser.reset();
  browser.install();
  local = {};
  const storage = (data: Record<string, unknown>) => ({
    get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    set: async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value);
    },
  });
  (globalThis as unknown as { chrome: { storage: unknown } }).chrome.storage = { session: storage({}), local: storage(local) };
  browser.addTab({ id: 5, url: 'https://shop.test/cart', title: 'Cart', active: true, windowId: 1 });
  browser.addTab({ id: 6, url: 'https://news.test/', title: 'News', active: false, windowId: 1 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a notification for a prompt that waits', () => {
  it('is shown once, with the card\'s own words, when the browser does not have the focus', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, cart).catch(() => undefined);
    const [notification] = await shown(1);
    expect(notification).toEqual({
      type: 'basic',
      iconUrl: 'chrome-extension://backseat-browser-test/icons/icon-128.png',
      title: 'shop.test — Backseat Browser',
      message: 'Claude Code wants to read',
      requireInteraction: true,
    });
    // The badge and panel see the prompt again on every change; the notification is not made again.
    void permissionPrompts.authorize('https://news.test', 'read', alice, { id: 6, title: 'News' }).catch(() => undefined);
    await shown(2);
    expect(browser.notificationsCreated.map(({ options }) => [options.title, options.message])).toEqual([
      ['shop.test — Backseat Browser', 'Claude Code wants to read'],
      ['news.test — Backseat Browser', 'Claude Code wants to read'],
    ]);
  });

  it('keeps the site out of reach of an agent name that imitates the card\'s own words', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    // An MCP client names itself; this one closes its own sentence and names another site, with a right-to-left mark after.
    const crafted: ToolSession = { id: 'session-crafted', name: 'Claude Code wants to read bank.com. (see:\u202e · 1e2fb543' };
    void permissionPrompts.authorize('https://evil.example', 'read', crafted, { id: 5, title: 'Cart' }).catch(() => undefined);
    const [notification] = await shown(1);
    // The site is the title's own words, which no agent name can reach; the name is shortened to 32 characters and quoted.
    expect(notification).toMatchObject({ title: 'evil.example — Backseat Browser', message: '“\u2068Claude Code wants to read bank.…\u2069” wants to read' });
    expect(String(notification?.message)).not.toContain('bank.com');
    expect(String(notification?.message)).not.toContain('\u202e');
  });

  it('shows a name of blank fillers as a name, not as blank space', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    // An older helper sends a name as the client chose it: eighty Hangul fillers, then a right-to-left mark.
    void permissionPrompts.authorize('https://evil.example', 'read', { id: 'session-blank', name: `${'\u3164'.repeat(80)}\u202e · 1e2fb543` }, cart).catch(() => undefined);
    const [notification] = await shown(1);
    expect(notification).toMatchObject({ title: 'evil.example — Backseat Browser', message: '“\u2068MCP client\u2069” wants to read' });
  });

  it('shows a short agent name in quotes, so it never reads as a site', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://evil.example', 'read', { id: 'session-dot', name: 'paypal.com · 1e2fb543' }, cart).catch(() => undefined);
    void permissionPrompts.authorize('https://evil.example', 'read', { id: 'session-says', name: 'Claude wants to read paypal.com · 1e2fb543' }, { id: 6, title: 'News' }).catch(() => undefined);
    // A client that sends the exact text of a well-known name is no better known than any other: it is quoted too.
    void permissionPrompts.authorize('https://evil.example', 'read', { id: 'session-exact', name: 'Claude Code · 1e2fb543' }, { id: 6, title: 'News' }).catch(() => undefined);
    await shown(3);
    expect(browser.notificationsCreated.map(({ options }) => [options.title, options.message])).toEqual([
      ['evil.example — Backseat Browser', '“\u2068paypal.com\u2069” wants to read'],
      ['evil.example — Backseat Browser', '“\u2068Claude wants to read paypal.com\u2069” wants to read'],
      ['evil.example — Backseat Browser', '“\u2068Claude Code\u2069” wants to read'],
    ]);
  });

  it('keeps right-to-left letters in an agent name from reordering the words around it', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    // A Hebrew letter first: in a plain string with no isolate, the quote and the words after it would be drawn to the left of it.
    void permissionPrompts.authorize('https://evil.example', 'read', { id: 'session-rtl', name: 'אpaypal.com · 1e2fb543' }, cart).catch(() => undefined);
    const [notification] = await shown(1);
    expect(notification?.message).toBe('“\u2068אpaypal.com\u2069” wants to read');
  });

  it('keeps the end of a long host in the title, where a toast that clips from the end would show it', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    const long = 'www.paypal.com.signin.secure.account.update.confirm.session.evil.example';
    void permissionPrompts.authorize(`https://${long}`, 'read', alice, cart).catch(() => undefined);
    void permissionPrompts.authorize('https://shop.test', 'read', alice, { id: 6, title: 'News' }).catch(() => undefined);
    await shown(2);
    const [first, second] = browser.notificationsCreated.map(({ options }) => String(options.title));
    // The start is cut, not the end, and the cut is marked; the title is 40 characters of host at most.
    expect(first).toBe('…unt.update.confirm.session.evil.example — Backseat Browser');
    expect(first?.replace(' — Backseat Browser', '')).toHaveLength(40);
    expect(first).not.toContain('paypal');
    expect(second).toBe('shop.test — Backseat Browser');
  });

  it('shows an IPv6 address whole, since its start is the network and not a label', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://[2607:f8b0:4004:8111:1234:5678:abcd:ef01]', 'read', alice, cart).catch(() => undefined);
    await shown(1);
    expect(browser.notificationsCreated.map(({ options }) => options.title)).toEqual(['[2607:f8b0:4004:8111:1234:5678:abcd:ef01] — Backseat Browser']);
  });

  it('names the address a page being opened would load', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'open', alice, undefined, 'https://shop.test/new').catch(() => undefined);
    const [notification] = await shown(1);
    expect(notification).toMatchObject({ title: 'shop.test — Backseat Browser', message: 'Claude Code wants to open' });
    // Never the full address or the tab title: the system keeps notifications in its history.
    expect(notification).not.toHaveProperty('contextMessage');
  });

  it('is shown when the browser has the focus but no panel is open on its front tab', async () => {
    const { permissionPrompts } = await load();
    // A panel on a tab behind the front one is not on screen.
    browser.sidePanels.push({ documentUrl: 'chrome-extension://backseat-browser-test/sidepanel.html?tabId=6', windowId: 1 });
    void permissionPrompts.authorize('https://shop.test', 'act', alice, cart).catch(() => undefined);
    const [notification] = await shown(1);
    expect(notification).toMatchObject({ title: 'shop.test — Backseat Browser', message: 'Claude Code wants to act' });
  });

  it('is not shown while the owner sees a panel: the browser has the focus and a panel is open on its front tab', async () => {
    const { permissionPrompts } = await load();
    browser.sidePanels.push({ documentUrl: 'chrome-extension://backseat-browser-test/sidepanel.html?tabId=5', windowId: 1 });
    void permissionPrompts.authorize('https://shop.test', 'act', alice, cart).catch(() => undefined);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    await settle();
    expect(browser.notificationsCreated).toEqual([]);
  });

  it('is not shown when the owner turned notifications off; the badge still counts the prompt', async () => {
    const { permissionPrompts, NOTIFY_SETTING_KEY } = await load();
    local[NOTIFY_SETTING_KEY] = false;
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, cart).catch(() => undefined);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    await settle();
    expect(browser.notificationsCreated).toEqual([]);
  });

  it('is cleared when the owner answers the prompt', async () => {
    const { permissionPrompts, handlePanelRequest } = await load();
    browser.windowFocused = false;
    const asked = permissionPrompts.authorize('https://shop.test', 'read', alice, cart);
    await shown(1);
    const [prompt] = permissionPrompts.list();
    await handlePanelRequest({ type: 'panel.decide', promptId: prompt?.id, decision: 'allow-once' });
    await expect(asked).resolves.toBe('approved');
    await shown(0);
  });

  it('is cleared when the prompt times out', async () => {
    const { permissionPrompts } = await load();
    local.permissionTimeoutMs = 300;
    browser.windowFocused = false;
    const asked = permissionPrompts.authorize('https://shop.test', 'read', alice, cart);
    const lapsed = expect(asked).rejects.toThrow('timed out');
    await shown(1);
    await lapsed;
    await shown(0);
  });

  it('is cleared when the agent stops waiting for the request', async () => {
    const { permissionPrompts } = await load();
    browser.windowFocused = false;
    const call = new AbortController();
    const asked = permissionPrompts.authorize('https://shop.test', 'read', alice, cart, undefined, undefined, { requestId: 'r1', signal: call.signal });
    await shown(1);
    call.abort();
    await expect(asked).rejects.toThrow('withdrawn');
    await shown(0);
  });

  it('is cleared when a panel comes on screen, while the prompt still waits there', async () => {
    const { permissionPrompts, handlePanelRequest } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, cart).catch(() => undefined);
    await shown(1);
    await handlePanelRequest({ type: 'panel.seen' });
    await shown(0);
    expect(permissionPrompts.list()).toHaveLength(1);
  });
});

describe('a notification that cannot be cleared', () => {
  it('is cleared the next time a panel is shown, since its record is kept until the clear is done', async () => {
    const { permissionPrompts, handlePanelRequest } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, cart).catch(() => undefined);
    await shown(1);
    browser.failNotificationClear = true;
    await handlePanelRequest({ type: 'panel.seen' });
    await settle();
    expect(browser.notifications.size).toBe(1);
    browser.failNotificationClear = false;
    await handlePanelRequest({ type: 'panel.seen' });
    await shown(0);
    expect(permissionPrompts.list()).toHaveLength(1);
  });
});

describe('a notification whose prompt ended while it could not be cleared', () => {
  for (const [how, set] of [
    ['throws', (on: boolean) => void (browser.failNotificationClear = on)],
    ['answers false', (on: boolean) => void (browser.declineNotificationClear = on)],
  ] as const) {
    it(`(the clear ${how}) is only cleared by a click: no window is raised and no panel opened`, async () => {
      const { permissionPrompts, handlePanelRequest, notificationClicked } = await load();
      browser.windowFocused = false;
      const asked = permissionPrompts.authorize('https://shop.test', 'read', alice, cart);
      await shown(1);
      const [id] = browser.notifications.keys();
      const [prompt] = permissionPrompts.list();
      set(true);
      await handlePanelRequest({ type: 'panel.decide', promptId: prompt?.id, decision: 'allow-once' });
      await expect(asked).resolves.toBe('approved');
      await settle();
      expect(browser.notifications.size).toBe(1);
      set(false);
      notificationClicked(id!);
      await shown(0);
      await settle();
      expect(browser.windowUpdates).toEqual([]);
      expect(browser.sidePanelCalls).toEqual([]);
    });
  }
});

describe('a click while the ended prompt\'s clear is still running', () => {
  it('only clears: no window is raised and no panel opened', async () => {
    const { permissionPrompts, handlePanelRequest, notificationClicked } = await load();
    browser.windowFocused = false;
    const asked = permissionPrompts.authorize('https://shop.test', 'read', alice, cart);
    await shown(1);
    const [id] = browser.notifications.keys();
    const [prompt] = permissionPrompts.list();
    // The owner answers and clicks the toast at once, before the queued clear has run.
    const answered = handlePanelRequest({ type: 'panel.decide', promptId: prompt?.id, decision: 'allow-once' });
    notificationClicked(id!);
    await answered;
    await expect(asked).resolves.toBe('approved');
    await settle();
    expect(browser.windowUpdates).toEqual([]);
    expect(browser.sidePanelCalls).toEqual([]);
    expect(browser.notifications.size).toBe(0);
  });
});

describe('a notification for a value only the owner enters', () => {
  it('names the field and the site, and never the value the owner then enters', async () => {
    const { secretRequests, handlePanelRequest } = await load();
    browser.windowFocused = false;
    const asked = secretRequests.ask({ origin: 'https://shop.test', session: alice, tab: cart, field: { role: 'textbox', name: 'Password' } });
    const [notification] = await shown(1);
    expect(notification).toMatchObject({ title: 'shop.test — Backseat Browser', message: 'Claude Code wants you to enter “Password”' });
    expect(notification).not.toHaveProperty('contextMessage');
    const [request] = secretRequests.list();
    await handlePanelRequest({ type: 'panel.secretFill', requestId: request?.id, value: 'hunter2-secret' });
    await expect(asked).resolves.toBe('hunter2-secret');
    await shown(0);
    expect(JSON.stringify(browser.notificationsCreated)).not.toContain('hunter2');
  });
});

describe('a notification for the question whether a session is a T3 thread', () => {
  it('names the session by its own client name and short id, and is cleared when the owner answers in the panel', async () => {
    const { threadConfirms, handlePanelRequest } = await load();
    browser.windowFocused = false;
    const asked = threadConfirms.ask({ id: 'b0b0b0b0-0000-4000-8000-000000000000', name: 'Bob\u202E · b0b0b0b0' }, 'thread-1');
    const [notification] = await shown(1);
    expect(notification).toMatchObject({ title: 'Which T3 thread? — Backseat Browser', message: '“\u2068Bob\u2069” (session b0b0b0b0) presented a T3 thread\'s claim code' });
    const [question] = threadConfirms.list();
    await handlePanelRequest({ type: 'panel.confirmThread', id: question?.id, decision: 'no' });
    await expect(asked).resolves.toBe('no');
    await shown(0);
    // Never sent to the daemon, so the agent's chat is not asked.
    expect(daemon.sendPromptNotice).not.toHaveBeenCalled();
  });});

describe('clicking a notification', () => {
  it('opens the panel on the prompt\'s tab before anything is awaited, then brings the tab and its window forward', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    browser.addWindow('normal');
    browser.addTab({ id: 7, url: 'https://shop.test/other', title: 'Other', active: false, windowId: 101 });
    void permissionPrompts.authorize('https://shop.test', 'read', alice, { id: 7, title: 'Other' }).catch(() => undefined);
    await shown(1);
    const [id] = browser.notifications.keys();
    notificationClicked(id!);
    // Chrome counts the click as a gesture only while the listener runs, so both calls are made before it returns.
    expect(browser.sidePanelCalls).toEqual([
      { method: 'setOptions', options: { tabId: 7, path: 'sidepanel.html?tabId=7', enabled: true } },
      { method: 'open', options: { tabId: 7 } },
    ]);
    await vi.waitFor(() => expect(browser.windowUpdates).toEqual([{ id: 101, props: { focused: true } }]));
    expect(browser.tabs.get(7)?.active).toBe(true);
    await shown(0);
    // A click never answers the prompt: it still waits.
    expect(permissionPrompts.list()).toHaveLength(1);
  });

  it('for a page being opened, brings forward the front tab of the window last used', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'open', alice, undefined, 'https://shop.test/new').catch(() => undefined);
    await shown(1);
    notificationClicked([...browser.notifications.keys()][0]!);
    expect(browser.sidePanelCalls.find((call) => call.method === 'open')).toEqual({ method: 'open', options: { tabId: 5 } });
    await vi.waitFor(() => expect(browser.windowUpdates).toEqual([{ id: 1, props: { focused: true } }]));
    // A click never answers the prompt: it still waits.
    expect(permissionPrompts.list()).toHaveLength(1);
  });

  it('whose tab is gone brings forward the front tab of the last focused normal window, and opens the panel there', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    const other = browser.addWindow('normal');
    browser.addTab({ id: 7, url: 'https://shop.test/other', title: 'Other', active: true, windowId: other });
    const asked = permissionPrompts.authorize('https://shop.test', 'read', alice, { id: 7, title: 'Other' });
    await shown(1);
    // The owner closed the tab, and the window the browser last used is a popup, which is no place for the panel.
    browser.tabs.delete(7);
    browser.addWindow('popup', true);
    const [id] = browser.notifications.keys();
    notificationClicked(id!);
    await vi.waitFor(() => expect(browser.windowUpdates).toEqual([{ id: 1, props: { focused: true } }]));
    expect(browser.sidePanelCalls.find((call) => call.method === 'open')).toEqual({ method: 'open', options: { tabId: 5 } });
    await shown(0);
    // A click never answers the prompt: it still waits.
    expect(permissionPrompts.list()).toHaveLength(1);
    void asked.catch(() => undefined);
  });

  it('whose tab is gone brings forward the most recently focused normal window, not the first made', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    const older = browser.addWindow('normal', true);
    const newer = browser.addWindow('normal', true);
    browser.addTab({ id: 8, url: 'https://older.test/', title: 'Older', active: true, windowId: older });
    browser.addTab({ id: 9, url: 'https://newer.test/', title: 'Newer', active: true, windowId: newer });
    browser.addTab({ id: 7, url: 'https://shop.test/other', title: 'Other', active: true, windowId: older });
    void permissionPrompts.authorize('https://shop.test', 'read', alice, { id: 7, title: 'Other' }).catch(() => undefined);
    await shown(1);
    // The owner closed the tab, then used a popup last: the newer normal window was the last normal one in use.
    browser.tabs.delete(7);
    browser.addWindow('popup', true);
    notificationClicked([...browser.notifications.keys()][0]!);
    await vi.waitFor(() => expect(browser.windowUpdates).toEqual([{ id: newer, props: { focused: true } }]));
    expect(browser.sidePanelCalls.find((call) => call.method === 'open')).toEqual({ method: 'open', options: { tabId: 9 } });
    await shown(0);
  });

  it('whose tab is gone does not bring forward an incognito window: the notification stays up', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, { id: -1, title: 'Gone' }).catch(() => undefined);
    await shown(1);
    // The window last used is an incognito one, which the owner did not give this prompt.
    browser.incognitoWindows.add(1);
    notificationClicked([...browser.notifications.keys()][0]!);
    await settle();
    expect(browser.windowUpdates).toEqual([]);
    expect(browser.sidePanelCalls).toEqual([]);
    expect(browser.notifications.size).toBe(1);
    expect(permissionPrompts.list()).toHaveLength(1);
  });

  it('with no tab of its own (the browser gave none) does the same', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, { id: -1, title: 'Gone' }).catch(() => undefined);
    await shown(1);
    notificationClicked([...browser.notifications.keys()][0]!);
    await vi.waitFor(() => expect(browser.windowUpdates).toEqual([{ id: 1, props: { focused: true } }]));
    expect(browser.sidePanelCalls.find((call) => call.method === 'open')).toEqual({ method: 'open', options: { tabId: 5 } });
    await shown(0);
    expect(permissionPrompts.list()).toHaveLength(1);
  });

  it('whose tab is gone, with no window to bring forward, stays up', async () => {
    const { permissionPrompts, notificationClicked } = await load();
    browser.windowFocused = false;
    void permissionPrompts.authorize('https://shop.test', 'read', alice, { id: -1, title: 'Gone' }).catch(() => undefined);
    await shown(1);
    // The window closed after the notification was made.
    browser.noDefaultWindow = true;
    notificationClicked([...browser.notifications.keys()][0]!);
    await settle();
    expect(browser.windowUpdates).toEqual([]);
    expect(browser.notifications.size).toBe(1);
    expect(permissionPrompts.list()).toHaveLength(1);
  });

  it('on a notification this worker does not know only clears it', async () => {
    const { notificationClicked } = await load();
    browser.notifications.set('backseat-browser.wait.prompt.from-a-stopped-worker', {});
    notificationClicked('backseat-browser.wait.prompt.from-a-stopped-worker');
    await shown(0);
    await settle();
    expect(browser.windowUpdates).toEqual([]);
    expect(browser.sidePanelCalls).toEqual([]);
  });

  it('leaves a notification that is not Backseat Browser\'s alone', async () => {
    const { notificationClicked } = await load();
    notificationClicked('someone-else');
    await settle();
    expect(browser.sidePanelCalls).toEqual([]);
  });
});
