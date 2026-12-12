import { PROTOCOL_VERSION, type BrowserMethod, type BrowserMethods, type PageReadResult, type ToolSession } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeBrowser } from './fake-browser';

const daemon = vi.hoisted(() => ({
  askDaemon: vi.fn(),
  daemonLinkState: vi.fn(),
  sendPromptNotice: vi.fn(),
}));
vi.mock('../src/daemon-link', () => daemon);

/**
 * Reading the page and probing whether it moved are stand-ins. `pageRevision` is what the probe reports: a test moves
 * the page by changing it, before or during a read. Every read is recorded with whether another was still running.
 */
const reader = vi.hoisted(() => ({
  pageRevision: 0,
  textLength: 100,
  snapshots: 0,
  reads: [] as Array<{ tab: number; overlapped: boolean }>,
  running: 0,
  duringRead: undefined as (() => Promise<void> | void) | undefined,
  duringTextLength: undefined as (() => void) | undefined,
}));
vi.mock('../src/settle', () => ({
  sleep: async () => undefined,
  settlePage: async () => ({ settled: true, timedOut: false, elapsedMs: 0 }),
  pageTextLength: async () => {
    reader.duringTextLength?.();
    return reader.textLength;
  },
  settleSnapshot: async () => {
    reader.snapshots += 1;
    return { ready: true, revision: reader.pageRevision, layout: 'layout', networkRevision: 0 };
  },
}));
vi.mock('../src/page', () => ({
  readPage: async (_session: unknown, tab: number): Promise<PageReadResult> => {
    reader.reads.push({ tab, overlapped: reader.running > 0 });
    reader.running += 1;
    try {
      await reader.duringRead?.();
      const current = await chrome.tabs.get(tab);
      return { tab, title: current.title ?? '', url: current.url ?? '', epoch: reader.pageRevision, nodes: [] };
    } finally {
      reader.running -= 1;
    }
  },
  rememberPageSecrets: async (): Promise<void> => undefined,
}));

const browser = new FakeBrowser();
const alice: ToolSession = { id: 'session-alice', name: 'Alice · 1' };
const SHOP = 'https://shop.test';

async function load() {
  // The runtime builds its stores from `chrome` when it is first imported, so the stubs come first.
  const [runtime, requests, cdp] = await Promise.all([import('../src/runtime'), import('../src/requests'), import('../src/cdp')]);
  cdp.initCdp();
  const call = async <M extends BrowserMethod>(method: M, params: BrowserMethods[M]['params']): Promise<BrowserMethods[M]['result']> =>
    (await requests.handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'r', method, session: alice, params } as never)) as BrowserMethods[M]['result'];
  return { ...runtime, call };
}

let clock = 1_000_000;

beforeEach(() => {
  vi.resetModules();
  daemon.askDaemon.mockReset();
  browser.reset();
  browser.install();
  const storage = (data: Record<string, unknown>) => ({
    get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    set: async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value);
    },
  });
  (globalThis as unknown as { chrome: Record<string, unknown> }).chrome.storage = { session: storage({}), local: storage({}) };
  (globalThis as unknown as { chrome: Record<string, unknown> }).chrome.webNavigation = {
    onCommitted: { addListener: () => undefined },
  };
  Object.assign(reader, { pageRevision: 0, textLength: 100, snapshots: 0, reads: [], running: 0, duringRead: undefined, duringTextLength: undefined });
  clock = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  vi.restoreAllMocks();
});


const BANK = 'https://bank.test';
const TITLE = 'Statement for Ada Lovelace — balance 9,999';
const ADDRESS = `${BANK}/statement?account=4471-ada&month=11`;

/** The last prompt the extension told the background program about. */
function lastNotice(): { prompt: Record<string, unknown> } & Record<string, unknown> {
  const opened = daemon.sendPromptNotice.mock.calls.map(([message]) => message as { type: string }).filter((message) => message.type === 'browser.promptOpened');
  const last = opened.at(-1);
  if (last === undefined) throw new Error('No prompt notice was sent');
  return last as never;
}

/** Nothing of the page's title or of its address past the origin is in the notice. */
function expectNothingOfThePage(notice: unknown): void {
  const text = JSON.stringify(notice);
  for (const piece of ['Ada', 'Lovelace', '9,999', 'Statement', 'statement', 'account', '4471', 'month']) expect(text).not.toContain(piece);
}

describe('what the agent\'s side is told of a prompt', () => {
  it('names a tab the session may not read yet by its id and origin only, as `tabs list` does, while the panel\'s card keeps its title', async () => {
    const { sessionStore, permissionPrompts, call } = await load();
    await sessionStore.register(alice);
    browser.addTab({ id: 7, url: ADDRESS, title: TITLE });
    await sessionStore.share(alice.id, 7, undefined);
    const listed = (await call('tabs.list', {})).tabs.find((tab) => tab.id === 7);
    expect(listed).toMatchObject({ title: '', url: BANK, needsApproval: true });

    const reading = call('page.read', { tab: 7 });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    const [card] = permissionPrompts.list();
    expect(card?.tab).toEqual({ id: 7, title: TITLE });
    const notice = lastNotice();
    expect(notice.prompt).toEqual({ id: card?.id, origin: BANK, tool: 'read', tab: { id: 7, title: '' } });
    expectNothingOfThePage(notice);

    await permissionPrompts.decide(card?.id ?? '', 'decline');
    const declined = await reading.then(() => '', (error: Error) => error.message);
    expect(declined).toBe('Permission declined for https://bank.test.');
  });

  it('names a tab the session may not read yet by its origin only for act and run_js too, and a prompt that times out says the origin only', async () => {
    const { sessionStore, permissionPrompts, call } = await load();
    await sessionStore.register(alice);
    browser.addTab({ id: 7, url: ADDRESS, title: TITLE });
    await sessionStore.share(alice.id, 7, undefined);
    const acting = call('page.act', { tab: 7, steps: [{ click: { ref: 'e1' } }], backendIds: [11], epoch: 0 });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    expect(permissionPrompts.list()[0]?.tab?.title).toBe(TITLE);
    expect(lastNotice().prompt).toMatchObject({ tool: 'act', origin: BANK, tab: { id: 7, title: '' } });
    expectNothingOfThePage(lastNotice());
    permissionPrompts.cancelSession(alice.id);
    await expect(acting).rejects.toThrow('Permission declined for https://bank.test.');

    await chrome.storage.local.set({ permissionTimeoutMs: 5 });
    const running = call('page.eval', { tab: 7, expression: '1' });
    const lapsed = await running.then(() => '', (error: Error) => error.message);
    expect(lapsed).toBe('Permission for https://bank.test timed out and was declined.');
    expect(lastNotice().prompt).toMatchObject({ tool: 'run_js', origin: BANK, tab: { id: 7, title: '' } });
    expectNothingOfThePage(lastNotice());
  });

  it('says only the origin of a history entry or of the tab\'s own address, which the card shows whole', async () => {
    const { sessionStore, siteStore, permissionPrompts, call } = await load();
    await sessionStore.register(alice);
    await siteStore.set(SHOP, 'read');
    browser.addTab({ id: 8, url: `${SHOP}/cart`, title: 'Cart' });
    await sessionStore.share(alice.id, 8, SHOP);
    browser.commandHook = (tabId, method) =>
      tabId === 8 && method === 'Page.getNavigationHistory' ? { currentIndex: 1, entries: [{ id: 1, url: ADDRESS }, { id: 2, url: `${SHOP}/cart` }] } : undefined;
    const going = call('tabs.navigate', { action: 'back', tab: 8 });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    expect(permissionPrompts.list()[0]).toMatchObject({ tool: 'open', origin: BANK, url: ADDRESS, tab: { id: 8, title: 'Cart' } });
    // The tab the session may read keeps its title; the address it would load is said by its origin.
    expect(lastNotice().prompt).toEqual({ id: permissionPrompts.list()[0]?.id, tool: 'open', origin: BANK, tab: { id: 8, title: 'Cart' } });
    expectNothingOfThePage(lastNotice());
    permissionPrompts.cancelSession(alice.id);
    await expect(going).rejects.toThrow('declined');

    // A reload of a tab the session may not read: its own address is the card's alone, and so is its title.
    browser.addTab({ id: 9, url: ADDRESS, title: TITLE });
    await sessionStore.share(alice.id, 9, undefined);
    const reloading = call('tabs.navigate', { action: 'reload', tab: 9 });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    expect(permissionPrompts.list()[0]).toMatchObject({ tool: 'open', origin: BANK, url: ADDRESS, tab: { id: 9, title: TITLE } });
    expect(lastNotice().prompt).toEqual({ id: permissionPrompts.list()[0]?.id, tool: 'open', origin: BANK, tab: { id: 9, title: '' } });
    expectNothingOfThePage(lastNotice());
    permissionPrompts.cancelSession(alice.id);
    await expect(reloading).rejects.toThrow('declined');
  });

  it('takes the tab\'s secrets out of the title of a tab it may read, and out of an address the agent sent', async () => {
    const { sessionStore, siteStore, permissionPrompts, call } = await load();
    const secrets = await import('../src/secret-text');
    await sessionStore.register(alice);
    await siteStore.set(SHOP, 'read');
    browser.addTab({ id: 8, url: `${SHOP}/welcome`, title: 'Welcome back, hunter2-secret' });
    await sessionStore.share(alice.id, 8, SHOP);
    secrets.rememberSecrets(8, ['hunter2-secret']);

    const acting = call('page.act', { tab: 8, steps: [{ click: { ref: 'e1' } }], backendIds: [11], epoch: 0 });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    expect(permissionPrompts.list()[0]?.tab?.title).toBe('Welcome back, hunter2-secret');
    expect(lastNotice().prompt).toMatchObject({ tool: 'act', tab: { id: 8, title: 'Welcome back, <redacted>' } });
    permissionPrompts.cancelSession(alice.id);
    await expect(acting).rejects.toThrow('declined');

    const going = call('tabs.navigate', { action: 'goto', tab: 8, url: 'https://mail.test/search?q=hunter2-secret' });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    expect(permissionPrompts.list()[0]?.url).toBe('https://mail.test/search?q=hunter2-secret');
    expect(lastNotice().prompt).toMatchObject({ tool: 'open', origin: 'https://mail.test', url: 'https://mail.test/search?q=<redacted>' });
    expect(JSON.stringify(lastNotice())).not.toContain('hunter2');
    permissionPrompts.cancelSession(alice.id);
    await expect(going).rejects.toThrow('declined');

    // A page being opened has no tab: the address the agent sent is said, as the card says it.
    const opening = call('tabs.open', { url: `${BANK}/login?next=/home` });
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    expect(lastNotice().prompt).toEqual({ id: permissionPrompts.list()[0]?.id, tool: 'open', origin: BANK, url: `${BANK}/login?next=/home` });
    permissionPrompts.cancelSession(alice.id);
    await expect(opening).rejects.toThrow('declined');
  });
});
