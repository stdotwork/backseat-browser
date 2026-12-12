import {
  NATIVE_HOST_NAME,
  PROTOCOL_VERSION,
  type BrowserCancelMessage,
  type BrowserHelloMessage,
  type BrowserPingMessage,
  type BrowserRequestMessage,
  type BrowserResponseMessage,
  type BrowserTabClosedMessage,
  type BrowserTabCountMessage,
  type NativeDaemonRequest,
  type NativeResponse,
} from '@backseat-browser/protocol';
import { defineBackground } from 'wxt/utils/define-background';

import { detectBrowserName, resolveBrowserId } from '../src/browser-identity';
import { initCdp, replaceCdpTab } from '../src/cdp';
import { cancelPick, initElementPick } from '../src/element-pick';
import { pickPortTab } from '../src/pick-port';
import { handleDaemonReply, noteDaemonClose, noteDaemonProblem, noteSocketClosed, setDaemonConnector, setDaemonSocket } from '../src/daemon-link';
import { forgetClosedTab, loadOpenerTrees, noteOpenedTab, replaceTreeTab } from '../src/opened-tabs';
import { forgetOwnerUse, replaceOwnerUseTab } from '../src/owner-use';
import { forgetOwnerFilled, replaceOwnerFilledTab } from '../src/page';
import { handlePanelRequest } from '../src/panel';
import { isSidePanelSender } from '../src/panel-security';
import { forgetPanelTab, keepPanelOnItsTab, openPanelOn } from '../src/panel-tab';
import { originOf } from '../src/permissions';
import { clearStaleNotifications, clearWaitingNotifications, notificationClicked, NOTIFY_SETTING_KEY } from '../src/prompt-notify';
import { handleRequest } from '../src/requests';
import { claimStore, resetPermissionBadge, sessionStore } from '../src/runtime';
import { forgetSecrets, loadOwnerSecrets, noteCommitted, replaceSecretsTab, scrubReported } from '../src/secret-text';
import { adoptPopupTab } from '../src/tabs';

const browserName = detectBrowserName();
const RECONNECT_ALARM = 'daemon.reconnect';

export default defineBackground(() => {
  let socket: WebSocket | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectAttempt = 0;
  let connecting = false;

  const reportTabCount = (): void => {
    if (socket?.readyState !== WebSocket.OPEN) return;
    chrome.tabs.query({}, (tabs: unknown[]) => {
      if (chrome.runtime.lastError !== undefined || socket?.readyState !== WebSocket.OPEN) return;
      const message: BrowserTabCountMessage = {
        type: 'browser.tabCount',
        protocolVersion: PROTOCOL_VERSION,
        tabCount: tabs.length,
      };
      socket.send(JSON.stringify(message));
    });
  };

  const reportTabClosed = (tabId: number): void => {
    if (socket?.readyState !== WebSocket.OPEN) return;
    const message: BrowserTabClosedMessage = { type: 'browser.tabClosed', protocolVersion: PROTOCOL_VERSION, tabId };
    socket.send(JSON.stringify(message));
  };

  /**
   * Runs a request and answers it on the link it came from. `running` holds the request's abort controller until it
   * finishes, so the background program can cancel it and a link that closes cancels it.
   */
  const answer = async (current: WebSocket, request: BrowserRequestMessage, running: Map<string, AbortController>): Promise<void> => {
    const call = new AbortController();
    running.set(request.requestId, call);
    let response: BrowserResponseMessage;
    try {
      const result = await handleRequest(request, call.signal);
      response = { type: 'browser.response', protocolVersion: PROTOCOL_VERSION, requestId: request.requestId, ok: true, result };
    } catch (error) {
      response = {
        type: 'browser.response',
        protocolVersion: PROTOCOL_VERSION,
        requestId: request.requestId,
        ok: false,
        // The error can quote what the page wrote (a dialog's message, an exception): never a value the owner entered.
        error: scrubReported(undefined, error instanceof Error ? error.message : String(error), false),
      };
    } finally {
      running.delete(request.requestId);
    }
    if (current.readyState === WebSocket.OPEN) current.send(JSON.stringify(response));
  };

  const clearKeepalive = (): void => {
    if (keepaliveTimer !== undefined) clearInterval(keepaliveTimer);
    keepaliveTimer = undefined;
  };

  const clearReconnectAlarm = (): void => {
    void Promise.resolve(chrome.alarms?.clear?.(RECONNECT_ALARM)).catch(() => undefined);
  };

  const scheduleReconnect = (): void => {
    clearKeepalive();
    socket = undefined;
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
    const delay = Math.min(30_000, 500 * 2 ** Math.min(reconnectAttempt, 6)) + Math.random() * 250;
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => void connect(), delay);
    if (delay >= 1_000) {
      void Promise.resolve(chrome.alarms?.create?.(RECONNECT_ALARM, { when: Date.now() + delay })).catch(() => undefined);
    }
  };

  const connect = async (): Promise<void> => {
    if (connecting || (socket !== undefined && socket.readyState <= WebSocket.OPEN)) return;
    connecting = true;
    try {
      const [configuration, browserId] = await Promise.all([nativeConfiguration(), resolveBrowserId()]);
      const url = new URL(`ws://127.0.0.1:${configuration.port}/`);
      url.searchParams.set('token', configuration.token);
      const current = new WebSocket(url);
      socket = current;
      let wasOpen = false;
      // The requests from this link still running. Nobody waits for them once the link closes or the background
      // program cancels one, so a prompt still waiting for one is withdrawn.
      const running = new Map<string, AbortController>();
      current.addEventListener('open', () => {
        wasOpen = true;
        reconnectAttempt = 0;
        clearReconnectAlarm();
        setDaemonSocket(current);
        const hello: BrowserHelloMessage = {
          type: 'browser.hello',
          protocolVersion: PROTOCOL_VERSION,
          browserId,
          browserName,
        };
        current.send(JSON.stringify(hello));
        reportTabCount();
        clearKeepalive();
        keepaliveTimer = setInterval(() => {
          if (socket !== current || current.readyState !== WebSocket.OPEN) return;
          const ping: BrowserPingMessage = { type: 'browser.ping', protocolVersion: PROTOCOL_VERSION };
          current.send(JSON.stringify(ping));
        }, 20_000);
      });
      current.addEventListener('message', (event) => {
        const value = parseMessage(event.data);
        if (handleDaemonReply(value)) return;
        const cancelled = parseCancel(value);
        if (cancelled !== undefined) {
          running.get(cancelled)?.abort();
          return;
        }
        const request = parseRequest(value);
        if (request !== undefined) void answer(current, request, running);
      });
      current.addEventListener('close', (event) => {
        for (const call of running.values()) call.abort();
        if (socket === current) {
          noteDaemonClose(event.code, event.reason);
          noteSocketClosed(event.code, event.reason, wasOpen);
        }
        if (socket === current) setDaemonSocket(undefined);
        if (socket === current) scheduleReconnect();
        else clearKeepalive();
      });
      current.addEventListener('error', () => {
        if (socket === current) current.close();
      });
    } catch (error) {
      noteDaemonProblem(error);
      scheduleReconnect();
    } finally {
      connecting = false;
    }
  };

  setDaemonConnector(() => void connect());
  void resetPermissionBadge().catch(() => undefined);
  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === RECONNECT_ALARM) void connect();
  });
  initCdp();
  // Open panels ask again at once when a pick starts, ends or is captured.
  initElementPick(() => void Promise.resolve(chrome.runtime.sendMessage({ type: 'panel.changed' })).catch(() => undefined));
  // The headless harness cannot open a real side panel; it calls the same panel function from the worker.
  (globalThis as typeof globalThis & { __backseatBrowserHandlePanelRequest?: typeof handlePanelRequest }).__backseatBrowserHandlePanelRequest =
    handlePanelRequest;
  void keepPanelOnItsTab().catch(() => undefined);
  // A prompt's notification: a click brings its tab forward and opens the panel there. Registered at once, so a click
  // that wakes the worker is not missed; a notification a stopped worker left behind is gone with its prompt.
  chrome.notifications.onClicked.addListener(notificationClicked);
  void clearStaleNotifications().catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[NOTIFY_SETTING_KEY]?.newValue === false) void clearWaitingNotifications();
  });
  // The headless harness cannot click a system notification; it calls the same handler from the worker.
  (globalThis as typeof globalThis & { __backseatBrowserNotificationClicked?: typeof notificationClicked }).__backseatBrowserNotificationClicked =
    notificationClicked;
  chrome.action.onClicked.addListener((tab) => {
    if (tab.id !== undefined) void openPanelOn(tab.id).catch(() => undefined);
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isSidePanelSender(sender, chrome.runtime.id)) {
      sendResponse({ ok: false, error: 'Forbidden' });
      return false;
    }
    void handlePanelRequest(message)
      .then((result) => sendResponse(result))
      .catch((error: unknown) =>
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    return true;
  });
  // A panel that closes or reloads while picking leaves no picker on the page.
  chrome.runtime.onConnect.addListener((port) => {
    const tabId = pickPortTab(port.name);
    if (tabId === undefined || port.sender === undefined || !isSidePanelSender(port.sender, chrome.runtime.id)) return;
    port.onDisconnect.addListener(() => void cancelPick(tabId).catch(() => undefined));
  });
  chrome.tabs.onCreated.addListener(() => reportTabCount());
  // The browser names the tab a new tab was opened from; only that tab's session may adopt it.
  // An `act` batch on the opener says which tabs its steps opened, once they are adopted.
  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    noteOpenedTab(details.sourceTabId, details.tabId, adoptPopupTab(details.tabId, details.sourceTabId, sessionStore));
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url === undefined) return;
    void sessionStore.observeTabOrigin(tabId, originOf(tab.url ?? change.url ?? ''));
  });
  chrome.tabs.onRemoved.addListener(reportTabCount);
  chrome.tabs.onRemoved.addListener(reportTabClosed);
  chrome.tabs.onRemoved.addListener((tabId) => void sessionStore.forgetTab(tabId));
  chrome.tabs.onRemoved.addListener((tabId) => forgetSecrets(tabId));
  chrome.tabs.onRemoved.addListener((tabId) => forgetOwnerFilled(tabId));
  chrome.tabs.onRemoved.addListener((tabId) => forgetClosedTab(tabId));
  chrome.tabs.onRemoved.addListener((tabId) => void forgetOwnerUse(tabId).catch(() => undefined));
  // After the listener above, so a tab that closes while the stored trees load is not added.
  void loadOpenerTrees();
  void loadOwnerSecrets();
  chrome.tabs.onRemoved.addListener((tabId) => void forgetPanelTab(tabId).catch(() => undefined));
  chrome.tabs.onReplaced.addListener(reportTabCount);
  chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
    replaceTreeTab(addedTabId, removedTabId);
    replaceSecretsTab(addedTabId, removedTabId);
    replaceOwnerFilledTab(addedTabId, removedTabId);
    replaceCdpTab(addedTabId, removedTabId);
    void sessionStore.replaceTab(addedTabId, removedTabId).catch(() => undefined);
    void claimStore.replaceTab(addedTabId, removedTabId).catch(() => undefined);
    // The owner sees one tab: a mark on the one swapped out stays on the one that took its place.
    void replaceOwnerUseTab(addedTabId, removedTabId).catch(() => undefined);
  });
  // A form sent into a tab of a tree of openers can have put any of the tree's secret values in the page it loaded.
  chrome.webNavigation.onCommitted.addListener((details) => noteCommitted(details));
  chrome.tabs.onAttached.addListener(reportTabCount);
  chrome.tabs.onDetached.addListener(reportTabCount);
  chrome.runtime.onStartup.addListener(() => void connect());
  chrome.runtime.onInstalled.addListener((details) => {
    void connect();
    // Once, on a fresh install: a tab of the extension's own whose one button opens the panel there, since a side panel
    // can only be opened from a click and a new extension's toolbar icon is hidden under the puzzle piece.
    if (details.reason === 'install') void chrome.tabs.create({ url: chrome.runtime.getURL('/welcome.html') }).catch(() => undefined);
  });
  void connect();
});

async function nativeConfiguration(): Promise<{ port: number; token: string }> {
  const request: NativeDaemonRequest = {
    type: 'native.daemon',
    protocolVersion: PROTOCOL_VERSION,
  };
  const response = await new Promise<NativeResponse>((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, request, (message: NativeResponse) => {
      const error = chrome.runtime.lastError;
      if (error !== undefined) reject(new Error(error.message));
      else resolve(message);
    });
  });
  if (response.type === 'native.error') throw new Error(response.error);
  if (response.protocolVersion !== PROTOCOL_VERSION) throw new Error('Native host protocol mismatch');
  return { port: response.port, token: response.token };
}

function parseMessage(data: unknown): unknown {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** The request id of a `browser.cancel` from the background program. */
function parseCancel(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as Partial<BrowserCancelMessage>;
  if (candidate.type !== 'browser.cancel' || candidate.protocolVersion !== PROTOCOL_VERSION) return undefined;
  return typeof candidate.requestId === 'string' ? candidate.requestId : undefined;
}

function parseRequest(value: unknown): BrowserRequestMessage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== 'browser.request' || candidate.protocolVersion !== PROTOCOL_VERSION) return undefined;
  if (typeof candidate.requestId !== 'string' || typeof candidate.method !== 'string') return undefined;
  return value as BrowserRequestMessage;
}
