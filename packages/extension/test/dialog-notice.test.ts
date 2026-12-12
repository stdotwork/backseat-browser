import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DialogOpenError, dialogNotice, ensureAttached, initCdp, openDialog } from '../src/cdp';
import { readPage } from '../src/page';
import { rememberOwnerSecret, rememberSecrets } from '../src/secret-text';
import type { StoredSession } from '../src/sessions';
import { FakeBrowser } from './fake-browser';

const A = 'http://a.test';
const session: StoredSession = { id: 's1', name: 'Session', groupId: 5, sharedTabIds: [], approvedOrigins: {}, currentOrigins: {} };
const reload = async (): Promise<StoredSession> => session;

const browser = new FakeBrowser();
let tabId = 600;

beforeAll(() => {
  browser.install();
  initCdp();
});

beforeEach(() => {
  browser.reset();
  // cdp.ts keeps state per tab id, so every test gets a tab of its own.
  tabId += 10;
  browser.addTab({ id: tabId, groupId: 5, url: `${A}/login`, title: 'Login' });
});

/** The page alerts `message` and the agent then reads the tab: the error `read` gives. */
async function readWithAlert(message: string): Promise<Error> {
  await ensureAttached(tabId);
  browser.reportMainDocument(tabId, `loader-${tabId}`);
  browser.openDialog(tabId, message);
  const failed = await readPage(session, tabId, A, reload).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(DialogOpenError);
  return failed as Error;
}

describe('the notice of an open dialog', () => {
  it('has a value the owner entered taken out of the message as written, not as JSON quotes it', async () => {
    await rememberOwnerSecret('p@ss"w0rd');
    const failed = await readWithAlert('Wrong password p@ss"w0rd, try again');
    expect(failed.message).toContain('waiting on a JavaScript alert: "Wrong password <redacted>, try again"');
    expect(failed.message).not.toContain('w0rd');
  });

  it('has a value the tab remembered taken out, in the error of a read that finds the dialog open', async () => {
    rememberSecrets(tabId, ['Tab-Only-Pass-91']);
    const failed = await readWithAlert('Saved Tab-Only-Pass-91 for you');
    expect(failed.message).toContain('"Saved <redacted> for you"');
    expect(failed.message).not.toContain('Pass-91');
  });

  it('has the owner\'s value taken out in an address form too', async () => {
    await rememberOwnerSecret('my secret phrase');
    const failed = await readWithAlert('Go to /a?q=my%20secret%20phrase now');
    expect(failed.message).toContain('"Go to /a?q=<redacted> now"');
  });

  it('leaves no piece of a value the 300-character cut would have split', async () => {
    await rememberOwnerSecret('Cut-Owner-Value-4711');
    await ensureAttached(tabId);
    browser.reportMainDocument(tabId, `loader-${tabId}`);
    browser.openDialog(tabId, `${'x'.repeat(280)}Cut-Owner-Value-4711 and more`);
    const dialog = openDialog(tabId);
    expect(dialog).toBeDefined();
    const notice = dialogNotice(tabId, dialog as NonNullable<typeof dialog>);
    expect(notice).not.toContain('Cut-');
    expect(notice).toContain('<redacted>');
  });
});
