import { PROTOCOL_VERSION, type ToolSession } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeBrowser } from './fake-browser';

const daemon = vi.hoisted(() => ({
  askDaemon: vi.fn(),
  daemonLinkState: vi.fn(),
  sendPromptNotice: vi.fn(),
}));
vi.mock('../src/daemon-link', () => daemon);

const browser = new FakeBrowser();
const alice: ToolSession = { id: 'session-alice', name: 'Alice · 1' };
const bob: ToolSession = { id: 'session-bob', name: 'Bob · 2' };

async function load() {
  // The runtime builds its stores from `chrome` when it is first imported, so the stubs come first.
  const [panel, runtime, claims, requests] = await Promise.all([
    import('../src/panel'),
    import('../src/runtime'),
    import('../src/claims'),
    import('../src/requests'),
  ]);
  return { ...panel, ...runtime, ...claims, handleRequest: requests.handleRequest };
}

beforeEach(() => {
  vi.resetModules();
  daemon.askDaemon.mockReset();
  daemon.daemonLinkState.mockReset();
  daemon.sendPromptNotice.mockReset();
  browser.reset();
  browser.install();
  const area = (): Record<string, unknown> => ({});
  const stores = { session: area(), local: area() };
  const storage = (data: Record<string, unknown>) => ({
    get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    set: async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value);
    },
  });
  (globalThis as unknown as { chrome: { storage: unknown } }).chrome.storage = { session: storage(stores.session), local: storage(stores.local) };
  browser.addTab({ id: 5, url: 'https://shop.test/cart', title: 'Cart', groupId: -1 });
});

describe('the panel\'s setup, pairing and thread requests', () => {
  it('passes each to the background program with the fields it needs', async () => {
    const { handlePanelRequest } = await load();
    daemon.askDaemon.mockResolvedValue({ answered: true });
    await handlePanelRequest({ type: 'panel.setup' });
    await handlePanelRequest({ type: 'panel.setup', refresh: true });
    await handlePanelRequest({ type: 'panel.addAgent', agent: 'codex' });
    await handlePanelRequest({ type: 'panel.addAgent', agent: 'cursor' });
    await handlePanelRequest({ type: 'panel.t3Pair', origin: 'http://127.0.0.1:3773', dpop: 'a.b.c' });
    await handlePanelRequest({ type: 'panel.t3Session', kind: 'ticket', origin: 'http://127.0.0.1:3773', accessToken: 'tok', dpop: 'a.b.c' });
    await handlePanelRequest({ type: 'panel.t3Unpair' });
    await handlePanelRequest({ type: 'panel.agentGet', id: 'c1' });
    await handlePanelRequest({ type: 'panel.agentStop', id: 'c1' });
    expect(daemon.askDaemon.mock.calls).toEqual([
      ['setup.status', {}],
      ['setup.status', { refresh: true }],
      ['setup.addAgent', { agent: 'codex' }],
      ['setup.addAgent', { agent: 'cursor' }],
      ['t3.pair', { origin: 'http://127.0.0.1:3773', dpop: 'a.b.c' }],
      ['t3.session', { kind: 'ticket', origin: 'http://127.0.0.1:3773', accessToken: 'tok', dpop: 'a.b.c' }],
      ['t3.unpair', {}],
      ['agents.get', { id: 'c1' }],
      ['agents.stop', { id: 'c1' }],
    ]);
  });

  it('refuses an agent other than the two, and a request with the wrong fields', async () => {
    const { handlePanelRequest } = await load();
    for (const request of [
      { type: 'panel.addAgent', agent: 't3-code' },
      { type: 'panel.addAgent' },
      { type: 'panel.agentGet' },
      { type: 'panel.agentStop', id: 4 },
      { type: 'panel.t3Pair' },
      { type: 'panel.t3Pair', origin: 'http://127.0.0.1:3773' },
      { type: 'panel.t3Session', kind: 'pair', origin: 'o', accessToken: 'a', dpop: 'd' },
      { type: 'panel.t3Session', kind: 'renew', origin: 'o', accessToken: 'a' },
      { type: 'panel.t3ClaimBind', code: 'c' },
      { type: 'panel.t3ClaimBind', code: 'c', threadId: '' },
      // The panel no longer sets Full access: T3 is asked for it when a request needs it.
      { type: 'panel.t3SetFullAccess', threadId: 't', fullAccess: true },
    ]) {
      await expect(handlePanelRequest(request), JSON.stringify(request)).rejects.toThrow('Invalid panel request');
    }
    expect(daemon.askDaemon).not.toHaveBeenCalled();
  });

  it('answers the helper request from the link state, also when nothing is reachable', async () => {
    const { handlePanelRequest } = await load();
    daemon.daemonLinkState.mockResolvedValueOnce({ connected: false, error: 'Specified native messaging host not found.' });
    expect(await handlePanelRequest({ type: 'panel.helper' })).toEqual({ connected: false, error: 'Specified native messaging host not found.' });
    daemon.daemonLinkState.mockResolvedValueOnce({ connected: true });
    expect(await handlePanelRequest({ type: 'panel.helper' })).toEqual({ connected: true });
    expect(daemon.askDaemon).not.toHaveBeenCalled();
  });
});

describe('a value only the owner enters', () => {
  it('shows the request without a value, and takes the owner\'s value to the step and to nothing else', async () => {
    const { handlePanelRequest, secretRequests } = await load();
    const value = secretRequests.ask({ origin: 'https://shop.test', session: alice, tab: { id: 5, title: 'Cart' }, field: { role: 'textbox', name: 'Card PIN' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = (await handlePanelRequest({ type: 'panel.state', tabId: 5 })) as { secrets: Array<{ id: string }>; pending: unknown[] };
    expect(state.pending).toEqual([]);
    expect(state.secrets).toEqual([{ id: expect.any(String), origin: 'https://shop.test', session: alice, tab: { id: 5, title: 'Cart' }, field: { role: 'textbox', name: 'Card PIN' } }]);
    const [request] = state.secrets;
    expect(await handlePanelRequest({ type: 'panel.secretFill', requestId: request?.id, value: '4417-owner' })).toEqual({ ok: true });
    await expect(value).resolves.toBe('4417-owner');
    // Neither the daemon nor the agent's thread hears of it.
    expect(daemon.askDaemon).not.toHaveBeenCalled();
    expect(daemon.sendPromptNotice).not.toHaveBeenCalled();
  });

  it('declines from the panel, and refuses a request with the wrong fields', async () => {
    const { handlePanelRequest, secretRequests } = await load();
    const value = secretRequests.ask({ origin: 'https://shop.test', session: bob, tab: { id: 5, title: 'Cart' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [request] = secretRequests.list();
    for (const wrong of [{ type: 'panel.secretFill', requestId: request?.id }, { type: 'panel.secretFill', requestId: request?.id, value: 5 }, { type: 'panel.secretDecline' }]) {
      await expect(handlePanelRequest(wrong), JSON.stringify(wrong)).rejects.toThrow('Invalid panel request');
    }
    expect(await handlePanelRequest({ type: 'panel.secretDecline', requestId: request?.id })).toEqual({ ok: true });
    await expect(value).rejects.toThrow('The owner declined to enter the value on https://shop.test.');
  });
});

/** What T3 reports as each thread's mode. A test changes it to change T3's answer; the panel is not involved. */
const threadModes: Record<string, string | Error> = {};

function answerThreadModes(): void {
  daemon.askDaemon.mockImplementation(async (method: string, params: { threadId?: string }) => {
    if (method !== 't3.threadMode') return { answered: true };
    const mode = threadModes[params.threadId ?? ''];
    if (mode === undefined) throw new Error('no such thread');
    if (mode instanceof Error) throw mode;
    return { runtimeMode: mode };
  });
}

const modeAsks = (): string[] =>
  daemon.askDaemon.mock.calls.filter(([method]) => method === 't3.threadMode').map(([, params]) => (params as { threadId: string }).threadId);

describe('a claim for a T3 thread the panel launches itself', () => {
  it('shares the current tab, hands back the code with the note to put in the first message, and works once', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string; note: string; tabs: unknown[] };
    expect(claim.tabs).toEqual([{ id: 5, title: 'Cart', url: 'https://shop.test/cart' }]);
    expect(claim.note).toContain(`{"claim": "${claim.code}"}`);
    expect(claim.note.startsWith('\n\n[Backseat Browser] ')).toBe(true);

    await sessionStore.register(alice, 'th1');
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' });
    expect(await claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message')).toEqual([5]);
    expect((await sessionStore.get(alice.id))?.sharedTabIds).toEqual([5]);
    await expect(claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message')).rejects.toThrow('Unknown claim code');
  });

  it('is the message route only: a direct run\'s private file cannot redeem it', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim' })) as { code: string };
    await sessionStore.register(alice);
    await expect(claimTabs(claimStore, sessionStore, alice.id, claim.code, 'launch')).rejects.toThrow('Unknown claim code');
  });

  it('can be revoked before anyone redeems it, and binding an unknown code is refused', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim' })) as { code: string };
    expect(await handlePanelRequest({ type: 'panel.t3ClaimRevoke', code: claim.code })).toEqual({ ok: true });
    await sessionStore.register(alice, 'th1');
    await expect(claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message')).rejects.toThrow('Unknown claim code');
    await expect(handlePanelRequest({ type: 'panel.t3ClaimBind', code: 'never-issued', threadId: 't1' })).rejects.toThrow('Unknown claim code');
  });
});

describe('Full access, as T3 confirms it for each request', () => {
  const tab = { id: 5, title: 'Cart' };
  let clock: number;

  beforeEach(() => {
    clock = 10_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    for (const key of Object.keys(threadModes)) delete threadModes[key];
    answerThreadModes();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Asks to act and expects the owner to be asked; ends the prompt so the test can go on. */
  async function expectPrompt(authorize: Promise<unknown>, permissionPrompts: { list: () => unknown[]; cancelSession: (id: string) => void }, sessionId: string): Promise<void> {
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    permissionPrompts.cancelSession(sessionId);
    await expect(authorize).rejects.toThrow('declined');
  }

  /** A session the daemon proved runs for `threadId`, which redeemed the code of a fresh claim the panel bound to it. */
  async function session(threadId: string, who: ToolSession = alice) {
    const loaded = await load();
    const claim = (await loaded.handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    await loaded.sessionStore.register(who, threadId);
    await loaded.handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId });
    await loaded.claimTabs(loaded.claimStore, loaded.sessionStore, who.id, claim.code, 'message');
    return { ...loaded, claim };
  }

  it('allows without a prompt when T3 says the bound thread has Full access, for that session only', async () => {
    threadModes.th1 = 'full-access';
    const { permissionPrompts, siteStore, sessionStore } = await session('th1');
    await sessionStore.register(bob);
    await permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    expect(permissionPrompts.list()).toEqual([]);
    expect(modeAsks()).toEqual(['th1']);
    // Another session, and the site's setting, are untouched (default 'ask' is not stored).
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', bob, tab), permissionPrompts, bob.id);
    expect(await siteStore.get('https://shop.test')).toBeUndefined();
  });

  it('prompts when T3 says approval-required, fails to answer, or has no such thread', async () => {
    const { permissionPrompts } = await session('th1');
    threadModes.th1 = 'approval-required';
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
    threadModes.th1 = new Error('T3 is not running.');
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
    delete threadModes.th1;
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
  });

  it('prompts when the daemon never answers, once the five second limit has passed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      daemon.askDaemon.mockImplementation(async () => await new Promise(() => undefined));
      const { permissionPrompts } = await session('th1');
      const asked = permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
      await vi.advanceTimersByTimeAsync(4_900);
      expect(permissionPrompts.list()).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(permissionPrompts.list()).toHaveLength(1);
      permissionPrompts.cancelSession(alice.id);
      await expect(asked).rejects.toThrow('declined');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives no allowance to a session with no proven thread that the owner said is not the thread (Windows)', async () => {
    threadModes.th1 = 'full-access';
    browser.platformOs = 'win';
    const { permissionPrompts, handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' });
    await sessionStore.register(alice);
    await expect(claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message', { timeoutMs: async () => 60_000, ask: async () => 'no' as const })).rejects.toThrow('not the T3 thread');
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
    // T3 was not even asked: nothing ties the session to a thread.
    expect(modeAsks()).toEqual([]);
  });

  it('is not full access for a session that also holds a direct run\'s grant', async () => {
    threadModes.th1 = 'full-access';
    const { permissionPrompts, claimStore, sessionStore, claimTabs } = await session('th1');
    const grant = await claimStore.issue('direct-code', [{ tabId: 5 }], { route: 'launch' });
    await claimStore.bindConversation(grant, 'conversation-1');
    await claimTabs(claimStore, sessionStore, alice.id, 'direct-code', 'launch');
    expect(await claimStore.t3ThreadsOf(alice.id, 'th1')).toBeUndefined();
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
  });

  it('needs every thread the session holds to be on Full access', async () => {
    threadModes.th1 = 'full-access';
    threadModes.th2 = 'full-access';
    const { permissionPrompts, handlePanelRequest, claimStore, sessionStore, claimTabs } = await session('th1');
    const second = (await handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: second.code, threadId: 'th1' });
    await claimTabs(claimStore, sessionStore, alice.id, second.code, 'message');
    // The panel ties the redeemed code to another thread: the session now needs that thread's Full access too.
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: second.code, threadId: 'th2' });
    expect((await claimStore.t3ThreadsOf(alice.id, 'th1'))?.sort()).toEqual(['th1', 'th2']);
    await expect(permissionPrompts.authorize('https://shop.test', 'act', alice, tab)).resolves.toBe('full-access');
    clock += 60_000;
    threadModes.th2 = 'approval-required';
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
  });

  it('follows T3 and not the panel: a thread leaving Full access ends the allowance with no panel call', async () => {
    threadModes.th1 = 'full-access';
    const { permissionPrompts } = await session('th1');
    daemon.askDaemon.mockClear();
    answerThreadModes();
    await permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    // Only T3's answer changes; no panel request is made anywhere in this test after the claim was bound.
    threadModes.th1 = 'approval-required';
    clock += 2_000;
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
    expect(daemon.askDaemon.mock.calls.every(([method]) => method === 't3.threadMode')).toBe(true);
    threadModes.th1 = 'full-access';
    await expect(permissionPrompts.authorize('https://shop.test', 'act', alice, tab)).resolves.toBe('full-access');
  });

  it('keeps the confirmed answer for a short time only, so a burst of steps asks T3 once', async () => {
    threadModes.th1 = 'full-access';
    const { permissionPrompts } = await session('th1');
    const { FULL_ACCESS_CONFIRMED_MS } = await import('../src/t3-full-access');
    await permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    clock += FULL_ACCESS_CONFIRMED_MS - 1;
    await permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    expect(modeAsks()).toEqual(['th1']);
    threadModes.th1 = 'approval-required';
    clock += 1;
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', alice, tab), permissionPrompts, alice.id);
  });
});

describe("a T3 thread's code presented by another session (A2)", () => {
  const tab = { id: 5, title: 'Cart' };
  let clock: number;

  beforeEach(() => {
    clock = 10_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    for (const key of Object.keys(threadModes)) delete threadModes[key];
    threadModes.thY = 'full-access';
    answerThreadModes();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function expectPrompt(authorize: Promise<unknown>, permissionPrompts: { list: () => unknown[]; cancelSession: (id: string) => void }, sessionId: string): Promise<void> {
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    permissionPrompts.cancelSession(sessionId);
    await expect(authorize).rejects.toThrow('declined');
  }

  /** The panel sends thread Y a message that shares tab 5; `bind` says whether it has tied the code to Y yet. */
  async function codeForY(bind: boolean) {
    const loaded = await load();
    const claim = (await loaded.handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    if (bind) await loaded.handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'thY' });
    return { ...loaded, claim };
  }

  it('as reported: a session with no proven thread tries Y\'s code, the panel binds it to Y, and the session gets no Full access and no approved tab', async () => {
    const { claimStore, sessionStore, claimTabs, permissionPrompts, handlePanelRequest, claim } = await codeForY(false);
    await sessionStore.register(bob);
    await claimTabs(claimStore, sessionStore, bob.id, claim.code, 'message').catch(() => undefined);
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'thY' });
    expect(await permissionPrompts.hasFullAccess(bob.id)).toBe(false);
    expect((await sessionStore.get(bob.id))?.approvedOrigins).toEqual({});
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', bob, tab), permissionPrompts, bob.id);
  });

  it('refuses a session with no proven thread, before and after the bind, and it inherits no Full access', async () => {
    const loaded = await codeForY(false);
    const { claimStore, sessionStore, claimTabs, permissionPrompts, handlePanelRequest, claim } = loaded;
    await sessionStore.register(bob);
    await expect(claimTabs(claimStore, sessionStore, bob.id, claim.code, 'message')).rejects.toThrow('could not confirm');
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'thY' });
    await expect(claimTabs(claimStore, sessionStore, bob.id, claim.code, 'message')).rejects.toThrow('could not confirm');
    const after = await sessionStore.get(bob.id);
    expect(after?.sharedTabIds).toEqual([]);
    expect(after?.approvedOrigins).toEqual({});
    expect(await claimStore.t3ThreadsOf(bob.id)).toBeUndefined();
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', bob, tab), permissionPrompts, bob.id);
    expect(modeAsks()).toEqual([]);
  });

  it('refuses a session proven to run for another thread, and leaves the code for Y', async () => {
    const { claimStore, sessionStore, claimTabs, permissionPrompts, claim } = await codeForY(true);
    await sessionStore.register(bob, 'thX');
    await expect(claimTabs(claimStore, sessionStore, bob.id, claim.code, 'message')).rejects.toThrow('another T3 thread');
    expect((await sessionStore.get(bob.id))?.sharedTabIds).toEqual([]);
    expect(await claimStore.t3ThreadsOf(bob.id, 'thX')).toEqual(['thX']);
    await expectPrompt(permissionPrompts.authorize('https://shop.test', 'act', bob, tab), permissionPrompts, bob.id);
    expect(modeAsks()).toEqual(['thX']);
    // Y still redeems its own code.
    await sessionStore.register(alice, 'thY');
    expect(await claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message')).toEqual([5]);
  });

  it('lets Y redeem its own code with the tab approved, and Y keeps Full access', async () => {
    const { claimStore, sessionStore, claimTabs, permissionPrompts, claim } = await codeForY(true);
    await sessionStore.register(alice, 'thY');
    expect(await claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message')).toEqual([5]);
    expect(await sessionStore.hasApprovedOrigin(alice.id, 5, 'https://shop.test')).toBe(true);
    expect(await claimStore.t3ThreadsOf(alice.id, 'thY')).toEqual(['thY']);
    await expect(permissionPrompts.authorize('https://shop.test', 'act', alice, tab)).resolves.toBe('full-access');
    await expect(claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message')).rejects.toThrow('Unknown claim code');
  });

  it('lets Y present its code before the panel has bound it, and waits for the bind', async () => {
    vi.mocked(Date.now).mockRestore();
    vi.mocked(performance.now).mockRestore();
    const { claimStore, sessionStore, claimTabs, handlePanelRequest, claim } = await codeForY(false);
    await sessionStore.register(alice, 'thY');
    const redeemed = claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'thY' });
    await expect(redeemed).resolves.toEqual([5]);
    expect(await sessionStore.hasApprovedOrigin(alice.id, 5, 'https://shop.test')).toBe(true);
  });

  it('binds a code of a T3 thread started through the daemon to that thread', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs, permissionPrompts } = await load();
    let code = '';
    daemon.askDaemon.mockImplementation(async (method: string, params: { claim?: string; threadId?: string }) => {
      if (method === 't3.threadMode') return { runtimeMode: threadModes[params.threadId ?? ''] };
      if (method !== 'agents.start') throw new Error(`unexpected ${method}`);
      code = params.claim ?? '';
      return { conversation: { id: 'conversation-1', via: 't3', threadId: 'thY', title: 'T', status: 'running', messages: [], updatedAt: 1 } };
    });
    await handlePanelRequest({ type: 'panel.agentStart', via: 't3', message: 'Read it', tabId: 5, project: '/work' });
    expect(code).not.toBe('');
    await sessionStore.register(bob, 'thX');
    await expect(claimTabs(claimStore, sessionStore, bob.id, code, 'message')).rejects.toThrow('another T3 thread');
    await sessionStore.register(alice, 'thY');
    expect(await claimTabs(claimStore, sessionStore, alice.id, code, 'message')).toEqual([5]);
    // The grant's conversation is the daemon's own id, not `t3:thY`: the session still keeps the thread's Full access.
    expect(await claimStore.t3ThreadsOf(alice.id, 'thY')).toEqual(['thY']);
    await expect(permissionPrompts.authorize('https://shop.test', 'act', alice, tab)).resolves.toBe('full-access');
  });

  describe('where no thread can be proven (Windows)', () => {
    beforeEach(() => {
      browser.platformOs = 'win';
    });

    type Loaded = Awaited<ReturnType<typeof codeForY>>;

    /** `who` presents `code` through the `tabs` tool, as the daemon passes it on; `signal` aborts when the daemon stops waiting. */
    const present = (loaded: Loaded, who: ToolSession, code: string, signal?: AbortSignal) =>
      loaded.handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: `claim-${who.id}`, method: 'session.claim', session: who, params: { code, route: 'message' } } as never, signal);

    /** The question waiting in the panel, once it shows. */
    async function waitingQuestion(loaded: Loaded) {
      let confirms: Array<{ id: string; session: ToolSession; threadId: string }> = [];
      await vi.waitFor(async () => {
        confirms = ((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: typeof confirms }).confirms;
        expect(confirms).toHaveLength(1);
      });
      return confirms[0] as (typeof confirms)[number];
    }

    const answer = async (loaded: Loaded, id: string, decision: 'yes' | 'no') => await loaded.handlePanelRequest({ type: 'panel.confirmThread', id, decision });

    it('asks the owner in the panel, and on Yes binds the session to the thread: the tab approved and the thread\'s Full access', async () => {
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(bob);
      const claimed = present(loaded, bob, loaded.claim.code);
      const question = await waitingQuestion(loaded);
      expect(question).toEqual({ id: expect.any(String), session: bob, threadId: 'thY' });
      // Nothing waits as a permission prompt, and nothing went to the daemon, so no agent's chat was asked.
      expect(loaded.permissionPrompts.list()).toEqual([]);
      expect(daemon.sendPromptNotice).not.toHaveBeenCalled();
      expect(await answer(loaded, question.id, 'yes')).toEqual({ ok: true });
      await expect(claimed).resolves.toEqual({ shared: [5] });
      expect(await loaded.sessionStore.hasApprovedOrigin(bob.id, 5, 'https://shop.test')).toBe(true);
      expect((await loaded.sessionStore.get(bob.id))?.confirmedT3Thread).toBe('thY');
      await expect(loaded.permissionPrompts.authorize('https://shop.test', 'act', bob, tab)).resolves.toBe('full-access');
      expect(modeAsks()).toEqual(['thY']);
      expect(((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: unknown[] }).confirms).toEqual([]);
      // Remembered for the session: the thread's next code is redeemed without a question.
      const next = (await loaded.handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
      await loaded.handlePanelRequest({ type: 'panel.t3ClaimBind', code: next.code, threadId: 'thY' });
      await expect(present(loaded, bob, next.code)).resolves.toEqual({ shared: [5] });
    });

    it('on No, refuses with a clear message, keeps the code for the thread, and does not ask about that session again', async () => {
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(bob);
      await loaded.sessionStore.register(alice);
      const claimed = present(loaded, bob, loaded.claim.code);
      await answer(loaded, (await waitingQuestion(loaded)).id, 'no');
      await expect(claimed).rejects.toThrow('The owner said this session is not the T3 thread this claim code was sent to');
      const after = await loaded.sessionStore.get(bob.id);
      expect(after?.sharedTabIds).toEqual([]);
      expect(after?.approvedOrigins).toEqual({});
      await expectPrompt(loaded.permissionPrompts.authorize('https://shop.test', 'act', bob, tab), loaded.permissionPrompts, bob.id);
      expect(modeAsks()).toEqual([]);
      await expect(present(loaded, bob, loaded.claim.code)).rejects.toThrow('The owner said this session is not');
      expect(((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: unknown[] }).confirms).toEqual([]);
      // The real thread still redeems the code.
      const own = present(loaded, alice, loaded.claim.code);
      await answer(loaded, (await waitingQuestion(loaded)).id, 'yes');
      await expect(own).resolves.toEqual({ shared: [5] });
    });

    it('refuses when the question times out, keeps the code, and asks again on the next try', async () => {
      await chrome.storage.local.set({ permissionTimeoutMs: 50 });
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(bob);
      await expect(present(loaded, bob, loaded.claim.code)).rejects.toThrow('The owner did not confirm in time that this session is the T3 thread');
      expect((await loaded.sessionStore.get(bob.id))?.sharedTabIds).toEqual([]);
      expect(((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: unknown[] }).confirms).toEqual([]);
      await chrome.storage.local.set({ permissionTimeoutMs: 60_000 });
      const again = present(loaded, bob, loaded.claim.code);
      await answer(loaded, (await waitingQuestion(loaded)).id, 'yes');
      await expect(again).resolves.toEqual({ shared: [5] });
    });

    it('withdraws the question when the daemon stops waiting, or the session ends', async () => {
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(bob);
      const stop = new AbortController();
      const claimed = present(loaded, bob, loaded.claim.code, stop.signal);
      await waitingQuestion(loaded);
      stop.abort();
      await expect(claimed).rejects.toThrow('the question to the owner was withdrawn');
      const ended = present(loaded, bob, loaded.claim.code);
      await waitingQuestion(loaded);
      await loaded.handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'end', method: 'session.unregister', session: bob, params: {} } as never);
      await expect(ended).rejects.toThrow('The session ended before the owner answered');
      expect(((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: unknown[] }).confirms).toEqual([]);
    });

    it('holds the code for the first session asked about: another session presenting it gets no question, and Full access never moves', async () => {
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(alice);
      await loaded.sessionStore.register(bob);
      const fromAlice = present(loaded, alice, loaded.claim.code);
      const question = await waitingQuestion(loaded);
      expect(question.session).toEqual(alice);
      const confirms = async () => ((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: Array<{ id: string; session: ToolSession }> }).confirms;
      const fromBob = present(loaded, bob, loaded.claim.code).then(
        () => 'shared',
        (error: Error) => error.message,
      );
      // Refused at once, rather than a second question in the panel.
      const outcome = await Promise.race([fromBob, vi.waitFor(async () => expect(await confirms()).toHaveLength(2)).then(() => 'a second question')]);
      expect(outcome).toContain('The owner is being asked whether another session is the T3 thread this claim code was sent to');
      expect(await confirms()).toEqual([question]);
      await answer(loaded, question.id, 'yes');
      await expect(fromAlice).resolves.toEqual({ shared: [5] });
      // The code is used: bob gets no question for it, and alice keeps the thread.
      await expect(present(loaded, bob, loaded.claim.code)).rejects.toThrow('Unknown claim code');
      expect(await confirms()).toEqual([]);
      expect((await loaded.sessionStore.get(alice.id))?.confirmedT3Thread).toBe('thY');
      expect((await loaded.sessionStore.get(bob.id))?.confirmedT3Thread).toBeUndefined();
      await expect(loaded.permissionPrompts.authorize('https://shop.test', 'act', alice, tab)).resolves.toBe('full-access');
      await expectPrompt(loaded.permissionPrompts.authorize('https://shop.test', 'act', bob, tab), loaded.permissionPrompts, bob.id);
    });

    it('withdraws the question when the panel withdraws the code, and confirms nobody', async () => {
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(bob);
      const claimed = present(loaded, bob, loaded.claim.code);
      await waitingQuestion(loaded);
      await loaded.handlePanelRequest({ type: 'panel.t3ClaimRevoke', code: loaded.claim.code });
      await expect(claimed).rejects.toThrow('The claim code expired or was withdrawn while the owner was being asked');
      expect(((await loaded.handlePanelRequest({ type: 'panel.state' })) as { confirms: unknown[] }).confirms).toEqual([]);
      expect((await loaded.sessionStore.get(bob.id))?.confirmedT3Thread).toBeUndefined();
      expect((await loaded.sessionStore.get(bob.id))?.sharedTabIds).toEqual([]);
    });

    it('asks again for a second session of the same thread, and confirms one session per thread', async () => {
      const loaded = await codeForY(true);
      await loaded.sessionStore.register(alice);
      await loaded.sessionStore.register(bob);
      const first = present(loaded, alice, loaded.claim.code);
      await answer(loaded, (await waitingQuestion(loaded)).id, 'yes');
      await expect(first).resolves.toEqual({ shared: [5] });
      const next = (await loaded.handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
      await loaded.handlePanelRequest({ type: 'panel.t3ClaimBind', code: next.code, threadId: 'thY' });
      const second = present(loaded, bob, next.code);
      const question = await waitingQuestion(loaded);
      expect(question.session).toEqual(bob);
      await answer(loaded, question.id, 'yes');
      await expect(second).resolves.toEqual({ shared: [5] });
      expect((await loaded.sessionStore.get(bob.id))?.confirmedT3Thread).toBe('thY');
      expect((await loaded.sessionStore.get(alice.id))?.confirmedT3Thread).toBeUndefined();
      await expect(loaded.permissionPrompts.authorize('https://shop.test', 'act', bob, tab)).resolves.toBe('full-access');
      await expectPrompt(loaded.permissionPrompts.authorize('https://shop.test', 'act', alice, tab), loaded.permissionPrompts, alice.id);
    });

    it('cannot be answered from the agent\'s chat, whatever the chat setting says', async () => {
      // A new session each time: a No is remembered for the session.
      for (const [setting, who] of [[undefined, bob], [true, alice]] as const) {
        if (setting !== undefined) await chrome.storage.local.set({ 'prompts.answerInChat': setting });
        const loaded = await codeForY(true);
        await loaded.sessionStore.register(who);
        const claimed = present(loaded, who, loaded.claim.code);
        const question = await waitingQuestion(loaded);
        for (const decision of ['allow-once', 'decline']) {
          await expect(
            loaded.handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'chat', method: 'prompt.decide', session: who, params: { promptId: question.id, decision } } as never),
          ).rejects.toThrow('No such permission request for this session');
        }
        await expect(loaded.permissionPrompts.decide(question.id, 'allow-once')).rejects.toThrow('no longer waiting');
        expect(daemon.sendPromptNotice).not.toHaveBeenCalled();
        expect(await waitingQuestion(loaded)).toEqual(question);
        await answer(loaded, question.id, 'no');
        await expect(claimed).rejects.toThrow('not the T3 thread');
      }
    });

    it('takes only yes or no from the panel', async () => {
      const { handlePanelRequest } = await load();
      for (const request of [{ type: 'panel.confirmThread', id: 'x', decision: 'allow-once' }, { type: 'panel.confirmThread', decision: 'yes' }, { type: 'panel.confirmThread', id: 'x' }]) {
        await expect(handlePanelRequest(request as never)).rejects.toThrow('Invalid panel request');
      }
      await expect(handlePanelRequest({ type: 'panel.confirmThread', id: 'x', decision: 'yes' })).rejects.toThrow('no longer waiting');
    });

    it('still refuses a session proven to run for another thread', async () => {
      const { claimStore, sessionStore, claimTabs, claim } = await codeForY(true);
      await sessionStore.register(bob, 'thX');
      await expect(claimTabs(claimStore, sessionStore, bob.id, claim.code, 'message')).rejects.toThrow('another T3 thread');
    });
  });
});

describe('withdrawing a claim', () => {
  // Only a direct run's code can be redeemed before a conversation is bound to it: a T3 thread's needs its thread.
  it('deletes a grant no thread was bound to even after an agent redeemed it, and takes its tab back from that session', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const claim = { code: 'direct-code' };
    await claimStore.issue(claim.code, [{ tabId: 5, origin: 'https://shop.test' }], { route: 'launch' });
    await sessionStore.register(alice);
    await claimTabs(claimStore, sessionStore, alice.id, claim.code, 'launch');
    expect((await sessionStore.get(alice.id))?.sharedTabIds).toEqual([5]);
    expect((await sessionStore.get(alice.id))?.approvedOrigins).toEqual({ '5': ['https://shop.test'] });

    expect(await handlePanelRequest({ type: 'panel.t3ClaimRevoke', code: claim.code })).toEqual({ ok: true });
    const after = await sessionStore.get(alice.id);
    expect(after?.sharedTabIds).toEqual([]);
    expect(after?.approvedOrigins).toEqual({});
    expect(await claimStore.t3ThreadsOf(alice.id)).toBeUndefined();
    // The grant is gone, so binding the code later finds nothing either.
    await expect(handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' })).rejects.toThrow('Unknown claim code');
  });

  it('keeps a tab the same session also holds through another grant, and drops the tab only the withdrawn grant gave', async () => {
    browser.addTab({ id: 6, url: 'https://shop.test/pay', title: 'Pay', groupId: -1 });
    const { handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const first = { code: 'direct-first' };
    const second = { code: 'direct-second' };
    const other = { code: 'direct-other' };
    await claimStore.issue(first.code, [{ tabId: 5 }], { route: 'launch' });
    await claimStore.issue(second.code, [{ tabId: 5 }], { route: 'launch' });
    await claimStore.issue(other.code, [{ tabId: 6 }], { route: 'launch' });
    await sessionStore.register(alice);
    await claimTabs(claimStore, sessionStore, alice.id, first.code, 'launch');
    await claimTabs(claimStore, sessionStore, alice.id, second.code, 'launch');
    await claimTabs(claimStore, sessionStore, alice.id, other.code, 'launch');
    expect((await sessionStore.get(alice.id))?.sharedTabIds.sort()).toEqual([5, 6]);

    await handlePanelRequest({ type: 'panel.t3ClaimRevoke', code: first.code });
    expect((await sessionStore.get(alice.id))?.sharedTabIds.sort()).toEqual([5, 6]);
    await handlePanelRequest({ type: 'panel.t3ClaimRevoke', code: other.code });
    expect((await sessionStore.get(alice.id))?.sharedTabIds).toEqual([5]);
  });

  it('does nothing to a grant a thread is bound to', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs } = await load();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    await sessionStore.register(alice, 'th1');
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' });
    await claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message');
    await handlePanelRequest({ type: 'panel.t3ClaimRevoke', code: claim.code });
    expect((await sessionStore.get(alice.id))?.sharedTabIds).toEqual([5]);
    expect(await claimStore.t3ThreadsOf(alice.id, 'th1')).toEqual(['th1']);
  });

  it('takes the tabs back when starting a run fails after the agent could have redeemed the code', async () => {
    const { claimStore, sessionStore, claimTabs } = await load();
    const grant = await claimStore.issue('code-x', [{ tabId: 5, origin: 'https://shop.test' }], { route: 'launch' });
    expect(grant).toBeTruthy();
    await sessionStore.register(alice);
    await claimTabs(claimStore, sessionStore, alice.id, 'code-x', 'launch');
    expect(await claimStore.revoke('code-x')).toEqual([{ sessionId: alice.id, tabId: 5 }]);
    expect(await claimStore.revoke('code-x')).toEqual([]);
  });
});

describe('what full access let through', () => {
  it('lists the last twenty requests in panel.state and writes no site setting', async () => {
    const { handlePanelRequest, claimStore, sessionStore, claimTabs, siteStore } = await load();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim' })) as { code: string };
    await sessionStore.register(alice, 'th1');
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' });
    await claimTabs(claimStore, sessionStore, alice.id, claim.code, 'message');
    daemon.askDaemon.mockImplementation(async () => ({ runtimeMode: 'full-access' }));
    const { permissionPrompts } = await load();
    for (let index = 0; index < 25; index += 1) {
      await permissionPrompts.authorize(`https://site${index}.test`, 'read', alice, { id: 5, title: `Page ${index}` });
    }
    const state = (await handlePanelRequest({ type: 'panel.state', tabId: 5 })) as { autoAllowed: Array<{ tool: string; origin: string; tabId: number; tabTitle: string; at: number }> };
    expect(state.autoAllowed).toHaveLength(20);
    expect(state.autoAllowed[0]).toMatchObject({ tool: 'read', origin: 'https://site5.test', tabId: 5, tabTitle: 'Page 5' });
    expect(state.autoAllowed.at(-1)?.origin).toBe('https://site24.test');
    expect(typeof state.autoAllowed[0]?.at).toBe('number');
    expect(await siteStore.get('https://site24.test')).toBeUndefined();
  });
});

describe('a prompt in the agent\'s own thread', () => {
  it('tells the background program when a prompt opens and when it ends, however it ends', async () => {
    const { permissionPrompts } = await load();
    const tab = { id: 5, title: 'Cart' };
    const first = permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    const { id } = permissionPrompts.list()[0] ?? { id: '' };
    expect(daemon.sendPromptNotice).toHaveBeenLastCalledWith({
      type: 'browser.promptOpened',
      protocolVersion: PROTOCOL_VERSION,
      session: alice,
      // Asked with no report of what the agent may see, the notice names the tab by its id only, never by its title.
      prompt: { id, origin: 'https://shop.test', tool: 'act', tab: { id: 5, title: '' } },
    });
    await permissionPrompts.decide(id, 'allow-once');
    await first;
    expect(daemon.sendPromptNotice).toHaveBeenLastCalledWith({ type: 'browser.promptClosed', protocolVersion: PROTOCOL_VERSION, promptId: id });

    daemon.sendPromptNotice.mockClear();
    const second = permissionPrompts.authorize('https://shop.test', 'read', alice, tab);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    permissionPrompts.cancelSession(alice.id);
    await expect(second).rejects.toThrow('declined');
    expect(daemon.sendPromptNotice.mock.calls.map(([message]) => (message as { type: string }).type)).toEqual(['browser.promptOpened', 'browser.promptClosed']);
  });

  it('lets the session answer its own prompt once or by declining, and nobody else\'s, and never for good', async () => {
    const { permissionPrompts, sessionStore, handleRequest } = await load();
    await sessionStore.register(alice);
    await sessionStore.register(bob);
    const tab = { id: 5, title: 'Cart' };
    const waiting = permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    const promptId = permissionPrompts.list()[0]?.id ?? '';
    const decide = async (session: ToolSession, decision: string) =>
      await handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'r', method: 'prompt.decide', session, params: { promptId, decision } } as never);

    await expect(decide(bob, 'allow-once')).rejects.toThrow('No such permission request for this session');
    await expect(decide(alice, 'always-allow')).rejects.toThrow('Invalid answer');
    expect(permissionPrompts.list()).toHaveLength(1);
    expect(await decide(alice, 'allow-once')).toEqual({ decided: true });
    await expect(waiting).resolves.toBe('approved');
    await expect(decide(alice, 'allow-once')).rejects.toThrow('No such permission request for this session');

    const refused = permissionPrompts.authorize('https://shop.test', 'run_js', alice, tab);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    const second = permissionPrompts.list()[0]?.id ?? '';
    await handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'r', method: 'prompt.decide', session: alice, params: { promptId: second, decision: 'decline' } } as never);
    await expect(refused).rejects.toThrow('declined');
  });
});

describe('answering in the agent\'s chat can be turned off', () => {
  const SETTING = 'prompts.answerInChat';
  const setSetting = async (value: unknown): Promise<void> => {
    await (globalThis as unknown as { chrome: { storage: { local: { set(items: Record<string, unknown>): Promise<void> } } } }).chrome.storage.local.set({ [SETTING]: value });
  };

  async function waitingPrompt() {
    const loaded = await load();
    await loaded.sessionStore.register(alice);
    const waiting = loaded.permissionPrompts.authorize('https://shop.test', 'act', alice, { id: 5, title: 'Cart' });
    await vi.waitFor(() => expect(loaded.permissionPrompts.list()).toHaveLength(1));
    const promptId = loaded.permissionPrompts.list()[0]?.id ?? '';
    const fromChat = async (decision: string) =>
      await loaded.handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'r', method: 'prompt.decide', session: alice, params: { promptId, decision } } as never);
    return { ...loaded, waiting, promptId, fromChat };
  }

  it('counts an answer from the chat when the setting is on, as it does when the setting was never written', async () => {
    await setSetting(true);
    const { waiting, fromChat } = await waitingPrompt();
    expect(await fromChat('allow-once')).toEqual({ decided: true });
    await expect(waiting).resolves.toBe('approved');
  });

  it('ignores an Allow and a Decline from the chat when it is off, and the panel\'s card still decides', async () => {
    await setSetting(false);
    const { waiting, fromChat, promptId, permissionPrompts, handlePanelRequest } = await waitingPrompt();
    const refusal = "Answering permission requests in the agent's chat is turned off. The owner answers them in the Backseat Browser side panel.";
    await expect(fromChat('allow-once')).rejects.toThrow(refusal);
    await expect(fromChat('decline')).rejects.toThrow(refusal);
    expect(permissionPrompts.list().map((prompt) => prompt.id)).toEqual([promptId]);

    await handlePanelRequest({ type: 'panel.decide', promptId, decision: 'allow-once' });
    await expect(waiting).resolves.toBe('approved');
  });

  it('reads the setting at each answer: a prompt asked while it was on is not answered once it is off', async () => {
    const { waiting, fromChat, permissionPrompts } = await waitingPrompt();
    await setSetting(false);
    await expect(fromChat('allow-once')).rejects.toThrow('turned off');
    expect(permissionPrompts.list()).toHaveLength(1);
    await setSetting(true);
    expect(await fromChat('decline')).toEqual({ decided: true });
    await expect(waiting).rejects.toThrow('declined');
  });

  it('counts no answer from the chat when the setting cannot be read, and keeps the prompt for the panel', async () => {
    const { waiting, fromChat, promptId, permissionPrompts } = await waitingPrompt();
    const chrome = (globalThis as unknown as { chrome: { storage: { local: { get(key: string): Promise<unknown> } } } }).chrome;
    chrome.storage.local.get = async () => {
      throw new Error('storage is gone');
    };
    await expect(fromChat('allow-once')).rejects.toThrow('turned off');
    expect(permissionPrompts.list().map((prompt) => prompt.id)).toEqual([promptId]);
    await permissionPrompts.decide(promptId, 'decline');
    await expect(waiting).rejects.toThrow('declined');
  });

  it('tells the background program not to ask in the chat when the setting is off, and says nothing of it when it is on', async () => {
    const tab = { id: 5, title: 'Cart' };
    await setSetting(false);
    const { permissionPrompts } = await load();
    const off = permissionPrompts.authorize('https://shop.test', 'act', alice, tab);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    const offId = permissionPrompts.list()[0]?.id ?? '';
    expect(daemon.sendPromptNotice).toHaveBeenLastCalledWith({
      type: 'browser.promptOpened',
      protocolVersion: PROTOCOL_VERSION,
      session: alice,
      prompt: { id: offId, origin: 'https://shop.test', tool: 'act', tab: { id: 5, title: '' } },
      chatAnswers: false,
    });
    await permissionPrompts.decide(offId, 'allow-once');
    await off;

    await setSetting(true);
    const on = permissionPrompts.authorize('https://shop.test', 'read', alice, tab);
    await vi.waitFor(() => expect(permissionPrompts.list()).toHaveLength(1));
    const onId = permissionPrompts.list()[0]?.id ?? '';
    expect(daemon.sendPromptNotice).toHaveBeenLastCalledWith({
      type: 'browser.promptOpened',
      protocolVersion: PROTOCOL_VERSION,
      session: alice,
      prompt: { id: onId, origin: 'https://shop.test', tool: 'read', tab: { id: 5, title: '' } },
    });
    await permissionPrompts.decide(onId, 'allow-once');
    await on;
  });
});

describe('a group created collapsed for a session that turns out to be panel-started', () => {
  /** A session taken for self-started: its group 40 was created collapsed with its first tab. */
  async function collapsedSession(t3ThreadId?: string) {
    const loaded = await load();
    await loaded.sessionStore.register(alice, t3ThreadId);
    browser.addTab({ id: 41, url: 'https://agent.test/', groupId: 40 });
    await loaded.sessionStore.rememberGroup(alice.id, 40, true);
    return loaded;
  }

  it('expands when a session with no proven thread redeems its claim once the owner confirms it (Windows)', async () => {
    browser.platformOs = 'win';
    const { handlePanelRequest, handleRequest, threadConfirms } = await collapsedSession();
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' });
    expect(browser.groupUpdates).toEqual([]);
    const claimed = handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'r', method: 'session.claim', session: alice, params: { code: claim.code, route: 'message' } } as never);
    await vi.waitFor(() => expect(threadConfirms.list()).toHaveLength(1));
    threadConfirms.decide(threadConfirms.list()[0]?.id ?? '', 'yes');
    await claimed;
    expect(browser.groupUpdates).toEqual([{ groupId: 40, details: { collapsed: false } }]);
  });

  it('expands when the panel binds a code to the T3 thread the daemon proved the session runs for, and only then', async () => {
    const { handlePanelRequest, sessionStore } = await collapsedSession('th1');
    await sessionStore.register(bob, 'th2');
    browser.addTab({ id: 51, url: 'https://agent.test/', groupId: 50 });
    await sessionStore.rememberGroup(bob.id, 50, true);
    const claim = (await handlePanelRequest({ type: 'panel.t3Claim', tabId: 5 })) as { code: string };
    await handlePanelRequest({ type: 'panel.t3ClaimBind', code: claim.code, threadId: 'th1' });
    expect(browser.groupUpdates).toEqual([{ groupId: 40, details: { collapsed: false } }]);
    expect((await sessionStore.get(bob.id))?.groupStartedCollapsed).toBe(true);
  });

  it('is not expanded by a claim that fails', async () => {
    const { handleRequest } = await collapsedSession('th1');
    await expect(
      handleRequest({ type: 'browser.request', protocolVersion: PROTOCOL_VERSION, requestId: 'r', method: 'session.claim', session: alice, params: { code: 'never-issued-code-0001', route: 'message' } } as never),
    ).rejects.toThrow('Unknown claim code');
    expect(browser.groupUpdates).toEqual([]);
  });
});
