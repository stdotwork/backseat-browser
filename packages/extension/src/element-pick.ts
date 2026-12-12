import { fieldWords, type AxNode } from '@backseat-browser/protocol';

import { renderView } from '../../server/src/reader/format';
import { RefTable } from '../../server/src/reader/refs';
import { documentEpoch, ensureAttached, onOverlayEvent, privateWorld, sendCommand, setRecoveryOrigin } from './cdp';
import { readTab } from './page';
import { originOf, restrictedPageReason } from './permissions';
import { base64ToBlob, blobToBase64 } from './screenshot';
import { ownerSecretsLoaded, scrubKnown } from './secret-text';

/**
 * "Pick element": the owner points at an element of their own tab and the next message carries it. The browser draws the
 * highlight and takes the click itself (`Overlay.setInspectMode`), so no script and no change reaches the page, and the click
 * never reaches the page either. What is kept of the element is built the way a `read` builds the page, so a secret field's
 * value stays `<redacted>`, and nothing leaves the panel until the owner sends the message.
 */
export interface PickedElement {
  tabId: number;
  url: string;
  title: string;
  /** What the chip says: `button “Add to cart”`. */
  label: string;
  tagName: string;
  /** The element's lines as `read` prints them, without refs. */
  lines: string[];
  selector: string | null;
  /** Its outer HTML, cut, with no field values and no known secret in it. */
  html: string;
  /** The element as drawn, cropped from the viewport; missing when none of it was on screen. */
  image?: { mimeType: 'image/jpeg'; data: string; width: number; height: number };
}

export type PickState =
  | { state: 'idle' }
  | { state: 'picking' }
  | { state: 'capturing' }
  | { state: 'picked'; element: PickedElement }
  | { state: 'failed'; error: string };

interface PickRun {
  state: PickState;
  origin: string;
  epoch: number;
}

/** Most of the outer HTML that is looked at; the rest cannot reach the cut anyway. */
const HTML_SCAN = 100_000;
export const HTML_MAX = 2_000;
const MAX_LINES = 8;
const LINES_MAX_CHARS = 1_200;
const LABEL_NAME_MAX = 60;
const SELECTOR_MAX = 300;
const IMAGE_MAX_EDGE = 800;
const IMAGE_PADDING = 6;
const JPEG_QUALITY = 90;

/** DevTools' own colours for the box being pointed at. */
const HIGHLIGHT = {
  showInfo: true,
  showStyles: false,
  showAccessibilityInfo: false,
  contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
  paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
  borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
  marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
};

const picks = new Map<number, PickRun>();
let changed = (): void => undefined;

/** Listens for the browser's answers; `onChange` tells open panels to ask again. */
export function initElementPick(onChange: () => void): void {
  changed = onChange;
  onOverlayEvent((tabId, method, params) => {
    if (method === 'Overlay.inspectNodeRequested') void picked(tabId, params);
    else if (method === 'Overlay.inspectModeCanceled') end(tabId);
  });
  // A new document, a closed tab or a lost debugger ends a pick that was waiting for a click.
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0 && picks.get(details.tabId)?.state.state === 'picking') void cancelPick(details.tabId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (picks.delete(tabId)) changed();
  });
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined && picks.get(source.tabId)?.state.state === 'picking') end(source.tabId);
  });
}

export function pickState(tabId: number): PickState {
  return picks.get(tabId)?.state ?? { state: 'idle' };
}

/** What the pick ended in, handed to the panel once: a picked element or a failure leaves the worker with it. */
export function takePick(tabId: number): PickState {
  const state = pickState(tabId);
  if (state.state === 'picked' || state.state === 'failed') {
    picks.delete(tabId);
    changed();
  }
  return state;
}

/** Turns on the browser's element picker on the panel's own tab. */
export async function startPick(tabId: number, url: string): Promise<PickState> {
  const origin = originOf(url);
  const reason = restrictedPageReason(url);
  if (origin === undefined || reason !== undefined) {
    throw new Error(`An element can be picked only on a regular http(s) page${reason === undefined ? '' : `: ${reason}`}.`);
  }
  setRecoveryOrigin(tabId, origin);
  await ensureAttached(tabId);
  await sendCommand(tabId, 'Overlay.enable');
  await sendCommand(tabId, 'Overlay.setInspectMode', { mode: 'searchForNode', highlightConfig: HIGHLIGHT });
  picks.set(tabId, { state: { state: 'picking' }, origin, epoch: documentEpoch(tabId) });
  changed();
  return pickState(tabId);
}

/** Turns the picker off and forgets what it held. */
export async function cancelPick(tabId: number): Promise<PickState> {
  const pick = picks.get(tabId);
  picks.delete(tabId);
  if (pick?.state.state === 'picking') await stopInspecting(tabId);
  if (pick !== undefined) changed();
  return pickState(tabId);
}

function end(tabId: number): void {
  if (picks.get(tabId)?.state.state !== 'picking') return;
  picks.delete(tabId);
  changed();
}

async function stopInspecting(tabId: number): Promise<void> {
  await sendCommand(tabId, 'Overlay.setInspectMode', { mode: 'none', highlightConfig: {} }).catch(() => undefined);
  await sendCommand(tabId, 'Overlay.hideHighlight').catch(() => undefined);
}

async function picked(tabId: number, params: unknown): Promise<void> {
  const pick = picks.get(tabId);
  if (pick?.state.state !== 'picking') return;
  const backendNodeId = (params as { backendNodeId?: unknown } | undefined)?.backendNodeId;
  pick.state = { state: 'capturing' };
  changed();
  await stopInspecting(tabId);
  let next: PickState;
  try {
    if (typeof backendNodeId !== 'number') throw new Error('The browser did not say which element was picked.');
    next = { state: 'picked', element: await captureElement(tabId, backendNodeId, pick) };
  } catch (error) {
    next = { state: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
  // The owner may have cancelled while it was captured.
  if (picks.get(tabId) !== pick) return;
  pick.state = next;
  changed();
}

async function captureElement(tabId: number, backendNodeId: number, pick: PickRun): Promise<PickedElement> {
  // The values the owner entered before a worker restart are back before the HTML is cleaned of them.
  await ownerSecretsLoaded();
  const currentTab = async (): Promise<chrome.tabs.Tab> => await chrome.tabs.get(tabId);
  if (documentEpoch(tabId) !== pick.epoch) throw new Error('The page changed while you were picking. Pick the element again.');
  // The read redacts every secret field and remembers the page's secret values for the tab, which the HTML is cleaned of.
  const page = await readTab(tabId, pick.origin, currentTab);
  const anchor = await readableAnchor(tabId, backendNodeId, page.nodes);
  if (anchor === undefined) throw new Error('That element is not part of the page Backseat Browser reads (it may be inside a frame from another site).');
  const lines = elementLines(page.nodes, anchor.backendId ?? -1, page.url);
  const facts = await elementFacts(tabId, backendNodeId);
  const outer = await sendCommand<{ outerHTML?: unknown }>(tabId, 'DOM.getOuterHTML', { backendNodeId });
  const html = cleanHtml(typeof outer.outerHTML === 'string' ? outer.outerHTML : '', (text) => scrubKnown(tabId, text));
  const image = await cropElement(tabId, backendNodeId).catch(() => undefined);
  if (documentEpoch(tabId) !== pick.epoch) throw new Error('The page changed while the element was read. Pick it again.');
  const tagName = facts?.tag ?? '';
  return {
    tabId,
    url: page.url,
    title: page.title,
    label: elementLabel(anchor, tagName),
    tagName: tagName || anchor.role || 'element',
    lines,
    selector: facts?.selector ?? null,
    html,
    ...(image === undefined ? {} : { image }),
  };
}

/**
 * The picked node, or the nearest node around it that the read kept: a `<span>` inside a button reads as the button, and a
 * node the read left out (a frame of another origin) has none.
 */
async function readableAnchor(tabId: number, backendNodeId: number, nodes: readonly AxNode[]): Promise<AxNode | undefined> {
  const readable = new Map<number, AxNode>();
  for (const node of nodes) if (node.backendId !== undefined && node.ignored !== true) readable.set(node.backendId, node);
  const direct = readable.get(backendNodeId);
  if (direct !== undefined) return direct;
  const partial = await sendCommand<{ nodes?: Array<{ nodeId?: unknown; parentId?: unknown; backendDOMNodeId?: unknown }> }>(tabId, 'Accessibility.getPartialAXTree', {
    backendNodeId,
    fetchRelatives: true,
  });
  const byId = new Map<string, { parentId?: unknown; backendDOMNodeId?: unknown }>();
  for (const node of partial.nodes ?? []) if (typeof node.nodeId === 'string') byId.set(node.nodeId, node);
  let at = (partial.nodes ?? []).find((node) => node.backendDOMNodeId === backendNodeId);
  for (let steps = 0; at !== undefined && steps < 200; steps += 1) {
    const found = typeof at.backendDOMNodeId === 'number' ? readable.get(at.backendDOMNodeId) : undefined;
    if (found !== undefined) return found;
    at = typeof at.parentId === 'string' ? byId.get(at.parentId) : undefined;
  }
  return undefined;
}

/** The element's lines as `read` prints them (its own and one level inside), without refs, which belong to an agent's session. */
export function elementLines(nodes: AxNode[], backendId: number, pageUrl: string): string[] {
  let rendered: string[];
  try {
    rendered = renderView(nodes, new RefTable(), { all: false, target: backendId, depth: 1, pageUrl, linkAddresses: 'ambiguous' }).lines.map((item) => item.line);
  } catch {
    return [];
  }
  const indent = Math.min(...rendered.map((line) => /^ */.exec(line)?.[0].length ?? 0));
  const lines: string[] = [];
  let used = 0;
  for (const line of rendered) {
    const plain = withoutRefs(line.slice(Number.isFinite(indent) ? indent : 0));
    if (lines.length >= MAX_LINES || used + plain.length > LINES_MAX_CHARS) {
      lines.push('…');
      break;
    }
    lines.push(plain);
    used += plain.length;
  }
  return lines;
}

/** `e12 button "Buy"` → `button "Buy"`, and `[name](e12)` → `[name]`, `[name](e12 → /a)` → `[name](/a)`. */
export function withoutRefs(line: string): string {
  return line
    .replace(/^(\s*)e\d+ /, '$1')
    .replace(/\]\(e\d+\)/g, ']')
    .replace(/\]\(e\d+ → /g, '](');
}

/** `button “Add to cart”`, or the role or tag alone when the element has no name. */
export function elementLabel(node: Pick<AxNode, 'role' | 'name'>, tagName: string): string {
  const role = node.role === '' || node.role === 'generic' || node.role === 'none' ? tagName || 'element' : node.role;
  const label = node.name.trim() === '' ? role : `${role} ${fieldWords({ role: node.role, name: node.name }, LABEL_NAME_MAX)}`;
  // Brackets would end the link T3 Code writes the context into.
  return label.replace(/\[/g, '(').replace(/\]/g, ')').slice(0, 200);
}

/**
 * The outer HTML as it goes to the agent: every `<input>` loses its `value` attribute and every `<textarea>` its text, so a
 * field's value goes only on the element's line, redacted as a read redacts it; then every secret value known for the tab
 * is taken out, and the rest is cut to `HTML_MAX`.
 */
export function cleanHtml(html: string, scrub: (text: string) => string): string {
  const scanned = html.length > HTML_SCAN ? html.slice(0, HTML_SCAN) : html;
  const cleaned = scrub(withoutFieldValues(scanned));
  return cleaned.length <= HTML_MAX ? cleaned : `${cleaned.slice(0, HTML_MAX - 1)}…`;
}

const OPEN_TAG = /<(input|textarea)\b/gi;

/** Drops `value` from `<input>` tags and the content of `<textarea>`s, reading each tag's attributes with their quotes. */
export function withoutFieldValues(html: string): string {
  let out = '';
  let at = 0;
  OPEN_TAG.lastIndex = 0;
  for (let match = OPEN_TAG.exec(html); match !== null; match = OPEN_TAG.exec(html)) {
    const start = match.index;
    if (start < at) continue;
    const tag = match[1]!.toLowerCase();
    let index = start + match[0].length;
    let kept = html.slice(start, index);
    // Attributes up to the tag's end, a quoted value read whole in O(n) via indexOf.
    while (index < html.length && html[index] !== '>') {
      const attrStart = index;
      while (index < html.length && /\s/.test(html[index]!)) index += 1;
      if (index >= html.length || html[index] === '>') {
        kept += html.slice(attrStart, index);
        break;
      }
      if (html[index] === '/') {
        index += 1;
        kept += html.slice(attrStart, index);
        continue;
      }
      const nameStart = index;
      while (index < html.length && !/[\s=>/]/.test(html[index]!)) index += 1;
      if (index === nameStart) {
        kept += html.slice(attrStart, index + 1);
        index += 1;
        continue;
      }
      const name = html.slice(nameStart, index);
      let afterName = index;
      while (afterName < html.length && /\s/.test(html[afterName]!)) afterName += 1;
      if (html[afterName] === '=') {
        let valStart = afterName + 1;
        while (valStart < html.length && /\s/.test(html[valStart]!)) valStart += 1;
        const quote = html[valStart];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, valStart + 1);
          index = close === -1 ? html.length : close + 1;
        } else {
          let valEnd = valStart;
          while (valEnd < html.length && !/[\s>]/.test(html[valEnd]!)) valEnd += 1;
          index = valEnd;
        }
      }
      if (!(tag === 'input' && name.toLowerCase() === 'value')) {
        kept += html.slice(attrStart, index);
      }
    }
    kept += html[index] ?? '';
    index += 1;
    out += html.slice(at, start) + kept;
    at = index;
    if (tag === 'textarea') {
      const close = html.toLowerCase().indexOf('</textarea', index);
      at = close === -1 ? html.length : close;
    }
    OPEN_TAG.lastIndex = at;
  }
  return out + html.slice(at);
}

/** Its tag and a short selector that finds it alone, read in Backseat Browser's own world: nothing runs in the page or changes it. */
const ELEMENT_FACTS = String.raw`function () {
  const element = this;
  if (!(element instanceof Element)) return null;
  const root = element.getRootNode();
  const unique = (selector) => {
    try {
      const found = root.querySelectorAll(selector);
      return found.length === 1 && found[0] === element;
    } catch {
      return false;
    }
  };
  const chain = [];
  for (let node = element; node instanceof Element && chain.length < 12; node = node.parentElement) {
    if (node.id !== '' && root.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
      chain.push('#' + CSS.escape(node.id));
      break;
    }
    let part = CSS.escape(node.localName);
    const parent = node.parentElement;
    if (parent !== null) {
      const same = Array.from(parent.children).filter((child) => child.localName === node.localName);
      if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
    }
    chain.push(part);
  }
  let selector = chain.slice().reverse().join(' > ');
  for (let length = 1; length <= chain.length; length += 1) {
    const candidate = chain.slice(0, length).reverse().join(' > ');
    if (unique(candidate)) {
      selector = candidate;
      break;
    }
  }
  return { tag: element.localName, selector };
}`;

async function elementFacts(tabId: number, backendNodeId: number): Promise<{ tag: string; selector: string | null } | undefined> {
  try {
    const context = await privateWorld(tabId);
    const resolved = await sendCommand<{ object?: { objectId?: unknown } }>(tabId, 'DOM.resolveNode', { backendNodeId, executionContextId: context, objectGroup: 'backseatbrowser-pick' });
    const objectId = resolved.object?.objectId;
    if (typeof objectId !== 'string') return undefined;
    const answer = await sendCommand<{ result?: { value?: unknown } }>(tabId, 'Runtime.callFunctionOn', { objectId, functionDeclaration: ELEMENT_FACTS, returnByValue: true });
    const { tag, selector } = (answer.result?.value ?? {}) as { tag?: unknown; selector?: unknown };
    if (typeof tag !== 'string') return undefined;
    return { tag: tag.slice(0, 255), selector: typeof selector === 'string' && selector !== '' && selector.length <= SELECTOR_MAX ? selector : null };
  } catch {
    // A node of another frame cannot be resolved into the main frame's world; the tag then comes from the browser.
    const described = await sendCommand<{ node?: { localName?: unknown } }>(tabId, 'DOM.describeNode', { backendNodeId }).catch(() => undefined);
    const tag = described?.node?.localName;
    return typeof tag === 'string' && tag !== '' ? { tag: tag.slice(0, 255), selector: null } : undefined;
  } finally {
    await sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup: 'backseatbrowser-pick' }).catch(() => undefined);
  }
}

interface LayoutMetrics {
  cssLayoutViewport?: { pageX?: number; pageY?: number };
  cssVisualViewport?: { clientWidth?: number; clientHeight?: number };
}

/** The part of the element that is on screen, with a little room around it, scaled to at most `IMAGE_MAX_EDGE`. */
async function cropElement(tabId: number, backendNodeId: number): Promise<PickedElement['image']> {
  const box = await sendCommand<{ model?: { border?: unknown } }>(tabId, 'DOM.getBoxModel', { backendNodeId });
  const quad = box.model?.border;
  if (!Array.isArray(quad) || quad.length < 8 || !quad.every((value) => typeof value === 'number')) return undefined;
  const metrics = await sendCommand<LayoutMetrics>(tabId, 'Page.getLayoutMetrics');
  const clip = cropRect(quad as number[], metrics);
  if (clip === undefined) return undefined;
  const shot = await sendCommand<{ data?: unknown }>(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY, clip: { ...clip, scale: 1 } });
  if (typeof shot.data !== 'string' || shot.data === '') return undefined;
  const bitmap = await createImageBitmap(base64ToBlob(shot.data, 'image/jpeg'));
  try {
    const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1) return { mimeType: 'image/jpeg', data: shot.data, width: bitmap.width, height: bitmap.height };
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (context === null) return undefined;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const scaled = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY / 100 });
    return { mimeType: 'image/jpeg', data: await blobToBase64(scaled), width, height };
  } finally {
    bitmap.close();
  }
}

/** The element's box within the viewport, in page coordinates as `Page.captureScreenshot` takes a clip. */
export function cropRect(quad: readonly number[], metrics: LayoutMetrics): { x: number; y: number; width: number; height: number } | undefined {
  const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
  const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
  const viewWidth = metrics.cssVisualViewport?.clientWidth ?? 0;
  const viewHeight = metrics.cssVisualViewport?.clientHeight ?? 0;
  const left = Math.max(0, Math.min(...xs) - IMAGE_PADDING);
  const top = Math.max(0, Math.min(...ys) - IMAGE_PADDING);
  const right = Math.min(viewWidth, Math.max(...xs) + IMAGE_PADDING);
  const bottom = Math.min(viewHeight, Math.max(...ys) + IMAGE_PADDING);
  if (right - left < 1 || bottom - top < 1) return undefined;
  return { x: left + (metrics.cssLayoutViewport?.pageX ?? 0), y: top + (metrics.cssLayoutViewport?.pageY ?? 0), width: right - left, height: bottom - top };
}
