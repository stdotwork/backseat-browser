import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import { COPY_REFUSED, OWNER_VALUE_IN_FOCUS } from '../src/owner-copy';
import { rememberOwnerSecret } from '../src/secret-text';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

/** The fields the owner filled on the tab's document, by DOM node id, as `page.ts` keeps them. */
let ownerFilled: number[] = [];
vi.mock('../src/settle', () => ({
  sleep: async () => undefined,
  settlePage: async () => ({ settled: true, timedOut: false, elapsedMs: 0 }),
}));
vi.mock('../src/page', () => ({
  readPage: async (_session: unknown, tab: number): Promise<PageActionResult> => {
    const current = await chrome.tabs.get(tab);
    return { tab, title: current.title ?? '', url: current.url ?? '', epoch: 0, nodes: [] };
  },
  rememberPageSecrets: async (): Promise<void> => undefined,
  noteOwnerFilled: (): void => undefined,
  ownerFilledIds: (): number[] => ownerFilled,
}));

const A = 'http://a.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;

const browser = new FakeBrowser();
let tabId = 700;
/** What the page answers the check: whether the focus or the selection is on a value the owner entered. */
let inFocus: unknown;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  ownerFilled = [];
  inFocus = true;
  tabId += 10;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/pay`, title: 'Pay' });
  browser.commandHook = (_id, method, params) => {
    if (method === 'DOM.resolveNode') return { object: { objectId: `field-${String(params?.backendNodeId)}` } };
    if (method === 'Runtime.callFunctionOn' && params?.functionDeclaration === OWNER_VALUE_IN_FOCUS) {
      return inFocus instanceof Error ? { exceptionDetails: { text: inFocus.message } } : { result: { value: inFocus } };
    }
    return undefined;
  };
});

async function run(steps: ActStep[]): Promise<PageActionResult> {
  await ensureAttached(tabId);
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  return await actOnPage(session, tabId, steps, steps.map(() => null), documentEpoch(tabId), A, reload);
}

const keyDowns = () => browser.commands.filter((command) => command.tabId === tabId && command.method === 'Input.dispatchKeyEvent');
const checks = () =>
  browser.commands.filter((command) => command.tabId === tabId && command.method === 'Runtime.callFunctionOn' && command.params?.functionDeclaration === OWNER_VALUE_IN_FOCUS);

const REFUSED = ['Control+C', 'control+c', 'Ctrl+X', 'Control+A', 'Meta+C', 'Cmd+X', 'Meta+A', 'Control+Shift+C', 'Control+Insert', 'Shift+Delete'];

describe('a copy, cut or select-all key', () => {
  it('is pressed without asking the page while the owner entered nothing', async () => {
    const result = await run([{ press: { key: 'Control+C' } }, { press: { key: 'Meta+A' } }]);
    expect(result.failure).toBeUndefined();
    expect(checks()).toEqual([]);
    expect(keyDowns().filter((command) => command.params?.type !== 'keyUp').map((command) => command.params?.key)).toEqual(['C', 'A']);
  });

  it.each(REFUSED)('%s is refused on a field the owner filled, and nothing is pressed', async (key) => {
    ownerFilled = [41];
    const result = await run([{ press: { key } }, { press: { key: 'Enter' } }]);
    expect(result.failure).toEqual({ step: 1, action: 'press', error: COPY_REFUSED });
    expect(keyDowns()).toEqual([]);
    // The page was asked about the field the owner filled, in Backseat Browser's own world.
    const resolved = browser.commands.find((command) => command.tabId === tabId && command.method === 'DOM.resolveNode');
    expect(resolved?.params).toMatchObject({ backendNodeId: 41, executionContextId: 900 + tabId });
    expect(checks()[0]?.params?.arguments).toEqual([{ value: [] }, { objectId: 'field-41' }]);
  });

  it('works on a field the owner did not fill', async () => {
    ownerFilled = [41];
    inFocus = false;
    const result = await run([{ press: { key: 'Control+A' } }, { press: { key: 'Control+C' } }, { press: { key: 'Meta+C' } }]);
    expect(result.failure).toBeUndefined();
    const downs = keyDowns().filter((command) => command.params?.type !== 'keyUp');
    expect(downs.map((command) => command.params?.key)).toEqual(['A', 'C', 'C']);
    expect(downs[2]?.params).toMatchObject({ modifiers: 4, commands: ['copy'] });
    expect(checks()).toHaveLength(3);
  });

  it('other keys are pressed without a check, on a field the owner filled too', async () => {
    ownerFilled = [41];
    const result = await run([{ press: { key: 'Control+V' } }, { press: { key: 'Shift+Insert' } }, { press: { key: 'Delete' } }, { press: { key: 'c' } }]);
    expect(result.failure).toBeUndefined();
    expect(checks()).toEqual([]);
    expect(keyDowns().filter((command) => command.params?.type !== 'keyUp')).toHaveLength(4);
  });

  it('is refused when the page cannot be asked', async () => {
    ownerFilled = [41];
    inFocus = new Error('Uncaught');
    const result = await run([{ press: { key: 'Control+C' } }]);
    expect(result.failure?.error).toMatch(/^Copy, cut and select-all keys are refused while the values the owner entered on this page cannot be checked/);
    expect(keyDowns()).toEqual([]);
  });

  it('is checked against the values the owner entered in any tab, which the check gets and the reply never names', async () => {
    rememberOwnerSecret('Owner-Card-4111 1111');
    const result = await run([{ press: { key: 'Control+C' } }]);
    expect(result.failure).toEqual({ step: 1, action: 'press', error: COPY_REFUSED });
    expect(checks()[0]?.params?.arguments).toEqual([{ value: ['Owner-Card-4111 1111'] }]);
    expect(JSON.stringify(result)).not.toContain('4111');
  });
});
