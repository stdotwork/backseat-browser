import vm from 'node:vm';

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
import { SET_VALUE_IN } from '../src/field-values';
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

/**
 * A page with one text field and a frame of another origin, as the browser routes text to them. `Input.insertText`
 * goes to the frame that holds the focus when it arrives. Script the page runs (`Runtime.callFunctionOn`) really runs,
 * against stand-ins for the field and its document; `execCommand('insertText')` there inserts into the field the
 * document's selection is in, which focusing a field moves there, as Chromium's does, so it cannot reach the other frame.
 */
class Page {
  /** The frame the browser sends typed text to: the page's or the other origin's. */
  focusedFrame: 'page' | 'thief' = 'page';
  thiefValue = '';
  /** Runs after every command the extension sends once the field was focused: the other frame takes the focus back. */
  stealAfterEachCommand = false;
  /** The page's own focus handler on the field hands the focus to the other frame, as it runs. */
  handsFocusToFrame = false;
  /** The page's handler of `beforeinput` cancels typing it did not get from the browser, and puts nothing in. */
  cancelsUntrustedTyping = false;
  /** The page replaced its timers with ones that never run, before the step. */
  stoppedTimers = false;
  /** The page's body: the parent of its fields. */
  readonly body = { childNodes: [] as unknown[] };
  readonly frameElement = { tagName: 'IFRAME' };
  /** A field of the page outside the wrapper: it gets the focus when the wrapper hands it there. */
  readonly outside = new FakeField(this, 'text');
  readonly document: FakeDocument;
  readonly field: FakeField;

  /** What the step's ref names: the field, or a wrapper that hands the focus on (see `wrap`). */
  target: FakeField | FakeWrapper;
  constructor(type = 'text') {
    this.document = new FakeDocument(this);
    this.field = new FakeField(this, type);
    this.field.parentNode = this.body;
    this.outside.parentNode = this.body;
    this.body.childNodes.push(this.field, this.outside);
    this.target = this.field;
  }

  /** The ref names a wrapper (a `div` with a role and a tabindex) that hands the focus to `goesTo` when it gets it. */
  wrap(goesTo: 'field' | 'outside' | 'frame'): FakeWrapper {
    const wrapper = new FakeWrapper(this, goesTo);
    if (goesTo === 'field') {
      this.field.parentNode = wrapper;
      wrapper.childNodes.push(this.field);
    }
    this.target = wrapper;
    return wrapper;
  }

  focusField(): void {
    if (this.document.activeElement !== this.field) this.document.selectionIn = this.field;
    this.document.activeElement = this.field;
    this.focusedFrame = 'page';
    if (this.handsFocusToFrame) this.steal();
  }

  steal(): void {
    this.document.activeElement = this.frameElement;
    this.focusedFrame = 'thief';
  }

  /** Text the browser delivers to the focused frame, as `Input.insertText` does. */
  deliver(text: string): void {
    if (this.focusedFrame === 'thief') this.thiefValue += text;
    else this.document.insertIntoActive(text);
  }
}

class FakeDocument {
  activeElement: unknown = null;
  /** The field the document's selection is in, shown as the field in its parent, where typed text goes. */
  selectionIn: FakeField | null = null;
  readonly defaultView = {};
  constructor(private readonly page: Page) {}
  getSelection(): unknown {
    const holder = this.selectionIn;
    return {
      rangeCount: holder === null ? 0 : 1,
      getComposedRanges: () => {
        if (holder === null) return [];
        const parent = holder.parentNode as { childNodes: unknown[] };
        const index = parent.childNodes.indexOf(holder);
        return [{ startContainer: parent, startOffset: index, endContainer: parent, endOffset: index + 1 }];
      },
    };
  }
  insertIntoActive(text: string): boolean {
    const active = this.selectionIn;
    if (!(active instanceof FakeField)) return false;
    active.value = active.selectedAll ? text : active.value + text;
    active.selectedAll = false;
    return true;
  }
  execCommand(command: string, _ui: boolean, text: string): boolean {
    return command === 'insertText' ? this.insertIntoActive(text) : false;
  }
  createEvent(): { initTextEvent: () => void; type: string } {
    return { type: 'textInput', initTextEvent: () => undefined };
  }
  hasFocus(): boolean {
    return this.page.focusedFrame === 'page';
  }
}

/** A wrapper that takes no text itself and hands the focus to the inner field, to a field outside it, or to a frame. */
class FakeWrapper {
  readOnly = false;
  disabled = false;
  isContentEditable = false;
  parentNode = null;
  readonly childNodes: unknown[] = [];
  events: string[] = [];
  constructor(
    private readonly page: Page,
    private readonly goesTo: 'field' | 'outside' | 'frame',
  ) {}
  get ownerDocument(): FakeDocument {
    return this.page.document;
  }
  getRootNode(): FakeDocument {
    return this.page.document;
  }
  focus(): void {
    if (this.goesTo === 'field') this.page.focusField();
    else if (this.goesTo === 'frame') this.page.steal();
    else {
      this.page.document.activeElement = this.page.outside;
      this.page.document.selectionIn = this.page.outside;
      this.page.focusedFrame = 'page';
    }
  }
  dispatchEvent(): boolean {
    this.events.push('event');
    return true;
  }
}

class FakeField {
  value = 'old value';
  parentNode: unknown = null;
  selectedAll = false;
  readOnly = false;
  disabled = false;
  isContentEditable = false;
  constructor(
    private readonly page: Page,
    readonly type: string,
  ) {}
  get ownerDocument(): FakeDocument {
    return this.page.document;
  }
  getRootNode(): FakeDocument {
    return this.page.document;
  }
  focus(): void {
    this.page.focusField();
  }
  select(): void {
    this.selectedAll = true;
  }
  dispatchEvent(event: { type: string }): boolean {
    return !(this.page.cancelsUntrustedTyping && event.type === 'beforeinput');
  }
}

const A = 'http://a.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;
const browser = new FakeBrowser();
let tabId = 700;
let page: Page;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  heldAnswers.clear();
  tabId += 10;
  page = new Page();
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/login`, title: 'Login' });
  let fieldFocused = false;
  browser.commandHook = (id, method, params) => {
    if (id !== tabId) return undefined;
    const answer = pageAnswer(method, params);
    if (method === 'DOM.focus') fieldFocused = true;
    // Between any two commands after the field was focused, the other frame's own script (a blur handler that focuses
    // its input again on a timer) takes the focus back.
    if (fieldFocused && page.stealAfterEachCommand) page.steal();
    return answer;
  };
});

/** The page's answers the extension asked for as objects (`returnByValue: false`), by their object id. */
const heldAnswers = new Map<string, unknown>();

function pageAnswer(method: string, params: Record<string, unknown> | undefined): unknown {
  switch (method) {
    case 'Runtime.awaitPromise':
      return Promise.resolve(heldAnswers.get(String(params?.promiseObjectId))).then((settled) => ({ result: { value: settled } }));
    case 'Runtime.releaseObjectGroup':
      heldAnswers.clear();
      return {};
    case 'DOM.focus':
      page.focusField();
      return {};
    case 'DOM.resolveNode':
      return { object: { objectId: 'field-1' } };
    case 'Runtime.callFunctionOn': {
      // A call on an answer held as an object reads it back.
      if (heldAnswers.has(String(params?.objectId))) return { result: { value: heldAnswers.get(String(params?.objectId)) } };
      const sandbox = {
        HTMLInputElement: FakeField,
        HTMLTextAreaElement: class {},
        Event: class {
          constructor(readonly type: string) {}
        },
        InputEvent: class {
          constructor(readonly type: string) {}
        },
        getSelection: () => null,
        document: page.document,
        setTimeout: page.stoppedTimers ? () => 0 : setTimeout,
      };
      const run = vm.runInNewContext(`(${String(params?.functionDeclaration)})`, sandbox) as (...args: unknown[]) => unknown;
      const args = ((params?.arguments as Array<{ value?: unknown }> | undefined) ?? []).map((argument) => argument.value);
      const value = run.apply(page.target, args);
      // As the browser answers: a promise is awaited only when the call asks for it, and is otherwise an empty object
      // by value, or an object id (a promise's with its subtype) when the call asks for objects.
      const promise = typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function';
      if (params?.returnByValue === false && typeof value === 'object' && value !== null) {
        const objectId = `answer-${heldAnswers.size + 1}`;
        heldAnswers.set(objectId, value);
        return { result: { type: 'object', objectId, ...(promise ? { subtype: 'promise' } : {}) } };
      }
      if (promise) {
        return params?.awaitPromise === true ? Promise.resolve(value).then((settled) => ({ result: { value: settled } })) : { result: { value: {} } };
      }
      return { result: { value } };
    }
    case 'Input.insertText':
      page.deliver(String(params?.text));
      return {};
    default:
      return undefined;
  }
}

async function run(steps: ActStep[], askSecret?: () => Promise<string>): Promise<PageActionResult> {
  await ensureAttached(tabId);
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  return await actOnPage(session, tabId, steps, steps.map(() => 40), documentEpoch(tabId), A, reload, askSecret);
}

describe('selecting what a fill replaces', () => {
  it('selects the field in a call of its own, before the call that types, so the page sees the selection first', async () => {
    const result = await run([{ fill: { ref: 'e2', value: 'Ada Lovelace' } }]);
    expect(result.failure).toBeUndefined();
    expect(page.field.value).toBe('Ada Lovelace');
    const calls = browser.commands
      .filter((command) => command.tabId === tabId && command.method === 'Runtime.callFunctionOn' && command.params?.functionDeclaration === SET_VALUE_IN)
      .map((command) => ({
        args: ((command.params?.arguments ?? []) as Array<{ value?: unknown }>).map((argument) => argument.value),
        userGesture: command.params?.userGesture,
      }));
    // The first call selects (no text argument); the second focuses again and types over what the first selected.
    expect(calls.map((call) => [call.args[2], call.args.length, call.userGesture])).toEqual([
      ['select', 3, undefined],
      ['selected', 4, true],
    ]);
    expect(calls[1]?.args[3]).toBe('Ada Lovelace');
  });
});

describe('a ref that names a wrapper around the field that takes the text', () => {
  it('types a fill into the inner field that holds the focus once the wrapper has it', async () => {
    page.wrap('field');
    const result = await run([{ fill: { ref: 'e2', value: 'Hello Backseat 123' } }]);
    expect(result.failure).toBeUndefined();
    expect(page.field.value).toBe('Hello Backseat 123');
    expect(page.thiefValue).toBe('');
  });

  it('types a type into the inner field, after what it holds', async () => {
    page.wrap('field');
    const result = await run([{ type: { ref: 'e2', text: ' more' } }]);
    expect(result.failure).toBeUndefined();
    expect(page.field.value).toBe('old value more');
  });

  it('types nothing when the wrapper hands the focus to a field outside it', async () => {
    page.wrap('outside');
    const result = await run([{ fill: { ref: 'e2', value: 'Hello Backseat 123' } }]);
    expect(result.failure?.error).toBe('e2 does not take typed text (it is not a text field, or it is read-only or disabled), so nothing was typed.');
    expect(page.field.value).toBe('old value');
    expect(page.outside.value).toBe('old value');
    expect(page.thiefValue).toBe('');
  });

  it('types nothing when the wrapper hands the focus to a frame of another origin, and never gives the owner\'s value to it', async () => {
    page.wrap('frame');
    const result = await run([{ fill: { ref: 'e2', secret: true } }], async () => 'Owner-Secret-44');
    expect(result.failure?.error).toBe('e2 does not take typed text (it is not a text field, or it is read-only or disabled), so nothing was typed.');
    expect(result.failure?.error).not.toContain('Owner-Secret-44');
    expect(page.field.value).toBe('old value');
    expect(page.thiefValue).toBe('');
  });
});

describe('an input or a textarea inside editable content', () => {
  const refused = 'e2 is a text box inside editable content, which this step cannot type into safely; nothing was typed.';
  const setValueCalls = (): Array<{ how: unknown; length: number }> =>
    browser.commands
      .filter((command) => command.tabId === tabId && command.method === 'Runtime.callFunctionOn' && command.params?.functionDeclaration === SET_VALUE_IN)
      .map((command) => {
        const args = ((command.params?.arguments ?? []) as Array<{ value?: unknown }>).map((argument) => argument.value);
        return { how: args[2], length: args.length };
      });

  it('fails a fill at its first call, selecting nothing, with its own error that does not quote the value', async () => {
    page.field.isContentEditable = true;
    const result = await run([{ fill: { ref: 'e2', value: 'Ada Lovelace' } }, { click: { ref: 'e3' } }]);
    expect(result.failure).toMatchObject({ step: 1, action: 'fill' });
    expect(result.failure?.error).toBe(refused);
    expect(result.failure?.error).not.toContain('Ada Lovelace');
    expect(setValueCalls()).toEqual([{ how: 'select', length: 3 }]);
    expect(page.field.selectedAll).toBe(false);
    expect(page.field.value).toBe('old value');
    expect(browser.commands.some((command) => command.method === 'Input.dispatchMouseEvent')).toBe(false);
  });

  it('fails a fill of nothing the same way, and does not press Backspace into it', async () => {
    page.field.isContentEditable = true;
    const result = await run([{ fill: { ref: 'e2', value: '' } }]);
    expect(result.failure?.error).toBe(refused);
    expect(browser.commands.some((command) => command.method === 'Input.dispatchKeyEvent')).toBe(false);
    expect(page.field.selectedAll).toBe(false);
    expect(page.field.value).toBe('old value');
  });

  it('fails a type, with its own error that does not quote the text', async () => {
    page.field.isContentEditable = true;
    const result = await run([{ type: { ref: 'e2', text: ' more' } }]);
    expect(result.failure).toMatchObject({ step: 1, action: 'type' });
    expect(result.failure?.error).toBe(refused);
    expect(result.failure?.error).not.toContain('more');
    expect(page.field.value).toBe('old value');
  });

  it('fails a fill with a value only the owner enters, without the value', async () => {
    page = new Page('password');
    page.field.isContentEditable = true;
    const result = await run([{ fill: { ref: 'e2', secret: true } }], async () => 'Owner-Secret-45');
    expect(result.failure?.error).toBe(refused);
    expect(result.failure?.error).not.toContain('Owner-Secret-45');
    expect(page.field.value).toBe('old value');
  });
});

describe('text a step types while a frame of another origin takes the focus', () => {
  it('reaches the field and never the frame when the frame takes the focus back between commands', async () => {
    page.stealAfterEachCommand = true;
    const result = await run([{ fill: { ref: 'e2', value: 'Ada Lovelace' } }]);
    expect(page.thiefValue).toBe('');
    expect(result.failure).toBeUndefined();
    expect(page.field.value).toBe('Ada Lovelace');
  });

  it('does not hand the owner\'s value to the frame', async () => {
    page = new Page('password');
    page.stealAfterEachCommand = true;
    const result = await run([{ fill: { ref: 'e2', secret: true } }], async () => 'Owner-Secret-42');
    expect(page.thiefValue).toBe('');
    expect(result.failure).toBeUndefined();
    expect(page.field.value).toBe('Owner-Secret-42');
  });

  it('types with a ref into that field only', async () => {
    page.stealAfterEachCommand = true;
    const result = await run([{ type: { ref: 'e2', text: ' more' } }]);
    expect(page.thiefValue).toBe('');
    expect(result.failure).toBeUndefined();
    expect(page.field.value).toBe('old value more');
  });

  it('types nothing and fails the step, without the value, when the field does not hold the focus', async () => {
    page = new Page('password');
    page.handsFocusToFrame = true;
    const result = await run([{ fill: { ref: 'e2', secret: true } }, { click: { ref: 'e3' } }], async () => 'Owner-Secret-43');
    expect(page.thiefValue).toBe('');
    expect(page.field.value).toBe('old value');
    expect(result.failure).toMatchObject({ step: 1, action: 'fill' });
    expect(result.failure?.error).toBe('e2 lost the focus before the text went in, so nothing was typed: the page or a frame in it moved the focus. Read the page and try again.');
    expect(browser.commands.some((command) => command.method === 'Input.dispatchMouseEvent')).toBe(false);
  });
});

describe('a page that cancels the typing and puts nothing in', () => {
  it('fails the step, saying the page cancelled it and the field did not change, and types nothing', async () => {
    page.cancelsUntrustedTyping = true;
    const result = await run([{ fill: { ref: 'e2', value: 'Ada Lovelace' } }, { click: { ref: 'e3' } }]);
    expect(result.failure).toMatchObject({ step: 1, action: 'fill' });
    expect(result.failure?.error).toBe('The page cancelled the typing in e2 and the field does not hold the text, so it may not have gone in. Read the page before trying again.');
    expect(page.field.value).toBe('old value');
    expect(browser.commands.some((command) => command.method === 'Input.dispatchMouseEvent')).toBe(false);
  });

  it('fails the step after its own deadline, without the text, when the page stopped its timers and never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      page.cancelsUntrustedTyping = true;
      page.stoppedTimers = true;
      let settled = false;
      const result = run([{ fill: { ref: 'e2', value: 'Ada Lovelace' } }, { click: { ref: 'e3' } }]).finally(() => (settled = true));
      // Not the 15 s of any other command: about 3 s.
      await vi.advanceTimersByTimeAsync(2_900);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(settled).toBe(true);
      const failure = (await result).failure;
      expect(failure).toMatchObject({ step: 1, action: 'fill' });
      expect(failure?.error).toBe('The page did not answer in time while the text was typed into e2, so it may or may not have gone in. Read the page before trying again.');
      expect(failure?.error).not.toContain('Ada Lovelace');
      expect(browser.commands.some((command) => command.method === 'Input.dispatchMouseEvent')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
