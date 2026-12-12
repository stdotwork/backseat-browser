import { DialogOpenError, onDialogClosed, privateWorld, sendCommand } from './cdp';

/** CSS pixels of the top frame's viewport, as `Input.dispatchMouseEvent` takes them. */
export interface GuardPoint {
  x: number;
  y: number;
}

/** What the page got of one try: whether any of its events reached the page, and where the first held back arrived. */
export interface GuardVerdict {
  landed: boolean;
  missed?: GuardPoint;
}

/** A guard armed for one try; `disarm` stops it in every frame and says what the page got. */
export interface ClickGuard {
  disarm(): Promise<GuardVerdict | undefined>;
}

/**
 * Longer than one try takes (in a hidden tab the browser can hold the move for about a second), so the guard is gone
 * by then even when nothing could stop it: a dialog paused the page, or the service worker stopped.
 */
const GUARD_LIFETIME_MS = 3_000;
const OBJECT_GROUP = 'backseat-browser-click-guard';

/**
 * Runs in Backseat Browser's own world of one frame, so the page's scripts do not see it; `this` is the element. It
 * watches the press, the release and the click from the capture phase of the frame's window, and looks only at events
 * of this try: those within 2 pixels of the point sent (`sx`, `sy`), or of that point divided by a scale between 1/8
 * and 8, on the line from the viewport's corner through it, where Chromium delivers the try while another client's
 * emulation scales the page (a scale above 1 brings the try nearer the corner, one below 1 takes it beyond the point).
 * Every other event, the owner's own clicks among them, passes untouched. An event of this try that
 * arrives at the element's point (`px`, `py`) or on the element reaches the page; one that arrives anywhere else is held
 * back with `preventDefault` and `stopImmediatePropagation`, and so is the rest of the try. Points are in the top frame's
 * viewport: `ox`, `oy` is where this frame's viewport sits in it. The guard stops at this try's click, when it is
 * disarmed, or after `lifetimeMs` on a timer in the page.
 */
const ARM = `function (sx, sy, px, py, ox, oy, lifetimeMs) {
  const element = this;
  const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  const state = { landed: false, missed: null, over: false };
  const near = (ax, ay, bx, by) => Math.abs(ax - bx) <= 2 && Math.abs(ay - by) <= 2;
  const ours = (x, y) => {
    if (near(x, y, sx, sy)) return true;
    const length = sx * sx + sy * sy;
    if (length < 1) return false;
    const share = (x * sx + y * sy) / length;
    return share >= 1 / 8 && share <= 8 && near(x, y, sx * share, sy * share);
  };
  let timer;
  const check = (event) => {
    if (state.over || !event.isTrusted) return;
    const x = event.clientX + ox;
    const y = event.clientY + oy;
    if (!ours(x, y)) return;
    if (state.missed === null && (near(x, y, px, py) || event.composedPath().includes(element))) {
      state.landed = true;
    } else {
      if (state.missed === null) state.missed = { x, y };
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (event.type === 'click') finish();
  };
  const finish = () => {
    if (state.over) return;
    state.over = true;
    clearTimeout(timer);
    for (const type of types) removeEventListener(type, check, true);
  };
  for (const type of types) addEventListener(type, check, true);
  timer = setTimeout(finish, lifetimeMs);
  return {
    inDocument: element.ownerDocument === document,
    stop() {
      finish();
      return { landed: state.landed, missed: state.missed };
    },
  };
}`;

const STOP = 'function () { return this.stop(); }';

interface RemoteObject {
  result?: { objectId?: string; value?: unknown };
  exceptionDetails?: unknown;
}

/**
 * Arms the guard for one try sent to `sent` at an element whose point is `point`: in the top document, and, when the
 * element is inside a frame, in every frame from the top down to the element's own. Returns undefined when the top
 * document cannot be watched (it was replaced meanwhile, which the step's own checks report). Throws when the element is
 * inside a frame that cannot be watched, so the click is not sent unchecked.
 */
export async function armClickGuard(
  tabId: number,
  backendId: number,
  ref: string,
  sent: GuardPoint,
  point: GuardPoint,
): Promise<ClickGuard | undefined> {
  const handles: string[] = [];
  const guard: ClickGuard = { disarm: () => disarmAll(tabId, handles) };
  let topContext: number;
  try {
    topContext = await privateWorld(tabId);
  } catch {
    return undefined;
  }
  const top = await armIn(tabId, topContext, backendId, sent, point, { x: 0, y: 0 }).catch(() => undefined);
  if (top === undefined) {
    await release(tabId);
    return undefined;
  }
  handles.push(top.handle);
  if (top.inDocument) return guard;
  try {
    for (const frame of await framesDownTo(tabId, topContext, backendId)) {
      const context = await sendCommand<{ executionContextId?: unknown }>(tabId, 'Page.createIsolatedWorld', { frameId: frame.frameId, worldName: 'probe' });
      if (typeof context.executionContextId !== 'number') throw new Error('the browser did not create a world');
      handles.push((await armIn(tabId, context.executionContextId, backendId, sent, point, frame.offset)).handle);
    }
  } catch (error) {
    await guard.disarm();
    throw new Error(
      `The click on ${ref} was not sent: where it lands cannot be checked inside its frame (${error instanceof Error ? error.message : String(error)}). Read the page again.`,
    );
  }
  return guard;
}

async function armIn(
  tabId: number,
  contextId: number,
  backendId: number,
  sent: GuardPoint,
  point: GuardPoint,
  offset: GuardPoint,
): Promise<{ handle: string; inDocument: boolean }> {
  const element = await sendCommand<{ object?: { objectId?: string } }>(tabId, 'DOM.resolveNode', {
    backendNodeId: backendId,
    executionContextId: contextId,
    objectGroup: OBJECT_GROUP,
  });
  const objectId = element.object?.objectId;
  if (objectId === undefined) throw new Error('the element has no JavaScript object');
  const armed = await sendCommand<RemoteObject>(tabId, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: ARM,
    arguments: [sent.x, sent.y, point.x, point.y, offset.x, offset.y, GUARD_LIFETIME_MS].map((value) => ({ value })),
    objectGroup: OBJECT_GROUP,
  });
  const handle = armed.result?.objectId;
  if (armed.exceptionDetails !== undefined || handle === undefined) throw new Error('the guard did not start');
  const inDocument = await sendCommand<RemoteObject>(tabId, 'Runtime.callFunctionOn', {
    objectId: handle,
    functionDeclaration: 'function () { return this.inDocument; }',
    returnByValue: true,
  });
  return { handle, inDocument: inDocument.result?.value === true };
}

/**
 * The frames from below the top down to the one whose document holds the element, each with where its viewport sits in
 * the top frame's. The element's frame is the one whose owner (`<iframe>`) shows the element's document, compared in
 * Backseat Browser's world of the top document; a frame of another origin shows no document there and never matches.
 */
async function framesDownTo(tabId: number, topContext: number, backendId: number): Promise<Array<{ frameId: string; offset: GuardPoint }>> {
  interface Tree {
    frame?: { id?: unknown };
    childFrames?: Tree[];
  }
  const reply = await sendCommand<{ frameTree?: Tree }>(tabId, 'Page.getFrameTree');
  const parents = new Map<string, string | undefined>();
  const walk = (tree: Tree | undefined, parent: string | undefined): void => {
    const id = tree?.frame?.id;
    if (typeof id !== 'string') return;
    parents.set(id, parent);
    for (const child of tree?.childFrames ?? []) walk(child, id);
  };
  walk(reply.frameTree, undefined);
  const element = await sendCommand<{ object?: { objectId?: string } }>(tabId, 'DOM.resolveNode', {
    backendNodeId: backendId,
    executionContextId: topContext,
    objectGroup: OBJECT_GROUP,
  });
  const owners = new Map<string, number>();
  let found: string | undefined;
  for (const [frameId, parent] of parents) {
    if (parent === undefined) continue;
    const owner = await sendCommand<{ backendNodeId?: unknown }>(tabId, 'DOM.getFrameOwner', { frameId }).catch(() => undefined);
    if (typeof owner?.backendNodeId !== 'number') continue;
    owners.set(frameId, owner.backendNodeId);
    if (found !== undefined) continue;
    const resolved = await sendCommand<{ object?: { objectId?: string } }>(tabId, 'DOM.resolveNode', {
      backendNodeId: owner.backendNodeId,
      executionContextId: topContext,
      objectGroup: OBJECT_GROUP,
    });
    const matches = await sendCommand<RemoteObject>(tabId, 'Runtime.callFunctionOn', {
      objectId: resolved.object?.objectId,
      functionDeclaration: 'function (element) { return this.contentDocument !== null && this.contentDocument === element.ownerDocument; }',
      arguments: [{ objectId: element.object?.objectId }],
      returnByValue: true,
    });
    if (matches.result?.value === true) found = frameId;
  }
  if (found === undefined) throw new Error('its frame was not found');
  const path: string[] = [];
  for (let frame: string | undefined = found; frame !== undefined && parents.get(frame) !== undefined; frame = parents.get(frame)) path.unshift(frame);
  const frames: Array<{ frameId: string; offset: GuardPoint }> = [];
  for (const frameId of path) {
    const owner = owners.get(frameId) ?? (await sendCommand<{ backendNodeId?: number }>(tabId, 'DOM.getFrameOwner', { frameId })).backendNodeId;
    const box = await sendCommand<{ model?: { content?: number[] } }>(tabId, 'DOM.getBoxModel', { backendNodeId: owner });
    const [x, y] = box.model?.content ?? [];
    if (typeof x !== 'number' || typeof y !== 'number') throw new Error('its frame has no box');
    frames.push({ frameId, offset: { x, y } });
  }
  return frames;
}

/**
 * Stops the guard in every frame it was armed in and merges what each saw. A dialog pauses the page, so no command
 * reaches it: the guard is stopped again once the dialog closes, and its own timer stops it meanwhile.
 */
async function disarmAll(tabId: number, handles: string[]): Promise<GuardVerdict | undefined> {
  if (handles.length === 0) return undefined;
  const verdict: GuardVerdict = { landed: false };
  let seen = false;
  try {
    for (const handle of handles) {
      const answer = await sendCommand<RemoteObject>(tabId, 'Runtime.callFunctionOn', { objectId: handle, functionDeclaration: STOP, returnByValue: true }).catch(
        (error: unknown) => {
          if (error instanceof DialogOpenError) throw error;
          return undefined;
        },
      );
      const one = parseVerdict(answer?.result?.value);
      if (one === undefined) continue;
      seen = true;
      verdict.landed ||= one.landed;
      if (verdict.missed === undefined && one.missed !== undefined) verdict.missed = one.missed;
    }
  } catch {
    onDialogClosed(tabId, () => void disarmAll(tabId, handles));
    return undefined;
  }
  await release(tabId);
  return seen ? verdict : undefined;
}

async function release(tabId: number): Promise<void> {
  await sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP }).catch(() => undefined);
}

function parseVerdict(value: unknown): GuardVerdict | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { landed, missed } = value as { landed?: unknown; missed?: unknown };
  if (typeof landed !== 'boolean') return undefined;
  if (typeof missed !== 'object' || missed === null) return { landed };
  const { x, y } = missed as { x?: unknown; y?: unknown };
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { landed, missed: { x, y } } : { landed };
}
