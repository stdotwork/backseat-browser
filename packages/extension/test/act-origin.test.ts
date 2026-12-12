import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageActionResult } from '@backseat-browser/protocol';

import { actOnPage } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

/** Settling and the closing read are stand-ins: the first runs `duringSettle` once, the second echoes the tab. */
let duringSettle: (() => void) | undefined;
let settleCalls = 0;
/** For each settle, how many key presses had been sent by then. */
const keysAtSettle: number[] = [];
vi.mock('../src/settle', () => ({
  sleep: async () => undefined,
  settlePage: async () => {
    settleCalls += 1;
    keysAtSettle.push(browser.commands.filter((command) => command.method === 'Input.dispatchKeyEvent').length);
    const run = duringSettle;
    duringSettle = undefined;
    run?.();
    return { settled: true, timedOut: false, elapsedMs: 0 };
  },
}));
vi.mock('../src/page', () => ({
  readPage: async (_session: unknown, tab: number): Promise<PageActionResult> => {
    const current = await chrome.tabs.get(tab);
    return { tab, title: current.title ?? '', url: current.url ?? '', epoch: 0, nodes: [] };
  },
  rememberPageSecrets: async (): Promise<void> => undefined,
}));

const A = 'http://a.test';
const B = 'http://b.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;
const press = [{ press: { key: 'Enter' } }, { press: { key: 'Tab' } }];

const browser = new FakeBrowser();
let tabId = 100;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  duringSettle = undefined;
  settleCalls = 0;
  keysAtSettle.length = 0;
  tabId += 10;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/form`, title: 'Form' });
});

/** The first input command of `kind` replaces the document before the browser handles it. */
function navigateBeforeInput(kind: 'Input.dispatchKeyEvent', url: string): void {
  browser.beforeCommand = (id, method) => {
    if (id !== tabId || method !== kind) return;
    browser.beforeCommand = undefined;
    browser.navigate(id, url, '');
  };
}

describe('act steps and document replacement', () => {
  it('goes on when a key press replaces the page with another one on the approved origin', async () => {
    navigateBeforeInput('Input.dispatchKeyEvent', `${A}/results`);
    const result = await actOnPage(session, tabId, press, [null, null], 0, A, reload);
    expect(result.failure).toBeUndefined();
    expect(result.url).toBe(`${A}/results`);
    expect(browser.commands.filter((command) => command.method === 'Input.dispatchKeyEvent')).toHaveLength(4);
  });

  it('stops when a page from another origin came and went during settling', async () => {
    duringSettle = () => {
      browser.navigate(tabId, `${B}/inbox`, '');
      browser.navigate(tabId, `${A}/form`, '');
    };
    const result = await actOnPage(session, tabId, press, [null, null], 0, A, reload);
    expect(result.failure).toMatchObject({ step: 1, action: 'press' });
    expect(result.failure?.error).toMatch(/changed to http:\/\/b\.test during the press step/);
    expect(browser.commands.filter((command) => command.method === 'Input.dispatchKeyEvent')).toHaveLength(2);
  });

  it('stops a step with a ref when another origin took the page before its input', async () => {
    // The agent's ref comes from a read of this document, after the debugger attached.
    await ensureAttached(tabId);
    const epoch = documentEpoch(tabId);
    // A type with a ref types in the page call that focuses the field.
    browser.commandHook = (_id, method) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { typed: true } } };
      return undefined;
    };
    browser.beforeCommand = (id, method) => {
      if (id !== tabId || method !== 'Runtime.callFunctionOn') return;
      browser.beforeCommand = undefined;
      browser.navigate(id, `${B}/inbox`, '');
      browser.navigate(id, `${A}/form`, '');
    };
    const steps = [{ type: { ref: 'e1', text: 'hello' } }, { type: { ref: 'e1', text: 'again' } }];
    const result = await actOnPage(session, tabId, steps, [7, 7], epoch, A, reload);
    expect(result.failure).toMatchObject({ step: 1, action: 'type' });
    expect(result.failure?.error).toMatch(/changed to http:\/\/b\.test during the type step/);
  });

  describe('settling', () => {
    const typed = [{ type: { text: 'a' } }, { type: { text: 'b' } }, { type: { text: 'c' } }];

    it('settles once before a step that acts on the page, not after each field change', async () => {
      const steps = [...typed, { press: { key: 'Enter' } }, { type: { text: 'd' } }];
      const result = await actOnPage(session, tabId, steps, [null, null, null, null, null], 0, A, reload);
      expect(result.failure).toBeUndefined();
      // Before the press (for the three field changes), after the press, and after the last step.
      expect(settleCalls).toBe(3);
      expect(keysAtSettle).toEqual([0, 2, 2]);
      expect(browser.commands.filter((command) => command.method === 'Input.insertText')).toHaveLength(4);
    });

    it('settles before a click that follows field changes the page has not answered yet', async () => {
      const result = await actOnPage(session, tabId, [typed[0]!, typed[1]!, { press: { key: 'Enter' } }], [null, null, null], 0, A, reload);
      expect(result.failure).toBeUndefined();
      expect(keysAtSettle[0]).toBe(0);
      expect(settleCalls).toBe(2);
    });

    it('settles once for a batch of field changes, at its end', async () => {
      await actOnPage(session, tabId, typed, [null, null, null], 0, A, reload);
      expect(settleCalls).toBe(1);
    });

    it('settles after a field change that began a network request', async () => {
      browser.beforeCommand = (id, method) => {
        if (id !== tabId || method !== 'Input.insertText') return;
        browser.beforeCommand = undefined;
        browser.request(id);
      };
      await actOnPage(session, tabId, typed, [null, null, null], 0, A, reload);
      expect(settleCalls).toBe(2);
    });

    it('settles after a field change that replaced the document', async () => {
      browser.beforeCommand = (id, method) => {
        if (id !== tabId || method !== 'Input.insertText') return;
        browser.beforeCommand = undefined;
        browser.navigate(id, `${A}/next`, '');
      };
      await actOnPage(session, tabId, typed, [null, null, null], 0, A, reload);
      expect(settleCalls).toBe(2);
    });

    it('refuses a ref step when the document was replaced after a step that skipped its settle', async () => {
      await ensureAttached(tabId);
      const epoch = documentEpoch(tabId);
      // The session is reloaded twice around the first step; the third time is the second step's start, and the
      // replacement lands there: after the first step looked for one, before the second one's ref is used.
      let reloads = 0;
      const replacing = async (): Promise<StoredSession> => {
        reloads += 1;
        if (reloads === 3) browser.navigate(tabId, `${A}/next`, '');
        return session;
      };
      const steps = [{ type: { text: 'x' } }, { type: { ref: 'e1', text: 'y' } }, { press: { key: 'Enter' } }];
      const result = await actOnPage(session, tabId, steps, [null, 7, null], epoch, A, replacing);
      expect(result.failure).toMatchObject({ step: 2, action: 'type' });
      expect(result.failure?.error).toMatch(/e1 is no longer on the page/);
      expect(browser.commands.filter((command) => command.method === 'Input.insertText')).toHaveLength(1);
    });

    it('names the field step that replaced the page when a later step finds its ref gone', async () => {
      await ensureAttached(tabId);
      const epoch = documentEpoch(tabId);
      browser.beforeCommand = (id, method) => {
        if (id !== tabId || method !== 'Input.insertText') return;
        browser.beforeCommand = undefined;
        browser.navigate(id, `${A}/next`, '');
      };
      const steps = [{ type: { text: 'x' } }, { type: { ref: 'e1', text: 'y' } }];
      const result = await actOnPage(session, tabId, steps, [null, 7], epoch, A, reload);
      expect(result.failure).toMatchObject({ step: 2, action: 'type' });
      expect(result.failure?.error).toMatch(/step 1 \(type\) replaced the page/);
    });
  });
});
