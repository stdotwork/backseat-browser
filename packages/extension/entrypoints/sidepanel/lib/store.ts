/** The panel's live state from the extension: the helper link, setup, the current tab, prompts and direct runs. */
import { isSetupAgent, type AgentConversation, type T3State as T3RunState } from '@backseat-browser/protocol';
import { useEffect, useState, useSyncExternalStore } from 'react';

import type { PermissionPrompt, StoredSitePermission } from '../../../src/permissions';
import type { SecretRequest } from '../../../src/secret-fill';
import type { ThreadConfirm } from '../../../src/thread-confirm';
import type { PickState } from '../../../src/element-pick';
import type { PanelTab, TabThread } from '../../../src/panel';
import type { StoredSession } from '../../../src/sessions';
import { BUILD_ID } from '../../../src/build-id';
import { panelTabKey } from '../../../src/panel-tab';
import { restrictedPageReason } from '../../../src/permissions';
import { cleanHelperVersion } from './helper-version';
import { errorText, panel, readStored, readTabStored, removeStored, writeStored, writeTabStored } from './api';
import type { SetupAgent } from './catalog';

export type { HelperProblem, HelperState } from '../../../src/daemon-link';
import type { HelperState } from '../../../src/daemon-link';

export interface SetupState {
  agents: SetupAgent[];
  t3: { state: T3RunState; origin?: string };
  server?: { command: string; args: string[] };
  /** The helper records connections, so an agent without `lastConnectedAt` has not connected since. */
  recordsConnections?: boolean;
  /** The helper's version, when it reported one in the release format; see `cleanHelperVersion`. */
  helperVersion?: string;
}

export interface AutoAllowed {
  tool: string;
  origin: string;
  tabId: number;
  tabTitle: string;
  at: number;
}

/** Whether the extension's service worker is the same build as this panel. `reloading`: it is not, and the extension is being reloaded. `stuck`: it is not, and a reload did not fix it. */
export type WorkerBuild = 'current' | 'reloading' | 'stuck';

/** Where "Pick element" is on the panel's tab. */
export type PickPhase = PickState['state'];

export interface LiveState {
  build?: WorkerBuild;
  loaded: boolean;
  helper: HelperState;
  /** Unset until the helper first answers; the headless render can clear it again. */
  setup?: SetupState | undefined;
  currentTab?: PanelTab;
  /** The thread that holds this panel's tab, if any, so opening the panel there shows it. */
  tabThread?: TabThread;
  /** The first answer about this tab has arrived. */
  tabLoaded?: boolean;
  prompts: PermissionPrompt[];
  /** Values an agent asked the owner to enter (`fill` with `secret`). */
  secrets: SecretRequest[];
  /** Sessions waiting for the owner to say whether each is the T3 thread whose code it presented. */
  confirms: ThreadConfirm[];
  sites: StoredSitePermission[];
  sessions: StoredSession[];
  autoAllowed: AutoAllowed[];
  conversations: AgentConversation[];
  /** An agent session or a conversation holds this panel's tab, so the owner can mark it as theirs. */
  currentTabHeld: boolean;
  /** The tabs the owner marked as theirs: agents may read them, not act on or move them, until handed back. */
  ownerUsing: number[];
  /** Where "Pick element" is on this panel's tab. */
  pick: PickPhase;
  /** Goes up whenever the worker or its stored state says something changed, for views that fetch on change. */
  changes: number;
}

let live: LiveState = { loaded: false, helper: { connected: false }, prompts: [], secrets: [], confirms: [], sites: [], sessions: [], autoAllowed: [], conversations: [], currentTabHeld: false, ownerUsing: [], pick: 'idle', changes: 0 };
const listeners = new Set<() => void>();

const same = (left: unknown, right: unknown): boolean => left === right || JSON.stringify(left) === JSON.stringify(right);

/** Applies a patch. A poll that found nothing new changes nothing, so nothing redraws. */
const merge = (patch: Partial<LiveState>): void => {
  const fresh = Object.entries(patch).filter(([key, value]) => !same(live[key as keyof LiveState], value));
  if (fresh.length === 0) return;
  live = { ...live, ...Object.fromEntries(fresh) };
  for (const listener of listeners) listener();
};

const params = new URL(location.href).searchParams;
const fixedTab = params.get('tabId');
export const fixedTabId = fixedTab === null || !Number.isInteger(Number(fixedTab)) ? undefined : Number(fixedTab);
/** The end-to-end run draws the panel from state it supplies, so no poll overwrites it. */
export const headlessRender = params.get('headless') === '1';

/** What `panel.state` answers, as far as the live state takes it. */
interface PanelStateReply {
  currentTab?: PanelTab;
  pending: PermissionPrompt[];
  secrets?: SecretRequest[];
  confirms?: ThreadConfirm[];
  sites: StoredSitePermission[];
  sessions?: StoredSession[];
  autoAllowed?: AutoAllowed[];
  currentTabHeld?: boolean;
  ownerUsing?: number[];
  pick?: PickPhase;
}

/** Whether the panel's tab is held, and which tabs the owner is using; a worker of an earlier build sends neither. */
function ownerUseOf(state: PanelStateReply): Pick<LiveState, 'currentTabHeld' | 'ownerUsing' | 'pick'> {
  return { currentTabHeld: state.currentTabHeld === true, ownerUsing: (state.ownerUsing ?? []).filter((id) => Number.isInteger(id)), pick: state.pick ?? 'idle' };
}

/** Marks the panel's tab as the owner's, or hands it back, and shows the answer at once. */
export async function setOwnerUsing(tabId: number, using: boolean): Promise<void> {
  await panel({ type: 'panel.ownerUse', tabId, using });
  await refreshPanelState();
}

async function refreshPanelState(): Promise<void> {
  try {
    const state = await panel<PanelStateReply & { tabThread?: TabThread }>({
      type: 'panel.state',
      ...(fixedTabId === undefined ? {} : { tabId: fixedTabId }),
    });
    const next: Partial<LiveState> = { ...ownerUseOf(state), prompts: state.pending, secrets: state.secrets ?? [], confirms: state.confirms ?? [], sites: state.sites, sessions: state.sessions ?? [], autoAllowed: state.autoAllowed ?? [], tabLoaded: true };
    if (state.currentTab !== undefined) next.currentTab = state.currentTab;
    if (state.tabThread !== undefined) next.tabThread = state.tabThread;
    merge(next);
  } catch {
    // The worker can be restarting. The next poll tries again.
  }
}

export const refreshPanel = refreshPanelState;

let latestSetup = 0;
let setupsRunning = 0;
/** Screens showing setup details. Without one the helper's agent and T3 checks are asked for once a minute. */
let setupViewers = 0;
let setupFetchedAt = 0;
const SETUP_IDLE_MS = 60_000;

/** A timed poll waits its turn; an explicit refresh supersedes it, and only the latest reply is applied. */
export async function refreshSetup(refresh = false): Promise<void> {
  if (!refresh && setupsRunning > 0) return;
  latestSetup += 1;
  const request = latestSetup;
  setupsRunning += 1;
  try {
    const helper = await panel<HelperState>({ type: 'panel.helper' });
    if (request !== latestSetup) return;
    const wasConnected = live.helper.connected;
    if (!helper.connected) {
      merge({ helper, loaded: true });
      return;
    }
    if (!refresh && wasConnected && setupViewers === 0 && live.setup !== undefined && Date.now() - setupFetchedAt < SETUP_IDLE_MS) {
      merge({ helper, loaded: true });
      return;
    }
    const reply = await panel<SetupState>({ type: 'panel.setup', refresh });
    if (request !== latestSetup) return;
    // A newer helper may report an agent this panel cannot name or add; every consumer sees only the ids it knows.
    // The helper's version is text from outside the panel: only one in the release format is kept.
    const { helperVersion: reported, ...rest } = reply;
    const helperVersion = cleanHelperVersion(reported);
    const setup = { ...rest, agents: reply.agents.filter((agent) => isSetupAgent(agent.id)), ...(helperVersion === undefined ? {} : { helperVersion }) };
    setupFetchedAt = Date.now();
    merge({ helper, setup, loaded: true });
    if (!wasConnected) void refreshConversations();
  } catch (error) {
    if (request === latestSetup) merge({ helper: { connected: false, error: error instanceof Error ? error.message : String(error) }, loaded: true });
  } finally {
    setupsRunning -= 1;
  }
}

export async function refreshConversations(): Promise<void> {
  if (!live.helper.connected) return;
  try {
    const { conversations } = await panel<{ conversations: AgentConversation[] }>({ type: 'panel.agentList' });
    merge({ conversations });
  } catch {
    // Shown as a lost helper by the setup poll.
  }
}

const RELOAD_KEY = 'backseatbrowser.workerReload';
/** A reload that did not change the worker is not tried again for this long, so a panel can never reload in a loop. */
const RELOAD_RETRY_MS = 5 * 60_000;
/** What a worker that predates the build check says to `panel.build`. */
const UNKNOWN_REQUEST = 'Invalid panel request';

/**
 * Compares the service worker's build with this panel's. A different build, or a worker too old to know the question,
 * means the extension was rebuilt on disk and not reloaded: the panel reloads the extension (which closes the panel;
 * opening it again finds the new worker). The attempt is written down first and is not repeated within five minutes.
 * An answer that did not come at all (the worker is restarting) is tried again at the next poll.
 */
export async function checkWorkerBuild(): Promise<void> {
  if (BUILD_ID === 'dev') {
    merge({ build: 'current' });
    return;
  }
  let stale: boolean;
  try {
    stale = (await panel<{ buildId?: string }>({ type: 'panel.build' })).buildId !== BUILD_ID;
  } catch (error) {
    if (errorText(error) !== UNKNOWN_REQUEST) return;
    stale = true;
  }
  if (!stale) {
    await removeStored(RELOAD_KEY);
    merge({ build: 'current' });
    return;
  }
  const tried = await readStored<{ buildId: string; at: number }>(RELOAD_KEY);
  if (tried?.buildId === BUILD_ID && Date.now() - tried.at < RELOAD_RETRY_MS) {
    merge({ build: 'stuck' });
    return;
  }
  await writeStored(RELOAD_KEY, { buildId: BUILD_ID, at: Date.now() });
  merge({ build: 'reloading' });
  chrome.runtime.reload();
}

let started = false;

interface PollTask {
  run: () => Promise<void> | void;
  every: () => number;
  due: number;
}

const anyRunning = (): boolean => live.conversations.some((conversation) => conversation.status === 'running' || conversation.status === 'waiting');

/**
 * What the panel still asks on a timer. Changes arrive by themselves (the worker's `panel.changed`, stored state, tab
 * events), so these are the safety net. While the panel is hidden they slow down rather than stop, in case a browser
 * never reports it visible again, and they run at once when it shows.
 */
const polls = {
  state: { run: refreshPanelState, every: () => 5_000, due: 0 } as PollTask,
  helper: { run: () => refreshSetup(), every: () => (live.helper.connected && setupViewers === 0 ? 10_000 : 3_000), due: 0 } as PollTask,
  // Only an answer that never came is asked again.
  build: { run: () => (live.build === undefined ? checkWorkerBuild() : undefined), every: () => 3_000, due: 0 } as PollTask,
  conversations: { run: refreshConversations, every: () => (anyRunning() ? 1_500 : 15_000), due: 0 } as PollTask,
};

let pollTimer: ReturnType<typeof setTimeout> | undefined;

const pollInterval = (task: PollTask): number => {
  if (!document.hidden) return task.every();
  return Math.max(task.every(), task === polls.helper && !live.helper.connected ? 5_000 : 15_000);
};

function schedulePolls(): void {
  if (pollTimer !== undefined) clearTimeout(pollTimer);
  const next = Math.min(...Object.values(polls).map((task) => task.due));
  pollTimer = setTimeout(runDuePolls, Math.max(0, next - Date.now()));
}

function runDuePolls(): void {
  const now = Date.now();
  for (const task of Object.values(polls)) {
    if (task.due > now) continue;
    // A provisional time, so a slow answer is not asked for twice; the answer then sets the real one, because the
    // pace depends on what it says (a run that was just seen running is followed at the fast pace).
    task.due = now + pollInterval(task);
    void (async () => {
      try {
        await task.run();
      } catch {
        // Each task shows its own failure.
      }
      task.due = Date.now() + pollInterval(task);
      schedulePolls();
    })();
  }
  schedulePolls();
}

/** The panel is on screen and shows every waiting prompt, so the worker clears their notifications. */
function seen(): void {
  void panel({ type: 'panel.seen' }).catch(() => undefined);
}

let changeTimer: ReturnType<typeof setTimeout> | undefined;

/** Something changed: one refresh for a burst of events. */
function refreshSoon(): void {
  if (changeTimer !== undefined) return;
  changeTimer = setTimeout(() => {
    changeTimer = undefined;
    merge({ changes: live.changes + 1 });
    void refreshPanelState();
  }, 50);
}

/** Keys the panel writes for itself. A change to one says nothing about the browser's state. */
const OWN_KEY = /^(panel\.tab\.|composer\.|appearance\.)/;

export function startPolling(): void {
  if (started || headlessRender) return;
  started = true;
  void refreshPanelState();
  if (!document.hidden) seen();
  void checkWorkerBuild();
  void refreshSetup(true).then(refreshConversations);
  const now = Date.now();
  for (const task of Object.values(polls)) task.due = now + pollInterval(task);
  schedulePolls();
  chrome.runtime?.onMessage?.addListener((message: unknown, sender: chrome.runtime.MessageSender) => {
    if (sender.id === chrome.runtime.id && (message as { type?: unknown } | null)?.type === 'panel.changed') refreshSoon();
  });
  chrome.storage?.onChanged?.addListener((changes) => {
    if (Object.keys(changes).some((key) => !OWN_KEY.test(key))) refreshSoon();
  });
  chrome.tabs?.onActivated?.addListener((info) => {
    if (fixedTabId !== undefined && info.tabId !== fixedTabId) return;
    refreshSoon();
  });
  chrome.tabs?.onUpdated?.addListener((tabId, info) => {
    if (fixedTabId !== undefined && tabId !== fixedTabId) return;
    if (info.title !== undefined || info.url !== undefined || info.groupId !== undefined || info.status === 'complete') refreshSoon();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    seen();
    for (const task of Object.values(polls)) task.due = 0;
    runDuePolls();
  });
}

/** While a screen shows setup details, they are kept fresh. */
export function useFreshSetup(): void {
  useEffect(() => {
    setupViewers += 1;
    polls.helper.due = 0;
    if (started) schedulePolls();
    return () => {
      setupViewers -= 1;
    };
  }, []);
}

/** Asks for the list of direct runs again now, so a run just started is followed at the fast pace. */
export async function refreshRunsNow(): Promise<void> {
  await refreshConversations();
  polls.conversations.due = Date.now() + pollInterval(polls.conversations);
  if (started) schedulePolls();
}

export function applyHeadlessState(state: PanelStateReply & { helper?: HelperState; setup?: SetupState | null }): void {
  const next: Partial<LiveState> = { ...ownerUseOf(state), prompts: state.pending, secrets: state.secrets ?? [], confirms: state.confirms ?? [], sites: state.sites, sessions: state.sessions ?? [], autoAllowed: state.autoAllowed ?? [], loaded: true, tabLoaded: true };
  if (state.currentTab !== undefined) next.currentTab = state.currentTab;
  // The harness reads this state from a worker that is linked to the helper, so the helper counts as connected unless the
  // state says otherwise (as it does to draw the setup card).
  next.helper = state.helper ?? { connected: true };
  if (state.setup !== undefined) next.setup = state.setup ?? undefined;
  merge(next);
}

/** The tabs a thread started now would share, and the group they come from when it is the owner's own. */
export interface ShareTargets {
  tabs: PanelTab[];
  groupTitle?: string;
}

/** Whether the panel may offer to share this tab: any page a tool may read, so not a `chrome:` page or the Chrome Web Store. */
export function canShareTab(tab: PanelTab | undefined): tab is PanelTab {
  return tab !== undefined && restrictedPageReason(tab.url) === undefined;
}

/** Follows what sending now would share. Empty on a page that cannot be shared. */
export function useShareTargets(tab: PanelTab | undefined, changes: number): ShareTargets {
  const [targets, setTargets] = useState<ShareTargets>({ tabs: [] });
  const shareable = canShareTab(tab);
  const id = tab?.id;
  useEffect(() => {
    if (!shareable || id === undefined) {
      setTargets({ tabs: [] });
      return;
    }
    let current = true;
    void panel<ShareTargets>({ type: 'panel.shareTargets', tabId: id })
      .then((next) => {
        if (current) setTargets(next);
      })
      .catch(() => {
        if (current) setTargets({ tabs: tab === undefined ? [] : [tab] });
      });
    return () => {
      current = false;
    };
  }, [id, shareable, tab?.url, changes]);
  return targets;
}

export function useLive(): LiveState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => live,
  );
}

/** A value this tab's panel keeps for itself, so the panel comes back as it was when the owner returns to the tab. */
export function useTabStored<T>(name: string, fallback: T): [T, (value: T) => void, boolean] {
  const key = panelTabKey(fixedTabId, name);
  const [value, setValue] = useState<T>(fallback);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let current = true;
    void readTabStored<T>(key)
      .then((stored) => {
        if (current && stored !== undefined) setValue(stored);
      })
      .finally(() => {
        if (current) setReady(true);
      });
    return () => {
      current = false;
    };
  }, [key]);
  return [
    value,
    (next) => {
      setValue(next);
      void writeTabStored(key, next).catch(() => undefined);
    },
    ready,
  ];
}

/** A value kept in the extension's local storage. Resets to `fallback` immediately when `key` changes. */
export function useStored<T>(key: string, fallback: T): [T, (value: T) => void, boolean] {
  const [state, setState] = useState<{ key: string; value: T; ready: boolean }>({ key, value: fallback, ready: false });
  useEffect(() => {
    let live = true;
    setState({ key, value: fallback, ready: false });
    void readStored<T>(key).then((stored) => {
      if (!live) return;
      setState({ key, value: stored === undefined ? fallback : stored, ready: true });
    });
    return () => {
      live = false;
    };
  }, [key]);
  const current = state.key === key ? state : { value: fallback, ready: false };
  return [
    current.value,
    (next) => {
      setState({ key, value: next, ready: true });
      void writeStored(key, next);
    },
    current.ready,
  ];
}
