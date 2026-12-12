import { AGENT_NAME_MAX, isolate, plainName, type TabInfo, type ToolSession } from '@backseat-browser/protocol';

import { isOriginKey, restrictedPageReason } from './permissions';
import { scrubReported } from './secret-text';

export interface StoredSession extends ToolSession {
  groupId?: number;
  sharedTabIds: number[];
  /** Origins approved for this session on each tab, keyed by tab id. */
  approvedOrigins: Record<string, string[]>;
  /** Last origin observed for each tab. A different origin invalidates its approvals. */
  currentOrigins: Record<string, string>;
  /** The tab the page tools use when a call names none: the last one this session opened, switched to or was handed. */
  currentTabId?: number;
  /** The T3 thread the daemon showed this session's process runs for. Its mode is still asked of T3 per request. */
  t3ThreadId?: string;
  /**
   * The T3 thread the owner said in the side panel this session is, where the daemon can prove no thread (Windows). It
   * counts as `t3ThreadId` does (`sessionThread`), for this session's life, and for one session per thread at a time.
   */
  confirmedT3Thread?: string;
  /** The T3 threads the owner said in the side panel this session is not: their codes are refused without asking again. */
  notT3Threads?: string[];
  /**
   * True while the session's group is one Backseat Browser created collapsed, for a session that reached for the tools by itself,
   * and has not expanded since. Only such a group is expanded when the session turns out to be panel-started.
   */
  groupStartedCollapsed?: boolean;
}

/** What one `shareAll` added for a tab, so a failed redemption can take back exactly that. */
export interface ShareUndo {
  tabId: number;
  addedShare: boolean;
  addedOrigin: string | undefined;
  previousOrigin: string | undefined;
}

export type SessionColor = 'grey' | 'blue' | 'red' | 'yellow' | 'green' | 'pink' | 'purple' | 'cyan' | 'orange';
const COLORS: SessionColor[] = ['blue', 'green', 'purple', 'orange', 'pink', 'cyan', 'yellow', 'red'];

/** The T3 thread a session runs for: the one the daemon proved, else the one the owner confirmed. */
export function sessionThread(session: Pick<StoredSession, 't3ThreadId' | 'confirmedT3Thread'> | undefined): string | undefined {
  const thread = session?.t3ThreadId ?? session?.confirmedT3Thread;
  return thread === undefined || thread === '' ? undefined : thread;
}

export function canSessionUseTab(session: StoredSession, tab: { groupId?: number | undefined; id?: number | undefined }): boolean {
  return (
    (session.groupId !== undefined && tab.groupId === session.groupId) ||
    (tab.id !== undefined && session.sharedTabIds.includes(tab.id))
  );
}

export function assertSessionTab(session: StoredSession, tab: { groupId?: number | undefined; id?: number | undefined }): void {
  if (canSessionUseTab(session, tab)) return;
  throw new Error(
    `Tab ${tab.id ?? 'unknown'} is not available to this session. Only tabs in its tab group or tabs the owner shared can be used.`,
  );
}

/** True when the session has approved this origin for this tab, so its title and address may be shown. */
export function hasApprovedOrigin(session: StoredSession, tabId: number, origin: string): boolean {
  return session.approvedOrigins[String(tabId)]?.includes(origin) === true;
}

/**
 * The one session a tab opened from `opener` belongs to, or undefined. Only the opener's tab group names a
 * session. A tab shared with a session is still the owner's, and so are the tabs the owner opens from it
 * (a middle-click, a `target=_blank` link), so a shared opener gives a new tab to nobody.
 */
export function sessionForPopup(
  sessions: StoredSession[],
  opener: { id?: number | undefined; groupId?: number | undefined },
): StoredSession | undefined {
  const grouped = sessions.filter((session) => session.groupId !== undefined && session.groupId === opener.groupId);
  return grouped.length === 1 ? grouped[0] : undefined;
}

export function usableSessionTabs(session: StoredSession, tabs: chrome.tabs.Tab[]): chrome.tabs.Tab[] {
  return tabs.filter(
    (tab) =>
      tab.id !== undefined &&
      canSessionUseTab(session, tab) &&
      restrictedPageReason(tab.url ?? tab.pendingUrl ?? '') === undefined,
  );
}

/** The tab a call that names none is about: the session's current tab, else the one in front, else its first. */
export function currentSessionTab(session: StoredSession, usable: chrome.tabs.Tab[], frontId: number | undefined): chrome.tabs.Tab | undefined {
  return (
    usable.find((tab) => tab.id === session.currentTabId) ??
    usable.find((tab) => tab.id === frontId) ??
    usable[0]
  );
}

export function tabInfo(tab: chrome.tabs.Tab, active: boolean): TabInfo {
  const info: TabInfo = {
    id: tab.id ?? -1,
    // What the browser reports for a tab can hold a secret the page was given (a form that sends it in the address).
    title: scrubReported(tab.id, tab.title ?? '', false),
    url: scrubReported(tab.id, tab.url ?? tab.pendingUrl ?? '', true),
    active,
  };
  if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) info.groupId = tab.groupId;
  return info;
}

export function sessionColor(id: string): SessionColor {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length] ?? 'blue';
}

/** Most visible characters of a tab group's title (the two isolate marks around the name are not counted). */
const GROUP_TITLE_MAX = 50;
const NAME_SEPARATOR = ' · ';
/** What the session id may take of the title: the rest of it after the name at its longest and the separator. */
const GROUP_ID_MAX = GROUP_TITLE_MAX - AGENT_NAME_MAX - NAME_SEPARATOR.length;

/**
 * A session's name as its tab group's title. The name is `<client name> · <id>`: split at its last ` · `, the client's
 * part (an older helper may send up to 80 characters of anything) is cleaned as an element's name is and cut to
 * `AGENT_NAME_MAX` whole characters, then put in a bidirectional isolate so right-to-left letters in it cannot reorder or
 * join the id after it; the id follows, kept whole (it is at most 8 characters from the helper; `GROUP_ID_MAX` bounds
 * what anything else sends). That is at most `GROUP_TITLE_MAX` visible characters, whatever the name. A name with no
 * ` · ` is just the cleaned, cut, isolated name.
 */
export function groupTitle(name: string): string {
  const split = name.lastIndexOf(NAME_SEPARATOR);
  const client = isolate(plainName(split === -1 ? name : name.slice(0, split), AGENT_NAME_MAX));
  if (split === -1) return client;
  return `${client}${NAME_SEPARATOR}${plainName(name.slice(split + NAME_SEPARATOR.length), GROUP_ID_MAX)}`.trim();
}

const SESSIONS_KEY = 'sessions';
let mutation = Promise.resolve();

/** Session records (including group and shares) survive the service worker stopping within one browser run. */
export class SessionStore {
  async get(id: string): Promise<StoredSession | undefined> {
    await mutation;
    return (await this.all())[id];
  }

  async register(session: ToolSession, t3ThreadId?: string): Promise<StoredSession> {
    return await this.mutate((sessions) => {
      const record = sessions[session.id] ?? { ...session, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
      record.name = session.name;
      if (typeof t3ThreadId === 'string' && t3ThreadId !== '') record.t3ThreadId = t3ThreadId;
      else delete record.t3ThreadId;
      sessions[session.id] = record;
      return record;
    });
  }

  /**
   * The owner said this session is `threadId`: it counts as that thread from now on, and any other session the owner
   * said is that thread no longer does, so one session at a time is confirmed per thread.
   */
  async confirmThread(id: string, threadId: string): Promise<void> {
    await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      for (const other of Object.values(sessions)) {
        if (other.confirmedT3Thread === threadId) delete other.confirmedT3Thread;
      }
      session.confirmedT3Thread = threadId;
      session.notT3Threads = (session.notT3Threads ?? []).filter((thread) => thread !== threadId);
      if (session.notT3Threads.length === 0) delete session.notT3Threads;
    });
  }

  /** The owner said this session is not `threadId`. */
  async refuseThread(id: string, threadId: string): Promise<void> {
    await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) return;
      const refused = session.notT3Threads ?? [];
      if (!refused.includes(threadId)) refused.push(threadId);
      session.notT3Threads = refused;
    });
  }

  async unregister(id: string): Promise<void> {
    await this.mutate((sessions) => {
      delete sessions[id];
    });
  }

  async rememberGroup(id: string, groupId: number, collapsed = false): Promise<StoredSession> {
    return await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      session.groupId = groupId;
      if (collapsed) session.groupStartedCollapsed = true;
      else delete session.groupStartedCollapsed;
      return session;
    });
  }

  /** Records that the session's group was expanded for it, so it is never expanded or collapsed by Backseat Browser again. */
  async groupExpanded(id: string): Promise<void> {
    await this.mutate((sessions) => {
      const session = sessions[id];
      if (session !== undefined) delete session.groupStartedCollapsed;
    });
  }

  async share(id: string, tabId: number, origin: string | undefined): Promise<StoredSession> {
    return await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      if (!session.sharedTabIds.includes(tabId)) session.sharedTabIds.push(tabId);
      if (origin !== undefined) approve(session, tabId, origin);
      session.currentTabId = tabId;
      return session;
    });
  }

  /** Shares several tabs in one storage write, so a failure leaves none of them shared. */
  async shareAll(id: string, tabs: Array<{ tabId: number; origin?: string }>): Promise<ShareUndo[]> {
    return await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      let handedOver = false;
      return tabs.map(({ tabId, origin }) => {
        const key = String(tabId);
        const undo: ShareUndo = {
          tabId,
          addedShare: !session.sharedTabIds.includes(tabId),
          addedOrigin: origin !== undefined && session.approvedOrigins[key]?.includes(origin) !== true ? origin : undefined,
          previousOrigin: session.currentOrigins[key],
        };
        if (undo.addedShare) {
          session.sharedTabIds.push(tabId);
          // The owner handed this tab over just now, so it is what the agent should look at next.
          if (!handedOver) session.currentTabId = tabId;
          handedOver = true;
        }
        if (origin !== undefined) approve(session, tabId, origin);
        return undo;
      });
    });
  }

  /** Takes back what `shareAll` added. It never adds a share, so a tab the owner removed since stays removed. */
  async undoShares(id: string, undos: ShareUndo[]): Promise<void> {
    if (undos.length === 0) return;
    await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) return;
      for (const undo of undos) {
        const key = String(undo.tabId);
        if (undo.addedShare) {
          session.sharedTabIds = session.sharedTabIds.filter((value) => value !== undo.tabId);
          if (session.currentTabId === undo.tabId) delete session.currentTabId;
        }
        if (undo.addedOrigin === undefined) continue;
        const left = (session.approvedOrigins[key] ?? []).filter((origin) => origin !== undo.addedOrigin);
        if (left.length === 0) delete session.approvedOrigins[key];
        else session.approvedOrigins[key] = left;
        if (session.currentOrigins[key] === undo.addedOrigin) {
          if (undo.previousOrigin === undefined) delete session.currentOrigins[key];
          else session.currentOrigins[key] = undo.previousOrigin;
        }
      }
    });
  }

  /** The owner took a tab back: these sessions, those still registered, lose it and its approvals. */
  async dropShare(ids: string[], tabId: number): Promise<void> {
    await this.mutate((sessions) => {
      for (const id of ids) {
        const session = sessions[id];
        if (session === undefined) continue;
        session.sharedTabIds = session.sharedTabIds.filter((value) => value !== tabId);
        if (session.currentTabId === tabId) delete session.currentTabId;
        delete session.approvedOrigins[String(tabId)];
        delete session.currentOrigins[String(tabId)];
      }
    });
  }

  async setCurrentTab(id: string, tabId: number): Promise<void> {
    await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      session.currentTabId = tabId;
    });
  }

  async approveOrigin(id: string, tabId: number, origin: string): Promise<void> {
    await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      approve(session, tabId, origin);
    });
  }

  async observeTabOrigin(tabId: number, origin: string | undefined): Promise<void> {
    await this.mutate((sessions) => {
      for (const session of Object.values(sessions)) {
        const key = String(tabId);
        if (origin === undefined) {
          delete session.approvedOrigins[key];
          delete session.currentOrigins[key];
        } else if (session.currentOrigins[key] !== origin) {
          delete session.approvedOrigins[key];
          session.currentOrigins[key] = origin;
        }
      }
    });
  }

  async hasApprovedOrigin(id: string, tabId: number, origin: string): Promise<boolean> {
    const session = await this.get(id);
    return session !== undefined && hasApprovedOrigin(session, tabId, origin);
  }

  async forgetTab(tabId: number): Promise<void> {
    await this.mutate((sessions) => {
      for (const session of Object.values(sessions)) {
        session.sharedTabIds = session.sharedTabIds.filter((value) => value !== tabId);
        if (session.currentTabId === tabId) delete session.currentTabId;
        delete session.approvedOrigins[String(tabId)];
        delete session.currentOrigins[String(tabId)];
      }
    });
  }

  async replaceTab(addedTabId: number, removedTabId: number): Promise<void> {
    await this.mutate((sessions) => {
      const oldKey = String(removedTabId);
      const newKey = String(addedTabId);
      for (const session of Object.values(sessions)) {
        if (session.sharedTabIds.includes(removedTabId)) {
          const next: number[] = [];
          for (const id of session.sharedTabIds) {
            const mapped = id === removedTabId ? addedTabId : id;
            if (!next.includes(mapped)) next.push(mapped);
          }
          session.sharedTabIds = next;
        }
        if (session.currentTabId === removedTabId) session.currentTabId = addedTabId;
        if (Object.hasOwn(session.approvedOrigins, oldKey)) {
          const moved = session.approvedOrigins[oldKey] ?? [];
          const existing = session.approvedOrigins[newKey] ?? [];
          const merged = [...existing];
          for (const origin of moved) if (!merged.includes(origin)) merged.push(origin);
          if (merged.length > 0) session.approvedOrigins[newKey] = merged;
          delete session.approvedOrigins[oldKey];
        }
        if (Object.hasOwn(session.currentOrigins, oldKey)) {
          const moved = session.currentOrigins[oldKey];
          if (moved !== undefined && !Object.hasOwn(session.currentOrigins, newKey)) {
            session.currentOrigins[newKey] = moved;
          }
          delete session.currentOrigins[oldKey];
        }
      }
    });
  }

  async unshare(id: string, tabId: number): Promise<StoredSession> {
    return await this.mutate((sessions) => {
      const session = sessions[id];
      if (session === undefined) throw new Error('Session is not registered');
      session.sharedTabIds = session.sharedTabIds.filter((value) => value !== tabId);
      if (session.currentTabId === tabId) delete session.currentTabId;
      delete session.approvedOrigins[String(tabId)];
      delete session.currentOrigins[String(tabId)];
      return session;
    });
  }

  async list(): Promise<StoredSession[]> {
    await mutation;
    return Object.values(await this.all()).sort((left, right) => left.name.localeCompare(right.name));
  }

  private async mutate<T>(change: (sessions: Record<string, StoredSession>) => T): Promise<T> {
    let result!: T;
    const next = mutation.then(async () => {
      const sessions = await this.all();
      result = change(sessions);
      await chrome.storage.session.set({ [SESSIONS_KEY]: sessions });
    });
    mutation = next.catch(() => undefined);
    await next;
    return result;
  }

  private async all(): Promise<Record<string, StoredSession>> {
    const stored = await chrome.storage.session.get(SESSIONS_KEY);
    const value = stored[SESSIONS_KEY];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const sessions: Record<string, StoredSession> = {};
    for (const [id, candidate] of Object.entries(value)) {
      if (typeof candidate !== 'object' || candidate === null) continue;
      const record = candidate as Record<string, unknown>;
      if (typeof record.name !== 'string' || !Array.isArray(record.sharedTabIds)) continue;
      const session: StoredSession = {
        id,
        name: record.name,
        sharedTabIds: record.sharedTabIds.filter((tabId): tabId is number => Number.isInteger(tabId)),
        approvedOrigins: parseApprovedOrigins(record.approvedOrigins),
        currentOrigins: parseCurrentOrigins(record.currentOrigins),
      };
      if (typeof record.groupId === 'number') session.groupId = record.groupId;
      if (typeof record.currentTabId === 'number') session.currentTabId = record.currentTabId;
      if (typeof record.t3ThreadId === 'string') session.t3ThreadId = record.t3ThreadId;
      if (typeof record.confirmedT3Thread === 'string' && record.confirmedT3Thread !== '') session.confirmedT3Thread = record.confirmedT3Thread;
      if (Array.isArray(record.notT3Threads)) {
        const refused = record.notT3Threads.filter((thread): thread is string => typeof thread === 'string' && thread !== '');
        if (refused.length > 0) session.notT3Threads = refused;
      }
      if (record.groupStartedCollapsed === true) session.groupStartedCollapsed = true;
      sessions[id] = session;
    }
    return sessions;
  }
}

function approve(session: StoredSession, tabId: number, origin: string): void {
  const key = String(tabId);
  const origins = session.approvedOrigins[key] ?? [];
  if (!origins.includes(origin)) origins.push(origin);
  session.approvedOrigins[key] = origins;
  session.currentOrigins[key] = origin;
}

function parseCurrentOrigins(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const parsed: Record<string, string> = {};
  for (const [tabId, origin] of Object.entries(value)) {
    if (typeof origin === 'string' && isOriginKey(origin)) parsed[tabId] = origin;
  }
  return parsed;
}

function parseApprovedOrigins(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const parsed: Record<string, string[]> = {};
  for (const [tabId, origins] of Object.entries(value)) {
    if (!Array.isArray(origins)) continue;
    const valid = origins.filter((origin): origin is string => typeof origin === 'string' && isOriginKey(origin));
    if (valid.length > 0) parsed[tabId] = valid;
  }
  return parsed;
}
