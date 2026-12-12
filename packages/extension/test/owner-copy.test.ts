import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

import { copiesText, OWNER_VALUE_IN_FOCUS } from '../src/owner-copy';

/** Stand-ins for the DOM the check walks: nodes with parents, documents with a focused element and a selection. */
class FakeNode {
  parentNode: FakeNode | FakeDoc | FakeShadow | null = null;
  readonly nodeType = 1;
  readonly children: FakeNode[] = [];
  shadowRoot: FakeShadow | null = null;
  contentDocument: FakeDoc | null = null;
  value: string | undefined;
  isConnected = true;
  constructor(
    readonly ownerDocument: FakeDoc,
    readonly localName: string,
    readonly ownText = '',
  ) {}

  append(...nodes: FakeNode[]): this {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
    return this;
  }

  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }

  getRootNode(): unknown {
    let node: { parentNode: unknown } | null = this.parentNode;
    if (node === null) return this;
    while (node.parentNode !== null) node = node.parentNode as { parentNode: unknown };
    return node;
  }
}

class FakeShadow {
  readonly nodeType = 11;
  readonly parentNode = null;
  activeElement: FakeNode | null = null;
  constructor(readonly host: FakeNode) {
    host.shadowRoot = this;
  }
}

class FakeDoc {
  readonly nodeType = 9;
  readonly parentNode = null;
  activeElement: FakeNode | null = null;
  readonly defaultView: { frameElement: FakeNode | null } = { frameElement: null };
  selection = { isCollapsed: true, rangeCount: 0, covers: new Set<unknown>(), text: '' };
  readonly body: FakeNode;
  constructor() {
    this.body = new FakeNode(this, 'body');
    this.body.parentNode = this;
    this.activeElement = this.body;
  }

  getSelection(): unknown {
    const { covers, text, isCollapsed, rangeCount } = this.selection;
    return { isCollapsed, rangeCount, getRangeAt: () => ({ intersectsNode: (node: unknown) => covers.has(node) }), toString: () => text };
  }

  select(text: string, ...covers: unknown[]): void {
    this.selection = { isCollapsed: false, rangeCount: 1, covers: new Set(covers), text };
  }
}

function check(top: FakeDoc, values: string[], ...fields: unknown[]): boolean {
  const inFocus = vm.runInNewContext(`(${OWNER_VALUE_IN_FOCUS})`, { document: top }) as (values: string[], ...fields: unknown[]) => boolean;
  return inFocus(values, ...fields);
}

function form() {
  const doc = new FakeDoc();
  const owner = new FakeNode(doc, 'input');
  owner.value = 'whatever the page shows';
  const other = new FakeNode(doc, 'input');
  other.value = 'Ada';
  const button = new FakeNode(doc, 'button', 'Pay');
  const wrapper = new FakeNode(doc, 'div').append(owner);
  doc.body.append(wrapper, other, button);
  return { doc, owner, other, button, wrapper };
}

describe('the check before a copy, cut or select-all key', () => {
  it('finds the focus on a field the owner filled, or on an element that holds one', () => {
    const { doc, owner, other, wrapper } = form();
    doc.activeElement = owner;
    expect(check(doc, [], owner)).toBe(true);
    doc.activeElement = wrapper;
    expect(check(doc, [], owner)).toBe(true);
    doc.activeElement = doc.body;
    expect(check(doc, [], owner)).toBe(true);
    doc.activeElement = other;
    expect(check(doc, [], owner)).toBe(false);
  });

  it('finds a selection that covers the field while the focus is elsewhere', () => {
    const { doc, owner, button } = form();
    doc.activeElement = button;
    expect(check(doc, [], owner)).toBe(false);
    doc.select('Pay', owner);
    expect(check(doc, [], owner)).toBe(true);
  });

  it('follows the focus into open shadow roots and frames of the same site, and only there', () => {
    const { doc, other } = form();
    const host = new FakeNode(doc, 'card-field');
    doc.body.append(host);
    const shadow = new FakeShadow(host);
    const inShadow = new FakeNode(doc, 'input');
    inShadow.parentNode = shadow;
    doc.activeElement = host;
    shadow.activeElement = inShadow;
    expect(check(doc, [], inShadow)).toBe(true);

    const frame = new FakeNode(doc, 'iframe');
    doc.body.append(frame);
    const inner = new FakeDoc();
    inner.defaultView.frameElement = frame;
    frame.contentDocument = inner;
    const inFrame = new FakeNode(inner, 'input');
    inFrame.value = 'Owner 4111-1111';
    inner.body.append(inFrame);
    inner.activeElement = inFrame;
    // The frame's own document has its field focused, but the page's focus is on another field.
    doc.activeElement = other;
    expect(check(doc, ['owner4111-1111'], inFrame)).toBe(false);
    doc.activeElement = frame;
    expect(check(doc, [], inFrame)).toBe(true);
    // The value the owner entered, in the field the focus reached, whatever its spacing and case.
    expect(check(doc, ['owner4111-1111'])).toBe(true);
  });

  it('finds a value the owner entered in the focused field, the focused text or the selection, in a field nobody marked', () => {
    const { doc, other, button } = form();
    const values = ['OTP 4829 13'];
    doc.activeElement = other;
    expect(check(doc, values)).toBe(false);
    other.value = 'code: otp482913';
    expect(check(doc, values)).toBe(true);
    other.value = 'Ada';
    doc.activeElement = button;
    doc.select('your code is OTP 482913');
    expect(check(doc, values)).toBe(true);
    doc.selection = { isCollapsed: true, rangeCount: 0, covers: new Set(), text: '' };
    doc.activeElement = doc.body;
    doc.body.append(new FakeNode(doc, 'p', 'Sent otp 482913 to your phone'));
    expect(check(doc, values)).toBe(true);
    // A value of fewer than four characters as stored is only found by its field.
    expect(check(doc, ['a b'])).toBe(false);
  });

  it('finds a value of four characters as stored whose spaces leave fewer', () => {
    const { doc, other } = form();
    doc.activeElement = other;
    other.value = 'pin 123';
    expect(check(doc, ['1 2 3'])).toBe(true);
    other.value = 'Ada';
    expect(check(doc, ['1 2 3'])).toBe(false);
  });

  it('leaves out a field the page removed', () => {
    const { doc, owner } = form();
    doc.activeElement = owner;
    owner.isConnected = false;
    expect(check(doc, [], owner)).toBe(false);
  });
});

describe('the keys that copy, cut or select all', () => {
  const CONTROL = 2;
  const META = 4;
  const SHIFT = 8;
  it('are Control or Meta with A, C, X or Insert, Shift with Delete, and the editing commands that do it', () => {
    for (const keyCode of [65, 67, 88, 45]) {
      expect(copiesText(keyCode, CONTROL)).toBe(true);
      expect(copiesText(keyCode, META)).toBe(true);
      expect(copiesText(keyCode, META | SHIFT)).toBe(true);
    }
    expect(copiesText(46, SHIFT)).toBe(true);
    expect(copiesText(0, 0, ['copy'])).toBe(true);
    expect(copiesText(0, 0, ['cut'])).toBe(true);
    expect(copiesText(0, 0, ['selectAll'])).toBe(true);
  });

  it('are not paste, undo, a key alone or Delete alone', () => {
    expect(copiesText(86, CONTROL)).toBe(false);
    expect(copiesText(90, META, ['undo'])).toBe(false);
    expect(copiesText(45, SHIFT)).toBe(false);
    expect(copiesText(46, 0)).toBe(false);
    expect(copiesText(67, 0)).toBe(false);
    expect(copiesText(67, SHIFT)).toBe(false);
  });
});
