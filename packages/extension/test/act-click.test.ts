import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActStep, PageActionResult } from '@backseat-browser/protocol';

import { actOnPage } from '../src/actions';
import { documentEpoch, ensureAttached, initCdp } from '../src/cdp';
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
}));

const A = 'http://a.test';
const B = 'http://b.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;
const click: ActStep = { click: { ref: 'e1' } };

const browser = new FakeBrowser();
let tabId = 100;

/** What reached the browser and what it answered, in order: `sent mousePressed`, `answered mouseMoved`, `focus on`. */
let log: string[] = [];
const never = new Promise<never>(() => undefined);

interface Page {
  /** The move's handler opens an alert: the move is never answered, and the input queued behind it waits. */
  moveOpensDialog?: boolean;
  releaseOpensDialog?: boolean;
  moveFails?: boolean;
  pressFails?: boolean;
  /** Runs when the press is dispatched, before it is answered. */
  onPress?: () => void;
}

/**
 * A hidden tab's input queue as Chromium runs it. The move waits for a frame the tab does not draw, so it is dispatched
 * only when a discrete event arrives behind it (or after 50 ms, standing in for the browser's own late tick). Each
 * event is answered once it is dispatched, in the order sent, and a dialog holds everything behind it.
 */
function hiddenTabInput(page: Page = {}): void {
  let flush = (): void => undefined;
  const frame = new Promise<void>((resolve) => {
    flush = resolve;
    setTimeout(resolve, 50);
  });
  let moveDone = (): void => undefined;
  const moved = new Promise<void>((resolve) => (moveDone = resolve));
  let pressDone = (): void => undefined;
  const pressed = new Promise<void>((resolve) => (pressDone = resolve));
  browser.beforeCommand = async (id, method, params) => {
    if (id !== tabId) return;
    if (method === 'Emulation.setFocusEmulationEnabled') log.push(params?.enabled === true ? 'focus on' : 'focus off');
    if (method !== 'Input.dispatchMouseEvent') return;
    const type = String(params?.type);
    log.push(`sent ${type}`);
    if (type === 'mouseMoved') {
      await frame;
      if (page.moveOpensDialog) {
        browser.openDialog(tabId, 'Hovered');
        await never;
      }
      moveDone();
      log.push('answered mouseMoved');
      if (page.moveFails) throw new Error('Input.dispatchMouseEvent: the move failed');
      return;
    }
    if (type === 'mousePressed') {
      flush();
      await moved;
      page.onPress?.();
      pressDone();
      log.push('answered mousePressed');
      if (page.pressFails) throw new Error('Input.dispatchMouseEvent: the press failed');
      return;
    }
    await pressed;
    if (page.releaseOpensDialog) {
      browser.openDialog(tabId, 'Clicked');
      await never;
    }
    log.push(`answered ${type}`);
  };
}

async function clickOnce(steps: ActStep[] = [click]): Promise<PageActionResult> {
  // The agent's ref comes from a read of this document, after the debugger attached.
  await ensureAttached(tabId);
  // The top frame names its document, so a dialog from it is known to be the page's own.
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  return await actOnPage(session, tabId, steps, steps.map(() => 7), documentEpoch(tabId), A, reload);
}

/** The presses sent, as [x, y]. */
function presses(): unknown[][] {
  return browser.commands
    .filter((command) => command.method === 'Input.dispatchMouseEvent' && command.params?.type === 'mousePressed')
    .map((command) => [command.params?.x, command.params?.y]);
}

let inTopDocument = true;

/** The page's guard, as the browser answers it: armed in the top document, then what each try's events did, in order. */
function pageReports(...verdicts: unknown[]): void {
  inTopDocument = true;
  browser.commandHook = (_id, method, params) => {
    if (method === 'DOM.resolveNode') return { object: { objectId: 'element' } };
    if (method !== 'Runtime.callFunctionOn') return undefined;
    const body = String(params?.functionDeclaration);
    if (body.includes('this.inDocument')) return { result: { value: inTopDocument } };
    if (body.includes('this.stop()')) return { result: { value: verdicts.shift() ?? { landed: true, missed: null } } };
    if (body.includes('lifetimeMs')) return { result: { objectId: 'guard' } };
    return undefined;
  };
}

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  log = [];
  tabId += 10;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/form`, title: 'Form' });
});

describe('a click', () => {
  it('sends the press while the move is unanswered, and keeps the move, press and release in order inside the focus hold', async () => {
    hiddenTabInput();
    const result = await clickOnce();
    expect(result.failure).toBeUndefined();
    expect(log).toEqual([
      'focus on',
      'sent mouseMoved',
      'sent mousePressed',
      'answered mouseMoved',
      'answered mousePressed',
      'sent mouseReleased',
      'answered mouseReleased',
      'focus off',
    ]);
    const mouse = browser.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').map((command) => command.params);
    expect(mouse).toEqual([
      { type: 'mouseMoved', x: 10, y: 5 },
      { type: 'mousePressed', x: 10, y: 5, button: 'left', clickCount: 1 },
      { type: 'mouseReleased', x: 10, y: 5, button: 'left', clickCount: 1 },
    ]);
  });

  it('fails with the move\'s error when the move failed after the press was sent', async () => {
    hiddenTabInput({ moveFails: true });
    const result = await clickOnce();
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/the move failed/);
  });

  it('fails with the move\'s error, not the press\'s, when both failed, and sends no release', async () => {
    hiddenTabInput({ moveFails: true, pressFails: true });
    const result = await clickOnce();
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/the move failed/);
    expect(log).not.toContain('sent mouseReleased');
  });

  it('that opens a dialog on its release counts as done, and the reply names the dialog', async () => {
    hiddenTabInput({ releaseOpensDialog: true });
    const result = await clickOnce();
    expect(result.failure).toBeUndefined();
    expect(result.dialog).toMatch(/waiting on a JavaScript alert: "Clicked"/);
    // Focus emulation stays on while the dialog holds the page.
    expect(log).not.toContain('focus off');
  });

  it('whose move opens a dialog counts as done; its press is already sent, its release is not', async () => {
    hiddenTabInput({ moveOpensDialog: true });
    const result = await clickOnce();
    expect(result.failure).toBeUndefined();
    expect(result.dialog).toMatch(/waiting on a JavaScript alert: "Hovered"/);
    // The browser queues the press behind the dialog: the page gets it once the dialog is answered.
    expect(log).toEqual(['focus on', 'sent mouseMoved', 'sent mousePressed']);
  });

  it('that the page got none of, at a scaled point, is sent again at the point times that scale', async () => {
    // The page got the first try at half the point (10, 5), as while another client's screenshot with a device scale
    // factor of 2 runs, and the second where it was meant to land.
    pageReports({ landed: false, missed: { x: 5, y: 2.5 } }, { landed: true, missed: null });
    const result = await clickOnce();
    expect(result.failure).toBeUndefined();
    expect(presses()).toEqual([
      [10, 5],
      [20, 10],
    ]);
  });

  it('that the page got part of is not sent again, and fails in one line', async () => {
    // The press landed, then the scale came on and the release went to half the point.
    pageReports({ landed: true, missed: { x: 5, y: 2.5 } });
    const result = await clickOnce();
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/^The click on e1 reached it only in part: the browser delivered the rest at \(5, 3\) instead of \(10, 5\), so that was held back\. It was not sent again/);
    expect(result.failure?.error).not.toContain('\n');
    expect(presses()).toEqual([[10, 5]]);
  });

  it('fails in one line, saying where the browser delivered it, when no try lands', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Not the point divided by a scale: every try goes to the point again, until the time is up (2.1 s after three).
      pageReports(...Array.from({ length: 3 }, () => ({ landed: false, missed: { x: 200, y: 3 } })));
      browser.beforeCommand = (_id, method, params) => {
        if (method === 'Runtime.callFunctionOn' && String(params?.functionDeclaration).includes('this.stop()')) vi.setSystemTime(Date.now() + 700);
      };
      const result = await clickOnce();
      expect(result.failure).toMatchObject({ step: 1, action: 'click' });
      expect(result.failure?.error).toMatch(/^The click on e1 did not land: for 2 seconds the browser delivered it at \(200, 3\) instead of \(10, 5\), so it was held back and nothing was clicked\./);
      expect(result.failure?.error).not.toContain('\n');
      expect(presses()).toEqual([
        [10, 5],
        [10, 5],
        [10, 5],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('inside a frame that cannot be watched is not sent, and fails in one line', async () => {
    // The element is not in the top document, and no frame of the page shows its document.
    pageReports();
    inTopDocument = false;
    const result = await clickOnce();
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/^The click on e1 was not sent: where it lands cannot be checked inside its frame \(its frame was not found\)\. Read the page again\.$/);
    expect(presses()).toEqual([]);
  });

  it('stops the batch when a page from another origin came and went while its input ran', async () => {
    hiddenTabInput({
      onPress: () => {
        browser.navigate(tabId, `${B}/inbox`, '');
        browser.navigate(tabId, `${A}/form`, '');
      },
    });
    const result = await clickOnce([click, { press: { key: 'Enter' } }]);
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/changed to http:\/\/b\.test during the click step/);
    expect(browser.commands.filter((command) => command.method === 'Input.dispatchKeyEvent')).toHaveLength(0);
  });
});

/**
 * A page whose emulation, set by another debugger client, scales injected input as Chromium does: an event sent to
 * (x, y) arrives at (x / scale, y / scale). The guard the extension arms is the real one, run here against the page's
 * window; the element is a 20 by 10 box whose centre is (50, 25), and every event the guard does not
 * hold back reaches the page, which notes it with where it arrived. `scaleAfterPress` changes the scale once the
 * press arrived, as a capture that starts or ends between the press and the release does.
 */
function scaledPage(scale: number, scaleAfterPress = scale): string[] {
  const reached: string[] = [];
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const document = {};
  const element = { ownerDocument: document };
  const handles = new Map<string, { inDocument: boolean; stop(): unknown }>();
  let current = scale;
  const dispatch = (types: string[], x: number, y: number): void => {
    const onElement = x >= 40 && x < 60 && y >= 20 && y < 30;
    for (const type of types) {
      let stopped = false;
      const event = {
        type,
        isTrusted: true,
        clientX: x,
        clientY: y,
        composedPath: () => (onElement ? [element, document] : [document]),
        preventDefault: () => undefined,
        stopImmediatePropagation: () => (stopped = true),
      };
      // Removing a listener replaces the list, so this one stays as it was while it runs.
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
        if (stopped) break;
      }
      if (!stopped) reached.push(`${type} at (${x}, ${y})`);
    }
  };
  browser.commandHook = (_id, method, params) => {
    if (method === 'DOM.resolveNode') return { object: { objectId: 'element' } };
    if (method === 'DOM.getBoxModel') return { model: { border: [40, 20, 60, 20, 60, 30, 40, 30] } };
    if (method === 'Input.dispatchMouseEvent') {
      const x = Number(params?.x) / current;
      const y = Number(params?.y) / current;
      if (params?.type === 'mousePressed') {
        dispatch(['pointerdown', 'mousedown'], x, y);
        current = scaleAfterPress;
      }
      if (params?.type === 'mouseReleased') dispatch(['pointerup', 'mouseup', 'click'], x, y);
      return {};
    }
    if (method !== 'Runtime.callFunctionOn') return undefined;
    const body = String(params?.functionDeclaration);
    const handle = handles.get(String(params?.objectId));
    if (body.includes('this.inDocument')) return { result: { value: handle?.inDocument } };
    if (body.includes('this.stop()')) return { result: { value: handle?.stop() } };
    if (!body.includes('lifetimeMs')) return undefined;
    const arm = new Function(
      'addEventListener',
      'removeEventListener',
      'setTimeout',
      'clearTimeout',
      'document',
      `return (${body});`,
    )(
      (type: string, listener: (event: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
      (type: string, listener: (event: unknown) => void) => listeners.set(type, (listeners.get(type) ?? []).filter((each) => each !== listener)),
      () => 0,
      () => undefined,
      document,
    ) as (...args: unknown[]) => { inDocument: boolean; stop(): unknown };
    const args = ((params?.arguments ?? []) as Array<{ value: unknown }>).map((argument) => argument.value);
    const id = `guard-${handles.size}`;
    handles.set(id, arm.apply(element, args));
    return { result: { objectId: id } };
  };
  return reached;
}

const ON_TARGET = ['pointerdown at (50, 25)', 'mousedown at (50, 25)', 'pointerup at (50, 25)', 'mouseup at (50, 25)', 'click at (50, 25)'];

describe('a click while another client scales input', () => {
  it.each([
    // A capture with a device scale factor of 2, or an override with `scale: 2`: input arrives at half the point.
    [2, [100, 50]],
    // An override with `scale: 0.5`, or a capture emulating 1 on a 2x screen: input arrives at twice the point, beyond it.
    [0.5, [25, 12.5]],
    [0.25, [12.5, 6.25]],
  ])('at scale %s holds back the try that arrives elsewhere and lands the next one at the point times the scale', async (scale, corrected) => {
    const reached = scaledPage(scale);
    const result = await clickOnce();
    expect(result.failure).toBeUndefined();
    expect(presses()).toEqual([[50, 25], corrected]);
    // The page got the click on the element, once, and nothing of the try that arrived elsewhere.
    expect(reached).toEqual(ON_TARGET);
  });

  it('whose release arrives beyond the point is not sent again, and fails in one line', async () => {
    // The press landed, then the scale went to 0.5 and the release arrived at twice the point.
    const reached = scaledPage(1, 0.5);
    const result = await clickOnce();
    expect(result.failure).toMatchObject({ step: 1, action: 'click' });
    expect(result.failure?.error).toMatch(/^The click on e1 reached it only in part: the browser delivered the rest at \(100, 50\) instead of \(50, 25\), so that was held back\. It was not sent again/);
    expect(result.failure?.error).not.toContain('\n');
    expect(presses()).toEqual([[50, 25]]);
    expect(reached).toEqual(['pointerdown at (50, 25)', 'mousedown at (50, 25)']);
  });
});
