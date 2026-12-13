import { actStepRef, type ActAction, type ActFailure, type ActStep, type PageActionResult } from '@backseat-browser/protocol';

import { assertStillWanted, RequestCancelledError } from './cancel';
import {
  answerDialog,
  blockedLoadCount,
  blockedLoadSince,
  CommandTimeoutError,
  DialogOpenError,
  dialogNotice,
  documentEpoch,
  ensureAttached,
  holdInputFocus,
  mainWorldContext,
  navigationsSince,
  networkRevision,
  openDialog,
  sendCommand,
  setRecoveryOrigin,
} from './cdp';
import { armClickGuard, type GuardVerdict } from './click-guard';
import { CANCELLED_TYPING_WAIT_MS, formatChecks, formatError, SET_VALUE_IN, setFocusedValueExpression, type SetValueResult } from './field-values';
import { noteOwnerFilled, readPage, rememberPageSecrets } from './page';
import { originOf } from './permissions';
import { scrollWithWheel } from './scroll';
import { assertNoOwnerCopy, copiesText } from './owner-copy';
import { collapse, rememberOwnerSecret, scrubKnown, scrubReported } from './secret-text';
import type { StoredSession } from './sessions';
import { assertNotOwnerUsing, OwnerUsingError } from './owner-use';
import { isHttp, loadFailure, resolveSessionTab } from './tabs';
import { settlePage, sleep } from './settle';

const MAX_WAIT_MS = 10_000;
const MAX_FOR_TEXT_MS = 10_000;
const TEXT_POLL_MS = 100;
/**
 * Said when a wait's text did not show in time. It quotes no text: an error that quoted it would have the tab's secrets
 * taken out (`stepError`), and so say which guesses were secrets. No step error quotes what the agent sent for that
 * reason: not a select's value, a field's text, a key's name.
 */
export const TEXT_DID_NOT_APPEAR = `The text did not appear within ${MAX_FOR_TEXT_MS / 1_000} seconds.`;

interface BoxModel {
  model?: { border?: number[] };
}

interface ResolvedNode {
  object?: { objectId?: string };
}

interface EvaluateResult {
  result?: { value?: unknown; description?: string; objectId?: string; subtype?: string };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
}

interface PixelPoint {
  x: number;
  y: number;
}

interface KeyStroke {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

/**
 * Asks the owner for the value of the `fill` with `secret` at this index of the batch, in the side panel; throws when the
 * owner declines or the request lapses.
 */
export type AskSecret = (stepIndex: number) => Promise<string>;

/**
 * Runs one ordered batch through CDP, settles after each step that can start work and at the end, and returns the resulting
 * page read. A `fill` with `secret` waits for the owner's value (`askSecret`) before the step's checks run.
 */
export async function actOnPage(
  session: StoredSession,
  tabId: number,
  steps: ActStep[],
  backendIds: Array<number | null>,
  expectedEpoch: number,
  expectedOrigin: string,
  reloadSession: () => Promise<StoredSession>,
  askSecret?: AskSecret,
  /** Aborts when the background program stops waiting for the batch: no step starts after that. */
  signal?: AbortSignal,
): Promise<PageActionResult> {
  setRecoveryOrigin(tabId, expectedOrigin);
  await ensureAttached(tabId);
  const stillWanted = (): void => assertStillWanted(signal);
  let releaseFocus: (() => Promise<void>) | undefined;
  try {
    return await runSteps();
  } finally {
    await releaseFocus?.();
  }

  async function runSteps(): Promise<PageActionResult> {
  let epoch = documentEpoch(tabId);
  const blockedBefore = blockedLoadCount(tabId);
  let failure: ActFailure | undefined;
  let activeSession = session;
  /**
   * Steps run since the last settle, each with the document epoch it started on: field steps, or the one step before a
   * wait for a time, which leaves its settle to that wait.
   */
  let unsettled: Array<{ step: number; action: ActAction; epoch: number }> = [];
  /** Which field step replaced the page, when one did, so a later step's stale ref can say so. */
  let replacedNote: string | undefined;

  const assertAccessAfter = async (stepNumber: number, action: ActAction): Promise<void> => {
    // A step that followed a link the browser upgraded to https, whose site did not answer, left the tab on an error
    // page: that is not an origin to approve.
    const unreachable = blockedLoadSince(tabId, blockedBefore);
    if (unreachable !== undefined && isHttp(unreachable)) {
      throw new Error(`Step ${stepNumber} (${action}): ${loadFailure(scrubReported(tabId, unreachable, true), 'net::ERR_BLOCKED_BY_CLIENT')}`);
    }
    try {
      activeSession = await reloadSession();
      await assertActAccess(activeSession, tabId, expectedOrigin);
    } catch (error) {
      // The page is where it was, and the owner took the tab: the next step's own check stops the batch there.
      if (error instanceof OwnerUsingError) return;
      throw new Error(
        `Step ${stepNumber} (${action}) left the page outside the approved session origin: ${messageOf(error)}`,
      );
    }
  };

  /** After the settle that covers `pending`: what the steps that skipped their own settle would have checked after it. */
  const settledPending = async (pending: typeof unsettled): Promise<void> => {
    const first = pending[0];
    const last = pending[pending.length - 1];
    if (first === undefined || last === undefined) return;
    try {
      assertSameOriginSince(tabId, epoch, expectedOrigin, last.action);
    } catch (error) {
      failure = { step: last.step, action: last.action, error: stepError(tabId, error) };
    }
    // Only field steps are named for it: a step that starts work is expected to replace the page.
    if (!startsWork(last.action) && documentEpoch(tabId) !== first.epoch) {
      replacedNote =
        pending.length === 1
          ? `step ${first.step} (${first.action}) replaced the page`
          : `the page was replaced after the field changes in steps ${first.step} to ${last.step}`;
    }
    epoch = documentEpoch(tabId);
    unsettled = [];
    await assertAccessAfter(last.step, last.action);
  };

  // The document the page's secret values were last noted on, and whether a step changed a field since.
  let secretsEpoch: number | undefined;
  let fieldsChanged = false;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (step === undefined) continue;
    const action = actionOf(step);
    // Nobody waits for the batch any more: the steps already sent stay done, the rest do not start.
    assertStillWanted(signal);

    // Field changes since the last settle may have started work the page answers a moment later: a debounced check
    // that enables Submit, a navigation on a timer. Settle once before a step that acts on the page's answer, not
    // after each field. A wait for a time settles while it waits, below, and checks them there.
    const waitMs = waitStepMs(step);
    const pending = unsettled;
    if (pending.length > 0 && startsWork(action) && waitMs === undefined) {
      await settlePage(tabId);
      await settledPending(pending);
      if (failure !== undefined) break;
    }

    const networkBefore = networkRevision(tabId);
    const epochBefore = documentEpoch(tabId);
    /** How long the settle after this step lasts at the least: a wait for a time, unless a dialog took the step. */
    let settleMinMs = 0;
    /** The value the owner entered for a `fill` with `secret`; never part of what the batch reports. */
    let secretValue: string | undefined;
    try {
      let run = step;
      // The owner enters the value first, so every check below runs on the page as it is once they did. A dialog takes
      // the step instead, as for any fill, and a ref already stale fails below without asking anyone.
      const askable = documentEpoch(tabId) === expectedEpoch && backendIds[index] !== undefined && backendIds[index] !== null;
      if ('fill' in step && 'secret' in step.fill && openDialog(tabId) === undefined && askable) {
        if (askSecret === undefined) throw new Error('The owner cannot be asked for this value');
        // A tab the owner took while the batch ran: the step stops here, without asking them for a value.
        await assertNotOwnerUsing(tabId);
        secretValue = await askSecret(index);
        // A value entered as the batch was given up is never typed.
        assertStillWanted(signal);
        // Remembered, and saved for a restarted worker, before it is typed: for every tab, so reads, titles and addresses
        // hide it whatever happens next.
        await rememberOwnerSecret(secretValue);
        const filledId = backendIds[index];
        if (filledId !== undefined && filledId !== null) noteOwnerFilled(tabId, filledId);
        run = { fill: { ref: step.fill.ref, value: secretValue } };
      }
      activeSession = await reloadSession();
      await assertActAccess(activeSession, tabId, expectedOrigin);
      const ref = actStepRef(step);
      const dialog = openDialog(tabId);
      // Note the page's secret values once per document before the first step, and again whenever a field-changing step
      // ran or the document was replaced since the last scan, so a subsequent click/press/submit never misses a new secret
      // while avoiding redundant full-DOM scans when no field changed. The read after the batch notes them again.
      if (dialog === undefined && (fieldsChanged || secretsEpoch !== documentEpoch(tabId))) {
        await rememberPageSecrets(tabId);
        secretsEpoch = documentEpoch(tabId);
        fieldsChanged = false;
      }
      if (dialog !== undefined) {
        await answerDialogStep(tabId, step, expectedOrigin, stillWanted);
      } else if (ref !== undefined) {
        releaseFocus ??= await holdInputFocus(tabId);
        // Live, not the value kept after the last settle: a step that skipped its settle may have replaced the document.
        const current = documentEpoch(tabId);
        if (current !== expectedEpoch) {
          throw staleRef(ref, `document epoch ${expectedEpoch} -> ${current}${replacedNote === undefined ? '' : `; ${replacedNote}`}`);
        }
        const backendId = backendIds[index];
        if (backendId === undefined || backendId === null) throw staleRef(ref, 'the ref has no DOM node id');
        await runElementStep(tabId, run, backendId, ref, stillWanted);
      } else if (waitMs !== undefined) {
        // Waited out by the settle below, which watches the page meanwhile.
        settleMinMs = waitMs;
      } else {
        if (action !== 'wait') releaseFocus ??= await holdInputFocus(tabId);
        await runPageStep(tabId, step, expectedOrigin, stillWanted);
      }
      // CDP input goes to whatever document is current, with or without a ref. A new document on the
      // approved origin is fine (a key press that submits a form replaces it); one from another origin
      // may have taken the input, so the batch stops.
      if (action !== 'wait') assertSameOriginSince(tabId, epoch, expectedOrigin, action);
    } catch (error) {
      if (error instanceof RequestCancelledError) throw error;
      // The step ran and the page opened a dialog; the next step can answer it.
      if (!(error instanceof DialogOpenError)) {
        // An error can quote what the page wrote (a dialog's message, an exception): never the owner's value, nor a value the
        // tab holds. It quotes nothing the agent sent (an option, a field's text, a key's name): that would have a secret taken
        // out of it, and so tell the agent that its guess was one.
        failure = { step: index + 1, action, error: stepError(tabId, error, secretValue) };
      }
    }

    // A key press can type into a field as well.
    if (!changesNoField(action) && action !== 'click') fieldsChanged = true;
    const readFollows = index === steps.length - 1 || failure !== undefined;
    // A wait for a time comes next: it settles while it waits, so this step's settle would only add to the wait.
    const next = steps[index + 1];
    const leavesSettleToWait = !readFollows && action !== 'wait' && next !== undefined && waitStepMs(next) !== undefined;
    if (!readFollows && !startsWork(action) && !leavesSettleToWait) {
      // The debugger reports a request or a navigation the step began a moment after its own reply, so ask for
      // one more answer from the page first; what it began is in by then.
      await sendCommand(tabId, 'Page.getLayoutMetrics').catch(() => undefined);
    }
    const moved = documentEpoch(tabId) !== epochBefore || networkRevision(tabId) !== networkBefore;
    const settles = !leavesSettleToWait && (readFollows || startsWork(action) || moved);
    if (settles) {
      await settlePage(tabId, settleMinMs);
      // The step before a wait for a time is checked here, after the wait, as it would have been after its own settle.
      if (pending.length > 0 && waitMs !== undefined) await settledPending(pending);
      unsettled = [];
    } else {
      unsettled.push({ step: index + 1, action, epoch: epochBefore });
    }
    if (!startsWork(action) && documentEpoch(tabId) !== epochBefore) replacedNote = `step ${index + 1} (${action}) replaced the page`;
    // Again after settling: a document from another origin that came and went (its navigation reported
    // after the input returned) ends on the approved origin, which the check below would not see. A step
    // that skipped its settle runs the check anyway; `epoch` stays where it was, so the next settle checks
    // everything since the last one.
    if (failure === undefined && action !== 'wait') {
      try {
        assertSameOriginSince(tabId, epoch, expectedOrigin, action);
      } catch (error) {
        failure = { step: index + 1, action, error: stepError(tabId, error) };
      }
    }
    if (settles) epoch = documentEpoch(tabId);
    await assertAccessAfter(index + 1, action);
    if (failure !== undefined) break;
  }

  activeSession = await reloadSession();
  const waiting = openDialog(tabId);
  if (waiting !== undefined) {
    const tab = await resolveSessionTab(activeSession, tabId);
    return {
      tab: tabId,
      title: scrubReported(tabId, tab.title ?? '', false),
      url: scrubReported(tabId, tab.url ?? tab.pendingUrl ?? '', true),
      epoch: documentEpoch(tabId),
      nodes: [],
      // `dialogNotice` has the message cleaned of the tab's own values and the owner's.
      dialog: dialogNotice(tabId, waiting),
      ...(failure === undefined ? {} : { failure }),
    };
  }
  const page = await readPage(activeSession, tabId, expectedOrigin, reloadSession);
  return failure === undefined ? page : { ...page, failure };
  }
}

/** How long a wait for a time waits, or undefined for any other step. */
function waitStepMs(step: ActStep): number | undefined {
  return 'wait' in step && 'ms' in step.wait ? clamp(step.wait.ms, 0, MAX_WAIT_MS) : undefined;
}

/**
 * Whether a step acts on the page's answer or starts work of its own: a click, a key press, a scroll, a hover or a
 * wait. The others (fill, type, select) only change a field. They settle at the end of the batch, before the next step
 * of the kind above, and at once when the page showed that the step started something: a document replaced or a
 * network request begun while it ran.
 */
function startsWork(action: ActAction): boolean {
  return action !== 'fill' && action !== 'type' && action !== 'select';
}

/** A scroll, a hover or a wait: steps that change no field's value. */
function changesNoField(action: ActAction): boolean {
  return action === 'scroll' || action === 'hover' || action === 'wait';
}

/** While a dialog is open: Enter accepts it, Escape dismisses it, and `type` holds a prompt's text. */
async function answerDialogStep(tabId: number, step: ActStep, expectedOrigin: string, before: BeforeInput): Promise<void> {
  const dialog = openDialog(tabId);
  if (dialog === undefined) return;
  const sameSite = originOf(dialog.url) === expectedOrigin && !dialogNotice(tabId, dialog).includes('another site');
  if ('wait' in step && 'ms' in step.wait) {
    await sleep(clamp(step.wait.ms, 0, MAX_WAIT_MS));
    return;
  }
  if ('type' in step && step.type.ref === undefined && dialog.type === 'prompt' && sameSite) {
    dialog.input = step.type.text;
    return;
  }
  const answer = 'press' in step ? plainKeyName(step.press.key) : undefined;
  if (answer === 'Escape') {
    before();
    await answerDialog(tabId, false, undefined, dialog);
    return;
  }
  if (answer === 'Enter' && sameSite) {
    before();
    await answerDialog(tabId, true, dialog.type === 'prompt' ? (dialog.input ?? dialog.defaultPrompt) : undefined, dialog);
    return;
  }
  throw new Error(dialogNotice(tabId, dialog));
}

function assertSameOriginSince(tabId: number, since: number, expectedOrigin: string, action: ActAction): void {
  const urls = navigationsSince(tabId, since);
  const foreign = urls === undefined ? 'an unknown page' : urls.find((url) => originOf(url) !== expectedOrigin);
  if (foreign === undefined) return;
  const where = urls === undefined ? foreign : (originOf(foreign) ?? foreign);
  throw new Error(
    `The page changed to ${where} during the ${action} step, so the input may not have reached the approved page. Read the page again.`,
  );
}

async function assertActAccess(session: StoredSession, tabId: number, expectedOrigin: string): Promise<void> {
  const tab = await resolveSessionTab(session, tabId);
  const actual = originOf(tab.url ?? tab.pendingUrl ?? '');
  if (actual !== expectedOrigin) {
    throw new Error(
      `The page moved from ${expectedOrigin} to ${actual ?? 'an unknown origin'}. Read the new page and approve it before acting there.`,
    );
  }
  // The owner took the tab while the batch ran: it stops at its next step.
  await assertNotOwnerUsing(tabId);
}

/** Called right before each command that changes the page; throws once nobody waits for the batch. */
type BeforeInput = () => void;

async function runElementStep(tabId: number, step: ActStep, backendId: number, ref: string, before: BeforeInput): Promise<void> {
  switch (actionOf(step)) {
    case 'click': {
      before();
      const point = await elementPoint(tabId, backendId, ref);
      await clickLanding(tabId, backendId, ref, point, before);
      return;
    }
    case 'hover': {
      before();
      const point = await elementPoint(tabId, backendId, ref);
      before();
      await sendCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      return;
    }
    case 'fill':
      if (!('fill' in step)) return;
      if (!('value' in step.fill)) throw new Error('The owner has not entered the value');
      before();
      await scrollElementIntoView(tabId, backendId, ref);
      before();
      await focusElement(tabId, backendId, ref);
      // A date, a time, a color or a range takes its value whole; any other field is selected for the text to replace,
      // which then goes in with a call of its own that focuses the field again (`SET_VALUE_IN`).
      if (step.fill.value !== '') {
        await setFieldValue(tabId, backendId, ref, step.fill.value, 'select', before);
        return;
      }
      if ((await setFieldValue(tabId, backendId, ref, '', 'select', before, false)) === 'set') return;
      before();
      await pressKey(tabId, 'Backspace');
      return;
    case 'type':
      if (!('type' in step)) return;
      before();
      await scrollElementIntoView(tabId, backendId, ref);
      before();
      await focusElement(tabId, backendId, ref);
      // A date, a time, a color or a range takes the text as its whole value; into any other field it is typed where its
      // caret is, within the same call.
      await setFieldValue(tabId, backendId, ref, step.type.text, 'focus', before);
      return;
    case 'select':
      if (!('select' in step)) return;
      before();
      await scrollElementIntoView(tabId, backendId, ref);
      await selectOption(tabId, backendId, ref, step.select.value, before);
      return;
    case 'scroll':
      before();
      await scrollElementIntoView(tabId, backendId, ref);
      return;
    default:
      throw new Error(`The ${actionOf(step)} step does not take an element`);
  }
}

async function runPageStep(tabId: number, step: ActStep, expectedOrigin: string, before: BeforeInput): Promise<void> {
  switch (actionOf(step)) {
    case 'type':
      if (!('type' in step)) return;
      // Typed into the focused element: a date, a time, a color or a range there (a click on one of its parts focuses it)
      // takes the text as its whole value.
      before();
      if ((await setFocusedValue(tabId, step.type.text, 'The focused field')) === 'set') return;
      before();
      await sendCommand(tabId, 'Input.insertText', { text: step.type.text });
      return;
    case 'press':
      if (!('press' in step)) return;
      before();
      await pressKey(tabId, step.press.key);
      return;
    case 'scroll':
      if (!('scroll' in step)) return;
      before();
      await scrollPage(tabId, step.scroll.dx ?? 0, step.scroll.dy ?? 0);
      return;
    case 'wait':
      if (!('wait' in step)) return;
      // A wait for a time is the settle after it (`actOnPage`).
      if ('for' in step.wait) await waitForText(tabId, step.wait.for, expectedOrigin, before);
      return;
    default:
      throw new Error(`The ${actionOf(step)} step needs a ref`);
  }
}

async function elementPoint(tabId: number, backendId: number, ref: string): Promise<PixelPoint> {
  await scrollElementIntoView(tabId, backendId, ref);
  let box: BoxModel;
  try {
    box = await sendCommand<BoxModel>(tabId, 'DOM.getBoxModel', { backendNodeId: backendId });
  } catch (error) {
    throw staleRef(ref, messageOf(error));
  }
  const quad = box.model?.border;
  if (quad === undefined || quad.length < 8) throw staleRef(ref, 'the element has no box');
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0] = quad;
  return { x: (x1 + x2 + x3 + x4) / 4, y: (y1 + y2 + y3 + y4) / 4 };
}

async function scrollElementIntoView(tabId: number, backendId: number, ref: string): Promise<void> {
  try {
    await sendCommand(tabId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: backendId });
  } catch (error) {
    throw staleRef(ref, messageOf(error));
  }
}

/**
 * Moves to the point, presses and releases. A page dispatches a mouse move with its next frame, and a tab the owner
 * cannot see draws none, so the browser can take up to a second to answer the move. The press is a discrete event: the
 * page dispatches the queued move before it, in order. So the press is sent without waiting for the move's answer, and
 * the click still fails with the move's error when the move failed. A move that opens a dialog no longer stops the
 * press: it is already sent, and the page gets it once the dialog is answered.
 */
async function clickAt(tabId: number, point: PixelPoint): Promise<void> {
  const common = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
  const moved = sendCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  // Awaited below on every path; this only keeps a failure from counting as unhandled before then.
  moved.catch(() => undefined);
  try {
    await sendCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...common });
    await sendCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...common });
  } catch (error) {
    // The move came first, so its failure is the one to report.
    await moved;
    throw error;
  }
  await moved;
}

/** How long a click keeps trying to land while the browser delivers it elsewhere. */
const CLICK_LAND_MS = 2_000;
const CLICK_RETRY_MS = 50;

/**
 * Clicks the element and checks, from inside the page, where the click arrived (`click-guard.ts`). While another
 * debugger client takes a screenshot of the tab with device emulation on (a recorder or a test tool with a device scale
 * factor of 2, say), Chromium draws the page at that scale until the capture ends and the page gets injected input at
 * the point divided by it, so the click would press whatever is there; an emulation that holds a `scale` does the same
 * while it is set, and a scale below 1 sends the click beyond the point. The guard holds such a try back. A try that the
 * page got none of is sent again, at the point times the scale the miss showed, which lands while the capture lasts; a
 * try sent that way after the capture ended is held back in turn, and the next goes to the point again. A try that the
 * page got part of (a press that landed before the scale came on) is never sent again, since the page may have acted on
 * that part: the step fails. So does a click no try of which landed within `CLICK_LAND_MS`.
 */
async function clickLanding(tabId: number, backendId: number, ref: string, point: PixelPoint, before: BeforeInput): Promise<void> {
  const deadline = Date.now() + CLICK_LAND_MS;
  const at = (where: PixelPoint): string => `(${Math.round(where.x)}, ${Math.round(where.y)})`;
  let send = point;
  for (;;) {
    const guard = await armClickGuard(tabId, backendId, ref, send, point);
    let verdict: GuardVerdict | undefined;
    try {
      // Each attempt, the first and one after a miss, is a new click.
      before();
      await clickAt(tabId, send);
    } finally {
      verdict = await guard?.disarm();
    }
    const missed = verdict?.missed;
    if (missed === undefined) return;
    if (verdict?.landed === true) {
      throw new Error(
        `The click on ${ref} reached it only in part: the browser delivered the rest at ${at(missed)} instead of ${at(point)}, so that was held back. It was not sent again, as the page may have acted on the part it got; read the page before trying again.`,
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `The click on ${ref} did not land: for ${CLICK_LAND_MS / 1_000} seconds the browser delivered it at ${at(missed)} instead of ${at(point)}, so it was held back and nothing was clicked. Another debugger client taking screenshots of this tab with device emulation (a recorder or test tool) does this; stop it and try again.`,
      );
    }
    send = scaledFor(point, send, missed) ?? point;
    await sleep(CLICK_RETRY_MS);
  }
}

/**
 * Where to send the next try when the page got the last one, sent at `sent`, at `arrived`: at `point` times the scale
 * the browser divided it by. Undefined when the miss is not the sent point divided by one scale between 1/8 and 8, or is
 * the sent point itself.
 */
function scaledFor(point: PixelPoint, sent: PixelPoint, arrived: PixelPoint): PixelPoint | undefined {
  const length = arrived.x * arrived.x + arrived.y * arrived.y;
  if (length < 1) return undefined;
  const scale = (sent.x * arrived.x + sent.y * arrived.y) / length;
  if (!(scale >= 1 / 8 && scale <= 8)) return undefined;
  if (Math.abs(sent.x - arrived.x) <= 2 && Math.abs(sent.y - arrived.y) <= 2) return undefined;
  if (Math.abs(sent.x / scale - arrived.x) > 2 || Math.abs(sent.y / scale - arrived.y) > 2) return undefined;
  return { x: point.x * scale, y: point.y * scale };
}

async function focusElement(tabId: number, backendId: number, ref: string): Promise<void> {
  try {
    await sendCommand(tabId, 'DOM.focus', { backendNodeId: backendId });
  } catch (error) {
    throw staleRef(ref, messageOf(error));
  }
}

/**
 * Sets the value of an input the browser draws as its own control (`field-values.ts`); on any other element, focuses it
 * (`prepare` `'select'` also selects what it holds, in a call before the one that types) and, when `typeText` is set,
 * types `value` into it in the same call that focuses it, only while it holds the focus and the selection of its page.
 * Fails with the format the input takes when the value does not fit it, and when the text could not be typed into the
 * element; the error never quotes the text.
 */
async function setFieldValue(
  tabId: number,
  backendId: number,
  ref: string,
  value: string,
  prepare: 'select' | 'focus',
  before: BeforeInput,
  typeText = true,
): Promise<'set' | 'typed' | 'text'> {
  let resolved: ResolvedNode;
  try {
    resolved = await sendCommand<ResolvedNode>(tabId, 'DOM.resolveNode', { backendNodeId: backendId });
  } catch (error) {
    throw staleRef(ref, messageOf(error));
  }
  const objectId = resolved.object?.objectId;
  if (objectId === undefined) throw staleRef(ref, 'the element has no JavaScript object');
  const wanted = value.trim();
  const callSetValue = async (how: 'select' | 'focus' | 'selected', text?: string) => {
    before();
    const call = {
      objectId,
      functionDeclaration: SET_VALUE_IN,
      arguments: [{ value: formatChecks(wanted) }, { value: wanted }, { value: how }, ...(text === undefined ? [] : [{ value: text }])],
    };
    if (text === undefined) return setValueOutcome(await sendCommand<EvaluateResult>(tabId, 'Runtime.callFunctionOn', { ...call, returnByValue: true }), ref);
    // Typing is a person's input: the page gets the user activation it would (a form it then sends into a new tab
    // opens one), in the frame of the field and the frames around it only.
    return setValueOutcome(await typeInPage(tabId, ref, { ...call, userGesture: true }), ref);
  };
  // A fill selects what the field holds in a call of its own, and the text goes in with the next one (which focuses the
  // field again, so a frame that took the focus in between does not get the text). An editor takes its selection from the
  // document on `selectionchange`, which the browser sends only once the call that changed it has ended; text typed in the
  // same call went in at the editor's old caret instead of over what was selected (Draft.js, CKEditor 5).
  const selectFirst = typeText && prepare === 'select';
  let outcome = await callSetValue(prepare, typeText && !selectFirst ? value : undefined);
  if (selectFirst && outcome === 'text') outcome = await callSetValue('selected', value);
  if (outcome === 'set' || outcome === 'typed') return outcome;
  if (!typeText && outcome === 'text') return 'text';
  throw new Error(notTypedError(ref, outcome));
}

/** The object group of the page's answer to a typing call, released once the answer is read. */
const TYPING_ANSWER_GROUP = 'backseat-typing';

/**
 * How long the extension waits for the page's answer once the page cancelled the typing. The page waits
 * `CANCELLED_TYPING_WAIT_MS` for the field to change, about a second in a hidden tab without focus emulation, whose
 * timers run once a second (in headless Chromium 159), and a page that replaced its timers never answers.
 */
const TYPING_ANSWER_DEADLINE_MS = CANCELLED_TYPING_WAIT_MS + 2_500;

/**
 * Runs the call that types (`SET_VALUE_IN` with its text) and reads its answer. The call has the usual command deadline:
 * inserting a long text into a large editor takes seconds (a 1,000-line fill into CKEditor 5 took 4.5 s in headless
 * Chromium 159). When the page cancelled the typing, the answer is a promise that settles once the field holds the text
 * or the page's wait is over, awaited with a deadline of its own (`TYPING_ANSWER_DEADLINE_MS`). Either deadline
 * passed fails the step without quoting the text: it may or may not have gone in.
 */
async function typeInPage(tabId: number, ref: string, call: Record<string, unknown>): Promise<EvaluateResult> {
  let answered = true;
  try {
    const answer = await sendCommand<EvaluateResult>(tabId, 'Runtime.callFunctionOn', { ...call, returnByValue: false, objectGroup: TYPING_ANSWER_GROUP });
    const answerId = answer.result?.objectId;
    if (answer.exceptionDetails !== undefined || answerId === undefined) return answer;
    if (answer.result?.subtype === 'promise') {
      return await sendCommand<EvaluateResult>(tabId, 'Runtime.awaitPromise', { promiseObjectId: answerId, returnByValue: true }, TYPING_ANSWER_DEADLINE_MS);
    }
    return await sendCommand<EvaluateResult>(tabId, 'Runtime.callFunctionOn', {
      objectId: answerId,
      functionDeclaration: 'function () { return this; }',
      returnByValue: true,
    });
  } catch (error) {
    if (!(error instanceof CommandTimeoutError)) throw error;
    answered = false;
    throw new Error(noAnswerError(ref));
  } finally {
    // A page that did not answer in time may not answer this either; what the group holds goes with the document.
    if (answered) await sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup: TYPING_ANSWER_GROUP }).catch(() => undefined);
  }
}

/** The step's error when the page did not answer the typing call in time, in one line that does not quote the text. */
function noAnswerError(ref: string): string {
  return `The page did not answer in time while the text was typed into ${ref}, so it may or may not have gone in. Read the page before trying again.`;
}

/** Why the text of a `fill` or a `type` with a ref was not typed, in one line that does not quote it. */
function notTypedError(ref: string, why: 'field' | 'editable' | 'focus' | 'browser' | 'cancelled' | 'text'): string {
  if (why === 'focus') {
    return `${ref} lost the focus before the text went in, so nothing was typed: the page or a frame in it moved the focus. Read the page and try again.`;
  }
  if (why === 'field') return `${ref} does not take typed text (it is not a text field, or it is read-only or disabled), so nothing was typed.`;
  if (why === 'editable') {
    return `${ref} is a text box inside editable content, which this step cannot type into safely; nothing was typed.`;
  }
  if (why === 'cancelled') {
    return `The page cancelled the typing in ${ref} and the field does not hold the text, so it may not have gone in. Read the page before trying again.`;
  }
  return `The browser did not take the text for ${ref}, so nothing was typed.`;
}

/** `setFieldValue` for the focused element, for a `type` step without a ref; `name` is what its error calls the field. */
async function setFocusedValue(tabId: number, value: string, name: string): Promise<'set' | 'text'> {
  const wanted = value.trim();
  const answer = await sendCommand<EvaluateResult>(tabId, 'Runtime.evaluate', {
    expression: setFocusedValueExpression(wanted),
    returnByValue: true,
  });
  return setValueOutcome(answer, name) === 'set' ? 'set' : 'text';
}

function setValueOutcome(answer: EvaluateResult, ref: string): 'set' | 'text' | 'typed' | 'field' | 'editable' | 'focus' | 'browser' | 'cancelled' {
  if (answer.exceptionDetails !== undefined) {
    throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? 'JavaScript failed');
  }
  const result = answer.result?.value as SetValueResult | undefined;
  if (result === undefined) return 'text';
  if ('refused' in result) throw new Error(formatError(ref, result.refused));
  if ('set' in result) return 'set';
  if ('typed' in result) return 'typed';
  if ('notTyped' in result) return result.notTyped;
  return 'text';
}

async function selectOption(tabId: number, backendId: number, ref: string, value: string, before: BeforeInput): Promise<void> {
  let resolved: ResolvedNode;
  try {
    resolved = await sendCommand<ResolvedNode>(tabId, 'DOM.resolveNode', { backendNodeId: backendId });
  } catch (error) {
    throw staleRef(ref, messageOf(error));
  }
  const objectId = resolved.object?.objectId;
  if (objectId === undefined) throw staleRef(ref, 'the element has no JavaScript object');
  before();
  const selected = await sendCommand<{ result?: { value?: unknown } }>(tabId, 'Runtime.callFunctionOn', {
    objectId,
    // The page says what happened in a word, never the value it was given: an error that quoted it would have the secrets
    // taken out (`stepError`), and so say which guesses were secrets.
    functionDeclaration: `function (wanted) {
      if (!(this instanceof HTMLSelectElement)) return 'not a select';
      const option = Array.from(this.options).find((item) =>
        item.value === wanted || item.label === wanted || item.text === wanted
      );
      if (!option) return 'no option';
      this.value = option.value;
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
      return 'selected';
    }`,
    arguments: [{ value }],
    returnByValue: true,
  });
  const outcome = selected.result?.value;
  if (outcome === 'selected') return;
  if (outcome === 'not a select') throw new Error(`${ref} is not a select, so nothing was selected.`);
  if (outcome === 'no option') throw new Error(`${ref} has no option whose value, label or text is the one given, so nothing was selected.`);
  throw new Error(`Could not select an option in ${ref}.`);
}

async function scrollPage(tabId: number, dx: number, dy: number): Promise<void> {
  await scrollWithWheel(tabId, dx, dy);
}

const MAC_EDIT_COMMANDS: Record<string, string> = {
  a: 'selectAll',
  c: 'copy',
  v: 'paste',
  x: 'cut',
  z: 'undo',
};

function editingCommands(stroke: KeyStroke, modifiers: number): string[] | undefined {
  // Meta only (with optional Shift): macOS Chromium needs explicit CDP editing commands on rawKeyDown.
  if ((modifiers & 4) === 0 || (modifiers & (1 | 2)) !== 0) return undefined;
  const lower = stroke.key.toLowerCase();
  if ((modifiers & 8) !== 0) return lower === 'z' ? ['redo'] : undefined;
  const command = MAC_EDIT_COMMANDS[lower];
  return command === undefined ? undefined : [command];
}

async function pressKey(tabId: number, value: string): Promise<void> {
  const stroke = parseKey(value);
  const modifiers = modifierMask(value);
  const hasCommandModifier = (modifiers & (1 | 2 | 4)) !== 0;
  const sendText = !hasCommandModifier && stroke.text !== undefined;
  const params: Record<string, unknown> = {
    key: stroke.key,
    code: stroke.code,
    windowsVirtualKeyCode: stroke.keyCode,
    nativeVirtualKeyCode: stroke.keyCode,
    modifiers,
  };
  if (sendText) {
    params.text = stroke.text;
    params.unmodifiedText = stroke.text;
  }
  const commands = editingCommands(stroke, modifiers);
  // A copy or a cut would carry a value the owner entered out of its field, to the clipboard and from there into a page
  // the agent reads; a select-all is the step before one. Refused while the focus or the selection is on such a value.
  if (copiesText(stroke.keyCode, modifiers, commands)) await assertNoOwnerCopy(tabId);
  await sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: sendText ? 'keyDown' : 'rawKeyDown',
    ...params,
    ...(commands === undefined ? {} : { commands }),
  });
  await sendCommand(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...params, text: undefined, unmodifiedText: undefined });
}

const KEYS: Record<string, KeyStroke> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
  control: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  alt: { key: 'Alt', code: 'AltLeft', keyCode: 18 },
  meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91 },
};
for (let number = 1; number <= 12; number += 1) {
  KEYS[`f${number}`] = { key: `F${number}`, code: `F${number}`, keyCode: 111 + number };
}
const KEY_ALIASES: Record<string, string> = {
  return: 'enter',
  esc: 'escape',
  del: 'delete',
  ins: 'insert',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  pgup: 'pageup',
  pgdn: 'pagedown',
  spacebar: 'space',
  ctrl: 'control',
  option: 'alt',
  cmd: 'meta',
  command: 'meta',
  super: 'meta',
  win: 'meta',
};

function keyPieces(value: string): string[] {
  // The space character itself, which trimming would lose.
  if (value !== '' && value.trim() === '') return [' '];
  const pieces = value.split('+').map((piece) => piece.trim()).filter((piece) => piece !== '');
  // "+" itself, alone or as the last key of a chord.
  if (value.trim().endsWith('+')) pieces.push('+');
  return pieces;
}

function namedKey(name: string): KeyStroke | undefined {
  const lower = name.toLowerCase();
  return KEYS[KEY_ALIASES[lower] ?? lower];
}

const PUNCTUATION_KEYS: Record<string, { code: string; keyCode: number }> = {
  '.': { code: 'Period', keyCode: 190 },
  '>': { code: 'Period', keyCode: 190 },
  ',': { code: 'Comma', keyCode: 188 },
  '<': { code: 'Comma', keyCode: 188 },
  '-': { code: 'Minus', keyCode: 189 },
  _: { code: 'Minus', keyCode: 189 },
  '=': { code: 'Equal', keyCode: 187 },
  '+': { code: 'Equal', keyCode: 187 },
  '/': { code: 'Slash', keyCode: 191 },
  '?': { code: 'Slash', keyCode: 191 },
  ';': { code: 'Semicolon', keyCode: 186 },
  ':': { code: 'Semicolon', keyCode: 186 },
  "'": { code: 'Quote', keyCode: 222 },
  '"': { code: 'Quote', keyCode: 222 },
  '[': { code: 'BracketLeft', keyCode: 219 },
  '{': { code: 'BracketLeft', keyCode: 219 },
  ']': { code: 'BracketRight', keyCode: 221 },
  '}': { code: 'BracketRight', keyCode: 221 },
  '\\': { code: 'Backslash', keyCode: 220 },
  '|': { code: 'Backslash', keyCode: 220 },
  '`': { code: 'Backquote', keyCode: 192 },
  '~': { code: 'Backquote', keyCode: 192 },
};

export function parseKey(value: string): KeyStroke {
  const name = keyPieces(value).at(-1);
  if (name === undefined) throw new Error('press needs a key such as Enter or Control+A');
  // One character is that character, in its case; only longer names are spellings of a named key.
  if (name.length === 1 && name !== ' ') {
    const upper = name.toUpperCase();
    if (/^[A-Z]$/.test(upper)) return { key: name, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: name };
    if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name };
    const punct = PUNCTUATION_KEYS[name];
    if (punct !== undefined) return { key: name, code: punct.code, keyCode: punct.keyCode, text: name };
    return { key: name, code: '', keyCode: upper.charCodeAt(0), text: name };
  }
  const named = name === ' ' ? KEYS.space : namedKey(name);
  // The name is not quoted: an error that quoted it would have the secrets taken out (`stepError`), and so say which guesses were secrets.
  if (named === undefined) throw new Error('Unknown key name. Use a character or a name such as Enter, Escape, Tab, ArrowDown or F5.');
  return named;
}

/** The key's standard name when `value` is one key with no modifiers, as a dialog's answer must be. */
function plainKeyName(value: string): string | undefined {
  const pieces = keyPieces(value);
  if (pieces[0] === ' ' && pieces.length === 1) return KEYS.space?.key;
  return pieces.length === 1 && pieces[0] !== undefined ? namedKey(pieces[0])?.key : undefined;
}

function modifierMask(value: string): number {
  const pieces = keyPieces(value).map((piece) => KEY_ALIASES[piece.toLowerCase()] ?? piece.toLowerCase());
  let mask = 0;
  if (pieces.includes('alt')) mask |= 1;
  if (pieces.includes('control')) mask |= 2;
  if (pieces.includes('meta')) mask |= 4;
  if (pieces.includes('shift')) mask |= 8;
  return mask;
}

/**
 * Waits for `wanted` in the page's text as a read shows it: whitespace collapsed on both sides, and every value the tab and
 * the owner hold as a secret taken out of the page's text first (`scrubKnown`), with the page's secret fields collected
 * again at each look, as a read collects them. So a wait for a hidden value, for text that holds one, or for part of one
 * never ends sooner than a wait for text that is not there: it cannot test guesses past redaction.
 */
async function waitForText(tabId: number, wanted: string, expectedOrigin: string, before: BeforeInput): Promise<void> {
  const deadline = Date.now() + MAX_FOR_TEXT_MS;
  const target = collapse(wanted);
  while (Date.now() < deadline) {
    before();
    const tab = await chrome.tabs.get(tabId);
    const actual = originOf(tab.url ?? tab.pendingUrl ?? '');
    if (actual !== expectedOrigin) {
      throw new Error(
        `The page moved from ${expectedOrigin} to ${actual ?? 'an unknown origin'}. Read the new page and approve it before acting there.`,
      );
    }
    let context: { id: number; uniqueId: string; origin: string };
    try {
      context = await mainWorldContext(tabId);
    } catch (error) {
      if (error instanceof Error && /no JavaScript context/i.test(error.message)) {
        await sleep(TEXT_POLL_MS);
        continue;
      }
      throw error;
    }
    if (context.origin !== expectedOrigin) {
      throw new Error(
        `The page's JavaScript context belongs to ${context.origin}, not the approved ${expectedOrigin}; read the page and approve it first.`,
      );
    }
    try {
      if (openDialog(tabId) === undefined) await rememberPageSecrets(tabId);
      const evaluated = await evaluate(tabId, 'document.body ? document.body.innerText : ""', context.uniqueId);
      const text = typeof evaluated.result === 'string' ? evaluated.result : '';
      if (scrubKnown(tabId, collapse(text)).includes(target)) return;
    } catch (error) {
      if (!(error instanceof Error && /uniqueContextId not found|Cannot find context/i.test(error.message))) throw error;
    }
    await sleep(TEXT_POLL_MS);
  }
  throw new Error(TEXT_DID_NOT_APPEAR);
}

async function evaluate(tabId: number, expression: string, uniqueContextId?: string): Promise<{ result?: unknown; exception?: string }> {
  const evaluated = await sendCommand<EvaluateResult>(tabId, 'Runtime.evaluate', {
    expression,
    ...(uniqueContextId === undefined ? {} : { uniqueContextId }),
    returnByValue: true,
    awaitPromise: true,
  });
  if (evaluated.exceptionDetails !== undefined) {
    throw new Error(evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text ?? 'JavaScript failed');
  }
  return evaluated.result?.value === undefined ? {} : { result: evaluated.result.value };
}

function actionOf(step: ActStep): ActAction {
  if ('click' in step) return 'click';
  if ('type' in step) return 'type';
  if ('fill' in step) return 'fill';
  if ('press' in step) return 'press';
  if ('select' in step) return 'select';
  if ('scroll' in step) return 'scroll';
  if ('hover' in step) return 'hover';
  return 'wait';
}

/** A failed step's error as the agent may see it: the tab's own values and the owner's taken out, `value` too when given. */
function stepError(tabId: number, error: unknown, value?: string): string {
  return value === undefined ? scrubKnown(tabId, messageOf(error)) : withoutValue(tabId, messageOf(error), value);
}

/** A failed step's error with the owner's value taken out, as given, trimmed and as JSON quotes it. */
function withoutValue(tabId: number, message: string, value: string): string {
  let out = message;
  for (const form of [value, value.trim(), JSON.stringify(value.trim()).slice(1, -1)]) if (form !== '') out = out.split(form).join('<redacted>');
  return scrubKnown(tabId, out);
}

function staleRef(ref: string, detail?: string): Error {
  return new Error(`${ref} is no longer on the page; read again${detail === undefined ? '' : ` (${detail})`}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
