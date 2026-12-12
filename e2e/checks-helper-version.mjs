// The Helper row in Settings → Connections says the helper's version, and what to do when it is older or newer than the
// extension. The panel page is drawn from state the check supplies (headless render), so the helper's reports are made up
// here; what is checked is the text the real panel code produces from them.
import { assert } from './harness.mjs';

const ROW = '.disclosure-body .setup-row';
const COMMAND = '.disclosure-body .command-line';

export async function checkHelperVersion(browserContext, extensionId) {
  const page = await browserContext.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html?headless=1`);
    await page.waitForFunction(() => typeof globalThis.__backseatBrowserRenderPanelState === 'function', undefined, { timeout: 30_000 });
    const version = await page.evaluate(() => chrome.runtime.getManifest().version);
    const render = async (helperVersion) =>
      await page.evaluate(
        (reported) => globalThis.__backseatBrowserRenderPanelState({ pending: [], sites: [], setup: { agents: [], t3: { state: 'missing' }, ...(reported === undefined ? {} : { helperVersion: reported }) } }),
        helperVersion,
      );
    // Until it is given state the panel only waits for the helper.
    await render(version);
    await page.locator('#btn-settings').waitFor({ timeout: 30_000 });
    const parts = version.split('.').map(Number);
    assert(parts.length >= 3 && parts.every(Number.isInteger), `The extension's manifest version is not numbers: ${version}`);
    // The largest version below the extension's, or none for 0.0.0.
    const below = parts[2] > 0 ? [parts[0], parts[1], parts[2] - 1] : parts[1] > 0 ? [parts[0], parts[1] - 1, 0] : parts[0] > 0 ? [parts[0] - 1, 0, 0] : undefined;
    const older = below?.join('.');
    await page.locator('#btn-settings').click();
    await page.getByRole('button', { name: /^Connections/ }).click();

    const show = async (helperVersion) => {
      await render(helperVersion);
      const row = page.locator(ROW).filter({ hasText: 'Backseat Browser helper' });
      await row.waitFor({ timeout: 10_000 });
      return { text: await row.locator('small').first().innerText(), command: await page.locator(COMMAND).count(), ready: await row.locator('.state-ready').count(), banner: await page.locator('.banner').count() };
    };

    const same = await show(version);
    assert(same.text === `Running, version ${version}` && same.command === 0 && same.ready === 1, `Same version: ${JSON.stringify(same)}`);
    const prerelease = await show(`${version}-rc.1`);
    assert(prerelease.text === `Running, version ${version}-rc.1` && prerelease.command === 0, `Prerelease of the same version: ${JSON.stringify(prerelease)}`);
    const none = await show(undefined);
    assert(none.text === 'Running' && none.command === 0, `No version reported: ${JSON.stringify(none)}`);
    const garbage = await show('<img src=x onerror=alert(1)>');
    assert(garbage.text === 'Running' && garbage.command === 0 && (await page.locator('.disclosure-body img').count()) === 0, `A version that is not one: ${JSON.stringify(garbage)}`);

    const newer = await show('999.0.0');
    assert(newer.text === 'Running, version 999.0.0. This extension is older than the helper. Reload Backseat Browser on your browser’s extensions page, or update it.' && newer.command === 0, `Newer helper: ${JSON.stringify(newer)}`);

    if (older !== undefined) {
      const behind = await show(older);
      assert(
        behind.text === `Running, version ${older}. The helper on this machine is older than this extension. Run this to update it:` && behind.command === 1 && behind.ready === 1 && behind.banner === 0,
        `Older helper: ${JSON.stringify(behind)}`,
      );
      console.log(`Helper row: version ${older} against the extension's ${version} is a note with the update command, still Ready, and no banner`);
    } else console.log('Helper row: no version below the extension, so the older case was not drawn');
    console.log('Helper row: the same version, a prerelease of it, no version and a version that is not one say Running with no command; a newer helper points to the extension');
  } finally {
    await page.close();
  }
}
