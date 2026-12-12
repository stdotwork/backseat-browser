import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage, type AskSecret } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import { SET_VALUE_IN } from '../src/field-values';
import { ownerUsingMessage } from '@backseat-browser/protocol';

import { setOwnerUsing } from '../src/owner-use';
import { knownSecrets, scrubKnown, scrubOwnerValues, scrubReported } from '../src/secret-text';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

const ownerFilled: Array<[number, number]> = [];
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
  noteOwnerFilled: (tab: number, backendId: number): void => void ownerFilled.push([tab, backendId]),
}));

const A = 'http://a.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;

const browser = new FakeBrowser();
let tabId = 300;
/** What the field answers when the step asks it to take a value: typed, or a refusal of the value's format. */
let fieldAnswer: unknown;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  ownerFilled.length = 0;
  fieldAnswer = { typed: true };
  tabId += 10;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/login`, title: 'Login' });
  browser.commandHook = (_id, method, params) => {
    if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: answerFor(params) } };
    return undefined;
  };
});

/**
 * What the page answers a call of `SET_VALUE_IN`: a call that only selects the field (no text argument) finds a text
 * field, whatever `fieldAnswer` says the typing does.
 */
function answerFor(params: Record<string, unknown> | undefined): unknown {
  const args = (params?.arguments as unknown[] | undefined) ?? [];
  return args.length < 4 && typeof fieldAnswer === 'object' && fieldAnswer !== null && 'typed' in fieldAnswer ? { text: true } : fieldAnswer;
}

async function run(steps: ActStep[], askSecret?: AskSecret, signal?: AbortSignal): Promise<PageActionResult> {
  await ensureAttached(tabId);
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  return await actOnPage(session, tabId, steps, steps.map((_, index) => 40 + index), documentEpoch(tabId), A, reload, askSecret, signal);
}

/** The text each step sent to be typed: in the page call that focuses the field (its fourth argument), or as input. */
const typed = (): unknown[] =>
  browser.commands
    .filter((command) => command.tabId === tabId)
    .flatMap((command) => {
      if (command.method === 'Input.insertText') return [command.params?.text];
      const text = (command.params?.arguments as Array<{ value?: unknown }> | undefined)?.[3];
      return command.method === 'Runtime.callFunctionOn' && command.params?.functionDeclaration === SET_VALUE_IN && text !== undefined ? [text.value] : [];
    });

describe('a fill whose value the owner enters', () => {
  it('types nothing when the batch is cancelled after the value came in, before it was typed', async () => {
    const batch = new AbortController();
    browser.commandHook = (_id, method, params) => {
      // The cancel lands while the field is scrolled into view, after the owner submitted the value.
      if (method === 'DOM.scrollIntoViewIfNeeded') batch.abort();
      if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: answerFor(params) } };
      return undefined;
    };
    const result = run([{ fill: { ref: 'e2', secret: true } }], async () => 'Owner-Secret-42', batch.signal);
    await expect(result).rejects.toThrow('The agent stopped waiting for this request, so it was not run.');
    expect(typed()).toEqual([]);
    expect(browser.commands.filter((command) => command.tabId === tabId && command.method === 'Runtime.callFunctionOn')).toEqual([]);
  });

  it('types nothing when the owner submits the value as the batch is cancelled', async () => {
    const batch = new AbortController();
    const result = run([{ fill: { ref: 'e2', secret: true } }, { click: { ref: 'e3' } }], async () => {
      // The value and the cancel arrive in the same turn: the value first.
      batch.abort();
      return 'Owner-Secret-42';
    }, batch.signal);
    await expect(result).rejects.toThrow('The agent stopped waiting for this request, so it was not run.');
    expect(typed()).toEqual([]);
    expect(browser.commands.filter((command) => command.tabId === tabId && command.method.startsWith('Input.'))).toEqual([]);
  });

  it('asks for the step by its index, types what the owner entered and remembers it as a secret of the tab', async () => {
    const asked: number[] = [];
    const result = await run([{ click: { ref: 'e1' } }, { fill: { ref: 'e2', secret: true } }], async (index) => {
      asked.push(index);
      return 'Owner-Secret-42';
    });
    expect(result.failure).toBeUndefined();
    expect(asked).toEqual([1]);
    expect(typed()).toEqual(['Owner-Secret-42']);
    expect(knownSecrets(tabId)).toContain('Owner-Secret-42');
    // The field itself is redacted on later reads of this document, whatever kind of field it is.
    expect(ownerFilled).toEqual([[tabId, 41]]);
  });

  it('takes the value out of what any other tab reports, one outside the tree of openers too', async () => {
    const result = await run([{ fill: { ref: 'e2', secret: true } }], async () => 'Owner-OTP 482913');
    expect(result.failure).toBeUndefined();
    // A tab the extension never saw a secret in, and that no page opened.
    const other = tabId + 5;
    expect(knownSecrets(other)).toContain('Owner-OTP 482913');
    expect(scrubReported(other, 'Pasted owner-otp 482913 here', false)).toBe('Pasted <redacted> here');
    expect(scrubReported(other, 'http://b.test/?q=Owner-OTP%20482913&x=1', true)).toBe('http://b.test/?q=<redacted>&x=1');
    expect(scrubReported(undefined, 'http://b.test/?q=Owner-OTP+482913', true)).toBe('http://b.test/?q=<redacted>');
    expect(scrubKnown(other, 'Saved Owner-OTP 482913')).toBe('Saved <redacted>');
    expect(scrubOwnerValues({ value: 'Owner-OTP 482913', list: ['x Owner-OTP 482913'], 'Owner-OTP 482913': 1 })).toEqual({
      value: '<redacted>',
      list: ['x <redacted>'],
      '<redacted>': 1,
    });
  });

  it('fails the step in one line and types nothing when the owner declines', async () => {
    const result = await run([{ fill: { ref: 'e2', secret: true } }, { click: { ref: 'e3' } }], async () => {
      throw new Error('The owner declined to enter the value on http://a.test.');
    });
    expect(result.failure).toEqual({ step: 1, action: 'fill', error: 'The owner declined to enter the value on http://a.test.' });
    expect(typed()).toEqual([]);
    expect(browser.commands.some((command) => command.method === 'Input.dispatchMouseEvent')).toBe(false);
  });

  it('does not ask the owner for a value on a tab they took while the batch ran', async () => {
    const asked: number[] = [];
    browser.beforeCommand = async (id, method) => {
      if (id !== tabId || method !== 'Input.dispatchMouseEvent') return;
      browser.beforeCommand = undefined;
      await setOwnerUsing(tabId, true);
    };
    const result = await run([{ click: { ref: 'e1' } }, { fill: { ref: 'e2', secret: true } }], async (index) => {
      asked.push(index);
      return 'Owner-Secret-42';
    });
    await setOwnerUsing(tabId, false);
    expect(result.failure).toEqual({ step: 2, action: 'fill', error: ownerUsingMessage(tabId) });
    expect(asked).toEqual([]);
    expect(typed()).toEqual([]);
  });

  it('fails when nobody can be asked', async () => {
    const result = await run([{ fill: { ref: 'e2', secret: true } }]);
    expect(result.failure?.error).toBe('The owner cannot be asked for this value');
    expect(typed()).toEqual([]);
  });

  it('never quotes the value in an error the field gives', async () => {
    fieldAnswer = { refused: 'date' };
    const result = await run([{ fill: { ref: 'e2', secret: true } }], async () => ' Owner "quoted" 99 ');
    expect(result.failure?.step).toBe(1);
    expect(result.failure?.error).toContain('e2 is a date input');
    expect(result.failure?.error).not.toContain('quoted');
    expect(result.failure?.error).not.toContain('99');
  });

  it('never quotes the value in the error of a later step when the page alerted it', async () => {
    browser.commandHook = (_id, method, params) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
      if (method === 'Runtime.callFunctionOn') {
        const answer = answerFor(params);
        // The page shows what was typed in an alert, as soon as the value is in the field.
        if (typed().length > 0) browser.openDialog(tabId, 'You entered Owner-Alert-77 here');
        return { result: { value: answer } };
      }
      return undefined;
    };
    const result = await run([{ fill: { ref: 'e2', secret: true } }, { press: { key: 'Tab' } }], async () => 'Owner-Alert-77');
    expect(result.failure).toMatchObject({ step: 2, action: 'press' });
    expect(result.failure?.error).toContain('waiting on a JavaScript alert');
    expect(result.failure?.error).not.toContain('Owner-Alert-77');
    expect(result.dialog).not.toContain('Owner-Alert-77');
  });

  it('never quotes a value with a quote and a backslash in the error of a later step when the page alerted it', async () => {
    const value = 'p@ss"w0rd\\x';
    browser.commandHook = (_id, method, params) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
      if (method === 'Runtime.callFunctionOn') {
        const answer = answerFor(params);
        if (typed().length > 0) browser.openDialog(tabId, `You entered ${value} here`);
        return { result: { value: answer } };
      }
      return undefined;
    };
    const result = await run([{ fill: { ref: 'e2', secret: true } }, { press: { key: 'Tab' } }], async () => value);
    expect(result.failure).toMatchObject({ step: 2, action: 'press' });
    expect(result.failure?.error).toContain('waiting on a JavaScript alert: "You entered <redacted> here"');
    expect(result.dialog).toContain('waiting on a JavaScript alert: "You entered <redacted> here"');
    expect(result.failure?.error).not.toContain('w0rd');
    expect(result.dialog).not.toContain('w0rd');
  });

  it('never quotes the value in the error of a later step when the page threw it', async () => {
    let filled = false;
    browser.commandHook = (_id, method, params) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'field-1' } };
      if (method === 'Runtime.callFunctionOn') {
        if (filled) return { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: rejected Owner-Throw-88 as a code' } } };
        const answer = answerFor(params);
        if (typed().length > 0) filled = true;
        return { result: { value: answer } };
      }
      return undefined;
    };
    const result = await run([{ fill: { ref: 'e2', secret: true } }, { type: { ref: 'e3', text: 'hello' } }], async () => 'Owner-Throw-88');
    expect(result.failure).toMatchObject({ step: 2, action: 'type' });
    expect(result.failure?.error).toContain('rejected');
    expect(result.failure?.error).not.toContain('Owner-Throw-88');
  });

  it('asks nobody when an earlier step of the batch already replaced the page', async () => {
    browser.beforeCommand = (id, method) => {
      if (id !== tabId || method !== 'Input.dispatchMouseEvent') return;
      browser.beforeCommand = undefined;
      browser.navigate(id, `${A}/next`, '');
    };
    let asked = 0;
    const result = await run([{ click: { ref: 'e1' } }, { fill: { ref: 'e2', secret: true } }], async () => {
      asked += 1;
      return 'Owner-Secret-44';
    });
    expect(asked).toBe(0);
    expect(result.failure).toMatchObject({ step: 2, action: 'fill' });
    expect(result.failure?.error).toMatch(/e2 is no longer on the page; read again/);
    expect(typed()).toEqual([]);
  });

  it('runs the checks after the owner answered: a page that moved meanwhile is not filled', async () => {
    const ran = run([{ fill: { ref: 'e2', secret: true } }], async () => {
      browser.navigate(tabId, 'http://b.test/elsewhere', '');
      return 'Owner-Secret-43';
    });
    await expect(ran).rejects.toThrow(/moved from http:\/\/a\.test to http:\/\/b\.test/);
    expect(typed()).toEqual([]);
  });
});
