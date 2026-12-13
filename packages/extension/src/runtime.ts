import { PROTOCOL_VERSION } from '@backseat-browser/protocol';

import { chatAnswersAllowed } from './chat-answers';
import { ClaimStore } from './claims';
import { askDaemon, sendPromptNotice } from './daemon-link';
import { ChromeSitePermissionStore, PermissionPrompts } from './permissions';
import { syncWaitingNotifications } from './prompt-notify';
import { SecretRequests } from './secret-fill';
import { sessionThread, SessionStore } from './sessions';
import { t3FullAccess } from './t3-full-access';
import { ThreadConfirms } from './thread-confirm';

export const sessionStore = new SessionStore();
export const siteStore = new ChromeSitePermissionStore();
export const claimStore = new ClaimStore();

const DEFAULT_PERMISSION_TIMEOUT_MS = 60_000;

const permissionTimeout = async (): Promise<number> => {
  const stored = await chrome.storage.local.get('permissionTimeoutMs');
  const value = stored.permissionTimeoutMs;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : DEFAULT_PERMISSION_TIMEOUT_MS;
};

const promptsChanged = (): void => {
  void updatePermissionBadge(permissionPrompts.list().length + secretRequests.list().length + threadConfirms.list().length).catch(() => undefined);
  // The owner may not be looking at a panel: a new prompt gets a system notification, one that ended loses its own.
  void syncWaitingNotifications(permissionPrompts.list(), secretRequests.list(), undefined, threadConfirms.list());
  // Open panels show a new prompt at once instead of on their next poll. No receiver is normal, so its error is ignored.
  void Promise.resolve(chrome.runtime?.sendMessage?.({ type: 'panel.changed' })).catch(() => undefined);
};

/** Values only the owner enters (`fill` with `secret`): they wait as prompts do, and never go to the daemon. */
export const secretRequests = new SecretRequests({ timeoutMs: permissionTimeout, onChange: promptsChanged });

/**
 * Where no T3 thread can be proven, whether a session is the thread whose code it presented: the owner answers in the
 * side panel only. Never sent to the daemon, so no agent's chat is asked, whatever `prompts.answerInChat` says.
 */
export const threadConfirms = new ThreadConfirms({ timeoutMs: permissionTimeout, onChange: promptsChanged });

export const permissionPrompts = new PermissionPrompts(siteStore, {
  timeoutMs: permissionTimeout,
  onChange: promptsChanged,
  // The agent's own thread can show the prompt too; the background program tells the session that asked.
  // With the request it holds up, which the background program then waits for as long as the prompt waits.
  // Unless the owner turned off answers in the agent's chat: then the thread is not asked at all.
  chatAnswers: chatAnswersAllowed,
  onOpen: ({ session, ...prompt }, requestId, chatAnswers) =>
    sendPromptNotice({
      type: 'browser.promptOpened',
      protocolVersion: PROTOCOL_VERSION,
      session,
      prompt,
      ...(requestId === undefined ? {} : { requestId }),
      ...(chatAnswers === false ? { chatAnswers: false as const } : {}),
    }),
  onClose: (promptId) => sendPromptNotice({ type: 'browser.promptClosed', protocolVersion: PROTOCOL_VERSION, promptId }),
  fullAccess: t3FullAccess(
    async (sessionId) => await claimStore.t3ThreadsOf(sessionId, sessionThread(await sessionStore.get(sessionId))),
    async (threadId) => (await askDaemon('t3.threadMode', { threadId })).runtimeMode,
  ),
});

/** Clears any stale action badge left from a previous service worker lifetime. */
export function resetPermissionBadge(): Promise<void> {
  return updatePermissionBadge(0);
}

async function updatePermissionBadge(count: number): Promise<void> {
  await chrome.action.setBadgeText({ text: count === 0 ? '' : String(count) });
  if (count > 0) await chrome.action.setBadgeBackgroundColor({ color: '#b3261e' });
  await chrome.action.setTitle({
    title: count === 0 ? 'Backseat Browser' : `${count} permission request${count === 1 ? '' : 's'} waiting`,
  });
}
