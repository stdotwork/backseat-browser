import type { ActStepSummary, PromptNotice, ToolSession } from '@backseat-browser/protocol';

import { assertStillWanted } from './cancel';

/**
 * What the owner has granted a site: `ask` prompts for everything, `read` lets sessions read it without a
 * prompt, `allow` also lets them open pages, act and run JavaScript there.
 */
export type SitePermission = 'ask' | 'read' | 'allow';
/** `always-allow-read` is offered only on a read prompt and `always-allow` only on the others. */
export type PermissionDecision = 'allow-once' | 'always-allow-read' | 'always-allow' | 'decline';
export type PromptKind = 'read' | 'act' | 'run_js' | 'open';
/** How `authorize` let a request through. */
export type AuthorizeResult = 'approved' | 'full-access';

export interface StoredSitePermission {
  origin: string;
  setting: SitePermission;
}

export interface PromptTab {
  id: number;
  title: string;
}

/**
 * What the agent's side (the daemon, the MCP server and the agent's app) is told of a prompt besides its site, kept apart
 * from what the side panel's card shows. Left out, it is told the site, the tab's id and nothing else.
 */
export interface PromptReport {
  /** The tab's title as `tabs list` would show it to the session now, its secrets taken out; none for a tab it may not read. */
  title?: string;
  /** An address the agent sent itself (`open`, `goto`), its secrets taken out; never one only the browser knew. */
  url?: string;
}

export interface PermissionPrompt {
  id: string;
  origin: string;
  tool: PromptKind;
  session: ToolSession;
  /** The tab it concerns. A page being opened has none until the owner says yes. */
  tab?: PromptTab;
  /** The address being opened or gone to. */
  url?: string;
  /** For `act`: what the batch does, as the MCP server described it from the steps (`cleanActSummary` checked it). */
  steps?: ActStepSummary[];
}

export interface SitePermissionStore {
  get(origin: string): Promise<SitePermission | undefined>;
  set(origin: string, setting: SitePermission): Promise<void>;
  list(): Promise<StoredSitePermission[]>;
}

interface Pending extends PermissionPrompt {
  resolve(): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** A request let through without a prompt because the session's thread has full access in T3 Code. */
export interface AutoAllowed {
  tool: PromptKind;
  origin: string;
  tabId: number;
  tabTitle: string;
  /** Milliseconds since the epoch. */
  at: number;
}

/** The browser request a prompt is for. `signal` aborts when the daemon stops waiting for it. */
export interface PromptRequester {
  requestId: string;
  signal: AbortSignal;
}

export interface PermissionPromptsOptions {
  timeoutMs?: number | (() => number | Promise<number>);
  onChange?: (pending: PermissionPrompt[]) => void;
  /**
   * Called once when a prompt starts waiting, and once when it ends, however it ends. `chatAnswers` is whether an answer
   * given in the agent's own chat counts for this prompt, as `chatAnswers` said when it opened. It is given the prompt as
   * the agent's side may see it (`promptNotice`), never the card's tab title or address.
   */
  onOpen?: (prompt: PromptNotice & { session: ToolSession }, requestId?: string, chatAnswers?: boolean) => void;
  onClose?: (promptId: string) => void;
  /** Whether an answer given in the agent's own chat counts. Read when each prompt opens; left out, it counts. */
  chatAnswers?: () => Promise<boolean>;
  /**
   * Whether a session's thread has full access in T3 Code, which counts as yes for a request the site's setting does
   * not cover. It never changes a site's setting and every other check still runs.
   */
  fullAccess?: (sessionId: string) => Promise<boolean>;
  makeId?: () => string;
}

const MAX_PENDING_PER_SESSION = 3;
/** Why a request fails whose prompt was withdrawn; the daemon has stopped waiting, so nobody reads it. */
const WITHDRAWN = 'The agent stopped waiting for this request, so its permission prompt was withdrawn.';
const MAX_AUTO_ALLOWED = 20;

/** Whether a site's setting lets a tool call through without a prompt. A read grant never covers more than reading. */
function settingCovers(setting: SitePermission | undefined, tool: PromptKind): boolean {
  return setting === 'allow' || (setting === 'read' && tool === 'read');
}

/**
 * Enforces the per-origin permission and read approval. "Allow once" covers one tool call; the lasting
 * choices write the origin setting, a read prompt's only the read grant. A prompt that is declined or
 * times out rejects the call, and one whose request the daemon gave up on is withdrawn.
 */
export class PermissionPrompts {
  private readonly pending = new Map<string, Pending>();
  private readonly timeoutMs: number | (() => number | Promise<number>);
  private readonly onChange: (pending: PermissionPrompt[]) => void;
  private readonly makeId: () => string;
  private readonly autoAllowedLog: AutoAllowed[] = [];
  private readonly options: PermissionPromptsOptions;

  constructor(
    private readonly store: SitePermissionStore,
    options: PermissionPromptsOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.onChange = options.onChange ?? (() => undefined);
    this.makeId = options.makeId ?? (() => crypto.randomUUID());
    this.options = options;
  }

  /** The last requests a full-access thread had allowed without a prompt, oldest first. Kept in memory only. */
  autoAllowed(): AutoAllowed[] {
    return [...this.autoAllowedLog];
  }

  /** Lists a request Full access let through without a prompt, here or where a caller checked the mode itself. */
  noteAutoAllowed(tool: PromptKind, origin: string, tab: PromptTab | undefined, url?: string): void {
    this.autoAllowedLog.push({ tool, origin, tabId: tab?.id ?? -1, tabTitle: tab?.title ?? url ?? origin, at: Date.now() });
    if (this.autoAllowedLog.length > MAX_AUTO_ALLOWED) this.autoAllowedLog.splice(0, this.autoAllowedLog.length - MAX_AUTO_ALLOWED);
  }

  /** Whether T3 confirms Full access for this session now. */
  async hasFullAccess(sessionId: string): Promise<boolean> {
    return (await this.options.fullAccess?.(sessionId)) === true;
  }

  /**
   * Lets a request through or throws. `full-access` holds for this one request: the caller must not record an origin
   * approval for it, so later requests on the origin follow T3's live mode. When `requester`'s signal aborts, a prompt
   * still waiting is withdrawn and the call throws, so an answer after that runs nothing; a signal that aborted while a
   * request was let through without a prompt throws too. `tab` and `url` are for the side panel's card; `report` works out
   * what the agent's side is told of them, only once a prompt opens.
   */
  async authorize(
    origin: string,
    tool: PromptKind,
    session: ToolSession,
    tab: PromptTab | undefined,
    url?: string,
    steps?: ActStepSummary[],
    requester?: PromptRequester,
    report?: () => Promise<PromptReport>,
  ): Promise<AuthorizeResult> {
    const pass = await this.letThrough(origin, tool, session, tab, url, steps, requester, report);
    assertStillWanted(requester?.signal);
    // Listed only once it is sure to run.
    if (pass === 'full-access') this.noteAutoAllowed(tool, origin, tab, url);
    return pass;
  }

  private async letThrough(
    origin: string,
    tool: PromptKind,
    session: ToolSession,
    tab: PromptTab | undefined,
    url: string | undefined,
    steps: ActStepSummary[] | undefined,
    requester: PromptRequester | undefined,
    report: (() => Promise<PromptReport>) | undefined,
  ): Promise<AuthorizeResult> {
    const setting = await this.store.get(origin);
    if (settingCovers(setting, tool)) return 'approved';
    if (await this.hasFullAccess(session.id)) return 'full-access';
    if (this.pendingFor(session.id).length >= MAX_PENDING_PER_SESSION) {
      throw new Error(`Too many permission requests for this session (maximum ${MAX_PENDING_PER_SESSION}). Decide one first.`);
    }
    if (setting === undefined) await this.store.set(origin, 'ask');

    const id = this.makeId();
    const timeoutMs = typeof this.timeoutMs === 'function' ? await this.timeoutMs() : this.timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('The permission timeout is invalid');
    const chatAnswers = this.options.chatAnswers === undefined ? true : await this.options.chatAnswers().catch(() => false);
    // What the agent's side is told; when it cannot be worked out, it is told the origin alone.
    const told = report === undefined ? undefined : await report().catch(() => undefined);
    const signal = requester?.signal;
    // Nobody waits for the answer any more: no prompt is shown.
    if (signal?.aborted === true) throw new Error(WITHDRAWN);
    await new Promise<void>((resolve, reject) => {
      const withdraw = (): void => {
        if (this.remove(id) !== undefined) reject(new Error(WITHDRAWN));
      };
      const done = (): void => signal?.removeEventListener('abort', withdraw);
      const timer = setTimeout(() => {
        this.settle(id);
        done();
        reject(new Error(`Permission for ${origin} timed out and was declined.`));
      }, timeoutMs);
      const target = { ...(tab === undefined ? {} : { tab }), ...(url === undefined ? {} : { url }), ...(steps === undefined || steps.length === 0 ? {} : { steps }) };
      this.pending.set(id, {
        id,
        origin,
        tool,
        session,
        ...target,
        resolve: () => {
          done();
          resolve();
        },
        reject: (error) => {
          done();
          reject(error);
        },
        timer,
      });
      signal?.addEventListener('abort', withdraw, { once: true });
      this.emit();
      const notice = promptNotice({ id, origin, tool, ...target }, told);
      this.notify(() => this.options.onOpen?.({ ...notice, session }, requester?.requestId, chatAnswers));
    });
    return 'approved';
  }

  async decide(id: string, decision: PermissionDecision): Promise<void> {
    const prompt = this.pending.get(id);
    if (prompt === undefined) throw new Error('That permission request is no longer waiting');
    if (decision === 'always-allow-read' && prompt.tool !== 'read') {
      throw new Error('Reading on a site can be allowed for good only from a read request');
    }
    if (decision === 'always-allow' && prompt.tool === 'read') {
      throw new Error('A read request can be allowed for good only for reading on the site');
    }
    if (decision === 'always-allow' || decision === 'always-allow-read') {
      this.remove(id);
      try {
        // A read grant never lowers a site the owner has allowed fully in the meantime.
        if (decision === 'always-allow' || (await this.store.get(prompt.origin)) !== 'allow') {
          await this.store.set(prompt.origin, decision === 'always-allow' ? 'allow' : 'read');
        }
        prompt.resolve();
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        prompt.reject(failure);
        throw failure;
      }
      return;
    }
    this.settle(id, decision !== 'decline');
  }

  cancelSession(sessionId: string): void {
    for (const prompt of this.pending.values()) {
      if (prompt.session.id === sessionId) this.settle(prompt.id, false);
    }
  }

  list(): PermissionPrompt[] {
    return [...this.pending.values()]
      .map(({ id, origin, tool, session, tab, url, steps }) => ({
        id,
        origin,
        tool,
        session,
        ...(tab === undefined ? {} : { tab }),
        ...(steps === undefined ? {} : { steps }),
        ...(url === undefined ? {} : { url }),
      }));
  }

  private settle(id: string, allowed?: boolean): void {
    const prompt = this.remove(id);
    if (prompt === undefined) return;
    if (allowed === true) prompt.resolve();
    else if (allowed === false) prompt.reject(new Error(`Permission declined for ${prompt.origin}.`));
  }

  private remove(id: string): Pending | undefined {
    const prompt = this.pending.get(id);
    if (prompt === undefined) return undefined;
    clearTimeout(prompt.timer);
    this.pending.delete(id);
    this.emit();
    this.notify(() => this.options.onClose?.(id));
    return prompt;
  }

  private pendingFor(sessionId: string): Pending[] {
    return [...this.pending.values()].filter((prompt) => prompt.session.id === sessionId);
  }

  /** A hook that fails must not fail the prompt it reports on. */
  private notify(hook: () => void): void {
    try {
      hook();
    } catch {
      // The prompt still works in the side panel.
    }
  }

  private emit(): void {
    this.onChange(this.list());
  }
}

const SITE_SETTINGS_KEY = 'sitePermissions';

interface LocalStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** Site settings are extension-local, one entry per HTTP(S) origin. */
export class ChromeSitePermissionStore implements SitePermissionStore {
  private mutation = Promise.resolve();

  constructor(private readonly storage: LocalStorageArea = chrome.storage.local) {}

  async get(origin: string): Promise<SitePermission | undefined> {
    await this.mutation;
    return (await this.all())[origin];
  }

  async set(origin: string, setting: SitePermission): Promise<void> {
    await this.mutate((sites) => {
      if (setting === 'ask') delete sites[origin];
      else sites[origin] = setting;
    });
  }

  async list(): Promise<StoredSitePermission[]> {
    await this.mutation;
    return Object.entries(await this.all())
      .map(([origin, setting]) => ({ origin, setting }))
      .sort((left, right) => left.origin.localeCompare(right.origin));
  }

  private async mutate(change: (sites: Record<string, SitePermission>) => void): Promise<void> {
    const next = this.mutation.then(async () => {
      const sites = await this.all();
      change(sites);
      await this.storage.set({ [SITE_SETTINGS_KEY]: sites });
    });
    this.mutation = next.catch(() => undefined);
    await next;
  }

  private async all(): Promise<Record<string, SitePermission>> {
    const stored = await this.storage.get(SITE_SETTINGS_KEY);
    const value = stored[SITE_SETTINGS_KEY];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const sites: Record<string, SitePermission> = {};
    for (const [origin, setting] of Object.entries(value)) {
      if ((setting === 'ask' || setting === 'read' || setting === 'allow') && isOriginKey(origin)) sites[origin] = setting;
    }
    return sites;
  }
}

const RESTRICTED_PROTOCOLS = new Set([
  'chrome:',
  'brave:',
  'edge:',
  'devtools:',
  'chrome-extension:',
  'view-source:',
]);

export function isOriginKey(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

/** The key used for one site's permission: scheme, host and non-default port. */
export function originOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * A prompt as the agent's side is told of it: the site, the tool, the tab by its id and the title `report` gives (none
 * otherwise), the address only when `report` gives one, and the act's steps. The card's own title and address are never
 * part of it.
 */
export function promptNotice(prompt: Omit<PermissionPrompt, 'session'>, report: PromptReport | undefined): PromptNotice {
  const { id, origin, tool, tab, steps } = prompt;
  return {
    id,
    origin,
    tool,
    ...(tab === undefined ? {} : { tab: { id: tab.id, title: report?.title ?? '' } }),
    ...(report?.url === undefined ? {} : { url: report.url }),
    ...(steps === undefined || steps.length === 0 ? {} : { steps }),
  };
}

const MAX_PROMPT_ADDRESS = 300;

/**
 * An address as a prompt shows it: no credentials, which could pose as another site's name, and no fragment. `scrub` runs
 * on the whole address before it is cut, so no secret is split by the cut.
 */
export function promptAddress(value: string, scrub: (address: string) => string = (address) => address): string {
  const url = new URL(value);
  const address = scrub(`${url.origin}${url.pathname}${url.search}`);
  return address.length <= MAX_PROMPT_ADDRESS ? address : `${address.slice(0, MAX_PROMPT_ADDRESS - 1)}…`;
}

/** A page no Backseat Browser tool may read or act on. */
export function restrictedPageReason(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'the URL is not valid';
  }
  if (RESTRICTED_PROTOCOLS.has(url.protocol)) return `the ${url.protocol.slice(0, -1)} scheme is restricted`;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `the ${url.protocol} scheme is not supported`;
  const host = url.hostname.toLowerCase();
  if (host === 'chromewebstore.google.com' || host.endsWith('.chromewebstore.google.com')) {
    return 'the Chrome Web Store is restricted';
  }
  if (host === 'chrome.google.com' && (url.pathname === '/webstore' || url.pathname.startsWith('/webstore/'))) {
    return 'the Chrome Web Store is restricted';
  }
  return undefined;
}

export function restrictedPageError(value: string): string | undefined {
  const reason = restrictedPageReason(value);
  return reason === undefined
    ? undefined
    : `Backseat Browser cannot access this page: ${reason}. Use a regular http(s) page.`;
}
