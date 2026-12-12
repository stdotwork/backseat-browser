import type { AxNode, PageReadResult } from '@backseat-browser/protocol';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeBrowser } from './fake-browser';

const reader = vi.hoisted(() => ({ nodes: [] as AxNode[], reads: 0 }));
vi.mock('../src/page', () => ({
  readTab: async (tabId: number, origin: string, currentTab: () => Promise<chrome.tabs.Tab>): Promise<PageReadResult> => {
    reader.reads += 1;
    const tab = await currentTab();
    if (new URL(tab.url ?? '').origin !== origin) throw new Error('moved');
    return { tab: tabId, title: tab.title ?? '', url: tab.url ?? '', epoch: 0, nodes: reader.nodes };
  },
}));

const { initCdp } = await import('../src/cdp');
const pick = await import('../src/element-pick');
const { loadOwnerSecrets, rememberSecrets } = await import('../src/secret-text');

const browser = new FakeBrowser();
let changes = 0;
let tabCounter = 100;

/** A form as a read leaves it: the password's value already `<redacted>`, the button named. */
const FORM: AxNode[] = [
  { id: '1', role: 'RootWebArea', name: 'Shop', children: ['2'], backendId: 1 },
  { id: '2', role: 'form', name: 'Sign in', children: ['3', '4', '5'], backendId: 2 },
  { id: '3', role: 'textbox', name: 'Email', value: 'ada@example.test', children: [], backendId: 3 },
  { id: '4', role: 'textbox', name: 'Password', props: { password: true }, children: [], backendId: 4 },
  { id: '5', role: 'button', name: 'Add to cart', children: ['6'], backendId: 5 },
  { id: '6', role: 'StaticText', name: 'Add to cart', children: [], backendId: 6 },
];

beforeAll(() => {
  browser.install();
  initCdp();
  pick.initElementPick(() => {
    changes += 1;
  });
  (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = async () => ({ width: 20, height: 10, close: () => undefined });
});

beforeEach(() => {
  browser.reset();
  reader.nodes = FORM;
  reader.reads = 0;
  tabCounter += 1;
});

async function settled(tabId: number): Promise<ReturnType<typeof pick.pickState>> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const state = pick.pickState(tabId);
    if (state.state !== 'capturing') return state;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return pick.pickState(tabId);
}

describe('picking an element', () => {
  it('turns on the browser picker, and the click hands over the element as a read prints it', async () => {
    const tab = browser.addTab({ id: tabCounter, url: 'https://shop.test/cart', title: 'Cart' });
    rememberSecrets(tab.id, ['hunter2-secret']);
    browser.commandHook = (_tabId, method) => {
      if (method === 'DOM.getOuterHTML') return { outerHTML: '<form><input name="email" value="ada@example.test"><input type="password" value="hunter2-secret"><button title="hunter2-secret">Add to cart</button></form>' };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'object-1' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { tag: 'button', selector: 'form > button' } } };
      return undefined;
    };
    expect((await pick.startPick(tab.id, tab.url)).state).toBe('picking');
    const inspect = browser.commands.find((command) => command.method === 'Overlay.setInspectMode');
    expect(inspect?.params?.mode).toBe('searchForNode');
    // Nothing ran in the page: the picker is the browser's, and no expression was evaluated there.
    expect(browser.evaluated).toEqual([]);

    browser.event(tab.id, 'Overlay.inspectNodeRequested', { backendNodeId: 5 });
    const state = await settled(tab.id);
    expect(state.state).toBe('picked');
    if (state.state !== 'picked') return;
    const { element } = state;
    expect(element.label).toBe('button “Add to cart”');
    expect(element.lines).toEqual(['button "Add to cart"']);
    expect(element.selector).toBe('form > button');
    expect(element.tagName).toBe('button');
    expect(element.url).toBe('https://shop.test/cart');
    expect(element.html).not.toContain('hunter2-secret');
    expect(element.html).not.toContain('ada@example.test');
    expect(element.image).toMatchObject({ mimeType: 'image/jpeg', width: 20, height: 10 });
    // The picker was turned off before the element was read.
    expect(browser.commands.filter((command) => command.method === 'Overlay.setInspectMode').at(-1)?.params?.mode).toBe('none');

    // The panel takes it once.
    expect(pick.takePick(tab.id).state).toBe('picked');
    expect(pick.pickState(tab.id).state).toBe('idle');
  });

  it('waits for the owner\'s values kept before a worker restart, so the HTML is cleaned of them too', async () => {
    const tab = browser.addTab({ id: tabCounter, url: 'https://shop.test/cart', title: 'Cart' });
    browser.commandHook = (_tabId, method) => {
      if (method === 'DOM.getOuterHTML') return { outerHTML: '<button title="Owner-Restart-Value-6">Add to cart</button>' };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'object-1' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { tag: 'button', selector: 'button' } } };
      return undefined;
    };
    let loaded: (values: string[]) => void = () => undefined;
    void loadOwnerSecrets(async () => await new Promise<string[]>((resolve) => void (loaded = resolve)));
    await pick.startPick(tab.id, tab.url);
    browser.event(tab.id, 'Overlay.inspectNodeRequested', { backendNodeId: 5 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pick.pickState(tab.id).state).toBe('capturing');
    loaded(['Owner-Restart-Value-6']);
    const state = await settled(tab.id);
    expect(state.state).toBe('picked');
    if (state.state !== 'picked') return;
    expect(state.element.html).not.toContain('Owner-Restart-Value-6');
    expect(state.element.html).toContain('<redacted>');
  });

  it('prints a field as a read does, its secret value redacted', async () => {
    const lines = pick.elementLines(FORM, 2, 'https://shop.test/');
    expect(lines).toEqual(['form "Sign in"', '  textbox "Email" value="ada@example.test"', '  textbox "Password" value=<redacted>', '  button "Add to cart"']);
    expect(lines.join('\n')).not.toMatch(/e\d+ /);
  });

  it('refuses a page no tool may read, and asks nothing of the browser', async () => {
    const tab = browser.addTab({ id: tabCounter, url: 'chrome://settings' });
    await expect(pick.startPick(tab.id, tab.url)).rejects.toThrow(/regular http\(s\) page/);
    const store = browser.addTab({ id: tabCounter + 1000, url: 'https://chromewebstore.google.com/detail/x' });
    await expect(pick.startPick(store.id, store.url)).rejects.toThrow(/Chrome Web Store/);
    expect(browser.commands).toEqual([]);
  });

  it('stops on Escape in the page, on a cancel and on a new document', async () => {
    const tab = browser.addTab({ id: tabCounter, url: 'https://shop.test/' });
    await pick.startPick(tab.id, tab.url);
    browser.event(tab.id, 'Overlay.inspectModeCanceled', {});
    expect(pick.pickState(tab.id).state).toBe('idle');

    await pick.startPick(tab.id, tab.url);
    const before = changes;
    expect((await pick.cancelPick(tab.id)).state).toBe('idle');
    expect(changes).toBeGreaterThan(before);
    expect(browser.commands.at(-2)?.params?.mode).toBe('none');
  });

  it('fails a pick outside what a read keeps, such as a frame of another site', async () => {
    const tab = browser.addTab({ id: tabCounter, url: 'https://shop.test/' });
    browser.commandHook = (_tabId, method) => (method === 'Accessibility.getPartialAXTree' ? { nodes: [{ nodeId: '90', backendDOMNodeId: 90 }] } : undefined);
    await pick.startPick(tab.id, tab.url);
    browser.event(tab.id, 'Overlay.inspectNodeRequested', { backendNodeId: 90 });
    const state = await settled(tab.id);
    expect(state.state).toBe('failed');
    expect(browser.commands.some((command) => command.method === 'DOM.getOuterHTML')).toBe(false);
  });

  it('reads a span inside a button as the button', async () => {
    const tab = browser.addTab({ id: tabCounter, url: 'https://shop.test/' });
    browser.commandHook = (_tabId, method) =>
      method === 'Accessibility.getPartialAXTree'
        ? { nodes: [{ nodeId: '77', backendDOMNodeId: 77, parentId: '5' }, { nodeId: '5', backendDOMNodeId: 5, parentId: '2' }] }
        : method === 'DOM.getOuterHTML'
          ? { outerHTML: '<span>Add</span>' }
          : undefined;
    await pick.startPick(tab.id, tab.url);
    browser.event(tab.id, 'Overlay.inspectNodeRequested', { backendNodeId: 77 });
    const state = await settled(tab.id);
    expect(state.state === 'picked' ? state.element.label : state).toBe('button “Add to cart”');
  });
});

describe('the outer HTML', () => {
  it('drops every input value and textarea text, quoted or not', () => {
    expect(pick.withoutFieldValues('<input type=text value=abc data-x="1"><INPUT VALUE=\'q > r\' name=n><textarea name=t>secret text</textarea><p>keep</p>')).toBe(
      '<input type=text data-x="1"><INPUT name=n><textarea name=t></textarea><p>keep</p>',
    );
  });

  it('takes out known secrets and cuts to the limit', () => {
    const html = `<div title="pw-12345">${'x'.repeat(3_000)}</div>`;
    const cleaned = pick.cleanHtml(html, (text) => text.replaceAll('pw-12345', '<redacted>'));
    expect(cleaned).not.toContain('pw-12345');
    expect(cleaned.length).toBe(pick.HTML_MAX);
    expect(cleaned.endsWith('…')).toBe(true);
  });
});

describe('the crop', () => {
  it('keeps to the viewport and adds the scroll offset', () => {
    expect(pick.cropRect([10, 20, 110, 20, 110, 60, 10, 60], { cssLayoutViewport: { pageX: 0, pageY: 500 }, cssVisualViewport: { clientWidth: 800, clientHeight: 600 } })).toEqual({
      x: 4,
      y: 514,
      width: 112,
      height: 52,
    });
    expect(pick.cropRect([0, 700, 10, 700, 10, 720, 0, 720], { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } })).toBeUndefined();
  });
});

describe('the label and lines', () => {
  it('names the element by role and name, and by tag when it has no role', () => {
    expect(pick.elementLabel({ role: 'link', name: 'Docs [beta]' }, 'a')).toBe('link “Docs (beta)”');
    expect(pick.elementLabel({ role: 'generic', name: '' }, 'div')).toBe('div');
  });

  it('takes refs out of a line', () => {
    expect(pick.withoutRefs('e12 button "Buy"')).toBe('button "Buy"');
    expect(pick.withoutRefs('"See [docs](e3) and [more](e4 → /more)"')).toBe('"See [docs] and [more](/more)"');
  });
});
