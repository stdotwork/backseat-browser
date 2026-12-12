import { clientName, promptApproval, secretApproval, type ApprovalModel } from '../entrypoints/sidepanel/approval-model';
import { openPanelOn } from './panel-tab';
import type { PermissionPrompt } from './permissions';
import type { SecretRequest } from './secret-fill';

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
}

/** Every waiting item this worker has seen, by notification id, and the notification it showed for it, if any. */
const known = new Map<string, Shown | undefined>();
/** One change at a time, so a prompt that ends while its notification is being made is cleared after it. */
let queue: Promise<void> = Promise.resolve();

const promptKey = (id: string): string => `${PREFIX}prompt.${id}`;
const secretKey = (id: string): string => `${PREFIX}secret.${id}`;

export async function notificationsWanted(): Promise<boolean> {
  const stored = await chrome.storage.local.get(NOTIFY_SETTING_KEY);
  return stored[NOTIFY_SETTING_KEY] !== false;
}

/**
 * The text a notification shows: the card's own ask line, with the site's host and no full address or tab title. The
 * system keeps notifications in its own history (and some setups mirror them to a phone), and an address can carry a
 * token in its query or a title a mail subject. No value is ever part of it.
 */
export function notificationText(model: ApprovalModel): { message: string } {
  return { message: [model.ask.who, model.ask.verb, model.ask.subject].filter((part) => part !== undefined && part !== '').join(' ') };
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

/** The tab a prompt with no tab of its own (a page being opened) brings forward: the front tab of the window last used. */
async function frontTab(): Promise<number | undefined> {
  const window = await chrome.windows.getLastFocused({ populate: true, windowTypes: ['normal'] }).catch(() => undefined);
  return window?.tabs?.find((tab) => tab.active === true)?.id;
}

/**
 * Brings the notifications in line with what waits now: a new prompt or request for a value gets one when the setting
 * is on and the owner is not looking at a panel; one that no longer waits loses its own.
 */
export function syncWaitingNotifications(prompts: readonly PermissionPrompt[], secrets: readonly SecretRequest[], asker: (session: PermissionPrompt['session']) => string = (session) => clientName(session.name)): Promise<void> {
  const waiting = new Map<string, () => { model: ApprovalModel; tabId: number | undefined }>();
  for (const prompt of prompts) waiting.set(promptKey(prompt.id), () => ({ model: promptApproval(prompt, asker(prompt.session)), tabId: prompt.tab?.id }));
  for (const request of secrets) waiting.set(secretKey(request.id), () => ({ model: secretApproval(request, asker(request.session)), tabId: request.tab.id }));
  queue = queue.then(async () => {
    // Deleting the entry being visited is safe while iterating a Map.
    for (const [id, shown] of known) {
      if (waiting.has(id)) continue;
      known.delete(id);
      if (shown !== undefined) await clear(id);
    }
    const fresh = [...waiting].filter(([id]) => !known.has(id));
    if (fresh.length === 0) return;
    for (const [id] of fresh) known.set(id, undefined);
    if (!(await notificationsWanted().catch(() => true)) || (await ownerSeesPanel())) return;
    for (const [id, describe] of fresh) {
      const { model, tabId } = describe();
      const target = tabId ?? (await frontTab());
      try {
        await chrome.notifications.create(id, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('/icons/icon-128.png'),
          title: TITLE,
          ...notificationText(model),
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
      known.set(id, undefined);
      await clear(id);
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
 * the tab and its window come to the front all the same.
 */
export function notificationClicked(id: string): void {
  if (!id.startsWith(PREFIX)) return;
  const tabId = known.get(id)?.tabId;
  if (known.get(id) !== undefined) known.set(id, undefined);
  void clear(id);
  if (tabId === undefined) return;
  void chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
  void openPanelOn(tabId).catch(() => undefined);
  void chrome.tabs
    .get(tabId)
    .then(async (tab) => await chrome.windows.update(tab.windowId, { focused: true }))
    .catch(() => undefined);
}

async function clear(id: string): Promise<void> {
  await Promise.resolve(chrome.notifications.clear(id)).catch(() => undefined);
}
