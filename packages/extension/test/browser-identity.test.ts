import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('browser identity', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('detects Brave via navigator.brave, and Edge, Vivaldi, Opera, Chrome, or Chromium fallback', async () => {
    const { detectBrowserName } = await import('../src/browser-identity');
    expect(detectBrowserName({ userAgent: 'Mozilla/5.0 Chrome/130.0.0.0', brave: { isBrave: async () => true } })).toBe('Brave');
    expect(detectBrowserName({ userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Edg/130.0.0.0' })).toBe('Edge');
    expect(detectBrowserName({ userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Vivaldi/7.0' })).toBe('Vivaldi');
    expect(detectBrowserName({ userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 OPR/114.0.0.0' })).toBe('Opera');
    expect(detectBrowserName({ userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36' })).toBe('Chrome');
    expect(detectBrowserName({ userAgent: 'Mozilla/5.0' })).toBe('Chromium');
  });

  it('persists browserId in chrome.storage.session across service worker restarts', async () => {
    const data: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        session: {
          get: async (key: string) => ({ [key]: data[key] }),
          set: async (values: Record<string, unknown>) => Object.assign(data, values),
        },
      },
    });
    const first = await import('../src/browser-identity');
    const id1 = await first.resolveBrowserId();
    expect(id1).toMatch(/^[0-9a-f-]{36}$/i);

    // Simulate a service worker restart: module state resets, session storage remains.
    vi.resetModules();
    const second = await import('../src/browser-identity');
    const id2 = await second.resolveBrowserId();
    expect(id2).toBe(id1);
  });
});
