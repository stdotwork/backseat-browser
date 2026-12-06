const BROWSER_ID_KEY = 'browserId';

let browserIdPromise: Promise<string> | undefined;

/**
 * Detects the Chromium browser name from the runtime navigator.
 * Brave does not put "Brave" in `navigator.userAgent`, so it is detected via `navigator.brave`.
 */
export function detectBrowserName(nav: { userAgent?: string; brave?: unknown } = navigator): string {
  if ('brave' in nav && nav.brave !== undefined && nav.brave !== null) return 'Brave';
  const ua = nav.userAgent ?? '';
  if (ua.includes('Edg/')) return 'Edge';
  if (ua.includes('Vivaldi')) return 'Vivaldi';
  if (ua.includes('OPR/')) return 'Opera';
  if (ua.includes('Chrome/')) return 'Chrome';
  return 'Chromium';
}

/**
 * Returns a stable id for this browser session, persisted in `chrome.storage.session`
 * so MV3 service worker restarts keep the same browser identity.
 */
export function resolveBrowserId(): Promise<string> {
  if (browserIdPromise !== undefined) return browserIdPromise;
  browserIdPromise = (async () => {
    try {
      const stored = await chrome.storage?.session?.get?.(BROWSER_ID_KEY);
      if (typeof stored?.[BROWSER_ID_KEY] === 'string' && stored[BROWSER_ID_KEY].length > 0) {
        return stored[BROWSER_ID_KEY];
      }
    } catch {
      // Fall through and generate a fresh id if session storage is unavailable.
    }
    const id = crypto.randomUUID();
    try {
      await chrome.storage?.session?.set?.({ [BROWSER_ID_KEY]: id });
    } catch {
      // Ignore storage write failures; the in-memory promise still keeps the id stable for this SW lifetime.
    }
    return id;
  })();
  return browserIdPromise;
}
