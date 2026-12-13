import { askerOf, askerText, promptApproval, secretApproval, threadConfirmApproval, type Asker, type ApprovalModel } from '../entrypoints/sidepanel/approval-model';
import { openPanelOn } from './panel-tab';
import type { PermissionPrompt } from './permissions';
import type { SecretRequest } from './secret-fill';
import type { ThreadConfirm } from './thread-confirm';

/**
 * System notifications for prompts that wait while the owner is not looking: one per prompt or request for a value, made
 * when it appears, cleared when it ends however it ends, and all of them when a panel is shown. Clicking one brings its
 * tab to the front and opens the side panel there.
 */

/** In `chrome.storage.local`: `false` turns notifications off. Absent, they are on. */
export const NOTIFY_SETTING_KEY = 'notify.whenWaiting';

const TITLE = 'Backseat Browser';
const PREFIX = 'backseat-browser.wait.';

interface Shown {
  /** The tab a click brings forward and opens the panel on. */
  tabId?: number;
  /** The prompt is over but the system did not clear its notification: kept to clear again, and a click only clears it. */
  ended?: true;
}

/** Every waiting item this worker has seen, by notification id, and the notification it showed for it, if any. */
const known = new Map<string, Shown | undefined>();
/** One change at a time, so a prompt that ends while its notification is being made is cleared after it. */
let queue: Promise<void> = Promise.resolve();

const promptKey = (id: string): string => `${PREFIX}prompt.${id}`;
const secretKey = (id: string): string => `${PREFIX}secret.${id}`;
const confirmKey = (id: string): string => `${PREFIX}confirm.${id}`;

export async function notificationsWanted(): Promise<boolean> {
  const stored = await chrome.storage.local.get(NOTIFY_SETTING_KEY);
  return stored[NOTIFY_SETTING_KEY] !== false;
}

/** Most characters of the site's host the title shows: a toast clips a long title from its end, so the host is cut from its start. */
const HOST_MAX = 40;

/**
 * The text a notification shows: the site's host in the title (the end of a long one, which is the registrable part), and in the message who asks and what, as the card's ask
 * line says it. The site is the title's own words, so no agent name and no cut of a long message can push it out or
 * stand in for it. The agent's name is the card's own (`askerText`): the MCP client's, cleaned as an element's name is
 * (one line, no hidden or reordering characters, no quote marks) and shortened, and shown in “ ” as an element's name is,
 * so a name that looks like a site (`paypal.com`) or like the card's own words reads as a name; a notification has no
 * `<bdi>`, so the name is in a bidirectional isolate inside the quotes and right-to-left letters in it cannot reorder the
 * words around it. Only a well-known
 * client's name that the panel's mapping produced from its id (`claude-code` is Claude Code) is shown bare. There is no full address or tab title: the system keeps
 * notifications in its own history (and some setups mirror them to a phone), and an address can carry a token in its
 * query or a title a mail subject. No value is ever part of it.
 */
export function notificationText(model: ApprovalModel): { title: string; message: string } {
  const who = askerText(model.ask, true);
  // The card's verb ends in "on" when the site follows it; here the site is in the title.
  const verb = model.ask.verb.replace(/\s+on$/, '');
  const host = [...model.ask.subject];
  // An IPv6 address ([…], at most 47 characters with a port) is shown whole: its start is the network, not a label.
  const site = host.length <= HOST_MAX || model.ask.subject.startsWith('[') ? model.ask.subject : `…${host.slice(-(HOST_MAX - 1)).join('')}`;
  return { title: `${site} — ${TITLE}`, message: [who, verb].filter((part) => part !== '').join(' ') };
}

/**
 * The text of a question whether a session is the T3 thread whose claim code it presented: who presented it, named as the
 * card names it (`askerText`: the client's name in an isolate inside the quotes, then the session's short id). The
 * service worker does not know the thread's title, and the card in the panel names the thread.
 */
export function threadConfirmText(model: ApprovalModel): { title: string; message: string } {
  return { title: `Which T3 thread? — ${TITLE}`, message: `${askerText(model.ask, true)} presented a T3 thread's claim code` };
}

/**
 * Whether the owner can see a side panel now: a window of the browser has the focus, and a panel is open on its active
 * tab (every panel shows every waiting prompt). When the browser cannot say, the owner is taken as not looking.
 */
export async function ownerSeesPanel(): Promise<boolean> {
  try {
    const window = await chrome.windows.getLastFocused();
    if (window.focused !== true || window.id === undefined) return false;
    const panels = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL' as chrome.runtime.ContextType], windowIds: [window.id] });
    for (const context of panels) {
      const tabId = panelTabOf(context.documentUrl);
      // A panel for the whole window shows on every tab.
      if (tabId === undefined) return true;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (tab?.active === true && tab.windowId === window.id) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function panelTabOf(documentUrl: string | undefined): number | undefined {
  if (documentUrl === undefined) return undefined;
  try {
    const value = new URL(documentUrl).searchParams.get('tabId');
    return value === null || !Number.isInteger(Number(value)) ? undefined : Number(value);
  } catch {
    return undefined;
  }
}

/**
 * The window last used (a normal one, never an incognito one: the owner did not give it this prompt) and its front tab:
 * where a prompt with no tab of its own, or a gone one, goes.
 */
async function frontOfLastWindow(): Promise<{ windowId: number; tabId: number | undefined } | undefined> {
  const window = await chrome.windows.getLastFocused({ populate: true, windowTypes: ['normal'] }).catch(() => undefined);
  if (window?.id === undefined || window.incognito === true) return undefined;
  return { windowId: window.id, tabId: window.tabs?.find((tab) => tab.active === true)?.id };
}

/** The tab a prompt with no tab of its own (a page being opened) brings forward: the front tab of the window last used. */
async function frontTab(): Promise<number | undefined> {
  return (await frontOfLastWindow())?.tabId;
}

/**
 * Brings the notifications in line with what waits now: a new prompt or request for a value gets one when the setting
 * is on and the owner is not looking at a panel; one that no longer waits loses its own.
 */
export function syncWaitingNotifications(
  prompts: readonly PermissionPrompt[],
  secrets: readonly SecretRequest[],
  asker: (session: PermissionPrompt['session']) => Asker = (session) => askerOf(session.name),
  confirms: readonly ThreadConfirm[] = [],
): Promise<void> {
  const waiting = new Map<string, () => { text: { title: string; message: string }; tabId: number | undefined }>();
  // Bare only when the mapping made the name (`Asker`): a client that sent the text of a well-known name itself is not that client.
  for (const prompt of prompts) {
    const who = asker(prompt.session);
    waiting.set(promptKey(prompt.id), () => ({ text: notificationText(promptApproval(prompt, who)), tabId: prompt.tab?.id }));
  }
  for (const request of secrets) {
    const who = asker(request.session);
    waiting.set(secretKey(request.id), () => ({ text: notificationText(secretApproval(request, who)), tabId: request.tab.id }));
  }
  // Named by the session's own client name, as its card is: the question is which thread it is. No tab of its own.
  for (const confirm of confirms) {
    waiting.set(confirmKey(confirm.id), () => ({ text: threadConfirmText(threadConfirmApproval(confirm, undefined)), tabId: undefined }));
  }
  // Marked at once, before any clear is awaited: a click while a clear is still running is on a prompt that is over.
  for (const [id, shown] of known) {
    if (!waiting.has(id) && shown !== undefined) known.set(id, { ...shown, ended: true });
  }
  queue = queue.then(async () => {
    // Deleting the entry being visited is safe while iterating a Map.
    for (const [id, shown] of known) {
      if (waiting.has(id)) continue;
      // Kept (marked ended) until the system says it is cleared, as a panel's clear is.
      if (shown === undefined || (await clear(id))) known.delete(id);
    }
    const fresh = [...waiting].filter(([id]) => !known.has(id));
    if (fresh.length === 0) return;
    for (const [id] of fresh) known.set(id, undefined);
    if (!(await notificationsWanted().catch(() => true)) || (await ownerSeesPanel())) return;
    for (const [id, describe] of fresh) {
      const { text, tabId } = describe();
      const target = tabId ?? (await frontTab());
      try {
        await chrome.notifications.create(id, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('/icons/icon-128.png'),
          ...text,
          requireInteraction: true,
        });
        known.set(id, target === undefined ? {} : { tabId: target });
      } catch {
        // The prompt still waits in the side panel and on the badge.
      }
    }
  }).catch(() => undefined);
  return queue;
}

/** Clears every notification this worker showed: a panel was shown, or the owner turned them off. */
export function clearWaitingNotifications(): Promise<void> {
  queue = queue.then(async () => {
    for (const [id, shown] of known) {
      if (shown === undefined) continue;
      // Kept as shown until the system says it is cleared, so a clear that failed is tried again by the next one.
      if (!(await clear(id))) continue;
      if (shown.ended === true) known.delete(id);
      else known.set(id, undefined);
    }
  }).catch(() => undefined);
  return queue;
}

/** Clears what a worker that stopped left behind: its prompts ended with it. */
export async function clearStaleNotifications(): Promise<void> {
  const all = await chrome.notifications.getAll();
  await Promise.all(Object.keys(all).filter((id) => id.startsWith(PREFIX) && !known.has(id)).map(async (id) => await clear(id)));
}

/**
 * A click on a notification: its tab comes to the front and the side panel opens on it. Chrome counts the click as a user
 * gesture only while this listener runs, so the panel is asked for before anything is awaited; if Chrome still refuses,
 * the tab and its window come to the front all the same. When the tab is gone (closed, or none was known), the front tab
 * of the window last used takes its place; the gesture is spent by then, so Chrome may refuse the panel there, but the
 * window comes forward. The notification is cleared once something was brought forward, and stays when nothing could be.
 * A click on a notification whose prompt is over (its clear failed) or that this worker does not know only clears it.
 */
export function notificationClicked(id: string): void {
  if (!id.startsWith(PREFIX)) return;
  const shown = known.get(id);
  const tabId = shown?.tabId;
  void (async () => {
    if (!known.has(id) || shown?.ended === true) {
      await release(id);
      return;
    }
    const found = tabId !== undefined && tabId >= 0 ? await bringTab(tabId) : false;
    if (found || (await bringFrontTab())) await release(id);
  })();
}

/** Brings a tab to the front and opens the panel on it. False when the tab is gone. */
async function bringTab(tabId: number): Promise<boolean> {
  const updating = chrome.tabs.update(tabId, { active: true });
  const opened = openPanelOn(tabId).catch(() => undefined);
  const tab = await updating.catch(() => undefined);
  if (tab === undefined) return false;
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  await opened;
  return true;
}

/** Brings the window last used to the front, with the panel on its front tab. False when there is no such window. */
async function bringFrontTab(): Promise<boolean> {
  const front = await frontOfLastWindow();
  if (front === undefined) return false;
  const opened = front.tabId === undefined ? undefined : openPanelOn(front.tabId).catch(() => undefined);
  const focused = await chrome.windows.update(front.windowId, { focused: true }).then(() => true, () => false);
  await opened;
  return focused;
}

/** A notification the owner followed: cleared, and no longer one this worker shows. */
async function release(id: string): Promise<void> {
  if (!(await clear(id))) return;
  const shown = known.get(id);
  if (shown?.ended === true) known.delete(id);
  else if (shown !== undefined) known.set(id, undefined);
}

/** True when the system cleared the notification; false when it did not (an error, or none was there). */
async function clear(id: string): Promise<boolean> {
  return await Promise.resolve(chrome.notifications.clear(id)).then((cleared) => cleared === true, () => false);
}
