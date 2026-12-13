import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage, TEXT_DID_NOT_APPEAR } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import { rememberOwnerSecret, rememberSecrets } from '../src/secret-text';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

/**
 * Settling and sleeping are stand-ins that record what they were asked for, in order: `settle 500` for a settle that lasts
 * at least 500 ms, `sleep 500`. A settle runs `duringSettle` once, the place for the page to move while it watches.
 */
const timeline: string[] = [];
let duringSettle: (() => void) | undefined;
vi.mock('../src/settle', () => ({
  sleep: async (ms: number) => void timeline.push(`sleep ${ms}`),
  settlePage: async (_tab: number, minMs = 0) => {
    timeline.push(`settle ${minMs}`);
    const run = duringSettle;
    duringSettle = undefined;
    run?.();
    return { settled: true, timedOut: false, elapsedMs: minMs };
  },
}));
vi.mock('../src/page', () => ({
  readPage: async (_session: unknown, tab: number): Promise<PageActionResult> => {
    const current = await chrome.tabs.get(tab);
    return { tab, title: current.title ?? '', url: current.url ?? '', epoch: 0, nodes: [] };
  },
  rememberPageSecrets: async (): Promise<void> => undefined,
  ownerFilledIds: (): number[] => [],
}));

const A = 'http://a.test';
const B = 'http://b.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;

const browser = new FakeBrowser();
let tabId = 100;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  timeline.length = 0;
  duringSettle = undefined;
  tabId += 10;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/form`, title: 'Form' });
  // Input steps log themselves in the timeline, so it shows what ran between the settles.
  browser.beforeCommand = (id, method, params) => {
    if (id !== tabId) return;
    if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') timeline.push('click');
    if (method === 'Input.dispatchKeyEvent' && params?.type !== 'keyUp') timeline.push(`press ${String(params?.key)}`);
    if (method === 'Input.insertText') timeline.push(`type ${String(params?.text)}`);
  };
});

async function run(steps: ActStep[]): Promise<PageActionResult> {
  await ensureAttached(tabId);
  // The top frame names its document, so a dialog from it is known to be the page's own.
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  return await actOnPage(session, tabId, steps, steps.map(() => 7), documentEpoch(tabId), A, reload);
}

describe('a wait for a time', () => {
  it('is one settle that lasts the wait, with no settle of its own for the step before it', async () => {
    const result = await run([{ click: { ref: 'e1' } }, { wait: { ms: 500 } }, { press: { key: 'Enter' } }]);
    expect(result.failure).toBeUndefined();
    // Before: click, settle 0, sleep 500, settle 0, press, settle 0.
    expect(timeline).toEqual(['click', 'settle 500', 'press Enter', 'settle 0']);
  });

  it('takes over the settle that field changes before it would have had', async () => {
    const result = await run([{ type: { text: 'a' } }, { type: { text: 'b' } }, { wait: { ms: 300 } }]);
    expect(result.failure).toBeUndefined();
    // Before: type a, type b, settle 0, sleep 300, settle 0.
    expect(timeline).toEqual(['type a', 'type b', 'settle 300']);
  });

  it('of no time still settles once after the step before it', async () => {
    await run([{ press: { key: 'Tab' } }, { wait: { ms: 0 } }]);
    expect(timeline).toEqual(['press Tab', 'settle 0']);
  });

  it('after another wait waits again in full: a wait never leaves its time to the next one', async () => {
    await run([{ wait: { ms: 400 } }, { wait: { ms: 600 } }]);
    expect(timeline).toEqual(['settle 400', 'settle 600']);
  });

  it('for text keeps the settle before it', async () => {
    browser.tabs.get(tabId)!.text = 'Ready';
    await run([{ click: { ref: 'e1' } }, { wait: { for: 'Ready' } }]);
    expect(timeline).toEqual(['click', 'settle 0', 'settle 0']);
  });

  it('for text refuses to evaluate after the tab navigates to another origin', async () => {
    browser.tabs.get(tabId)!.text = 'Loading';
    let checks = 0;
    browser.beforeCommand = (id, method) => {
      if (id !== tabId || method !== 'Runtime.evaluate') return;
      checks += 1;
      if (checks === 1) browser.navigate(id, `${B}/secret`, 'SecretText');
    };
    await expect(run([{ wait: { for: 'SecretText' } }])).rejects.toThrow(/moved from http:\/\/a\.test to http:\/\/b\.test/);
    expect(browser.evaluated.filter((entry) => entry.origin === B)).toEqual([]);
  });

  it('dispatches rawKeyDown without text for modifier shortcuts and includes macOS editing commands for Meta shortcuts', async () => {
    await run([
      { press: { key: 'Control+a' } },
      { press: { key: 'Meta+c' } },
      { press: { key: 'Meta+Shift+z' } },
    ]);
    const downs = browser.commands.filter((c) => c.method === 'Input.dispatchKeyEvent' && c.params?.type !== 'keyUp');
    expect(downs[0]?.params).toMatchObject({ type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2 });
    expect(downs[0]?.params).not.toHaveProperty('text');
    expect(downs[1]?.params).toMatchObject({ type: 'rawKeyDown', key: 'c', code: 'KeyC', modifiers: 4, commands: ['copy'] });
    expect(downs[1]?.params).not.toHaveProperty('text');
    expect(downs[2]?.params).toMatchObject({ type: 'rawKeyDown', key: 'z', code: 'KeyZ', modifiers: 12, commands: ['redo'] });
    expect(downs[2]?.params).not.toHaveProperty('text');
  });

  it('stops the batch at the step before it when a page from another origin came and went while it waited', async () => {
    duringSettle = () => {
      browser.navigate(tabId, `${B}/inbox`, '');
      browser.navigate(tabId, `${A}/form`, '');
    };
    const result = await run([{ click: { ref: 'e1' } }, { wait: { ms: 500 } }, { press: { key: 'Enter' } }]);
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/changed to http:\/\/b\.test during the click step/);
    expect(timeline).toEqual(['click', 'settle 500']);
  });

  it('names the field step before it that replaced the page, for a later step\'s stale ref', async () => {
    browser.beforeCommand = (id, method) => {
      if (id !== tabId || method !== 'Input.insertText') return;
      browser.beforeCommand = undefined;
      browser.navigate(id, `${A}/next`, '');
    };
    const result = await run([{ type: { text: 'x' } }, { wait: { ms: 200 } }, { type: { ref: 'e1', text: 'y' } }]);
    expect(result.failure).toMatchObject({ step: 3, action: 'type' });
    expect(result.failure?.error).toMatch(/e1 is no longer on the page; read again \(document epoch \d+ -> \d+; step 1 \(type\) replaced the page\)/);
  });

  it('while a dialog is open sleeps the wait and settles for no longer, as before', async () => {
    browser.beforeCommand = (id, method, params) => {
      if (id !== tabId || method !== 'Input.dispatchMouseEvent' || params?.type !== 'mouseReleased') return;
      browser.openDialog(tabId, 'Sure?');
    };
    const result = await run([{ click: { ref: 'e1' } }, { wait: { ms: 500 } }]);
    expect(result.failure).toBeUndefined();
    expect(result.dialog).toMatch(/waiting on a JavaScript alert: "Sure\?"/);
    expect(timeline).toEqual(['sleep 500', 'settle 0']);
  });
});

describe('a wait for text', () => {
  /** Each look at the clock moves it a second on, so a wait that never matches gives up after ten looks, not ten seconds. */
  function fastClock(): void {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1_000));
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches the page\'s text as a read shows it, so a secret the tab holds, text around it or part of it never matches', async () => {
    browser.tabs.get(tabId)!.text = 'Your code is\nhunter2-secret today. Account owner-pass-77 Done';
    rememberSecrets(tabId, ['hunter2-secret']);
    await rememberOwnerSecret('owner-pass-77');
    fastClock();
    for (const guess of ['hunter2-secret', 'HUNTER2-SECRET', 'is hunter2-secret today', 'hunter2', 'is hunter', 'ter2-sec', 'owner-pass-77', 'Account owner-pass', 'pass-77 Done']) {
      const result = await run([{ wait: { for: guess } }]);
      expect(result.failure, guess).toEqual({ step: 1, action: 'wait', error: TEXT_DID_NOT_APPEAR });
    }
    // The text around the values still matches, across the line break the read collapses.
    expect((await run([{ wait: { for: 'Done' } }])).failure).toBeUndefined();
    expect((await run([{ wait: { for: 'Your code is <redacted> today' } }])).failure).toBeUndefined();
  });

  it('fails with one fixed line that names no text, the same for a secret and for text that is not there', async () => {
    browser.tabs.get(tabId)!.text = 'Signed in as hunter2-secret';
    rememberSecrets(tabId, ['hunter2-secret']);
    fastClock();
    const secret = await run([{ wait: { for: 'hunter2-secret' } }]);
    const absent = await run([{ wait: { for: 'Nowhere on the page' } }]);
    expect(secret.failure?.error).toBe('The text did not appear within 10 seconds.');
    expect(absent.failure?.error).toBe(secret.failure?.error);
  });
});
