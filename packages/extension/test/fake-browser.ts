import vm from 'node:vm';

/**
 * A stand-in for the browser at the edge the extension talks to: `chrome.debugger`, `chrome.tabs` and
 * `chrome.tabGroups`. Pages are a URL and a text; `Runtime.evaluate` really runs the expression, against a
 * `document` and `location` built from the tab's current page, so an expression behaves as it would there.
 */
export interface FakeTab {
  id: number;
  groupId: number;
  url: string;
  title: string;
  text: string;
  frameId: string;
  context: { id: number; uniqueId: string };
  /** Whether the tab is the active one of its window. Left out, the tab does not say. */
  active?: boolean;
  /** The window the tab is in; window 1 unless set. */
  windowId?: number;
  /** When the owner last used the tab (ms since the epoch). Left out, the tab does not say. */
  lastAccessed?: number;
  /** What the browser says of its loading: `complete` unless set. */
  status?: 'loading' | 'complete';
  /** The address a tab that has not committed yet is loading. */
  pendingUrl?: string;
}

export type FakeWindowType = 'normal' | 'popup' | 'app' | 'devtools';

type EventListener = (source: { tabId?: number }, method: string, params?: unknown) => void;

export class FakeBrowser {
  readonly tabs = new Map<number, FakeTab>();
  readonly commands: Array<{ tabId: number; method: string; params: Record<string, unknown> | undefined }> = [];
  /** Every expression that actually ran, and the origin of the page it ran in. */
  readonly evaluated: Array<{ tabId: number; origin: string; expression: string }> = [];
  readonly groupCalls: Array<{ tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }> = [];
  /** Every `chrome.tabGroups.update`, in order. */
  readonly groupUpdates: Array<{ groupId: number; details: Record<string, unknown> }> = [];
  /** Group ids that no longer exist: grouping into one fails, as the browser's does. */
  readonly goneGroups = new Set<number>();
  /** The id the next new group gets. */
  nextGroupId = 1000;
  /** Runs when a command reaches the browser, before it is handled: the place for a navigation to land. */
  beforeCommand: ((tabId: number, method: string, params?: Record<string, unknown>) => Promise<void> | void) | undefined;
  /** Answers a command in place of the fake's own answer when it returns something: a field the page holds, say. */
  commandHook: ((tabId: number, method: string, params?: Record<string, unknown>) => unknown) | undefined;
  /** Answers an expression before the page would run it: the place to say what a script in the real page would find. */
  evaluateHook: ((params: Record<string, unknown>) => unknown) | undefined;
  /**
   * Where `Page.navigate` lands: the address it was given unless this names another (a redirect). A change of fragment
   * only stays in the document, as in the browser, and reports no loader.
   */
  redirect: ((url: string) => string) | undefined;
  /** Addresses a `Page.navigate` fails to load, with the error the browser gives: the tab ends on its error page. */
  loadErrors = new Map<string, string>();
  /** What window 1, a normal window that exists from the start, says about itself. */
  windowFocused = true;
  windowState = 'normal';
  /** Window 1 is closed: only the windows added with `addWindow` exist. */
  noDefaultWindow = false;
  /** Every window but window 1, which is always there: its id and type, in the order they were made. */
  readonly extraWindows = new Map<number, FakeWindowType>();
  /** The window the browser last gave the focus, which a new tab goes to when no window is named. */
  lastFocusedWindowId = 1;
  /** The windows (by id, window 1 included) that are incognito windows. */
  readonly incognitoWindows = new Set<number>();
  /** The windows by how recently the browser activated them, the least recent first: a new window starts at the front, a focused one moves to the end. */
  readonly focusOrder: number[] = [1];
  /** The system notifications shown now, by id, with what each says. */
  readonly notifications = new Map<string, Record<string, unknown>>();
  /** Every `chrome.notifications.create`, in order, with what it said. */
  readonly notificationsCreated: Array<{ id: string; options: Record<string, unknown> }> = [];
  /** The listeners of `chrome.notifications.onClicked`; a test clicks a notification through them. */
  readonly notificationClickListeners: Array<(id: string) => void> = [];
  /** The open side panels, as `chrome.runtime.getContexts` lists them. */
  readonly sidePanels: Array<{ documentUrl: string; windowId: number }> = [];
  /** Every `chrome.sidePanel` call, in order. */
  readonly sidePanelCalls: Array<{ method: 'setOptions' | 'open'; options: Record<string, unknown> }> = [];
  /** Every `chrome.windows.update`, in order. */
  readonly windowUpdates: Array<{ id: number; props: Record<string, unknown> }> = [];
  /** What `chrome.runtime.getPlatformInfo` reports as the operating system. */
  platformOs = 'linux';
  /** `chrome.notifications.clear` fails, as when the system's notification service does not answer. */
  failNotificationClear = false;
  /** `chrome.notifications.clear` answers false and leaves the notification, as when the system did not clear it. */
  declineNotificationClear = false;
  private nextWindowId = 100;
  private readonly listeners: EventListener[] = [];
  private contextSeq = 0;
  private nextTabId = 500;
  private loaderSeq = 0;

  reset(): void {
    this.tabs.clear();
    this.commands.length = 0;
    this.evaluated.length = 0;
    this.groupCalls.length = 0;
    this.groupUpdates.length = 0;
    this.goneGroups.clear();
    this.nextGroupId = 1000;
    this.beforeCommand = undefined;
    this.evaluateHook = undefined;
    this.commandHook = undefined;
    this.redirect = undefined;
    this.loadErrors.clear();
    this.windowFocused = true;
    this.windowState = 'normal';
    this.platformOs = 'linux';
    this.noDefaultWindow = false;
    this.extraWindows.clear();
    this.lastFocusedWindowId = 1;
    this.focusOrder.splice(0, this.focusOrder.length, 1);
    this.incognitoWindows.clear();
    this.nextWindowId = 100;
    this.notifications.clear();
    this.notificationsCreated.length = 0;
    this.notificationClickListeners.length = 0;
    this.sidePanels.length = 0;
    this.sidePanelCalls.length = 0;
    this.windowUpdates.length = 0;
    this.failNotificationClear = false;
    this.declineNotificationClear = false;
  }

  /** Another window, as `chrome.windows.create` makes it; `focus` gives it the focus. */
  addWindow(type: FakeWindowType, focus = false): number {
    this.nextWindowId += 1;
    this.extraWindows.set(this.nextWindowId, type);
    this.focusOrder.unshift(this.nextWindowId);
    if (focus) this.focusWindow(this.nextWindowId);
    return this.nextWindowId;
  }

  /** Makes the window the one last focused, the most recently activated. */
  private focusWindow(id: number): void {
    this.lastFocusedWindowId = id;
    this.focusOrder.splice(0, this.focusOrder.length, ...this.focusOrder.filter((other) => other !== id), id);
  }

  /** The type of the window, as the browser reports it. */
  windowType(id: number): FakeWindowType {
    return id === 1 ? 'normal' : (this.extraWindows.get(id) ?? 'normal');
  }

  addTab(fields: { id: number; url: string; text?: string; title?: string; groupId?: number; active?: boolean; windowId?: number; lastAccessed?: number }): FakeTab {
    const tab: FakeTab = {
      id: fields.id,
      groupId: fields.groupId ?? -1,
      url: fields.url,
      title: fields.title ?? '',
      text: fields.text ?? '',
      frameId: `frame-${fields.id}`,
      context: this.newContext(),
      ...(fields.active === undefined ? {} : { active: fields.active }),
      ...(fields.windowId === undefined ? {} : { windowId: fields.windowId }),
      ...(fields.lastAccessed === undefined ? {} : { lastAccessed: fields.lastAccessed }),
    };
    this.tabs.set(tab.id, tab);
    return tab;
  }

  /** Replaces the tab's document, as a committed navigation does: its context goes, a new one is created. */
  navigate(tabId: number, url: string, text: string): void {
    const tab = this.mustTab(tabId);
    const old = tab.context;
    this.emit(tabId, 'Runtime.executionContextDestroyed', {
      executionContextId: old.id,
      executionContextUniqueId: old.uniqueId,
    });
    tab.url = url;
    tab.text = text;
    tab.context = this.newContext();
    this.emit(tabId, 'Page.frameNavigated', { frame: { id: tab.frameId, url } });
    this.emitContext(tab);
  }

  /**
   * A load of `address` that failed, as the browser reports it: the request fails, the top frame commits the browser's
   * error page (a tab still lists the address it could not load), and the load event fires.
   */
  failLoad(tabId: number, address: string, errorText: string): void {
    const tab = this.mustTab(tabId);
    this.emit(tabId, 'Network.loadingFailed', { type: 'Document', errorText });
    this.emit(tabId, 'Runtime.executionContextDestroyed', { executionContextId: tab.context.id, executionContextUniqueId: tab.context.uniqueId });
    tab.url = address;
    tab.context = this.newContext();
    this.emit(tabId, 'Page.frameNavigated', { frame: { id: tab.frameId, url: 'chrome-error://chromewebdata/', unreachableUrl: address } });
    this.emit(tabId, 'Page.loadEventFired', {});
  }

  /** A page that loads while a frame inside it has a document request that failed as blocked, the way an ad blocker's does. */
  navigateWithBlockedFrame(tabId: number, url: string): void {
    this.emit(tabId, 'Network.loadingFailed', { type: 'Document', errorText: 'net::ERR_BLOCKED_BY_CLIENT' });
    this.navigate(tabId, url, '');
    this.emit(tabId, 'Page.loadEventFired', {});
  }

  /** The top frame reports its document with a loader, as a real page does, so the worker knows the tab's main document. */
  reportMainDocument(tabId: number, loaderId: string): void {
    const tab = this.mustTab(tabId);
    this.emit(tabId, 'Page.frameNavigated', { frame: { id: tab.frameId, url: tab.url, loaderId } });
  }

  /** The page opens a JavaScript alert, as the debugger reports it. */
  openDialog(tabId: number, message: string): void {
    this.emit(tabId, 'Page.javascriptDialogOpening', { type: 'alert', message, url: this.mustTab(tabId).url, defaultPrompt: '' });
  }

  /** Any other event the debugger reports for the tab, such as the element picker's. */
  event(tabId: number, method: string, params: unknown): void {
    this.emit(tabId, method, params);
  }

  /** A network request the page started, as the debugger reports it. */
  request(tabId: number): void {
    this.emit(tabId, 'Network.requestWillBeSent', { type: 'XHR', loaderId: 'x', request: { method: 'GET' } });
  }

  install(): void {
    const fake = {
      debugger: {
        onEvent: { addListener: (listener: EventListener) => void this.listeners.push(listener) },
        onDetach: { addListener: () => undefined },
        attach: async () => undefined,
        detach: async () => undefined,
        sendCommand: async (target: { tabId: number }, method: string, params?: Record<string, unknown>) =>
          await this.command(target.tabId, method, params),
      },
      tabs: {
        onRemoved: { addListener: () => undefined },
        get: async (id: number) => {
          const tab = this.tabs.get(id);
          if (tab === undefined) throw new Error(`No tab with id: ${id}.`);
          return this.snapshot(tab);
        },
        query: async () => [...this.tabs.values()].map((tab) => this.snapshot(tab)),
        // A new tab goes to the window it names, else to the one the browser last focused, as the real one does.
        create: async (options: { url?: string; windowId?: number }) => {
          this.nextTabId += 1;
          const windowId = options.windowId ?? this.lastFocusedWindowId;
          return this.snapshot(this.addTab({ id: this.nextTabId, url: options.url ?? 'about:blank', windowId }));
        },
        remove: async (id: number) => void this.tabs.delete(id),
        update: async (id: number, props: { active?: boolean }) => {
          const tab = this.mustTab(id);
          if (props.active === true) for (const other of this.tabs.values()) other.active = other === tab;
          return this.snapshot(tab);
        },
        group: async (options: { tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }) => {
          this.groupCalls.push(options);
          // A new group is made in the window `createProperties` names, else in the current one (the last focused), as the
          // real browser does; a popup or an app window cannot hold one, whichever window the tab is in.
          if (options.groupId === undefined) {
            const target = options.createProperties?.windowId ?? this.lastFocusedWindowId;
            if (this.windowType(target) !== 'normal') throw new Error('Grouping is not supported by tabs in this window.');
          }
          if (options.groupId !== undefined && this.goneGroups.has(options.groupId)) throw new Error(`No group with id: ${options.groupId}.`);
          const groupId = options.groupId ?? this.nextGroupId++;
          for (const id of options.tabIds) this.mustTab(id).groupId = groupId;
          return groupId;
        },
      },
      windows: {
        get: async (id?: number) => this.windowInfo(id ?? 1),
        getLastFocused: async (options?: { populate?: boolean; windowTypes?: FakeWindowType[] }) => {
          // With `windowTypes`, a window of another type is passed over: the most recently activated one of those types, else none.
          const wanted = (id: number): boolean => options?.windowTypes === undefined || options.windowTypes.includes(this.windowType(id));
          const exists = (id: number): boolean => (id === 1 ? !this.noDefaultWindow : this.extraWindows.has(id));
          const id = [...this.focusOrder].reverse().find((candidate) => exists(candidate) && wanted(candidate));
          if (id === undefined) throw new Error('No last-focused window.');
          return {
            ...this.windowInfo(id),
            ...(options?.populate === true ? { tabs: [...this.tabs.values()].filter((tab) => (tab.windowId ?? 1) === id).map((tab) => this.snapshot(tab)) } : {}),
          };
        },
        // Focusing a window makes it the one last focused, and the browser's windows have the focus again.
        update: async (id: number, props: { focused?: boolean }) => {
          this.windowUpdates.push({ id, props });
          if (props.focused === true) {
            this.focusWindow(id);
            this.windowFocused = true;
          }
          return this.windowInfo(id);
        },
        getAll: async (options?: { populate?: boolean; windowTypes?: FakeWindowType[] }) =>
          [...(this.noDefaultWindow ? [] : [1]), ...this.extraWindows.keys()]
            .filter((id) => options?.windowTypes === undefined || options.windowTypes.includes(this.windowType(id)))
            .map((id) => ({
              ...this.windowInfo(id),
              ...(options?.populate === true
                ? { tabs: [...this.tabs.values()].filter((tab) => (tab.windowId ?? 1) === id).map((tab) => this.snapshot(tab)) }
                : {}),
            })),
        create: async (options: { url?: string; type?: FakeWindowType }) => {
          const id = this.addWindow(options.type ?? 'normal');
          this.nextTabId += 1;
          const tab = this.addTab({ id: this.nextTabId, url: options.url ?? 'about:blank', windowId: id });
          return { ...this.windowInfo(id), tabs: [this.snapshot(tab)] };
        },
      },
      tabGroups: {
        TAB_GROUP_ID_NONE: -1,
        update: async (groupId: number, details: Record<string, unknown>) => {
          if (this.goneGroups.has(groupId)) throw new Error(`No group with id: ${groupId}.`);
          this.groupUpdates.push({ groupId, details });
          return undefined;
        },
      },
      webNavigation: { onCommitted: { addListener: () => undefined } },
      notifications: {
        create: async (id: string, options: Record<string, unknown>) => {
          this.notificationsCreated.push({ id, options: structuredClone(options) });
          this.notifications.set(id, structuredClone(options));
          return id;
        },
        clear: async (id: string) => {
          if (this.failNotificationClear) throw new Error('The notification service did not answer.');
          if (this.declineNotificationClear) return false;
          return this.notifications.delete(id);
        },
        getAll: async () => Object.fromEntries([...this.notifications.keys()].map((id) => [id, true])),
        onClicked: { addListener: (listener: (id: string) => void) => void this.notificationClickListeners.push(listener) },
      },
      sidePanel: {
        // A tab that is gone has no panel to configure or open, as in the browser.
        setOptions: async (options: { tabId?: number } & Record<string, unknown>) => {
          if (options.tabId !== undefined) this.mustTab(options.tabId);
          this.sidePanelCalls.push({ method: 'setOptions', options });
        },
        open: async (options: { tabId?: number } & Record<string, unknown>) => {
          if (options.tabId !== undefined) this.mustTab(options.tabId);
          this.sidePanelCalls.push({ method: 'open', options });
        },
      },
      runtime: {
        id: 'backseat-browser-test',
        getPlatformInfo: async () => ({ os: this.platformOs, arch: 'x86-64', nacl_arch: 'x86-64' }),
        getURL: (path: string) => `chrome-extension://backseat-browser-test${path.startsWith('/') ? '' : '/'}${path}`,
        getContexts: async (filter: { contextTypes?: string[]; windowIds?: number[] }) =>
          filter.contextTypes !== undefined && !filter.contextTypes.includes('SIDE_PANEL')
            ? []
            : this.sidePanels
                .filter((panel) => filter.windowIds === undefined || filter.windowIds.includes(panel.windowId))
                .map((panel) => ({ contextType: 'SIDE_PANEL', documentUrl: panel.documentUrl, windowId: panel.windowId, tabId: -1 })),
      },
      // Session storage that starts empty: the owner-use marks are read before every act and in every tab list.
      storage: { session: this.sessionStorage() },
    };
    (globalThis as unknown as { chrome: unknown }).chrome = fake;
  }

  private sessionStorage() {
    const data: Record<string, unknown> = {};
    return {
      get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
      set: async (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value);
      },
      remove: async (keys: string | string[]) => {
        for (const key of [keys].flat()) delete data[key];
      },
    };
  }

  private async command(tabId: number, method: string, params?: Record<string, unknown>): Promise<unknown> {
    this.commands.push({ tabId, method, params });
    await this.beforeCommand?.(tabId, method, params);
    const hooked = this.commandHook?.(tabId, method, params);
    if (hooked !== undefined) return hooked;
    const tab = this.mustTab(tabId);
    switch (method) {
      case 'Runtime.enable':
        this.emitContext(tab);
        return {};
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: tab.frameId, securityOrigin: new URL(tab.url).origin } } };
      case 'Runtime.evaluate':
        return await this.evaluate(tab, params ?? {});
      case 'Page.createIsolatedWorld':
        return { executionContextId: 900 + tab.id };
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } };
      case 'Page.captureScreenshot':
        return { data: 'AAAA' };
      case 'DOM.getBoxModel':
        // A 20 by 10 element at the page's corner: its centre is (10, 5).
        return { model: { border: [0, 0, 20, 0, 20, 10, 0, 10] } };
      case 'Page.navigate': {
        const url = String(params?.url);
        const loadError = this.loadErrors.get(url);
        if (loadError !== undefined) {
          this.failLoad(tabId, url, loadError);
          this.loaderSeq += 1;
          return { loaderId: `loader-${this.loaderSeq}`, errorText: loadError };
        }
        const sameDocument = tab.url !== 'about:blank' && new URL(url).href.split('#')[0] === new URL(tab.url).href.split('#')[0];
        if (sameDocument) {
          tab.url = url;
          return {};
        }
        this.navigate(tabId, this.redirect?.(url) ?? url, '');
        this.emit(tabId, 'Page.loadEventFired', {});
        this.loaderSeq += 1;
        return { loaderId: `loader-${this.loaderSeq}` };
      }
      default:
        return {};
    }
  }

  private async evaluate(tab: FakeTab, params: Record<string, unknown>): Promise<unknown> {
    const hooked = this.evaluateHook?.(params);
    if (hooked !== undefined) return { result: { type: typeof hooked, value: hooked } };
    const wanted = params.uniqueContextId;
    // Without a context id the browser evaluates in whatever document the tab shows now.
    if (wanted !== undefined && wanted !== tab.context.uniqueId) {
      // The text Chromium answers with, as seen from the real browser in the end-to-end run.
      throw new Error('{"code":-32602,"message":"uniqueContextId not found"}');
    }
    const origin = new URL(tab.url).origin;
    const expression = String(params.expression);
    this.evaluated.push({ tabId: tab.id, origin, expression });
    try {
      const sandbox = { document: { title: tab.title, body: { innerText: tab.text } }, location: { origin } };
      const value: unknown = await vm.runInNewContext(expression, sandbox);
      return { result: { type: typeof value, value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) } };
    } catch (error) {
      return { exceptionDetails: { text: 'Uncaught', exception: { description: String(error) } } };
    }
  }

  private newContext(): { id: number; uniqueId: string } {
    this.contextSeq += 1;
    return { id: this.contextSeq, uniqueId: `unique-${this.contextSeq}` };
  }

  private emitContext(tab: FakeTab): void {
    this.emit(tab.id, 'Runtime.executionContextCreated', {
      context: {
        id: tab.context.id,
        uniqueId: tab.context.uniqueId,
        origin: new URL(tab.url).origin,
        name: '',
        auxData: { isDefault: true, type: 'default', frameId: tab.frameId },
      },
    });
  }

  private emit(tabId: number, method: string, params: unknown): void {
    for (const listener of this.listeners) listener({ tabId }, method, params);
  }

  private snapshot(tab: FakeTab): chrome.tabs.Tab {
    return {
      id: tab.id,
      groupId: tab.groupId,
      url: tab.url,
      title: tab.title,
      status: tab.status ?? 'complete',
      ...(tab.pendingUrl === undefined ? {} : { pendingUrl: tab.pendingUrl }),
      ...(tab.active === undefined && tab.windowId === undefined ? {} : { windowId: tab.windowId ?? 1 }),
      ...(tab.active === undefined ? {} : { active: tab.active }),
      ...(tab.lastAccessed === undefined ? {} : { lastAccessed: tab.lastAccessed }),
    } as chrome.tabs.Tab;
  }

  private windowInfo(id: number): { id: number; type: FakeWindowType; focused: boolean; state: string; incognito: boolean } {
    if (id === 1 ? this.noDefaultWindow : !this.extraWindows.has(id)) throw new Error(`No window with id: ${id}.`);
    return id === 1
      ? { id, type: 'normal', focused: this.windowFocused && this.lastFocusedWindowId === 1, state: this.windowState, incognito: this.incognitoWindows.has(id) }
      : { id, type: this.windowType(id), focused: this.lastFocusedWindowId === id, state: 'normal', incognito: this.incognitoWindows.has(id) };
  }

  private mustTab(id: number): FakeTab {
    const tab = this.tabs.get(id);
    if (tab === undefined) throw new Error(`No tab with id: ${id}.`);
    return tab;
  }
}
