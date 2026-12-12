import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fitsFormat, formatChecks, formatError, SET_VALUE_IN, SET_VALUE_TYPES, type SetValueResult } from '../src/field-values';

describe('the value formats of inputs the browser draws', () => {
  it('takes each type\'s own value format', () => {
    const good: Record<string, string[]> = {
      time: ['19:30', '07:05', '19:30:15', '19:30:15.250'],
      date: ['2026-12-01', '10000-01-01'],
      'datetime-local': ['2026-12-01T19:30', '2026-12-01T19:30:05'],
      month: ['2026-12'],
      week: ['2026-W49'],
      color: ['#ff8800', '#FF8800'],
      range: ['70', '-3', '0.5', '.5', '1e2'],
    };
    for (const [type, values] of Object.entries(good)) {
      for (const value of values) expect(fitsFormat(type, value), `${type} ${value}`).toBe(true);
    }
    expect(SET_VALUE_TYPES).toEqual(Object.keys(good));
  });

  it('refuses what a person would write but the input does not take', () => {
    const bad: Record<string, string[]> = {
      time: ['7:30 pm', '7:30', '1930', '19.30'],
      date: ['12/01/2026', '2026-12-1', 'tomorrow'],
      'datetime-local': ['2026-12-01 19:30', '2026-12-01'],
      month: ['December 2026', '2026-12-01'],
      week: ['2026-49', 'W49'],
      color: ['orange', '#f80', 'ff8800'],
      range: ['seventy', '70%', ''],
    };
    for (const [type, values] of Object.entries(bad)) {
      for (const value of values) expect(fitsFormat(type, value), `${type} ${value}`).toBe(false);
    }
  });

  it('lets an empty value clear a date or a time, and is false for a type it does not know', () => {
    expect(fitsFormat('time', '')).toBe(true);
    expect(fitsFormat('date', '')).toBe(true);
    expect(fitsFormat('color', '')).toBe(false);
    expect(fitsFormat('text', '19:30')).toBe(false);
    expect(formatChecks('19:30')).toMatchObject({ time: true, date: false, range: false });
  });

  it('says the format in one line', () => {
    const error = formatError('e14', 'time', '7:30 pm');
    expect(error).toBe('e14 is a time input and takes a time as HH:MM, 24-hour, such as 19:30; "7:30 pm" is not one it accepts');
    expect(error).not.toContain('\n');
  });
});

/** A stand-in for a page's input: its `value` setter empties what the browser would not take, as Chromium's does. */
class FakeInput {
  type: string;
  events: string[] = [];
  focused = false;
  private stored = '';
  constructor(type: string, value = '') {
    this.type = type;
    this.stored = value;
  }
  focus(): void {
    this.focused = true;
  }
  getRootNode(): { activeElement: null } {
    return { activeElement: null };
  }
  dispatchEvent(event: { type: string }): boolean {
    this.events.push(event.type);
    return true;
  }
}
Object.defineProperty(FakeInput.prototype, 'value', {
  get(this: { stored: string }) {
    return this.stored;
  },
  set(this: { stored: string; type: string }, value: string) {
    this.stored = this.type === 'time' && /^2[4-9]|^[3-9]\d/.test(value) ? '' : value;
  },
});

class FakeElement {
  selected = false;
  focused = false;
  getRootNode(): { activeElement: null } {
    return { activeElement: null };
  }
  focus(): void {
    this.focused = true;
  }
  select(): void {
    this.selected = true;
  }
}

/** What the page function's `HTMLTextAreaElement` is in these tests: the stand-ins for a text field below. */
class AnyTextArea {
  static [Symbol.hasInstance](value: unknown): boolean {
    return (value instanceof FakeTextArea && (!value.isContentEditable || value.controlInEditable)) || (value instanceof TreeNode && value.kind === 'text');
  }
}

/** Where a stand-in document's selection is, as the browser shows it: a text field as itself in its parent, else a node. */
interface Selectable {
  parentNode: unknown;
  textControl?: boolean;
}

/**
 * The selection of a stand-in document: the element it is in. `execCommand('insertText')` inserts there, as Chromium's
 * does, whichever element is focused; focusing an element that was not focused moves it there.
 */
class FakeSelection {
  private holder: Selectable | null = null;
  /** The selection is a range `addRange` made inside the element, not the element's own selection. */
  ranged = false;
  get in(): Selectable | null {
    return this.holder;
  }
  set in(holder: Selectable | null) {
    this.holder = holder;
    this.ranged = false;
  }
  get rangeCount(): number {
    return this.in === null ? 0 : 1;
  }
  getComposedRanges(): Array<{ startContainer: unknown; startOffset: number; endContainer: unknown; endOffset: number }> {
    const holder = this.in;
    if (holder === null) return [];
    // A control inside editable content shows as itself in its parent for its own selection, as Chromium does, and as the
    // node a range was made in when a range was.
    if (holder.textControl !== true || this.ranged) return [{ startContainer: holder, startOffset: 0, endContainer: holder, endOffset: 0 }];
    const parent = holder.parentNode as { childNodes: unknown[] };
    const index = parent.childNodes.indexOf(holder);
    return [{ startContainer: parent, startOffset: index, endContainer: parent, endOffset: index + 1 }];
  }
  removeAllRanges(): void {
    this.in = null;
  }
  /** Moves the caret; the stand-in's insert always goes at the end of the field the selection is in. */
  modify(): void {}
  addRange(range: { startContainer: Selectable }): void {
    this.in = range.startContainer;
    this.ranged = (range.startContainer as { controlInEditable?: boolean }).controlInEditable === true;
  }
}

/** A node of the page outside the field under test: where a page's handler, or a stale selection, puts the caret. */
const elsewhere: Selectable = { parentNode: null };

/**
 * A stand-in for a textarea, or editable content (`editable`), and its document: `execCommand('insertText')` inserts the
 * text where the document's selection is, and records it.
 */
class FakeTextArea {
  readOnly = false;
  disabled = false;
  keepsFocus = true;
  cancels: string | undefined;
  losesFocusOn: string | undefined;
  /** The event on which the page's handler moves the selection out of the field, the focus staying on it. */
  losesSelectionOn: string | undefined;
  /** It has no selection API, as an email or a number input: `setSelectionRange` throws. */
  noSelectionApi = false;
  /** Focusing it when it is not the focused element leaves the document's selection where it was. */
  focusLeavesSelection = false;
  /** The document has the focus (`document.hasFocus()`): the window is the one the owner is in. */
  windowFocused = false;
  focusCalls = 0;
  blurCalls = 0;
  selectCalls = 0;
  /** What the page's handler of each event does, as the page's own code: after the event, before the browser's insert. */
  onEvent: ((type: string, field: FakeTextArea) => void) | undefined;
  events: string[] = [];
  value = '';
  readonly selection = new FakeSelection();
  readonly document = {
    activeElement: null as unknown,
    inserted: [] as string[],
    /** Text the browser inserted outside this field, where the selection was. */
    insertedElsewhere: [] as string[],
    defaultView: {},
    childNodes: [this] as unknown[],
    host: null,
    hasFocus: (): boolean => this.windowFocused,
    createEvent: () => ({ type: 'textInput', initTextEvent: () => undefined }),
    createRange: () => {
      const range = { startContainer: null as unknown, selectNodeContents: (node: unknown) => (range.startContainer = node), collapse: () => undefined };
      return range;
    },
    getSelection: () => this.selection,
    execCommand: (command: string, _ui: boolean, text: string): boolean => {
      if (command !== 'insertText' || this.selection.in === null) return false;
      // As Chromium's does: a range inside an input or a textarea in editable content puts the text beside it, in the editable.
      if (this.selection.in !== this || this.selection.ranged) {
        this.document.insertedElsewhere.push(text);
        return true;
      }
      this.document.inserted.push(text);
      this.value += text;
      return true;
    },
  };
  readonly parentNode = this.document;
  /** `controlInEditable`: an input or a textarea inside editable content, which reports `isContentEditable` as the editable does. */
  constructor(
    readonly isContentEditable = false,
    readonly controlInEditable = false,
  ) {}
  get textControl(): boolean {
    return !this.isContentEditable || this.controlInEditable;
  }
  get textContent(): string {
    return this.value;
  }
  get ownerDocument(): FakeTextArea['document'] {
    return this.document;
  }
  getRootNode(): FakeTextArea['document'] {
    return this.document;
  }
  focus(): void {
    this.focusCalls += 1;
    if (!this.keepsFocus) {
      this.document.activeElement = { tagName: 'IFRAME' };
      return;
    }
    if (this.document.activeElement !== this && !this.focusLeavesSelection) this.selection.in = this;
    this.document.activeElement = this;
  }
  blur(): void {
    this.blurCalls += 1;
    if (this.document.activeElement === this) this.document.activeElement = null;
  }
  select(): void {
    this.selectCalls += 1;
  }
  setSelectionRange(): void {
    if (this.noSelectionApi) throw new Error("InvalidStateError: The input element's type does not support selection.");
    this.selection.in = this;
  }
  dispatchEvent(event: { type: string }): boolean {
    this.events.push(event.type);
    if (this.losesFocusOn === event.type) this.document.activeElement = { tagName: 'IFRAME' };
    if (this.losesSelectionOn === event.type) this.selection.in = elsewhere;
    this.onEvent?.(event.type, this);
    return this.cancels !== event.type;
  }
}


/** A document, or a shadow root, of the stand-in tree below: the element it focuses, as the browser retargets it. */
class TreeRoot {
  activeElement: TreeNode | undefined;
  parentNode = null;
  readonly childNodes: TreeNode[] = [];
  readonly selection = new FakeSelection();
  constructor(readonly host: TreeNode | null = null) {}
  getSelection(): FakeSelection {
    return this.selection;
  }
  /** The text a call of `execCommand('insertText')` put into each element, in order. */
  readonly inserted: Array<[TreeNode, string]> = [];
  readonly defaultView = {};
  focused: TreeNode | undefined;
  createEvent(): { type: string; initTextEvent: () => void } {
    return { type: 'textInput', initTextEvent: () => undefined };
  }
  execCommand(command: string, _ui: boolean, text: string): boolean {
    const into = this.selection.in;
    if (command !== 'insertText' || !(into instanceof TreeNode) || into.kind !== 'text') return false;
    this.inserted.push([into, text]);
    return true;
  }
}

/** A tree of stand-ins: a document, divs, text fields, a frame, and shadow roots (open ones show as `shadowRoot`). */
class TreeNode {
  parentNode: TreeNode | TreeRoot | null = null;
  readonly childNodes: TreeNode[] = [];
  shadowRoot: TreeRoot | null = null;
  value = '';
  readOnly = false;
  disabled = false;
  isContentEditable = false;
  selected = false;
  events: string[] = [];
  /** Where this element hands the focus when it gets it: itself, or any other element of the tree. */
  hands: TreeNode | undefined;
  constructor(
    readonly kind: 'div' | 'text' | 'frame',
    readonly document: TreeRoot,
    parent: TreeNode | TreeRoot | null,
  ) {
    this.parentNode = parent;
    parent?.childNodes.push(this);
  }
  get textControl(): boolean {
    return this.kind === 'text';
  }
  get ownerDocument(): TreeRoot {
    return this.document;
  }
  getRootNode(): TreeRoot {
    let node: TreeNode | TreeRoot | null = this.parentNode;
    while (node instanceof TreeNode && node.parentNode !== null) node = node.parentNode;
    return node instanceof TreeRoot ? node : this.document;
  }
  attachShadow(mode: 'open' | 'closed'): TreeRoot {
    const root = new TreeRoot(this);
    this.hidden = root;
    if (mode === 'open') this.shadowRoot = root;
    return root;
  }
  hidden: TreeRoot | undefined;
  focusCalls = 0;
  focus(): void {
    this.focusCalls += 1;
    const target = this.hands ?? this;
    this.document.focused = target;
    this.document.selection.in = target;
    // Each root on the way up focuses the element, or the host that holds it, as the browser retargets it.
    let node: TreeNode = target;
    for (;;) {
      const root = node.getRootNode();
      root.activeElement = node;
      if (root === this.document || root.host === null) break;
      node = root.host;
    }
  }
  select(): void {
    this.selected = true;
  }
  dispatchEvent(event: { type: string }): boolean {
    this.events.push(event.type);
    return true;
  }
}

const noText = (element: TreeNode): void => {
  expect(element.document.inserted).toEqual([]);
  expect(element.events).toEqual([]);
};

describe('setting a drawn input\'s value in the page', () => {
  const globals = globalThis as Record<string, unknown>;
  const saved = {
    input: globals.HTMLInputElement,
    textArea: globals.HTMLTextAreaElement,
    event: globals.Event,
    inputEvent: globals.InputEvent,
    getSelection: globals.getSelection,
  };
  let run: (
    element: object,
    fits: Record<string, boolean>,
    wanted: string,
    prepare: 'select' | 'focus' | 'selected' | false,
    text?: string,
  ) => SetValueResult | Promise<SetValueResult>;
  beforeAll(() => {
    globals.HTMLInputElement = FakeInput;
    globals.HTMLTextAreaElement = AnyTextArea;
    globals.Event = class {
      constructor(readonly type: string) {}
    };
    globals.InputEvent = globals.Event;
    globals.getSelection = () => null;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page function is a string, as CDP takes it
    const declared = new Function(`return (${SET_VALUE_IN})`)() as (this: object, ...args: unknown[]) => SetValueResult | Promise<SetValueResult>;
    run = (element, fits, wanted, prepare, text) => declared.call(element, fits, wanted, prepare, text);
  });
  afterAll(() => {
    globals.HTMLInputElement = saved.input;
    globals.HTMLTextAreaElement = saved.textArea;
    globals.Event = saved.event;
    globals.InputEvent = saved.inputEvent;
    globals.getSelection = saved.getSelection;
  });

  it('sets a value that fits and sends input and change', () => {
    const input = new FakeInput('time');
    expect(run(input, formatChecks('19:30'), '19:30', 'select')).toEqual({ set: true });
    expect((input as unknown as { value: string }).value).toBe('19:30');
    expect(input.events).toEqual(['input', 'change']);
    expect(input.focused).toBe(true);
  });

  it('refuses a value that does not fit, and one the browser empties, leaving the value it had', () => {
    const input = new FakeInput('time', '08:00');
    expect(run(input, formatChecks('7:30 pm'), '7:30 pm', 'select')).toEqual({ refused: 'time' });
    expect(run(input, formatChecks('25:00'), '25:00', 'select')).toEqual({ refused: 'time' });
    expect((input as unknown as { value: string }).value).toBe('08:00');
    expect(input.events).toEqual([]);
  });

  it('answers that any other element takes text, focusing and selecting it only for a fill', () => {
    const text = new FakeInput('text');
    expect(run(text, formatChecks('19:30'), '19:30', false)).toEqual({ text: true });
    expect(text.focused).toBe(false);
    const field = new FakeElement();
    expect(run(field, formatChecks('x'), 'x', 'select')).toEqual({ text: true });
    expect(field.focused && field.selected).toBe(true);
    const typedInto = new FakeElement();
    expect(run(typedInto, formatChecks('x'), 'x', 'focus')).toEqual({ text: true });
    expect(typedInto.focused && !typedInto.selected).toBe(true);
  });

  it('types its text only into a field that takes text and holds the focus of its document', () => {
    // Takes text and keeps the focus: the browser inserts the text.
    const area = new FakeTextArea();
    expect(run(area, formatChecks('Ada'), 'Ada', 'select', 'Ada')).toEqual({ typed: true });
    expect(area.document.inserted).toEqual(['Ada']);
    expect(area.events).toEqual(['beforeinput', 'textInput']);
    // Focus elsewhere once focused (the page handed it to a frame): nothing is sent or inserted.
    const lost = new FakeTextArea();
    lost.keepsFocus = false;
    expect(run(lost, formatChecks('Ada'), 'Ada', 'select', 'Ada')).toEqual({ notTyped: 'focus' });
    expect(lost.events).toEqual([]);
    expect(lost.document.inserted).toEqual([]);
    // Focus moved by the page's handler of the typing: nothing is inserted.
    const moved = new FakeTextArea();
    moved.losesFocusOn = 'textInput';
    expect(run(moved, formatChecks('Ada'), 'Ada', 'select', 'Ada')).toEqual({ notTyped: 'focus' });
    expect(moved.document.inserted).toEqual([]);
    // Read-only, or an element that is not a text field: nothing is inserted.
    const readOnly = new FakeTextArea();
    readOnly.readOnly = true;
    expect(run(readOnly, formatChecks('Ada'), 'Ada', 'select', 'Ada')).toEqual({ notTyped: 'field' });
    expect(run(new FakeInput('checkbox'), formatChecks('Ada'), 'Ada', 'select', 'Ada')).toEqual({ notTyped: 'field' });
    expect(readOnly.document.inserted).toEqual([]);
  });

  describe('a page that cancels the typing', () => {
    const typeInto = (area: FakeTextArea, how: 'focus' | 'selected' = 'focus', text = 'Ada') => run(area, formatChecks(text), text, how, text);

    it('counts it as typed when its handler changes the field, at once, a microtask later or a task later, and inserts nothing more', async () => {
      const changes: Array<[string, (apply: () => void) => void]> = [
        ['beforeinput', (apply) => apply()],
        ['beforeinput', (apply) => queueMicrotask(apply)],
        ['beforeinput', (apply) => setTimeout(apply, 0)],
        ['textInput', (apply) => queueMicrotask(apply)],
      ];
      for (const [type, when] of changes) {
        const area = new FakeTextArea();
        area.cancels = type;
        area.onEvent = (event, field) => {
          if (event === type) when(() => (field.value += 'Ada'));
        };
        expect(await typeInto(area), `${type}`).toEqual({ typed: true });
        expect(area.value).toBe('Ada');
        expect(area.document.inserted).toEqual([]);
      }
    });

    it('answers that the page cancelled it, and types nothing, when the field does not change', async () => {
      for (const type of ['beforeinput', 'textInput']) {
        const area = new FakeTextArea();
        area.value = 'old';
        area.cancels = type;
        expect(await typeInto(area), type).toEqual({ notTyped: 'cancelled' });
        expect(area.value).toBe('old');
        expect(area.document.inserted).toEqual([]);
      }
      const editable = new FakeTextArea(true);
      editable.cancels = 'beforeinput';
      expect(await typeInto(editable)).toEqual({ notTyped: 'cancelled' });
      expect(editable.document.inserted).toEqual([]);
    });

    it('does not count a fill as typed when the page empties the field a microtask or a task after cancelling, though it held the text', async () => {
      const later: Array<(apply: () => void) => void> = [(apply) => queueMicrotask(apply), (apply) => setTimeout(apply, 0)];
      for (const [index, when] of later.entries()) {
        const area = new FakeTextArea();
        area.value = 'HELLO';
        area.cancels = 'beforeinput';
        area.onEvent = (event, field) => {
          if (event === 'beforeinput') when(() => (field.value = ''));
        };
        expect(await typeInto(area, 'selected', 'HELLO'), String(index)).toEqual({ notTyped: 'cancelled' });
        expect(area.document.inserted).toEqual([]);
      }
    });

    it('does not count it as typed when the page puts other text in, or adds to the field without another copy of the text', async () => {
      for (const how of ['focus', 'selected'] as const) {
        const area = new FakeTextArea();
        area.value = 'x';
        area.cancels = 'beforeinput';
        area.onEvent = (event, field) => {
          if (event === 'beforeinput') field.value = 'NOPE';
        };
        expect(await typeInto(area, how, 'Q'), how).toEqual({ notTyped: 'cancelled' });
      }
      const again = new FakeTextArea();
      again.value = 'Ada';
      again.cancels = 'beforeinput';
      again.onEvent = (event, field) => {
        if (event === 'beforeinput') field.value += '!';
      };
      expect(await typeInto(again, 'focus', 'Ada')).toEqual({ notTyped: 'cancelled' });
    });

    it('counts text the page formats as it takes it, as a mask does', async () => {
      const phone = new FakeTextArea();
      phone.cancels = 'beforeinput';
      phone.onEvent = (event, field) => {
        if (event === 'beforeinput') field.value = '123-4';
      };
      expect(await typeInto(phone, 'focus', '1234')).toEqual({ typed: true });
      const capitals = new FakeTextArea();
      capitals.value = 'old';
      capitals.cancels = 'beforeinput';
      capitals.onEvent = (event, field) => {
        if (event === 'beforeinput') field.value = 'AB 12';
      };
      expect(await typeInto(capitals, 'selected', 'ab12')).toEqual({ typed: true });
    });

    it('counts a type only when the new text is what the field held with one copy of the text put in somewhere', async () => {
      const page = async (before: string, text: string, sets: string) => {
        const area = new FakeTextArea();
        area.value = before;
        area.cancels = 'beforeinput';
        area.onEvent = (event, field) => {
          if (event === 'beforeinput') field.value = sets;
        };
        return typeInto(area, 'focus', text);
      };
      // The letters of the text are in the new value, but it is not the old value with a copy put in.
      expect(await page('x', 'in', 'Invalid')).toEqual({ notTyped: 'cancelled' });
      expect(await page('', 'Ada', 'Adapted')).toEqual({ notTyped: 'cancelled' });
      expect(await page('x', 'in', 'Xin2')).toEqual({ notTyped: 'cancelled' });
      expect(await page('aa', 'a', 'aaaa')).toEqual({ notTyped: 'cancelled' });
      // A text with no letters or digits compares whole, by the same rule.
      expect(await page('x', '--', 'x -- ')).toEqual({ notTyped: 'cancelled' });
      expect(await page('x', '--', 'x--')).toEqual({ typed: true });
      // A copy put in at the end, at the start, between, or with a mask or capitals formatting it.
      expect(await page('x', 'in', 'xin')).toEqual({ typed: true });
      expect(await page('x', 'in', 'inx')).toEqual({ typed: true });
      expect(await page('ab', 'a', 'aab')).toEqual({ typed: true });
      expect(await page('', '1234', '123-4')).toEqual({ typed: true });
      expect(await page('555', '1234', '555-1234')).toEqual({ typed: true });
      expect(await page('old', 'ab12', 'oldAB12')).toEqual({ typed: true });
    });

    it('ends the wait on a page whose clock stands still', { timeout: 3_000 }, async () => {
      const realNow = Date.now;
      try {
        Date.now = () => 1;
        const area = new FakeTextArea();
        area.cancels = 'beforeinput';
        expect(await typeInto(area)).toEqual({ notTyped: 'cancelled' });
      } finally {
        Date.now = realNow;
      }
    });

    it('counts a fill as typed when its field already holds the text, and a type only when it changed the field', async () => {
      const fill = new FakeTextArea();
      fill.value = 'Ada';
      fill.cancels = 'beforeinput';
      expect(await typeInto(fill, 'selected')).toEqual({ typed: true });
      const type = new FakeTextArea();
      type.value = 'Ada';
      type.cancels = 'beforeinput';
      expect(await typeInto(type, 'focus')).toEqual({ notTyped: 'cancelled' });
    });
  });

  describe('the document\'s selection, where the browser inserts the text', () => {
    /** The field is focused already, as the step's focus left it, and the selection is elsewhere in the page. */
    const focusedWithSelectionElsewhere = (editable = false): FakeTextArea => {
      const area = new FakeTextArea(editable);
      area.value = 'old';
      area.focus();
      area.selection.in = elsewhere;
      return area;
    };

    it('puts a type\'s text at the end of its field when the selection is elsewhere, in a text field and in editable content', async () => {
      for (const editable of [false, true]) {
        const area = focusedWithSelectionElsewhere(editable);
        expect(await run(area, formatChecks('Ada'), 'Ada', 'focus', 'Ada')).toEqual({ typed: true });
        expect(area.value).toBe('oldAda');
        expect(area.document.insertedElsewhere).toEqual([]);
      }
    });

    it('puts a type\'s text into an email or a number input, which has no selection API, by focusing it again', async () => {
      const area = focusedWithSelectionElsewhere();
      area.noSelectionApi = true;
      expect(await run(area, formatChecks('Ada'), 'Ada', 'focus', 'Ada')).toEqual({ typed: true });
      expect(area.value).toBe('oldAda');
      expect(area.document.insertedElsewhere).toEqual([]);
      expect(area.blurCalls).toBe(1);
      // Focusing it again leaves the selection elsewhere: nothing is typed, there or into the field.
      const stays = focusedWithSelectionElsewhere();
      stays.noSelectionApi = true;
      stays.focusLeavesSelection = true;
      expect(await run(stays, formatChecks('Ada'), 'Ada', 'focus', 'Ada')).toEqual({ notTyped: 'focus' });
      expect(stays.events).toEqual([]);
      expect(stays.value).toBe('old');
      expect(stays.document.insertedElsewhere).toEqual([]);
    });

    it('does not focus an email or a number input again in a window with the focus, where the page would get blur and focus events', async () => {
      const area = focusedWithSelectionElsewhere();
      area.noSelectionApi = true;
      area.windowFocused = true;
      const focusCalls = area.focusCalls;
      expect(await run(area, formatChecks('Ada'), 'Ada', 'focus', 'Ada')).toEqual({ notTyped: 'focus' });
      expect(area.blurCalls).toBe(0);
      expect(area.focusCalls).toBe(focusCalls);
      expect(area.events).toEqual([]);
      expect(area.value).toBe('old');
      expect(area.document.insertedElsewhere).toEqual([]);
    });

    it('types nothing for a fill whose selection of the field is gone', async () => {
      for (const editable of [false, true]) {
        const area = focusedWithSelectionElsewhere(editable);
        expect(await run(area, formatChecks('Ada'), 'Ada', 'selected', 'Ada')).toEqual({ notTyped: 'focus' });
        expect(area.events).toEqual([]);
        expect(area.value).toBe('old');
        expect(area.document.insertedElsewhere).toEqual([]);
      }
    });

    it('types nothing into an input or a textarea inside editable content that is not yet focused, and does not focus or select it, or move the owner\'s caret', async () => {
      for (const how of ['select', 'focus', 'selected'] as const) {
        for (const text of [undefined, 'Ada']) {
          if (how !== 'select' && text === undefined) continue;
          const area = new FakeTextArea(true, true);
          area.value = 'old';
          // The owner's caret is in the editable around the control, which is not the focused element.
          area.selection.in = elsewhere;
          expect(await run(area, formatChecks('Ada'), 'Ada', how, text), `${how} ${String(text)}`).toEqual({ notTyped: 'editable' });
          expect(area.focusCalls).toBe(0);
          expect(area.blurCalls).toBe(0);
          expect(area.selectCalls).toBe(0);
          expect(area.events).toEqual([]);
          expect(area.document.activeElement).toBeNull();
          expect(area.selection.in).toBe(elsewhere);
          expect(area.value).toBe('old');
          expect(area.document.inserted).toEqual([]);
          expect(area.document.insertedElsewhere).toEqual([]);
        }
      }
    });

    it('types nothing into an input or a textarea inside editable content, which the browser\'s insert would put beside it, and does not move the owner\'s selection', async () => {
      const inEditable = (selection: 'own' | 'elsewhere'): FakeTextArea => {
        const area = new FakeTextArea(true, true);
        area.value = 'old';
        area.focus();
        // Its own selection shows as itself in its parent, as a range a page makes around it does; elsewhere is a stale one.
        if (selection === 'elsewhere') area.selection.in = elsewhere;
        return area;
      };
      for (const selection of ['own', 'elsewhere'] as const) {
        for (const how of ['focus', 'selected'] as const) {
          const area = inEditable(selection);
          const held = area.selection.in;
          expect(await run(area, formatChecks('Ada'), 'Ada', how, 'Ada'), `${selection} ${how}`).toEqual({ notTyped: 'editable' });
          expect(area.events).toEqual([]);
          expect(area.value).toBe('old');
          expect(area.document.insertedElsewhere).toEqual([]);
          expect(area.selection.in).toBe(held);
          expect(area.selection.ranged).toBe(false);
        }
      }
    });

    it('types nothing when the page\'s handler of the typing moves the selection out of the field', async () => {
      for (const type of ['beforeinput', 'textInput']) {
        const area = new FakeTextArea();
        area.losesSelectionOn = type;
        expect(await run(area, formatChecks('Ada'), 'Ada', 'focus', 'Ada'), type).toEqual({ notTyped: 'focus' });
        expect(area.value).toBe('');
        expect(area.document.insertedElsewhere).toEqual([]);
      }
    });
  });

  describe('a wrapper that takes no text itself', () => {
    const typeInto = (wrapper: TreeNode, how: 'select' | 'focus' = 'select'): SetValueResult | Promise<SetValueResult> =>
      run(wrapper, formatChecks('Hello'), 'Hello', how, 'Hello');

    it('types into the field inside it that takes the focus, whether it is a child, in an open shadow root, or the wrapper is in a closed one', () => {
      const light = new TreeRoot();
      const wrapper = new TreeNode('div', light, light);
      const inner = new TreeNode('text', light, wrapper);
      wrapper.hands = inner;
      expect(typeInto(wrapper)).toEqual({ typed: true });
      expect(light.inserted).toEqual([[inner, 'Hello']]);
      expect(inner.events).toEqual(['beforeinput', 'textInput']);
      expect(inner.selected).toBe(true);
      expect(wrapper.events).toEqual([]);

      const open = new TreeRoot();
      const openWrapper = new TreeNode('div', open, open);
      const openInner = new TreeNode('text', open, openWrapper.attachShadow('open'));
      openWrapper.hands = openInner;
      expect(typeInto(openWrapper, 'focus')).toEqual({ typed: true });
      expect(open.inserted).toEqual([[openInner, 'Hello']]);
      // The root shows the wrapper as focused (the field inside is): a second call, as the fill's, does not focus it again.
      expect(openWrapper.focusCalls).toBe(1);

      // The wrapper sits in a closed shadow root of the page: the focused element of that root is the inner field.
      const outer = new TreeRoot();
      const host = new TreeNode('div', outer, outer);
      const closedRoot = host.attachShadow('closed');
      const closedWrapper = new TreeNode('div', outer, closedRoot);
      const closedInner = new TreeNode('text', outer, closedWrapper);
      closedWrapper.hands = closedInner;
      expect(typeInto(closedWrapper)).toEqual({ typed: true });
      expect(outer.inserted).toEqual([[closedInner, 'Hello']]);
    });

    it('types nothing into an input or a textarea inside editable content, whether it is the element or the field the wrapper hands the focus to, and does not select it', () => {
      const root = new TreeRoot();
      const direct = new TreeNode('text', root, root);
      direct.isContentEditable = true;
      expect(typeInto(direct)).toEqual({ notTyped: 'editable' });
      expect(run(direct, formatChecks('Hello'), 'Hello', 'select')).toEqual({ notTyped: 'editable' });
      expect(direct.focusCalls).toBe(0);
      expect(direct.selected).toBe(false);
      noText(direct);

      for (const how of ['select', 'focus'] as const) {
        const wrapped = new TreeRoot();
        const wrapper = new TreeNode('div', wrapped, wrapped);
        const inner = new TreeNode('text', wrapped, wrapper);
        inner.isContentEditable = true;
        wrapper.hands = inner;
        expect(typeInto(wrapper, how), how).toEqual({ notTyped: 'editable' });
        expect(inner.selected).toBe(false);
        noText(inner);
        // The wrapper's own call: with no text the first call of a fill refuses it too, before it selects.
        const first = new TreeRoot();
        const firstWrapper = new TreeNode('div', first, first);
        const firstInner = new TreeNode('text', first, firstWrapper);
        firstInner.isContentEditable = true;
        firstWrapper.hands = firstInner;
        expect(run(firstWrapper, formatChecks('Hello'), 'Hello', how)).toEqual({ notTyped: 'editable' });
        expect(firstInner.selected).toBe(false);
      }
    });

    it('types nothing when the focus went to a field outside the wrapper', () => {
      const root = new TreeRoot();
      const wrapper = new TreeNode('div', root, root);
      const sibling = new TreeNode('text', root, root);
      wrapper.hands = sibling;
      expect(typeInto(wrapper)).toEqual({ notTyped: 'field' });
      noText(sibling);
      expect(root.inserted).toEqual([]);
      expect(sibling.selected).toBe(false);
    });

    it('types nothing when the focus went into a frame of another origin, even a frame inside the wrapper', () => {
      const root = new TreeRoot();
      const wrapper = new TreeNode('div', root, root);
      const frame = new TreeNode('frame', root, wrapper);
      wrapper.hands = frame;
      expect(typeInto(wrapper)).toEqual({ notTyped: 'field' });
      expect(root.inserted).toEqual([]);
      expect(frame.events).toEqual([]);
    });

    it('types nothing into a field inside it that is read-only, nor into one in a closed root of the wrapper, which the page cannot see into', () => {
      const root = new TreeRoot();
      const wrapper = new TreeNode('div', root, root);
      const inner = new TreeNode('text', root, wrapper);
      inner.readOnly = true;
      wrapper.hands = inner;
      expect(typeInto(wrapper)).toEqual({ notTyped: 'field' });
      expect(root.inserted).toEqual([]);

      const hidden = new TreeRoot();
      const host = new TreeNode('div', hidden, hidden);
      const closedInner = new TreeNode('text', hidden, host.attachShadow('closed'));
      host.hands = closedInner;
      expect(typeInto(host)).toEqual({ notTyped: 'field' });
      expect(hidden.inserted).toEqual([]);
      expect(closedInner.events).toEqual([]);
    });
  });
});
