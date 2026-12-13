import {
  claimNote,
  isSetupAgent,
  type AgentConversation,
  type AgentImage,
  type AgentsStatus,
  type AgentVia,
  type SetupAgent,
  type SetupStatus,
  type T3Pairing,
  type T3SessionParams,
  type T3SessionReply,
} from '@backseat-browser/protocol';

import { cancelPick, pickState, startPick, takePick, type PickState } from './element-pick';
import { newClaimCode, removeConversationTab, T3_CONVERSATION_PREFIX, type ClaimTab } from './claims';
import { BUILD_ID } from './build-id';
import { askDaemon, daemonLinkState, type HelperState } from './daemon-link';
import {
  isOriginKey,
  type AutoAllowed,
  originOf,
  type PermissionDecision,
  type PermissionPrompt,
  type SitePermission,
  type StoredSitePermission,
} from './permissions';
import { ownerUsingTabs, setOwnerUsing } from './owner-use';
import { clearWaitingNotifications } from './prompt-notify';
import { claimStore, permissionPrompts, secretRequests, sessionStore, siteStore, threadConfirms } from './runtime';
import type { SecretRequest } from './secret-fill';
import { canSessionUseTab, sessionThread, type StoredSession } from './sessions';
import type { ThreadConfirm, ThreadConfirmDecision } from './thread-confirm';
import { expandStartedCollapsedGroup } from './tabs';

export interface PanelTab {
  id: number;
  title: string;
  url: string;
}

/** A thread of T3 Code or a direct run. */
export interface TabThread {
  id: string;
  source: 't3' | 'direct';
}

export interface PanelState {
  sessions: StoredSession[];
  currentTab: PanelTab | undefined;
  /** The thread holding the panel's tab, so opening the panel on that tab shows it. */
  tabThread?: TabThread;
  pending: PermissionPrompt[];
  /** Values an agent asked the owner to enter (`fill` with `secret`), without any value. */
  secrets: SecretRequest[];
  /** Sessions waiting for the owner to say whether each is the T3 thread whose code it presented (Windows). */
  confirms: ThreadConfirm[];
  sites: StoredSitePermission[];
  /** The last requests let through without a prompt because the thread has full access in T3 Code. */
  autoAllowed: AutoAllowed[];
  /** True when an agent session or a conversation holds the panel's tab, so the owner can mark it as theirs. */
  currentTabHeld?: boolean;
  /** The tabs the owner marked as theirs ("I'm using this tab"): agents may read them, not act on or move them. */
  ownerUsing: number[];
  /** Where "Pick element" is on the panel's tab; `panel.pickTake` hands over what it picked. */
  pick?: PickState['state'];
}

/** What the panel's agent section shows: which agents can run, the tabs a start would share and the conversations. */
export interface AgentPanelState {
  status: AgentsStatus;
  shareTabs: PanelTab[];
  conversations: AgentConversation[];
  /** The owner's tabs each conversation holds, by conversation id. A closed tab is left out. */
  conversationTabs: Record<string, PanelTab[]>;
}

export interface AgentStartRequest {
  type: 'panel.agentStart';
  via: AgentVia;
  message: string;
  project?: string;
  provider?: string;
  model?: string;
  tabId?: number;
  /** The owner took the tab chip off: the run starts with no shared tabs. */
  noTabs?: boolean;
  /** Images for a direct run; the background program checks them. */
  images?: AgentImage[];
}

export type PanelRequest =
  | { type: 'panel.state'; tabId?: number }
  | { type: 'panel.helper' }
  | { type: 'panel.build' }
  | { type: 'panel.setup'; refresh?: boolean }
  | { type: 'panel.addAgent'; agent: SetupAgent }
  | { type: 'panel.t3Pair'; origin: string; dpop: string }
  | ({ type: 'panel.t3Session' } & T3SessionParams)
  | { type: 'panel.t3Unpair' }
  | { type: 'panel.agentGet'; id: string }
  | { type: 'panel.agentStop'; id: string }
  | { type: 'panel.t3Claim'; tabId?: number }
  | { type: 'panel.t3ClaimBind'; code: string; threadId: string }
  | { type: 'panel.t3ClaimRevoke'; code: string }
  | { type: 'panel.agents'; refresh?: boolean; tabId?: number }
  | { type: 'panel.agentList' }
  | AgentStartRequest
  | { type: 'panel.agentSend'; id: string; message: string; images?: AgentImage[] }
  | { type: 'panel.agentRemoveTab'; id: string; tabId: number }
  | { type: 'panel.conversationTabs'; id: string }
  | { type: 'panel.shareTargets'; tabId?: number }
  | { type: 'panel.shareTab'; sessionId: string; tabId?: number }
  | { type: 'panel.unshareTab'; sessionId: string; tabId?: number }
  | { type: 'panel.ownerUse'; tabId?: number; using: boolean }
  | { type: 'panel.decide'; promptId: string; decision: PermissionDecision }
  /** The owner's value for a `fill` with `secret`: it goes into the page from here and to nothing else. */
  | { type: 'panel.secretFill'; requestId: string; value: string }
  | { type: 'panel.secretDecline'; requestId: string }
  /** The owner's answer to whether a session is the T3 thread whose code it presented. Only the panel answers it. */
  | { type: 'panel.confirmThread'; id: string; decision: ThreadConfirmDecision }
  | { type: 'panel.setSite'; origin: string; setting: SitePermission }
  /** "Pick element" on the panel's tab: the browser's own picker, then the element as `panel.pickTake` hands it over. */
  | { type: 'panel.pickStart'; tabId?: number }
  | { type: 'panel.pickCancel'; tabId?: number }
  | { type: 'panel.pickTake'; tabId?: number }
  /** A panel is on screen: it shows every waiting prompt, so their notifications go. */
  | { type: 'panel.seen' };

/** The extension API the side panel uses; the end-to-end harness calls the same messages. */
export async function handlePanelRequest(
  value: unknown,
): Promise<
  | PanelState
  | { tabs: PanelTab[]; groupTitle?: string }
  | AgentPanelState
  | { conversations: AgentConversation[] }
  | { conversation: AgentConversation }
  | HelperState
  | { buildId: string }
  | SetupStatus
  | T3Pairing
  | T3SessionReply
  | T3ClaimResult
  | { revoked: number }
  | PickState
  | { ok: true }
> {
  const request = parsePanelRequest(value);
  if (request.type === 'panel.pickStart') {
    const tab = await panelTab(request.tabId);
    return await startPick(tab.id, tab.url);
  }
  if (request.type === 'panel.pickCancel') return await cancelPick((await panelTab(request.tabId)).id);
  if (request.type === 'panel.pickTake') return takePick((await panelTab(request.tabId)).id);
  if (request.type === 'panel.state') return await panelState(request.tabId);
  if (request.type === 'panel.seen') {
    await clearWaitingNotifications();
    return { ok: true };
  }
  if (request.type === 'panel.helper') return await daemonLinkState();
  if (request.type === 'panel.build') return { buildId: BUILD_ID };
  if (request.type === 'panel.setup') return await askDaemon('setup.status', request.refresh === true ? { refresh: true } : {});
  if (request.type === 'panel.addAgent') return await askDaemon('setup.addAgent', { agent: request.agent });
  if (request.type === 'panel.t3Pair') return await askDaemon('t3.pair', { origin: request.origin, dpop: request.dpop });
  if (request.type === 'panel.t3Session') {
    const { kind, origin, accessToken, dpop } = request;
    return await askDaemon('t3.session', { kind, origin, accessToken, dpop });
  }
  if (request.type === 'panel.t3Unpair') return await askDaemon('t3.unpair', {});
  if (request.type === 'panel.agentGet') return await askDaemon('agents.get', { id: request.id });
  if (request.type === 'panel.agentStop') return await askDaemon('agents.stop', { id: request.id });
  if (request.type === 'panel.t3Claim') return await issueT3Claim(request.tabId);
  if (request.type === 'panel.t3ClaimBind') {
    if (!(await claimStore.bindByCode(request.code, t3ConversationKey(request.threadId)))) throw new Error('Unknown claim code');
    // A session the daemon proved runs for this thread is panel-started from now on, even before it redeems the code.
    for (const session of await sessionStore.list()) {
      if (sessionThread(session) === request.threadId) await expandStartedCollapsedGroup(session.id, sessionStore).catch(() => undefined);
    }
    return { ok: true };
  }
  if (request.type === 'panel.t3ClaimRevoke') {
    await revokeClaim(request.code);
    return { ok: true };
  }
  if (request.type === 'panel.agents') return await agentPanelState(request.refresh === true, request.tabId);
  if (request.type === 'panel.agentList') return await askDaemon('agents.list', {});
  if (request.type === 'panel.agentStart') return await startAgent(request);
  if (request.type === 'panel.agentSend') return await sendToAgent(request.id, request.message, request.images);
  if (request.type === 'panel.conversationTabs') {
    const held = (await claimStore.conversationTabs())[request.id] ?? [];
    const tabs = await Promise.all(held.map(async ({ tabId }) => await panelTab(tabId).catch(() => undefined)));
    return { tabs: tabs.filter((tab) => tab !== undefined) };
  }
  if (request.type === 'panel.shareTargets') return await shareView(request.tabId);
  if (request.type === 'panel.agentRemoveTab') {
    await removeConversationTab(claimStore, sessionStore, request.id, request.tabId);
    return { ok: true };
  }
  if (request.type === 'panel.shareTab') {
    const tab = await panelTab(request.tabId);
    await sessionStore.share(request.sessionId, tab.id, originOf(tab.url));
    return { ok: true };
  }
  if (request.type === 'panel.unshareTab') {
    const tab = await panelTab(request.tabId);
    await sessionStore.unshare(request.sessionId, tab.id);
    await claimStore.forgetTab(request.sessionId, tab.id);
    return { ok: true };
  }
  if (request.type === 'panel.ownerUse') {
    const tab = await panelTab(request.tabId);
    await setOwnerUsing(tab.id, request.using);
    return { ok: true };
  }
  if (request.type === 'panel.decide') {
    await permissionPrompts.decide(request.promptId, request.decision);
    return { ok: true };
  }
  if (request.type === 'panel.secretFill') {
    secretRequests.fill(request.requestId, request.value);
    return { ok: true };
  }
  if (request.type === 'panel.secretDecline') {
    secretRequests.decline(request.requestId);
    return { ok: true };
  }
  if (request.type === 'panel.confirmThread') {
    threadConfirms.decide(request.id, request.decision);
    return { ok: true };
  }
  await siteStore.set(request.origin, request.setting);
  return { ok: true };
}

async function panelState(tabId: number | undefined): Promise<PanelState> {
  const [sessions, pending, sites, currentTab, ownerUsing] = await Promise.all([
    sessionStore.list(),
    Promise.resolve(permissionPrompts.list()),
    siteStore.list(),
    panelTab(tabId).catch(() => undefined),
    ownerUsingTabs(),
  ]);
  let visibleSites = sites;
  if (currentTab !== undefined) {
    const origin = originOf(currentTab.url);
    if (origin !== undefined && !sites.some((site) => site.origin === origin)) {
      const currentSite: StoredSitePermission = { origin, setting: 'ask' };
      visibleSites = [...sites, currentSite].sort((left, right) => left.origin.localeCompare(right.origin));
    }
  }
  const tabThread = currentTab === undefined ? undefined : await threadOnTab(currentTab.id, sessions).catch(() => undefined);
  const currentTabHeld = currentTab !== undefined && (tabThread !== undefined || (await heldBySession(currentTab.id, sessions)));
  const pick = currentTab === undefined ? 'idle' : pickState(currentTab.id).state;
  return {
    sessions,
    pending,
    secrets: secretRequests.list(),
    confirms: threadConfirms.list(),
    sites: visibleSites,
    currentTab,
    autoAllowed: permissionPrompts.autoAllowed(),
    ownerUsing,
    ...(currentTabHeld ? { currentTabHeld } : {}),
    ...(pick === 'idle' ? {} : { pick }),
    ...(tabThread === undefined ? {} : { tabThread }),
  };
}

/** Whether any agent session can use the tab: one the owner shared with it, or one in its tab group. */
async function heldBySession(tabId: number, sessions: StoredSession[]): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  return tab !== undefined && sessions.some((session) => canSessionUseTab(session, tab));
}

/** The thread whose session can use this tab, or whose conversation the owner shared it with. */
async function threadOnTab(tabId: number, sessions: StoredSession[]): Promise<TabThread | undefined> {
  const tab = await chrome.tabs.get(tabId);
  const proven = sessionThread(sessions.find((session) => sessionThread(session) !== undefined && canSessionUseTab(session, tab)));
  if (proven !== undefined) return { id: proven, source: 't3' };
  const held = Object.entries(await claimStore.conversationTabs()).find(([, tabs]) => tabs.some((entry) => entry.tabId === tabId))?.[0];
  if (held === undefined) return undefined;
  return held.startsWith(T3_CONVERSATION_PREFIX) ? { id: held.slice(T3_CONVERSATION_PREFIX.length), source: 't3' } : { id: held, source: 'direct' };
}

async function agentPanelState(refresh: boolean, tabId: number | undefined): Promise<AgentPanelState> {
  const [status, list, shareTabs, held] = await Promise.all([
    askDaemon('agents.status', refresh ? { refresh: true } : {}),
    askDaemon('agents.list', {}),
    shareTargets(tabId).catch(() => []),
    claimStore.conversationTabs(),
  ]);
  const conversationTabs: Record<string, PanelTab[]> = {};
  for (const conversation of list.conversations) {
    const tabs = await Promise.all((held[conversation.id] ?? []).map(async ({ tabId: id }) => await panelTab(id).catch(() => undefined)));
    conversationTabs[conversation.id] = tabs.filter((tab) => tab !== undefined);
  }
  return { status, conversations: list.conversations, shareTabs, conversationTabs };
}

/**
 * Starts an agent with the owner's current tab, or every tab of the current tab's group when the owner grouped it
 * themselves. The extension issues the claim code here, so only a start from the panel can share tabs.
 */
async function startAgent(request: AgentStartRequest): Promise<{ conversation: AgentConversation }> {
  const tabs = request.noTabs === true ? [] : await shareTargets(request.tabId);
  const claimTabs: ClaimTab[] = tabs.map((tab) => {
    const origin = originOf(tab.url);
    return origin === undefined ? { tabId: tab.id } : { tabId: tab.id, origin };
  });
  const claim = newClaimCode();
  // A direct run gets its code through a private file; a T3 thread's agent can only read it in its first message.
  const grant = await claimStore.issue(claim, claimTabs, { route: request.via === 't3' ? 'message' : 'launch' });
  const params = { via: request.via, message: request.message, claim, ...optionalFields(request), ...(request.images === undefined ? {} : { images: request.images }) };
  try {
    const started = await askDaemon('agents.start', params);
    // A T3 thread's code goes only to a session proven to run in that thread, so the grant names it.
    await claimStore.bindConversation(grant, started.conversation.id, request.via === 't3' ? started.conversation.threadId : undefined);
    return started;
  } catch (error) {
    await revokeClaim(claim);
    throw error;
  }
}

/** What the panel needs to start a T3 thread that shares the owner's tabs. */
export interface T3ClaimResult {
  code: string;
  /** The line to add to the thread's first message: the agent reads the code from it and claims the tabs. */
  note: string;
  tabs: PanelTab[];
}

/** The key a claim's grant uses for a T3 thread the panel started itself. */
function t3ConversationKey(threadId: string): string {
  return `${T3_CONVERSATION_PREFIX}${threadId}`;
}

/**
 * Issues a claim code for the owner's current tab (or its group, by the rule `startAgent` uses) for a thread the panel
 * launches over its own connection to T3. Whether the thread has Full access is asked of T3 when a request needs it.
 */
async function issueT3Claim(tabId: number | undefined): Promise<T3ClaimResult> {
  const tabs = await shareTargets(tabId);
  const claimTabs: ClaimTab[] = tabs.map((tab) => {
    const origin = originOf(tab.url);
    return origin === undefined ? { tabId: tab.id } : { tabId: tab.id, origin };
  });
  const code = newClaimCode();
  await claimStore.issue(code, claimTabs, { route: 'message' });
  return { code, note: claimNote(code), tabs };
}

/** Withdraws a code, and takes back any tab an agent got through it if no thread was ever bound to it. */
async function revokeClaim(code: string): Promise<void> {
  for (const { sessionId, tabId } of await claimStore.revoke(code)) await sessionStore.dropShare([sessionId], tabId);
}

/** Each turn of a direct run is a new process and session, so it gets a new code for the tabs still shared. */
async function sendToAgent(id: string, message: string, images: AgentImage[] | undefined): Promise<{ conversation: AgentConversation }> {
  const claim = newClaimCode();
  const renewed = await claimStore.renew(id, claim);
  try {
    return await askDaemon('agents.send', { id, message, ...(renewed ? { claim } : {}), ...(images === undefined ? {} : { images }) });
  } catch (error) {
    if (renewed) await revokeClaim(claim);
    throw error;
  }
}

function optionalFields(request: AgentStartRequest): { project?: string; provider?: string; model?: string } {
  const fields: { project?: string; provider?: string; model?: string } = {};
  if (request.project !== undefined) fields.project = request.project;
  if (request.provider !== undefined) fields.provider = request.provider;
  if (request.model !== undefined) fields.model = request.model;
  return fields;
}

/** The current tab, or all tabs of its group when that group is the owner's own rather than a session's. */
async function shareTargets(tabId: number | undefined): Promise<PanelTab[]> {
  const current = await panelTab(tabId);
  const tab = await chrome.tabs.get(current.id);
  const groupId = tab.groupId;
  if (groupId === undefined || groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return [current];
  const sessions = await sessionStore.list();
  if (sessions.some((session) => session.groupId === groupId)) return [current];
  const members = await chrome.tabs.query({ groupId });
  return members.flatMap((member) =>
    member.id === undefined ? [] : [{ id: member.id, title: member.title ?? '', url: member.url ?? member.pendingUrl ?? '' }],
  );
}

/** What a thread started now would share, for the panel to show before the owner sends. */
async function shareView(tabId: number | undefined): Promise<{ tabs: PanelTab[]; groupTitle?: string }> {
  const tabs = await shareTargets(tabId);
  if (tabs.length < 2) return { tabs };
  const groupId = (await chrome.tabs.get(tabs[0]!.id)).groupId;
  const title = groupId === undefined ? undefined : (await chrome.tabGroups.get(groupId).catch(() => undefined))?.title;
  return title === undefined || title === '' ? { tabs } : { tabs, groupTitle: title };
}

async function panelTab(tabId: number | undefined): Promise<PanelTab> {
  const tab =
    tabId === undefined
      ? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]
      : await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.id === undefined) throw new Error('No current tab');
  return { id: tab.id, title: tab.title ?? '', url: tab.url ?? tab.pendingUrl ?? '' };
}

/** The images a panel request carries, checked for shape only; the background program checks what they hold. */
function parseImages(value: unknown): AgentImage[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.map((entry: unknown) => {
    const { name, mimeType, data } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof name !== 'string' || typeof mimeType !== 'string' || typeof data !== 'string') throw new Error('Invalid image');
    return { name, mimeType, data };
  });
}

function parsePanelRequest(value: unknown): PanelRequest {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid panel request');
  const candidate = value as Record<string, unknown>;
  if (candidate.type === 'panel.state') {
    return Number.isInteger(candidate.tabId)
      ? { type: 'panel.state', tabId: candidate.tabId as number }
      : { type: 'panel.state' };
  }
  if ((candidate.type === 'panel.shareTab' || candidate.type === 'panel.unshareTab') && typeof candidate.sessionId === 'string') {
    return Number.isInteger(candidate.tabId)
      ? { type: candidate.type, sessionId: candidate.sessionId, tabId: candidate.tabId as number }
      : { type: candidate.type, sessionId: candidate.sessionId };
  }
  if (candidate.type === 'panel.agents') {
    const request: PanelRequest = { type: 'panel.agents', refresh: candidate.refresh === true };
    if (Number.isInteger(candidate.tabId)) request.tabId = candidate.tabId as number;
    return request;
  }
  if (
    candidate.type === 'panel.agentStart' &&
    (candidate.via === 't3' || candidate.via === 'claude' || candidate.via === 'codex') &&
    typeof candidate.message === 'string'
  ) {
    const request: AgentStartRequest = { type: 'panel.agentStart', via: candidate.via, message: candidate.message };
    for (const key of ['project', 'provider', 'model'] as const) {
      const field = candidate[key];
      if (typeof field === 'string' && field.trim() !== '') request[key] = field.trim();
    }
    if (Number.isInteger(candidate.tabId)) request.tabId = candidate.tabId as number;
    if (candidate.noTabs === true) request.noTabs = true;
    const images = parseImages(candidate.images);
    if (images !== undefined) request.images = images;
    return request;
  }
  if (candidate.type === 'panel.conversationTabs' && typeof candidate.id === 'string') return { type: 'panel.conversationTabs', id: candidate.id };
  if (candidate.type === 'panel.shareTargets') {
    return Number.isInteger(candidate.tabId) ? { type: 'panel.shareTargets', tabId: candidate.tabId as number } : { type: 'panel.shareTargets' };
  }
  if (candidate.type === 'panel.t3Pair' && typeof candidate.origin === 'string' && typeof candidate.dpop === 'string') {
    return { type: 'panel.t3Pair', origin: candidate.origin, dpop: candidate.dpop };
  }
  if (
    candidate.type === 'panel.t3Session' &&
    (candidate.kind === 'renew' || candidate.kind === 'ticket' || candidate.kind === 'media-ticket' || candidate.kind === 'voice-status') &&
    typeof candidate.origin === 'string' &&
    typeof candidate.accessToken === 'string' &&
    typeof candidate.dpop === 'string'
  ) {
    return { type: 'panel.t3Session', kind: candidate.kind, origin: candidate.origin, accessToken: candidate.accessToken, dpop: candidate.dpop };
  }
  if (candidate.type === 'panel.helper' || candidate.type === 'panel.build' || candidate.type === 'panel.t3Unpair' || candidate.type === 'panel.agentList' || candidate.type === 'panel.seen') {
    return { type: candidate.type };
  }
  if (candidate.type === 'panel.setup') return { type: 'panel.setup', refresh: candidate.refresh === true };
  if (candidate.type === 'panel.addAgent' && isSetupAgent(candidate.agent)) {
    return { type: 'panel.addAgent', agent: candidate.agent };
  }
  if ((candidate.type === 'panel.agentGet' || candidate.type === 'panel.agentStop') && typeof candidate.id === 'string') {
    return { type: candidate.type, id: candidate.id };
  }
  if (candidate.type === 'panel.t3Claim') {
    return Number.isInteger(candidate.tabId) ? { type: 'panel.t3Claim', tabId: candidate.tabId as number } : { type: 'panel.t3Claim' };
  }
  if (candidate.type === 'panel.t3ClaimBind' && typeof candidate.code === 'string' && typeof candidate.threadId === 'string' && candidate.threadId !== '') {
    return { type: 'panel.t3ClaimBind', code: candidate.code, threadId: candidate.threadId };
  }
  if (candidate.type === 'panel.t3ClaimRevoke' && typeof candidate.code === 'string') return { type: 'panel.t3ClaimRevoke', code: candidate.code };
  if (candidate.type === 'panel.agentSend' && typeof candidate.id === 'string' && typeof candidate.message === 'string') {
    const images = parseImages(candidate.images);
    return { type: 'panel.agentSend', id: candidate.id, message: candidate.message, ...(images === undefined ? {} : { images }) };
  }
  if (candidate.type === 'panel.agentRemoveTab' && typeof candidate.id === 'string' && Number.isInteger(candidate.tabId)) {
    return { type: 'panel.agentRemoveTab', id: candidate.id, tabId: candidate.tabId as number };
  }
  if (candidate.type === 'panel.ownerUse' && typeof candidate.using === 'boolean') {
    return Number.isInteger(candidate.tabId)
      ? { type: 'panel.ownerUse', tabId: candidate.tabId as number, using: candidate.using }
      : { type: 'panel.ownerUse', using: candidate.using };
  }
  if (
    candidate.type === 'panel.decide' &&
    typeof candidate.promptId === 'string' &&
    (candidate.decision === 'allow-once' ||
      candidate.decision === 'always-allow-read' ||
      candidate.decision === 'always-allow' ||
      candidate.decision === 'decline')
  ) {
    return { type: 'panel.decide', promptId: candidate.promptId, decision: candidate.decision };
  }
  if (candidate.type === 'panel.secretFill' && typeof candidate.requestId === 'string' && typeof candidate.value === 'string') {
    return { type: 'panel.secretFill', requestId: candidate.requestId, value: candidate.value };
  }
  if (candidate.type === 'panel.pickStart' || candidate.type === 'panel.pickCancel' || candidate.type === 'panel.pickTake') {
    return Number.isInteger(candidate.tabId) ? { type: candidate.type, tabId: candidate.tabId as number } : { type: candidate.type };
  }
  if (candidate.type === 'panel.secretDecline' && typeof candidate.requestId === 'string') {
    return { type: 'panel.secretDecline', requestId: candidate.requestId };
  }
  if (candidate.type === 'panel.confirmThread' && typeof candidate.id === 'string' && (candidate.decision === 'yes' || candidate.decision === 'no')) {
    return { type: 'panel.confirmThread', id: candidate.id, decision: candidate.decision };
  }
  if (
    candidate.type === 'panel.setSite' &&
    typeof candidate.origin === 'string' &&
    isOriginKey(candidate.origin) &&
    (candidate.setting === 'ask' || candidate.setting === 'read' || candidate.setting === 'allow')
  ) {
    return { type: 'panel.setSite', origin: candidate.origin, setting: candidate.setting };
  }
  throw new Error('Invalid panel request');
}
