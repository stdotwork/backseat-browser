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
    return value instanceof FakeTextArea || (value instanceof TreeNode && value.kind === 'text');
  }
}

/** A stand-in for a textarea and its document: `execCommand('insertText')` records the text it would insert. */
class FakeTextArea {
  readOnly = false;
  disabled = false;
  isContentEditable = false;
  keepsFocus = true;
  cancels: string | undefined;
  losesFocusOn: string | undefined;
  events: string[] = [];
  readonly document = {
    activeElement: null as unknown,
    inserted: [] as string[],
    defaultView: {},
    createEvent: () => ({ type: 'textInput', initTextEvent: () => undefined }),
    execCommand: (command: string, _ui: boolean, text: string): boolean => {
      if (command !== 'insertText' || this.document.activeElement !== this) return false;
      this.document.inserted.push(text);
      return true;
    },
  };
  get ownerDocument(): FakeTextArea['document'] {
    return this.document;
  }
  getRootNode(): FakeTextArea['document'] {
    return this.document;
  }
  focus(): void {
    this.document.activeElement = this.keepsFocus ? this : { tagName: 'IFRAME' };
  }
  select(): void {}
  dispatchEvent(event: { type: string }): boolean {
    this.events.push(event.type);
    if (this.losesFocusOn === event.type) this.document.activeElement = { tagName: 'IFRAME' };
    return this.cancels !== event.type;
  }
}


/** A document, or a shadow root, of the stand-in tree below: the element it focuses, as the browser retargets it. */
class TreeRoot {
  activeElement: TreeNode | undefined;
  parentNode = null;
  constructor(readonly host: TreeNode | null = null) {}
  /** The text a call of `execCommand('insertText')` put into each element, in order. */
  readonly inserted: Array<[TreeNode, string]> = [];
  readonly defaultView = {};
  focused: TreeNode | undefined;
  createEvent(): { type: string; initTextEvent: () => void } {
    return { type: 'textInput', initTextEvent: () => undefined };
  }
  execCommand(command: string, _ui: boolean, text: string): boolean {
    if (command !== 'insertText' || this.focused === undefined || this.focused.kind !== 'text') return false;
    this.inserted.push([this.focused, text]);
    return true;
  }
}

/** A tree of stand-ins: a document, divs, text fields, a frame, and shadow roots (open ones show as `shadowRoot`). */
class TreeNode {
  parentNode: TreeNode | TreeRoot | null = null;
  shadowRoot: TreeRoot | null = null;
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
  let run: (element: object, fits: Record<string, boolean>, wanted: string, prepare: 'select' | 'focus' | false, text?: string) => SetValueResult;
  beforeAll(() => {
    globals.HTMLInputElement = FakeInput;
    globals.HTMLTextAreaElement = AnyTextArea;
    globals.Event = class {
      constructor(readonly type: string) {}
    };
    globals.InputEvent = globals.Event;
    globals.getSelection = () => null;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page function is a string, as CDP takes it
    const declared = new Function(`return (${SET_VALUE_IN})`)() as (this: object, ...args: unknown[]) => SetValueResult;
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
    // The page's own handler takes the typing (it cancels beforeinput): the browser inserts nothing.
    const handled = new FakeTextArea();
    handled.cancels = 'beforeinput';
    expect(run(handled, formatChecks('Ada'), 'Ada', 'select', 'Ada')).toEqual({ typed: true });
    expect(handled.document.inserted).toEqual([]);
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

  describe('a wrapper that takes no text itself', () => {
    const typeInto = (wrapper: TreeNode, how: 'select' | 'focus' = 'select'): SetValueResult => run(wrapper, formatChecks('Hello'), 'Hello', how, 'Hello');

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
