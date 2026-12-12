import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import { SET_VALUE_IN } from '../src/field-values';
import { ownerSecrets, SAVE_WAIT_MS } from '../src/secret-text';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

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
}));

// A save that never settles holds up every later one, so this file has the one test that makes it hang.
const A = 'http://a.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;
const browser = new FakeBrowser();
const tabId = 700;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/login`, title: 'Login' });
});

describe('the owner\'s fill and the save of its value', () => {
  it('types the value after `SAVE_WAIT_MS` when the save to session storage never settles', async () => {
    (chrome.storage.session as { set: unknown }).set = () => new Promise<void>(() => undefined);
    browser.commandHook = (_id, method, params) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
      if (method === 'Runtime.callFunctionOn') {
        const args = (params?.arguments as unknown[] | undefined) ?? [];
        return { result: { value: args.length < 4 ? { text: true } : { typed: true } } };
      }
      return undefined;
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await ensureAttached(tabId);
      browser.reportMainDocument(tabId, 'loader-1');
      const steps: ActStep[] = [{ fill: { ref: 'e2', secret: true } }];
      const finished = actOnPage(session, tabId, steps, [40], documentEpoch(tabId), A, reload, async () => 'Owner-Hung-Save-1');
      let done = false;
      void finished.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await finished;
      expect(result.failure).toBeUndefined();
      expect(ownerSecrets()).toContain('Owner-Hung-Save-1');
      const sent = browser.commands.flatMap((command) => {
        if (command.method === 'Input.insertText') return [command.params?.text];
        const text = (command.params?.arguments as Array<{ value?: unknown }> | undefined)?.[3];
        return command.method === 'Runtime.callFunctionOn' && command.params?.functionDeclaration === SET_VALUE_IN && text !== undefined ? [text.value] : [];
      });
      expect(sent).toEqual(['Owner-Hung-Save-1']);
    } finally {
      vi.useRealTimers();
    }
  });
});
