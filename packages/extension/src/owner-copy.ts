import { DialogOpenError, forgetPrivateWorld, privateWorld, sendCommand } from './cdp';
import { ownerFilledIds } from './page';
import { ownerSecrets } from './secret-text';

/** Why a copy, cut or select-all key was not pressed. Never names the value. */
export const COPY_REFUSED =
  'Copy, cut and select-all keys are refused while the focus or the selection is on a value the owner entered, so the key was not pressed.';
const COPY_UNCHECKED =
  'Copy, cut and select-all keys are refused while the values the owner entered on this page cannot be checked, so the key was not pressed. Read the page and try again.';

const CONTROL = 2;
const META = 4;
const SHIFT = 8;
/** A, C and X: select-all, copy and cut with Control or Meta. */
const LETTER_KEYS = new Set([65, 67, 88]);
const INSERT = 45;
const DELETE = 46;
const COPYING_COMMANDS = new Set(['copy', 'cut', 'selectAll']);

/**
 * Whether a key, by its key code and the CDP modifier mask, copies, cuts or selects all in a field: Control or Meta with A,
 * C, X or Insert (with any other modifiers), Shift with Delete, or a key sent with one of those editing commands.
 */
export function copiesText(keyCode: number, modifiers: number, commands?: string[]): boolean {
  if ((modifiers & (CONTROL | META)) !== 0 && (LETTER_KEYS.has(keyCode) || keyCode === INSERT)) return true;
  if ((modifiers & SHIFT) !== 0 && keyCode === DELETE) return true;
  return commands?.some((command) => COPYING_COMMANDS.has(command)) === true;
}

/**
 * Runs in Backseat Browser's own world of the page, with the owner's values and the fields the owner filled on this
 * document. True when a copy, cut or select-all would reach one: the focused element (through open shadow roots and
 * same-origin frames) is such a field or holds one, the selection of a document the focus is in covers one, or the
 * focused element's value or text, or the selection, holds one of the values (whitespace and case aside).
 */
export const OWNER_VALUE_IN_FOCUS = `function (values, ...fields) {
  const deepActive = (doc) => {
    let active = doc.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  const parentOf = (node) => node.parentNode || (node.nodeType === 11 && node.host ? node.host : null);
  const holds = (outer, inner) => {
    for (let node = inner; node; node = parentOf(node)) if (node === outer) return true;
    return false;
  };
  // Each frame around the document is the focused element of the document around it; a frame of another site around it
  // cannot be asked, and counts as focused.
  const reached = (doc) => {
    for (let view = doc.defaultView; view; ) {
      let frame = null;
      try { frame = view.frameElement; } catch { frame = null; }
      if (!frame) return true;
      if (deepActive(frame.ownerDocument) !== frame) return false;
      view = frame.ownerDocument.defaultView;
    }
    return true;
  };
  const selects = (node) => {
    const selection = node.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed) return false;
    for (let index = 0; index < selection.rangeCount; index += 1) if (selection.getRangeAt(index).intersectsNode(node)) return true;
    return false;
  };
  for (const field of fields) {
    if (!field || !field.isConnected || !reached(field.ownerDocument)) continue;
    const active = deepActive(field.ownerDocument);
    if ((active && holds(active, field)) || selects(field)) return true;
  }
  const bare = (text) => String(text).replace(/\\s+/g, '').toLowerCase();
  // Four characters as stored, then compared without whitespace: "1 2 3" is stored, and found as "123".
  const wanted = values.filter((value) => String(value).length >= 4).map(bare).filter((value) => value.length > 0);
  if (wanted.length === 0) return false;
  let doc = document;
  let active = deepActive(doc);
  while (active && (active.localName === 'iframe' || active.localName === 'frame')) {
    let inner = null;
    try { inner = active.contentDocument; } catch { inner = null; }
    if (!inner) break;
    doc = inner;
    active = deepActive(doc);
  }
  const texts = [String(doc.getSelection() || '')];
  if (active) {
    texts.push(active.localName === 'input' || active.localName === 'textarea' ? String(active.value || '') : String(active.textContent || ''));
    const root = active.getRootNode();
    if (root !== doc && typeof root.getSelection === 'function') texts.push(String(root.getSelection() || ''));
  }
  return texts.some((text) => {
    const plain = bare(text);
    return wanted.some((value) => plain.includes(value));
  });
}`;

const GROUP = 'backseat-copy-guard';

/**
 * Throws, naming no value, when a copy, cut or select-all key would reach a value the owner entered (`OWNER_VALUE_IN_FOCUS`):
 * on a field the owner filled on this document, or on any text that holds one of their values, in any tab. Asks the page
 * only when there is such a field or value. A check that cannot be made refuses the key too.
 */
export async function assertNoOwnerCopy(tabId: number): Promise<void> {
  const fields = ownerFilledIds(tabId);
  const values = ownerSecrets();
  if (fields.length === 0 && values.length === 0) return;
  let reaches: boolean;
  try {
    reaches = await ownerValueInFocus(tabId, fields, values);
  } catch (error) {
    if (error instanceof DialogOpenError) throw error;
    forgetPrivateWorld(tabId);
    throw new Error(COPY_UNCHECKED);
  }
  if (reaches) throw new Error(COPY_REFUSED);
}

async function ownerValueInFocus(tabId: number, fields: number[], values: string[]): Promise<boolean> {
  const context = await privateWorld(tabId);
  try {
    const objects: Array<{ objectId: string }> = [];
    for (const backendNodeId of fields) {
      let reply: { object?: { objectId?: unknown } };
      try {
        reply = await sendCommand(tabId, 'DOM.resolveNode', { backendNodeId, executionContextId: context, objectGroup: GROUP });
      } catch (error) {
        // A field the page let go of can hold neither the focus nor the selection.
        if (error instanceof Error && /No node with given id/i.test(error.message)) continue;
        throw error;
      }
      if (typeof reply.object?.objectId !== 'string') throw new Error('The browser did not resolve a field the owner filled');
      objects.push({ objectId: reply.object.objectId });
    }
    const answer = await sendCommand<{ result?: { value?: unknown }; exceptionDetails?: unknown }>(tabId, 'Runtime.callFunctionOn', {
      functionDeclaration: OWNER_VALUE_IN_FOCUS,
      executionContextId: context,
      arguments: [{ value: values }, ...objects],
      returnByValue: true,
    });
    if (answer.exceptionDetails !== undefined || typeof answer.result?.value !== 'boolean') throw new Error('The page did not answer the check');
    return answer.result.value;
  } finally {
    await sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
  }
}
