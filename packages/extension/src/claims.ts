import type { ClaimRoute } from '@backseat-browser/protocol';

import { originOf } from './permissions';
import { sessionThread, type SessionStore, type ShareUndo } from './sessions';
import type { ThreadConfirmDecision } from './thread-confirm';

/** One tab the owner shares with an agent started from the side panel, and the origin it showed then. */
export interface ClaimTab {
  tabId: number;
  origin?: string;
}

/**
 * Held while one session shares a code's tabs, or while the owner is asked whether it is the code's thread, so nobody
 * else can redeem the code meanwhile. It lapses if the worker stops.
 */
interface ClaimReservation {
  token: string;
  sessionId: string;
  until: number;
  /** True when this reservation added the session to the grant, so a release takes it off again. */
  addedSession: boolean;
  /** True while the owner is asked whether the session is the code's thread (`holdForConfirm`): nothing is shared yet. */
  confirming?: true;
}

/** A code for one redemption. It names the grant it came from. */
interface StoredClaim {
  tabs: ClaimTab[];
  createdAt: number;
  expiresAt: number;
  route: ClaimRoute;
  grant: string;
  reservation?: ClaimReservation;
}

/**
 * What the owner shared with one conversation. Later turns of a direct run get new codes from it, so a tab the
 * owner unshared from any of the conversation's sessions is not shared again.
 */
interface StoredGrant {
  tabs: ClaimTab[];
  sessionIds: string[];
  conversationId?: string;
  createdAt: number;
  /** A `launch` grant is a direct run's, whose later turns get new codes. A T3 thread's session keeps its tabs. */
  route: ClaimRoute;
  /** The code the grant was first issued with, so the panel can bind a thread to it after the code was redeemed. */
  code?: string;
  /** The T3 thread a code of the daemon's older CLI route was sent to; that grant's conversation id is the daemon's own. */
  t3Thread?: string;
}

/** A tab a session holds only through a grant that was withdrawn. */
export interface RevokedShare {
  sessionId: string;
  tabId: number;
}

interface ClaimState {
  claims: Record<string, StoredClaim>;
  grants: Record<string, StoredGrant>;
}

/** A panel-launched T3 thread's conversation key is this prefix and the thread id. */
export const T3_CONVERSATION_PREFIX = 't3:';

/**
 * Who presents a T3 thread's code (the `message` route): a session that runs for `thread`, as the daemon proved it or,
 * where no thread can be proven, as the owner confirmed it in the side panel.
 */
export interface ClaimRedeemer {
  thread: string;
}

/** Asks the owner whether the session presenting a code is the thread the code was sent to. */
export interface ConfirmThread {
  /** How long the owner may take to answer: the code is held for the session that long, and a little more. */
  timeoutMs(): Promise<number>;
  /** Asks about `threadId`; `gone` aborts, withdrawing the question, when the code expires or is withdrawn meanwhile. */
  ask(threadId: string, gone: AbortSignal): Promise<ThreadConfirmDecision>;
}

/** What a session holds while the owner is asked about it: the code's thread, and when the code expires. */
interface ConfirmHold {
  token: string;
  thread: string;
  expiresAt: number;
}

const CLAIMS_KEY = 'claims';
const GRANTS_KEY = 'claimGrants';
const MAX_CLAIMS = 30;
// A code in a thread's first message waits only for the agent's first call, so a stored transcript holds a dead code.
const MESSAGE_CLAIM_TTL_MS = 10 * 60_000;
// A direct run's code stays in a private file and memory, and is redeemed at the first tool call of a turn of up to an hour.
const LAUNCH_CLAIM_TTL_MS = 60 * 60_000;
// Longer than sharing a few tabs takes. It only matters if the service worker stops part way through a redemption.
const RESERVATION_MS = 30_000;
// The panel ties a code to its thread just after T3 takes the message, which the thread's agent can beat.
const BIND_WAIT_MS = 10_000;
const BIND_POLL_MS = 100;
const UNKNOWN_CLAIM = 'Unknown claim code, or one already used or expired. Start the session again from the side panel.';
const UNPROVEN_CLAIM =
  'This claim code was sent to a T3 thread, and Backseat Browser could not confirm that this session runs in that thread. Ask the owner to share the tab from the side panel.';
const OTHER_THREAD_CLAIM =
  'This claim code was sent to another T3 thread, or the side panel has not tied it to a thread yet. Ask the owner to share the tab from the side panel.';
const NOT_THIS_THREAD =
  'The owner said this session is not the T3 thread this claim code was sent to. Ask the owner to share the tab from the side panel.';
const BEING_CONFIRMED =
  'The owner is being asked whether another session is the T3 thread this claim code was sent to. Try again once they have answered.';
const ALREADY_REDEEMING = 'This claim code is already being redeemed. Try again in a moment.';
const THREAD_CHANGED =
  'The owner confirmed another session as the T3 thread this claim code was sent to while this claim waited. Ask the owner to share the tab from the side panel.';
const CODE_GONE = 'The claim code expired or was withdrawn while the owner was being asked. Ask the owner to share the tab from the side panel.';
const ROUTES: readonly string[] = ['launch', 'message'] satisfies ClaimRoute[];
let mutation: Promise<unknown> = Promise.resolve();

/** A random code that names the tabs the owner picked; only the side panel issues one. */
export function newClaimCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function newest<T extends { createdAt: number }>(records: Record<string, T>): void {
  const keys = Object.keys(records).sort((left, right) => (records[left]?.createdAt ?? 0) - (records[right]?.createdAt ?? 0));
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_CLAIMS))) delete records[old];
}

/** The T3 thread a grant's code was sent to, if the panel has said which. */
function threadOf(grant: StoredGrant | undefined): string | undefined {
  if (grant?.t3Thread !== undefined) return grant.t3Thread;
  const conversationId = grant?.conversationId;
  return conversationId?.startsWith(T3_CONVERSATION_PREFIX) === true ? conversationId.slice(T3_CONVERSATION_PREFIX.length) : undefined;
}

function parseTabs(value: unknown): ClaimTab[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((tab): ClaimTab[] => {
    if (typeof tab !== 'object' || tab === null || !Number.isInteger((tab as ClaimTab).tabId)) return [];
    const origin = (tab as ClaimTab).origin;
    return [typeof origin === 'string' ? { tabId: (tab as ClaimTab).tabId, origin } : { tabId: (tab as ClaimTab).tabId }];
  });
}

function entries(value: unknown): Array<[string, Record<string, unknown>]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, candidate]): Array<[string, Record<string, unknown>]> =>
    typeof candidate === 'object' && candidate !== null ? [[key, candidate as Record<string, unknown>]] : [],
  );
}

/**
 * Claim codes the side panel issued when it started an agent, kept for this browser run. The session that
 * presents a code gets the tabs it names shared, as if the owner had pressed "Share current tab" for it. Each
 * code works once, within its time limit, on the one route it was issued for.
 */
export class ClaimStore {
  /** The token of each code held while the owner is asked (`holdForConfirm`), and what to call if it is withdrawn. */
  private readonly holds = new Map<string, string>();
  private readonly holdGone = new Map<string, () => void>();

  /** Issues a code and returns the id of the new grant it belongs to. */
  async issue(code: string, tabs: ClaimTab[], options: { route?: ClaimRoute } = {}): Promise<string> {
    const route = options.route ?? 'message';
    const grant = crypto.randomUUID();
    await this.mutate((state) => {
      const now = Date.now();
      state.grants[grant] = { tabs, sessionIds: [], createdAt: now, route, code };
      const ttl = route === 'launch' ? LAUNCH_CLAIM_TTL_MS : MESSAGE_CLAIM_TTL_MS;
      state.claims[code] = { tabs, createdAt: now, expiresAt: now + ttl, route, grant };
      newest(state.claims);
      newest(state.grants);
    });
    return grant;
  }

  /**
   * Records which conversation a grant belongs to, so its next direct turn can get a fresh code, and for a T3 thread
   * started through the daemon, `t3Thread`, the thread its code was sent to.
   */
  async bindConversation(grant: string, conversationId: string, t3Thread?: string): Promise<void> {
    await this.mutate((state) => {
      const record = state.grants[grant];
      if (record === undefined) return;
      record.conversationId = conversationId;
      if (t3Thread !== undefined && t3Thread !== '') record.t3Thread = t3Thread;
    });
  }

  /** Binds the grant a code was issued for to a conversation, also after the code was redeemed. False when no grant has the code. */
  async bindByCode(code: string, conversationId: string): Promise<boolean> {
    return await this.mutate((state) => {
      const record = Object.values(state.grants).find((grant) => grant.code === code);
      if (record === undefined) return false;
      record.conversationId = conversationId;
      return true;
    });
  }

  /**
   * True when the session was started from the side panel: a grant lists it (a direct run redeems its code before its
   * first tool call), or `t3ThreadId`, the T3 thread the daemon proved it runs for, is one the panel launched. Everything
   * else reached for the tools by itself. A panel-launched T3 agent that opens a tab before it redeems its code, or whose
   * thread could not be proven, is taken for self-started until its claim arrives.
   */
  async startedFromPanel(sessionId: string, t3ThreadId?: string): Promise<boolean> {
    await mutation;
    const { grants } = await this.read();
    const thread = t3ThreadId === undefined || t3ThreadId === '' ? undefined : `${T3_CONVERSATION_PREFIX}${t3ThreadId}`;
    return Object.values(grants).some(
      (grant) => grant.sessionIds.includes(sessionId) || (thread !== undefined && grant.conversationId === thread),
    );
  }

  /**
   * The T3 threads whose Full access this session needs: `proven`, the thread the daemon showed its process runs for
   * (or, where none can be proven, the owner confirmed it is: `sessionThread`), and every thread its grants are bound
   * to (`threadOf`: the panel's own `t3:<thread>` key, or the thread a code of the daemon's older CLI route was sent
   * to). Undefined without a proven thread, whatever grants the session holds: a code names the thread it was sent to,
   * not the session that presented it. Undefined too for any grant of a direct run (bound to a conversation, with no T3
   * thread). A code the panel has not bound yet names no thread and adds nothing.
   */
  async t3ThreadsOf(sessionId: string, proven?: string): Promise<string[] | undefined> {
    if (proven === undefined || proven === '') return undefined;
    await mutation;
    const { grants } = await this.read();
    const held = Object.values(grants).filter((grant) => grant.sessionIds.includes(sessionId));
    const threads = new Set<string>([proven]);
    for (const grant of held) {
      const thread = threadOf(grant);
      if (thread !== undefined) threads.add(thread);
      else if (grant.conversationId !== undefined) return undefined;
    }
    return [...threads];
  }

  /**
   * Waits, up to ten seconds, until the panel has tied a T3 thread's code to the thread it was sent to. Returns at once
   * for a code that is unknown, of another route or already tied.
   */
  async waitForThread(code: string): Promise<void> {
    for (let waited = 0; ; waited += BIND_POLL_MS) {
      await mutation;
      const { claims, grants } = await this.read();
      const claim = Object.hasOwn(claims, code) ? claims[code] : undefined;
      if (claim === undefined || claim.route !== 'message' || threadOf(grants[claim.grant]) !== undefined || waited >= BIND_WAIT_MS) return;
      await new Promise((resolve) => setTimeout(resolve, BIND_POLL_MS));
    }
  }

  /**
   * Where no thread can be proven: holds a T3 thread's code for `sessionId` before the owner is asked whether the session
   * is the code's thread, in the same serialized step that checks the code. While it is held no other session can redeem
   * the code or be asked about it, so the owner sees at most one question per code. Refuses, holding nothing, a code that
   * is unknown, expired or of the other route, one the panel has not tied to a thread, one tied to a thread in `refused`
   * (the owner already said No), and one held for another session. The hold lasts `holdMs`, never past the code's expiry;
   * finish it with `takeHold` after a Yes, or give it back with `release`.
   */
  async holdForConfirm(code: string, sessionId: string, refused: readonly string[], holdMs: number): Promise<ConfirmHold> {
    return await this.mutate((state) => {
      const claim = Object.hasOwn(state.claims, code) ? state.claims[code] : undefined;
      const now = Date.now();
      if (claim === undefined || claim.expiresAt <= now || claim.route !== 'message') throw new Error(UNKNOWN_CLAIM);
      const thread = threadOf(state.grants[claim.grant]);
      if (thread === undefined) throw new Error(OTHER_THREAD_CLAIM);
      if (refused.includes(thread)) throw new Error(NOT_THIS_THREAD);
      const held = claim.reservation;
      if (held !== undefined && held.until > now) {
        if (held.sessionId === sessionId) throw new Error(ALREADY_REDEEMING);
        throw new Error(held.confirming === true ? BEING_CONFIRMED : UNKNOWN_CLAIM);
      }
      const token = crypto.randomUUID();
      claim.reservation = { token, sessionId, until: Math.min(claim.expiresAt, now + holdMs), addedSession: false, confirming: true };
      this.holds.set(code, token);
      return { token, thread, expiresAt: claim.expiresAt };
    });
  }

  /**
   * After the owner's Yes: turns a `holdForConfirm` hold into a reservation for sharing the tabs, as `reserve` makes
   * one. Undefined when the hold is gone: the code expired, was withdrawn, or the hold lapsed.
   */
  async takeHold(code: string, token: string): Promise<{ token: string; tabs: ClaimTab[] } | undefined> {
    return await this.mutate((state) => {
      if (!Object.hasOwn(state.claims, code)) return undefined;
      const claim = state.claims[code] as StoredClaim;
      const held = claim.reservation;
      const now = Date.now();
      if (held?.token !== token || held.confirming !== true || held.until <= now) return undefined;
      if (claim.expiresAt <= now) {
        delete state.claims[code];
        return undefined;
      }
      const grant = state.grants[claim.grant];
      const addedSession = grant !== undefined && !grant.sessionIds.includes(held.sessionId);
      if (addedSession) grant.sessionIds.push(held.sessionId);
      claim.reservation = { token, sessionId: held.sessionId, until: now + RESERVATION_MS, addedSession };
      return { token, tabs: claim.tabs };
    });
  }

  /**
   * Calls `gone` if `code` is withdrawn (`revoke`) while `token`'s hold waits for the owner. Returns the unsubscribe.
   * Kept in memory only: a question to the owner does not outlive the worker either.
   */
  onHoldGone(code: string, token: string, gone: () => void): () => void {
    if (this.holds.get(code) !== token) return () => undefined;
    this.holdGone.set(token, gone);
    return () => {
      this.holdGone.delete(token);
      if (this.holds.get(code) === token) this.holds.delete(code);
    };
  }

  /**
   * Issues `code` for what is left of a direct run's grant. False when it has no grant or no tabs left, and for a
   * T3 thread, whose session keeps its tabs between messages.
   */
  async renew(conversationId: string, code: string): Promise<boolean> {
    return await this.mutate((state) => {
      const entry = Object.entries(state.grants).find(([, grant]) => grant.conversationId === conversationId);
      if (entry === undefined || entry[1].route !== 'launch' || entry[1].tabs.length === 0) return false;
      const now = Date.now();
      state.claims[code] = { tabs: entry[1].tabs, createdAt: now, expiresAt: now + LAUNCH_CLAIM_TTL_MS, route: 'launch', grant: entry[0] };
      newest(state.claims);
      return true;
    });
  }

  /**
   * Withdraws a code. A grant no thread was ever bound to goes with it, even if an agent already redeemed the code,
   * and the shares that only it gave are returned for the caller to take back.
   */
  async revoke(code: string): Promise<RevokedShare[]> {
    return await this.mutate((state) => {
      const grantId = state.claims[code]?.grant ?? Object.entries(state.grants).find(([, grant]) => grant.code === code)?.[0];
      delete state.claims[code];
      // A question to the owner about this code is withdrawn with it.
      const held = this.holds.get(code);
      if (held !== undefined) this.holdGone.get(held)?.();
      if (grantId === undefined) return [];
      const grant = state.grants[grantId];
      if (grant === undefined || grant.conversationId !== undefined) return [];
      delete state.grants[grantId];
      for (const [other, claim] of Object.entries(state.claims)) if (claim.grant === grantId) delete state.claims[other];
      const others = Object.values(state.grants);
      return grant.sessionIds.flatMap((sessionId) =>
        grant.tabs
          .filter(({ tabId }) => !others.some((entry) => entry.sessionIds.includes(sessionId) && entry.tabs.some((tab) => tab.tabId === tabId)))
          .map(({ tabId }) => ({ sessionId, tabId })),
      );
    });
  }

  /**
   * Holds a code for one session while it shares the tabs: the expiry check and the hold are one serialized step,
   * so only one redemption can proceed. A code offered on the wrong route is refused and stays valid for its own.
   * A T3 thread's code (`message`) needs `redeemer`, whose thread must be the one the panel tied the code to, else it is
   * refused and the code stays valid. Finish it with `finish`, or give it back with `release`.
   */
  async reserve(code: string, route: ClaimRoute, sessionId: string, redeemer?: ClaimRedeemer): Promise<{ token: string; tabs: ClaimTab[] } | undefined> {
    return await this.mutate((state) => {
      if (!Object.hasOwn(state.claims, code)) return undefined;
      const claim = state.claims[code] as StoredClaim;
      const now = Date.now();
      if (claim.expiresAt <= now) {
        delete state.claims[code];
        return undefined;
      }
      if (claim.route !== route) return undefined;
      const grant = state.grants[claim.grant];
      if (route === 'message') {
        if (redeemer === undefined) return undefined;
        if (threadOf(grant) !== redeemer.thread) throw new Error(OTHER_THREAD_CLAIM);
      }
      if (claim.reservation !== undefined && claim.reservation.until > now) {
        // Not "unknown": the daemon keeps a code it can retry, and this one may yet be released.
        if (claim.reservation.sessionId === sessionId) throw new Error(ALREADY_REDEEMING);
        // The owner is being asked about another session: if they say No, the code is valid again.
        if (claim.reservation.confirming === true) throw new Error(BEING_CONFIRMED);
        return undefined;
      }
      const addedSession = grant !== undefined && !grant.sessionIds.includes(sessionId);
      if (addedSession) grant.sessionIds.push(sessionId);
      const token = crypto.randomUUID();
      claim.reservation = { token, sessionId, until: now + RESERVATION_MS, addedSession };
      return { token, tabs: claim.tabs };
    });
  }

  /** Uses the code up and returns its tabs as they are now, without any the owner took back meanwhile. */
  async finish(code: string, token: string): Promise<ClaimTab[] | undefined> {
    return await this.mutate((state) => {
      if (!Object.hasOwn(state.claims, code)) return undefined;
      const claim = state.claims[code] as StoredClaim;
      if (claim.reservation?.token !== token) return undefined;
      delete state.claims[code];
      return claim.tabs;
    });
  }

  /** Gives a reserved code back after a failure, so it can be redeemed again until it expires. */
  async release(code: string, token: string): Promise<void> {
    await this.mutate((state) => {
      if (!Object.hasOwn(state.claims, code)) return;
      const claim = state.claims[code] as StoredClaim;
      if (claim.reservation?.token !== token) return;
      const grant = state.grants[claim.grant];
      if (grant !== undefined && claim.reservation.addedSession) {
        grant.sessionIds = grant.sessionIds.filter((id) => id !== claim.reservation?.sessionId);
      }
      delete claim.reservation;
    });
  }

  /** The tabs each conversation still holds, for the side panel to show. */
  async conversationTabs(): Promise<Record<string, ClaimTab[]>> {
    await mutation;
    const { grants } = await this.read();
    const tabs: Record<string, ClaimTab[]> = {};
    for (const grant of Object.values(grants)) {
      if (grant.conversationId === undefined) continue;
      // A T3 thread can hold several grants, one for each message that shared a tab.
      const held = tabs[grant.conversationId] ?? [];
      tabs[grant.conversationId] = [...held, ...grant.tabs.filter((tab) => !held.some((entry) => entry.tabId === tab.tabId))];
    }
    return tabs;
  }

  /**
   * The owner took a tab back from a conversation: its later codes, issued or not, leave the tab out. Returns the
   * sessions that may hold it now.
   */
  async removeConversationTab(conversationId: string, tabId: number): Promise<string[]> {
    return await this.mutate((state) => {
      const sessionIds = new Set<string>();
      for (const [id, grant] of Object.entries(state.grants)) {
        if (grant.conversationId !== conversationId) continue;
        grant.tabs = grant.tabs.filter((tab) => tab.tabId !== tabId);
        for (const sessionId of grant.sessionIds) sessionIds.add(sessionId);
        for (const claim of Object.values(state.claims)) {
          if (claim.grant === id) claim.tabs = claim.tabs.filter((tab) => tab.tabId !== tabId);
        }
      }
      return [...sessionIds];
    });
  }

  /** Remaps a replaced tab id across all pending claims and active grants. */
  async replaceTab(addedTabId: number, removedTabId: number): Promise<void> {
    await this.mutate((state) => {
      const remap = (tabs: ClaimTab[]): ClaimTab[] => {
        const seen = new Set<number>();
        const next: ClaimTab[] = [];
        for (const tab of tabs) {
          const mapped = tab.tabId === removedTabId ? { ...tab, tabId: addedTabId } : tab;
          if (seen.has(mapped.tabId)) continue;
          seen.add(mapped.tabId);
          next.push(mapped);
        }
        return next;
      };
      for (const claim of Object.values(state.claims)) claim.tabs = remap(claim.tabs);
      for (const grant of Object.values(state.grants)) grant.tabs = remap(grant.tabs);
    });
  }

  /** The owner unshared a tab from a session: its conversation's later codes, issued or not, leave the tab out. */
  async forgetTab(sessionId: string, tabId: number): Promise<void> {
    await this.mutate((state) => {
      for (const [id, grant] of Object.entries(state.grants)) {
        if (!grant.sessionIds.includes(sessionId)) continue;
        grant.tabs = grant.tabs.filter((tab) => tab.tabId !== tabId);
        for (const claim of Object.values(state.claims)) {
          if (claim.grant === id) claim.tabs = claim.tabs.filter((tab) => tab.tabId !== tabId);
        }
      }
    });
  }

  private async mutate<T>(change: (state: ClaimState) => T): Promise<T> {
    const next = mutation.then(async () => {
      const state = await this.read();
      const result = change(state);
      await chrome.storage.session.set({ [CLAIMS_KEY]: state.claims, [GRANTS_KEY]: state.grants });
      return result;
    });
    mutation = next.catch(() => undefined);
    return await next;
  }

  private async read(): Promise<ClaimState> {
    const stored = await chrome.storage.session.get([CLAIMS_KEY, GRANTS_KEY]);
    const claims: Record<string, StoredClaim> = {};
    for (const [code, candidate] of entries(stored[CLAIMS_KEY])) {
      const tabs = parseTabs(candidate.tabs);
      const { createdAt, expiresAt, route, grant } = candidate;
      if (tabs === undefined || typeof createdAt !== 'number' || typeof expiresAt !== 'number') continue;
      if (typeof route !== 'string' || !ROUTES.includes(route) || typeof grant !== 'string') continue;
      const reservation = parseReservation(candidate.reservation);
      claims[code] = { tabs, createdAt, expiresAt, route: route as ClaimRoute, grant, ...(reservation === undefined ? {} : { reservation }) };
    }
    const grants: Record<string, StoredGrant> = {};
    for (const [id, candidate] of entries(stored[GRANTS_KEY])) {
      const tabs = parseTabs(candidate.tabs);
      const { sessionIds, conversationId, createdAt, route } = candidate;
      if (tabs === undefined || !Array.isArray(sessionIds) || typeof createdAt !== 'number') continue;
      grants[id] = {
        tabs,
        sessionIds: sessionIds.filter((value): value is string => typeof value === 'string'),
        createdAt,
        route: route === 'message' ? 'message' : 'launch',
        ...(typeof candidate.code === 'string' ? { code: candidate.code } : {}),
        ...(typeof candidate.t3Thread === 'string' ? { t3Thread: candidate.t3Thread } : {}),
        ...(typeof conversationId === 'string' ? { conversationId } : {}),
      };
    }
    return { claims, grants };
  }
}

function parseReservation(value: unknown): ClaimReservation | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { token, sessionId, until, addedSession, confirming } = value as Record<string, unknown>;
  if (typeof token !== 'string' || typeof sessionId !== 'string' || typeof until !== 'number') return undefined;
  return { token, sessionId, until, addedSession: addedSession === true, ...(confirming === true ? { confirming: true as const } : {}) };
}

/**
 * Whether the daemon can prove which T3 thread a session runs for here: it does on Linux and macOS (`t3ThreadOfPeer`)
 * and nowhere else, where the owner confirms it instead. When the browser cannot say, the answer is yes, so a T3
 * thread's code still needs a proven thread.
 */
async function canProveT3Threads(): Promise<boolean> {
  try {
    const { os } = await chrome.runtime.getPlatformInfo();
    return os === 'linux' || os === 'mac';
  } catch {
    return true;
  }
}

/**
 * Where no thread can be proven, a session with none makes the owner say, once, whether it is the thread `code` was sent
 * to (`confirm`). The code is held for the session before the question shows (`holdForConfirm`), so no other session
 * can redeem it, or be asked about it, while the owner decides; only a code the session could redeem now that the panel
 * tied to a thread is held, after waiting, as a proven session does, up to ten seconds for the tie. The question is
 * withdrawn if the code expires or is withdrawn meanwhile. Yes binds the session to the thread, only once the hold has
 * become a reservation for sharing the tabs (`takeHold`); No is remembered for the session; No, no answer or a
 * withdrawn question gives the hold back, so the code stays valid for the thread.
 */
async function confirmedReservation(
  claims: ClaimStore,
  sessions: SessionStore,
  sessionId: string,
  code: string,
  confirm: ConfirmThread | undefined,
): Promise<{ token: string; tabs: ClaimTab[] }> {
  if (confirm === undefined) throw new Error(UNPROVEN_CLAIM);
  await claims.waitForThread(code);
  const refused = (await sessions.get(sessionId))?.notT3Threads ?? [];
  const holdMs = (await confirm.timeoutMs()) + RESERVATION_MS;
  const hold = await claims.holdForConfirm(code, sessionId, refused, holdMs);
  const gone = new AbortController();
  const expiry = setTimeout(() => gone.abort(new Error(CODE_GONE)), Math.max(0, hold.expiresAt - Date.now()));
  const unwatch = claims.onHoldGone(code, hold.token, () => gone.abort(new Error(CODE_GONE)));
  let decision: ThreadConfirmDecision;
  try {
    decision = await confirm.ask(hold.thread, gone.signal);
  } catch (error) {
    await claims.release(code, hold.token).catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(expiry);
    unwatch();
  }
  if (decision !== 'yes') {
    await claims.release(code, hold.token).catch(() => undefined);
    await sessions.refuseThread(sessionId, hold.thread);
    throw new Error(NOT_THIS_THREAD);
  }
  const reservation = await claims.takeHold(code, hold.token);
  if (reservation === undefined) throw new Error(CODE_GONE);
  try {
    await sessions.confirmThread(sessionId, hold.thread);
  } catch (error) {
    await claims.release(code, reservation.token).catch(() => undefined);
    throw error;
  }
  return reservation;
}

/**
 * Shares a claim's tabs with a session, then uses the code up. A tab still on the origin it showed when the owner
 * started the agent is shared with that origin approved, as a panel share is; a tab that moved since is shared
 * unapproved, so the session is asked again before it reads the new site. A T3 thread's code goes only to a session that
 * runs in the thread it was sent to: one the daemon proved, or the owner confirmed (`sessionThread`), or, where no thread
 * can be proven, one the owner confirms now through `confirm` (`confirmedReservation`). If anything fails, the shares are
 * taken back and the code stays valid for another try until it expires.
 */
export async function claimTabs(
  claims: ClaimStore,
  sessions: SessionStore,
  sessionId: string,
  code: string,
  route: ClaimRoute = 'message',
  confirm?: ConfirmThread,
): Promise<number[]> {
  let reservation: { token: string; tabs: ClaimTab[] } | undefined;
  let thread: string | undefined;
  if (route === 'message') {
    thread = sessionThread(await sessions.get(sessionId));
    if (thread !== undefined) {
      await claims.waitForThread(code);
      reservation = await claims.reserve(code, route, sessionId, { thread });
    } else if (await canProveT3Threads()) {
      throw new Error(UNPROVEN_CLAIM);
    } else {
      reservation = await confirmedReservation(claims, sessions, sessionId, code, confirm);
    }
  } else {
    reservation = await claims.reserve(code, route, sessionId);
  }
  if (reservation === undefined) throw new Error(UNKNOWN_CLAIM);
  let undos: ShareUndo[] = [];
  try {
    // The thread read above may be stale after the wait for the panel's tie: the owner may have confirmed another
    // session as the thread since. Read now, with the code held, so such a session no longer gets the tabs approved.
    if (thread !== undefined && sessionThread(await sessions.get(sessionId)) !== thread) throw new Error(THREAD_CHANGED);
    const targets: Array<{ tabId: number; origin?: string }> = [];
    for (const claimed of reservation.tabs) {
      const tab = await chrome.tabs.get(claimed.tabId).catch(() => undefined);
      if (tab?.id === undefined) continue;
      const origin = originOf(tab.url ?? tab.pendingUrl ?? '');
      targets.push(origin !== undefined && origin === claimed.origin ? { tabId: tab.id, origin } : { tabId: tab.id });
    }
    undos = await sessions.shareAll(sessionId, targets);
    const current = await claims.finish(code, reservation.token);
    if (current === undefined) throw new Error(UNKNOWN_CLAIM);
    // The owner may have taken a tab back after it was read above and before it was shared.
    const kept = new Set(current.map((tab) => tab.tabId));
    for (const { tabId } of targets) {
      if (!kept.has(tabId)) await sessions.dropShare([sessionId], tabId);
    }
    return targets.flatMap(({ tabId }) => (kept.has(tabId) ? [tabId] : []));
  } catch (error) {
    await sessions.undoShares(sessionId, undos).catch(() => undefined);
    await claims.release(code, reservation.token).catch(() => undefined);
    throw error;
  }
}

/** Takes a tab back from a conversation: from its later turns, and from any of its sessions still connected. */
export async function removeConversationTab(
  claims: ClaimStore,
  sessions: SessionStore,
  conversationId: string,
  tabId: number,
): Promise<void> {
  const sessionIds = await claims.removeConversationTab(conversationId, tabId);
  await sessions.dropShare(sessionIds, tabId);
}
