/**
 * Inputs the browser draws as controls of its own (`time`, `date`, `datetime-local`, `month`, `week`, `color` and
 * `range`). They take no inserted text: a date's or a time's inner fields answer key presses only, one part at a time,
 * and a color well or a slider no text at all. So `fill` and `type` set their value whole, in the format the input's
 * `value` uses, and send `input` and `change` as a person's edit does.
 */

/** How each such input writes its value, and an example. */
const FORMATS: Record<string, { pattern: RegExp; says: string }> = {
  time: { pattern: /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/, says: 'a time as HH:MM, 24-hour, such as 19:30' },
  date: { pattern: /^\d{4,}-\d{2}-\d{2}$/, says: 'a date as YYYY-MM-DD, such as 2026-12-01' },
  'datetime-local': {
    pattern: /^\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/,
    says: 'a date and time as YYYY-MM-DDTHH:MM, such as 2026-12-01T19:30',
  },
  month: { pattern: /^\d{4,}-\d{2}$/, says: 'a month as YYYY-MM, such as 2026-12' },
  week: { pattern: /^\d{4,}-W\d{2}$/, says: 'a week as YYYY-Www, such as 2026-W49' },
  color: { pattern: /^#[0-9a-fA-F]{6}$/, says: 'a color as #rrggbb, such as #ff8800' },
  range: { pattern: /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/, says: 'a number, such as 70' },
};

/** The input types whose value `fill` and `type` set whole. */
export const SET_VALUE_TYPES: readonly string[] = Object.keys(FORMATS);

/** Whether `value` is written the way an input of `type` takes it. An empty value clears a date or a time. */
export function fitsFormat(type: string, value: string): boolean {
  const format = FORMATS[type];
  if (format === undefined) return false;
  if (value === '') return type !== 'color' && type !== 'range';
  return format.pattern.test(value);
}

/** For each such type, whether `value` fits it: what the page function below is given. */
export function formatChecks(value: string): Record<string, boolean> {
  return Object.fromEntries(SET_VALUE_TYPES.map((type) => [type, fitsFormat(type, value)]));
}

/** The one-line error of a value an input of `type` does not take. */
export function formatError(ref: string, type: string, value: string): string {
  const says = FORMATS[type]?.says ?? 'another format';
  return `${ref} is a ${type} input and takes ${says}; ${JSON.stringify(value)} is not one it accepts`;
}

/**
 * What `SET_VALUE_IN` did: set the value, found an input of another kind, refused the value for this type, typed the
 * text it was given (or the page's own handler of the typing took it), or typed nothing, and why: the element does not
 * take text (`field`), it did not hold the focus when the text was to go in (`focus`), or the browser did not insert it
 * (`browser`).
 */
export type SetValueResult =
  | { set: true }
  | { text: true }
  | { refused: string }
  | { typed: true }
  | { notTyped: 'field' | 'focus' | 'browser' };

/** Input types that take typed text; the ones above take their value whole. */
const TEXT_INPUT_TYPES = ['text', 'search', 'url', 'tel', 'email', 'password', 'number'];

/**
 * A function declaration for `Runtime.callFunctionOn`, run in the page with `this` the element and the arguments
 * `(fits, wanted, prepare, text)`. On an input of a type above: refuses a value that does not fit its format (`fits`, from
 * `formatChecks`) or that the browser then empties (an hour of 25, say: the value it had is put back), else sets it through the input's own setter,
 * which a page's framework cannot have wrapped on the element, and sends `input` and `change`; it answers `{ set: true }`
 * or `{ refused: <type> }`. Any other element: `prepare` `'select'` focuses it and selects what it holds, as a fill does
 * before its text goes in, and `'focus'` only focuses it; without `text` it answers `{ text: true }`.
 *
 * An element that does not take text itself (a wrapper that hands the focus to a field inside it) is replaced, for the
 * selecting and the typing, by the element that holds the focus after its `focus()`, when that one takes text and is
 * a descendant of it in the same document: found from the focused element of the root the wrapper is in, through open
 * shadow roots (a closed root of the wrapper hides what it holds). Focus anywhere else leaves the wrapper, which fails.
 *
 * With `text`, it types the text in the same call, so nothing can take the focus between the focus and the typing:
 * `Input.insertText` goes to whichever frame holds the focus when it arrives, and a frame of another site, which runs on
 * its own, can take the focus in between. The element must take text (a text input, a textarea or editable content, not
 * read-only or disabled) and hold the focus of its document, through any shadow roots, right then. It then gets the
 * `beforeinput` and `textInput` events typing sends, and when the page's handlers leave the text to the browser,
 * `execCommand('insertText')`, which inserts into this document only and sends a trusted `input` event.
 */
export const SET_VALUE_IN = `function (fits, wanted, prepare, text) {
  const input = this instanceof HTMLInputElement ? this : undefined;
  const type = input === undefined ? undefined : input.type.toLowerCase();
  if (type === undefined || !Object.prototype.hasOwnProperty.call(fits, type)) {
    if (!prepare) return { text: true };
    // An element that already shows as the focused one of its root is not focused again: when it is a shadow host, the
    // focus is inside it, and focusing the host itself would take it from the field there.
    if (this.getRootNode().activeElement !== this && typeof this.focus === 'function') this.focus();
    const textTypes = ${JSON.stringify(TEXT_INPUT_TYPES)};
    const takesText = (element) =>
      element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && textTypes.includes(element.type.toLowerCase()))
        ? !element.readOnly && !element.disabled
        : element.isContentEditable === true;
    // A wrapper that does not take text itself (a div with a role and a tabindex) may hand the focus to a field inside it.
    // The text then goes into the element that holds the focus, if it takes text and is a descendant of the wrapper in
    // this document: found through the open shadow roots below it, starting from the focused element of the root the
    // wrapper is in, so a wrapper inside a closed root works too. A closed root of the wrapper hides what it holds from
    // the page, so focus inside one is not found. Focus anywhere else (a sibling, another frame) is not followed.
    let field = this;
    if (!takesText(this)) {
      let held = this.getRootNode().activeElement;
      while (held && held.shadowRoot && held.shadowRoot.activeElement) held = held.shadowRoot.activeElement;
      let inside = false;
      for (let node = held; node; node = node.parentNode || node.host) {
        if (node === this) {
          inside = node !== held;
          break;
        }
      }
      if (inside && takesText(held)) field = held;
    }
    if (prepare === 'select') {
      if (typeof field.select === 'function') field.select();
      else {
        const selection = getSelection();
        if (selection !== null) {
          const range = document.createRange();
          range.selectNodeContents(field);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
    }
    if (typeof text !== 'string') return { text: true };
    const doc = field.ownerDocument;
    if (!takesText(field)) return { notTyped: 'field' };
    // The element is the focused one of its document: in each shadow root on the way up, the root's focused element is
    // the element or the host that holds it.
    const holdsFocus = () => {
      let node = field;
      for (;;) {
        const root = node.getRootNode();
        if (root.activeElement !== node) return false;
        if (root === doc) return true;
        if (root.host === undefined || root.host === null) return false;
        node = root.host;
      }
    };
    if (!holdsFocus()) return { notTyped: 'focus' };
    const before = new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true, composed: true });
    if (!field.dispatchEvent(before)) return { typed: true };
    let textEvent;
    try {
      textEvent = doc.createEvent('TextEvent');
      textEvent.initTextEvent('textInput', true, true, doc.defaultView, text);
    } catch {
      textEvent = undefined;
    }
    if (textEvent !== undefined && !field.dispatchEvent(textEvent)) return { typed: true };
    // The page's handlers of those events may have moved the focus.
    if (!holdsFocus()) return { notTyped: 'focus' };
    return doc.execCommand('insertText', false, text) ? { typed: true } : { notTyped: 'browser' };
  }
  if (fits[type] !== true) return { refused: type };
  const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const write = (value) => {
    if (own === undefined || own.set === undefined) input.value = value;
    else own.set.call(input, value);
  };
  const before = input.value;
  input.focus();
  write(wanted);
  if (wanted !== '' && input.value === '') {
    write(before);
    return { refused: type };
  }
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { set: true };
}`;

/**
 * An expression that runs `SET_VALUE_IN` on the focused element (inside open shadow roots), for a `type` with no ref,
 * or answers that it takes text when nothing is focused.
 */
export function setFocusedValueExpression(wanted: string): string {
  return `(() => {
    let element = document.activeElement ?? null;
    while (element !== null && element.shadowRoot && element.shadowRoot.activeElement) {
      element = element.shadowRoot.activeElement;
    }
    if (element === null) return { text: true };
    return (${SET_VALUE_IN}).call(element, ${JSON.stringify(formatChecks(wanted))}, ${JSON.stringify(wanted)}, false);
  })()`;
}
