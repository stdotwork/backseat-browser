import vm from 'node:vm';

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import { SET_VALUE_IN } from '../src/field-values';
import { restrictedPageError } from '../src/permissions';
import { rememberOwnerSecret, rememberSecrets, scrubReported } from '../src/secret-text';
import { assertSessionTab, type StoredSession } from '../src/sessions';
import { resolveSessionTab } from '../src/tabs';
import { FakeBrowser } from './fake-browser';

/**
 * What the agent sent is never quoted back in an error: an error that quoted it would have the secrets the tab and the
 * owner hold taken out of it, and so show `<redacted>` for a guess that is one. Each test here sends a guess that is a
 * remembered secret and a value that is not, and the two errors must be the same text, with no marker in either.
 */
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
  ownerFilledIds: (): number[] => [],
}));

const A = 'http://a.test';
const TAB_SECRET = 'tab-secret-4417';
const OWNER_SECRET = 'owner-secret-9021';
/** A secret of the owner's that is only digits, which a tab id can be. */
const OWNER_NUMBER = '90817';
const MARKER = '<redacted>';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;

/** What the agent is sent for an error that leaves the extension: `background.ts` takes the owner's values out of it a last time. */
const leaving = (message: string): string => scrubReported(undefined, message, false);

class FakeSelect {
  readonly options = [
    { value: 'pro', label: 'Pro plan', text: 'Pro plan' },
    { value: 'free', label: 'Free plan', text: 'Free plan' },
  ];
  value = '';
  dispatchEvent(): boolean {
    return true;
  }
}

const browser = new FakeBrowser();
let tabId = 100;
/** What the step's ref names: a select, or something that is not one. */
let target: object;
/** What the page says to a call that sets a time, a date, a color or a range: its own refusal of the value. */
let refuses = true;

beforeAll(async () => {
  browser.install();
  initCdp();
  await rememberOwnerSecret(OWNER_SECRET);
  await rememberOwnerSecret(OWNER_NUMBER);
});

beforeEach(() => {
  browser.reset();
  tabId += 10;
  target = new FakeSelect();
  refuses = true;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/form`, title: 'Form' });
  rememberSecrets(tabId, [TAB_SECRET]);
  browser.commandHook = (id, method, params) => {
    if (id !== tabId) return undefined;
    if (method === 'DOM.resolveNode') return { object: { objectId: 'node-1' } };
    if (method !== 'Runtime.callFunctionOn') return undefined;
    // The date field's own answer to the text it was given.
    if (params?.functionDeclaration === SET_VALUE_IN) return { result: { value: refuses ? { refused: 'date' } : { set: true } } };
    // Script the page runs really runs, and a script that throws is answered as the browser does: no value, and the exception.
    const sandbox = { HTMLSelectElement: FakeSelect, Event: class {} };
    const run = vm.runInNewContext(`(${String(params?.functionDeclaration)})`, sandbox) as (...args: unknown[]) => unknown;
    const args = ((params?.arguments as Array<{ value?: unknown }> | undefined) ?? []).map((argument) => argument.value);
    try {
      return { result: { value: run.apply(target, args) } };
    } catch (error) {
      return { result: { type: 'object', subtype: 'error', description: String(error) }, exceptionDetails: { text: 'Uncaught', exception: { description: String(error) } } };
    }
  };
});

async function run(steps: ActStep[]): Promise<PageActionResult> {
  await ensureAttached(tabId);
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  return await actOnPage(session, tabId, steps, steps.map(() => 7), documentEpoch(tabId), A, reload);
}

/** The error each step fails with, as the agent is sent it. */
async function errorsOf(steps: ActStep[]): Promise<string[]> {
  const errors: string[] = [];
  for (const step of steps) {
    const result = await run([step]);
    expect(result.failure, JSON.stringify(step)).toBeDefined();
    errors.push(leaving(result.failure?.error ?? ''));
  }
  return errors;
}

function expectNothingQuoted(errors: string[], sent: string[]): void {
  expect(new Set(errors).size, errors.join('\n')).toBe(1);
  for (const error of errors) {
    expect(error).not.toContain(MARKER);
    for (const value of sent) expect(error).not.toContain(value);
  }
}

describe('a select that finds no option', () => {
  const guesses = [TAB_SECRET, OWNER_SECRET, `Pro ${TAB_SECRET}`, 'Enterprise plan'];

  it('says the same for a guess at a secret as for any other value, and quotes none of them', async () => {
    const errors = await errorsOf(guesses.map((value): ActStep => ({ select: { ref: 'e1', value } })));
    expectNothingQuoted(errors, guesses);
    expect(errors[0]).toBe('e1 has no option whose value, label or text is the one given, so nothing was selected.');
  });

  it('says what went wrong when the element is not a select, the same for any value', async () => {
    target = {};
    const errors = await errorsOf([TAB_SECRET, 'Pro'].map((value): ActStep => ({ select: { ref: 'e1', value } })));
    expectNothingQuoted(errors, [TAB_SECRET]);
    expect(errors[0]).toBe('e1 is not a select, so nothing was selected.');
  });

  it('still picks an option by its value, label or text', async () => {
    for (const value of ['pro', 'Free plan']) {
      const result = await run([{ select: { ref: 'e1', value } }]);
      expect(result.failure, value).toBeUndefined();
    }
    expect((target as FakeSelect).value).toBe('free');
  });
});

describe('a fill or a type into a field that takes a format', () => {
  const guesses = [TAB_SECRET, OWNER_SECRET, 'next tuesday'];

  it('says the same for a guess at a secret as for any other value, and quotes none of them', async () => {
    for (const make of [
      (text: string): ActStep => ({ fill: { ref: 'e1', value: text } }),
      (text: string): ActStep => ({ type: { ref: 'e1', text } }),
    ]) {
      const errors = await errorsOf(guesses.map(make));
      expectNothingQuoted(errors, guesses);
      expect(errors[0]).toBe('e1 is a date input and takes a date as YYYY-MM-DD, such as 2026-12-01; the value given is not one it accepts');
    }
  });

  it('does not show a value the owner enters either', async () => {
    await ensureAttached(tabId);
    browser.reportMainDocument(tabId, `loader-${tabId}`);
    const result = await actOnPage(session, tabId, [{ fill: { ref: 'e1', secret: true } }], [7], documentEpoch(tabId), A, reload, async () => 'owner-typed-5530');
    expect(result.failure?.error).toBe('e1 is a date input and takes a date as YYYY-MM-DD, such as 2026-12-01; the value given is not one it accepts');
  });
});

describe('a key press that names no key', () => {
  it('says the same for a guess at a secret as for any other name, and quotes none of them', async () => {
    const names = [TAB_SECRET, OWNER_SECRET, `Control+${TAB_SECRET}`, 'F99'];
    const errors = await errorsOf(names.map((key): ActStep => ({ press: { key } })));
    expectNothingQuoted(errors, names);
    expect(errors[0]).toBe('Unknown key name. Use a character or a name such as Enter, Escape, Tab, ArrowDown or F5.');
  });
});

describe('a tab the agent names', () => {
  it('is not quoted when it does not exist, so a number that is a secret is not told from any other', async () => {
    const errors: string[] = [];
    for (const id of [Number(OWNER_NUMBER), 90818, 4]) {
      await expect(resolveSessionTab(session, id)).rejects.toSatisfy((error: Error) => {
        errors.push(leaving(error.message));
        return true;
      });
    }
    expectNothingQuoted(errors, [OWNER_NUMBER]);
    expect(errors[0]).toBe('No tab with that id');
  });

  it('is not quoted when it is outside the session either', () => {
    const errors = [Number(OWNER_NUMBER), 90818].map((id) => {
      try {
        assertSessionTab(session, { id, groupId: 99 });
      } catch (error) {
        return leaving((error as Error).message);
      }
      return '';
    });
    expectNothingQuoted(errors, [OWNER_NUMBER]);
    expect(errors[0]).toMatch(/^That tab is not available to this session\./);
  });
});

describe('an address with a scheme the agent made up', () => {
  it('does not quote the scheme, so a secret is not told from any other', () => {
    const errors = [`${OWNER_SECRET}://x`, 'nonsense-scheme://x'].map((address) => leaving(restrictedPageError(address) ?? ''));
    expectNothingQuoted(errors, [OWNER_SECRET, 'nonsense-scheme']);
    expect(errors[0]).toBe('Backseat Browser cannot access this page: its scheme is not supported. Use a regular http(s) page.');
  });
});
