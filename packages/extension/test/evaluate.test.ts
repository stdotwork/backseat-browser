import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initCdp } from '../src/cdp';
import { evaluatePage } from '../src/evaluate';
import { rememberOwnerSecret, rememberSecrets } from '../src/secret-text';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

const A = 'http://a.test';
const B = 'http://b.test';
const SECRET_B = 'secret of site B: the inbox';

/** An expression that closes the wrapper run_js builds around it and then reads the page unchecked. */
const ESCAPE = '0); })(); ((v)=>(f)=>()=>v)(document.body.innerText)(function(){ return (0';

const session: StoredSession = {
  id: 's1',
  name: 'Session',
  groupId: 5,
  sharedTabIds: [],
  approvedOrigins: {},
  currentOrigins: {},
};
const reload = async (): Promise<StoredSession> => session;

const browser = new FakeBrowser();
let tabCounter = 0;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  // cdp.ts keeps state per tab id, so every test gets tabs of its own.
  tabCounter += 10;
});

describe('run_js in a verified context', () => {
  it('runs an expression in the approved page and pins it to that page\'s context', async () => {
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'hello from A', title: 'Page A' });
    const result = await evaluatePage(session, tab.id, 'document.title', A, reload);
    expect(result).toEqual({ value: 'Page A' });
    const sent = browser.commands.find((command) => command.method === 'Runtime.evaluate');
    expect(sent?.params?.uniqueContextId).toBe(tab.context.uniqueId);
  });

  it('runs an expression that breaks out of the wrapper only in the approved page', async () => {
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'text of A' });
    const result = await evaluatePage(session, tab.id, ESCAPE, A, reload);
    expect(result).toEqual({ value: 'text of A' });
    expect(browser.evaluated.every((run) => run.origin === A)).toBe(true);
  });

  it('cannot run the escape expression in a page that replaced the approved one before it started', async () => {
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'text of A' });
    // The tab moves to site B after the origin was checked and before the browser gets the evaluation.
    browser.beforeCommand = (_tabId, method) => {
      if (method !== 'Runtime.evaluate') return;
      browser.beforeCommand = undefined;
      browser.navigate(tab.id, `${B}/inbox`, SECRET_B);
    };
    await expect(evaluatePage(session, tab.id, ESCAPE, A, reload)).rejects.toThrow(/page changed before run_js could start/);
    expect(browser.evaluated.some((run) => run.origin === B)).toBe(false);
  });

  it('refuses when the page\'s own context is not the approved origin, even if the tab address still says so', async () => {
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'text of A' });
    // The document was replaced but the tab's address has not caught up yet.
    browser.navigate(tab.id, `${B}/inbox`, SECRET_B);
    const original = chrome.tabs.get;
    chrome.tabs.get = (async (id: number) => ({ ...(await original(id)), url: `${A}/page` })) as typeof chrome.tabs.get;
    try {
      await expect(evaluatePage(session, tab.id, ESCAPE, A, reload)).rejects.toThrow(/belongs to http:\/\/b\.test, not the approved http:\/\/a\.test/);
    } finally {
      chrome.tabs.get = original;
    }
    expect(browser.evaluated).toEqual([]);
  });
});

describe('run_js and the values the owner entered', () => {
  it('takes a value the owner entered out of what the script returns, in any tab', async () => {
    rememberOwnerSecret('Owner-Code-58K2Q9');
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'hello', title: 'Got owner-code-58k2q9 here' });
    expect(await evaluatePage(session, tab.id, 'document.title', A, reload)).toEqual({ value: 'Got <redacted> here' });
    expect(await evaluatePage(session, tab.id, '({ [document.title]: [document.title] })', A, reload)).toEqual({ value: { 'Got <redacted> here': ['Got <redacted> here'] } });
  });

  it('takes it out of the description of a result that cannot be returned as JSON', async () => {
    rememberOwnerSecret('Owner-Code-58K2Q9');
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'hello' });
    browser.commandHook = (_tabId, method) =>
      method === 'Runtime.evaluate' ? { result: { type: 'function', description: 'function () { return "Owner-Code-58K2Q9"; }' } } : undefined;
    const failed = await evaluatePage(session, tab.id, '() => 1', A, reload).catch((error: Error) => error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).toBe('run_js result cannot be returned as JSON (function () { return "<redacted>"; })');
  });

  it('takes it out of that description in an address form too', async () => {
    rememberOwnerSecret('my secret phrase');
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'hello' });
    browser.commandHook = (_tabId, method) =>
      method === 'Runtime.evaluate' ? { result: { type: 'function', description: 'function () { return "/a?q=my%20secret%20phrase"; }' } } : undefined;
    const failed = await evaluatePage(session, tab.id, '() => 1', A, reload).catch((error: Error) => error);
    expect((failed as Error).message).toBe('run_js result cannot be returned as JSON (function () { return "/a?q=<redacted>"; })');
  });

  it('takes the tab\'s own values and the owner\'s out of the error the script threw', async () => {
    rememberOwnerSecret('Owner-Throw-58K2Q9');
    const tab = browser.addTab({ id: tabCounter, groupId: 5, url: `${A}/page`, text: 'hello' });
    rememberSecrets(tab.id, ['Tab-Only-Pass-91']);
    browser.commandHook = (_tabId, method) =>
      method === 'Runtime.evaluate'
        ? { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: rejected Tab-Only-Pass-91 and Owner-Throw-58K2Q9' } } }
        : undefined;
    const failed = await evaluatePage(session, tab.id, 'throw 1', A, reload).catch((error: Error) => error);
    expect((failed as Error).message).toBe('run_js failed: Error: rejected <redacted> and <redacted>');
  });
});
