// The panel's layout as people see it: every check here measures visible ink (SVG strokes and fills, text glyphs from
// the font's own metrics, painted boxes; see ./ink.mjs), never padding boxes, on each screen at 320, 360 and 400 px in
// light and dark. It fails when
// - a bar's (or the composer row's) first and last controls sit at different ink distances from its edges,
// - the composer's send circle is not as far from the frame's foot as the row's controls are from its sides,
// - the composer's controls are not one size, or their ink (and the model chip's logo and words) is off one centre line,
// - the composer's text does not start on the first control's ink,
// - the composer's controls are not in the order paperclip, Pick element, model chip, mic, then Stop and Send,
// - a picked element's chip (`elementChipProblems`) is not one 24 px line with its picture and words on one centre line
//   inside the row of chips, or makes the panel scroll sideways,
// - the new-thread hero's project line is off the heading's centre,
// - the icon glyphs of one bar, or of the composer row, are drawn at different sizes or stroke weights,
// - a screen's top bar is not the panel's one bar (`[data-bar]`, Bar in Frame.tsx), or the bars of the screens it walks
//   differ from each other at one width and scheme: in height, in where their first and last ink sit, in their icons'
//   size and stroke weight, in where the thread toggle's ink sits, or in where the breadcrumb's text sits,
// by more than 1 px (0.25 px for stroke weights); and when
// - a card whose agent chose its own name (`checkNamedCards`: blank fillers, a right-to-left override, an imitation of the
//   card's own words, wide characters, a long act) does not read as expected, has its site outside the card or its ask
//   line, under something, or scrolled out of view, shows the name on more than one line or is over `CARD_MAX` tall;
// - the theme sheet does not open on the colour scheme in force, in the panel's own palette (see `themeSheetProblems`), or
// - an approval card (a browser prompt or a T3 approval) is more than 160 px tall, its answers are not on one row of
//   one-line buttons inside the card, or a card on the new-thread screen moves the hero or the composer or covers it; a
//   card asking the owner for a value (`fill` with `secret`) is held to the same, with Decline and Fill as its two answers
//   and its masked input 28 px tall on their row, inside the card; an open More menu on such a card must stay inside the
//   panel's viewport (`moreMenuProblems`: no edge of its box outside it, and it is opaque and on top);
// - the new-thread screen's setup card (helper missing) or Connect row (T3 Code running, not connected) is not in the
//   composer's column above it and below the heading, cuts off any of its content, is over 260 px tall, or, for the
//   Connect row, is more than one line or 42 px;
// - the owner's "I'm using this tab" control (and "Hand back") is not one whole line of a tab chip's height with its
//   icon and words on one centre line, or a chip or a chip's note runs out of the row of tab chips (`ownerChipProblems`);
// - the new-thread heading sits at different heights on the states it walks at one width and scheme (direct, a draft
//   that wraps, the setup card with and without a draft, the Connect row, T3 with no project, with a project, with its
//   picker open and reconnecting with the banner) by more than 1 px, or asks anything but T3's two questions: "What
//   should we build?" in a project and "What should we work on?" everywhere else.
// - a reply's code blocks and table (`codeBlocks`): the page, the thread or the reply scrolls sideways, a block's copy
//   button is not inside the block, a block in a language the panel knows is drawn in fewer than three colours or in
//   its own background colour, its long line does not scroll inside the block, the same block is drawn in the same
//   colours in light and in dark, or the table is wider than the reply or does not scroll inside its own box.
import { dirname, join } from 'node:path';

import { assert, panelRequest, sleep } from './harness.mjs';
import { pickElement } from './checks-element-pick.mjs';
import { installInkSource } from './ink.mjs';

const WIDTHS = [320, 360, 400];
const SCHEMES = ['light', 'dark'];
const TOLERANCE = 1;
const CARD_MAX = 160;const ANSWER_HEIGHT = 28;
/**
 * The tallest the new-thread screen's setup card may be, and the Connect row. The card is tallest at 320 px with the test
 * build's install command, which wraps to five lines there (246 px measured); the product's command is one line.
 */
const SETUP_CARD_MAX = 260;
const CONNECT_ROW_MAX = 42;

const COMPOSER_ORDER = 'the paperclip, Pick element, the model chip, the mic, then Stop and Send';
/** Where a composer control stands in the row, by its name as `measure` gives it; -1 for one the row should not have. */
function composerRank(name) {
  if (name === 'Attach files') return 0;
  if (name === 'Pick element' || name === 'Stop picking') return 1;
  if (/(^|\s)(picker|model-chip)(\s|$)/.test(name)) return 2;
  if (/voice input|Voice input|mic/.test(name)) return 3;
  if (name === 'Stop') return 4;
  if (name === 'Send' || name === 'Queue message') return 5;
  return -1;
}

/**
 * A picked element's chip among the composer's chips: one line of the chips' 24 px, its picture or icon and its words on one
 * centre line, inside the row, its name cut with an ellipsis rather than pushing the row wider.
 */
export async function elementChipProblems(page, where) {
  await page.evaluate(installInkSource());
  const found = await page.evaluate(() => {
    const row = document.querySelector('.composer-chips');
    const chips = [...document.querySelectorAll('.composer-chips [data-element-chip]')];
    if (row === null || chips.length === 0) return null;
    const style = getComputedStyle(row);
    const box = row.getBoundingClientRect();
    const inner = { left: box.left + Number.parseFloat(style.paddingLeft), right: box.right - Number.parseFloat(style.paddingRight) };
    return {
      inner,
      sideways: document.documentElement.scrollWidth > window.innerWidth,
      chips: chips.map((chip) => {
        const rect = chip.getBoundingClientRect();
        const words = chip.querySelector('.file-chip-name');
        const picture = window.__ink(chip.querySelector('img, svg'));
        const text = window.__ink(words);
        return {
          name: words.textContent,
          height: Math.round(rect.height * 10) / 10,
          left: rect.left,
          right: rect.right,
          lines: words.getClientRects().length,
          centres: picture === null || text === null ? null : [(picture.top + picture.bottom) / 2, (text.top + text.bottom) / 2],
        };
      }),
    };
  });
  if (found === null) return [`${where}: no picked element among the composer's chips`];
  const out = [];
  if (found.sideways) out.push(`${where}: the panel scrolls sideways with a picked element`);
  for (const chip of found.chips) {
    if (Math.abs(chip.height - 24) > TOLERANCE) out.push(`${where}: the chip "${chip.name}" is ${chip.height} px tall, not 24`);
    if (chip.lines !== 1) out.push(`${where}: the chip "${chip.name}" takes ${chip.lines} lines`);
    if (chip.left < found.inner.left - 0.5 || chip.right > found.inner.right + 0.5) out.push(`${where}: the chip "${chip.name}" runs outside the row (${fixed(chip.left)}–${fixed(chip.right)} in ${fixed(found.inner.left)}–${fixed(found.inner.right)})`);
    if (chip.centres === null) out.push(`${where}: the chip "${chip.name}" has no picture or words to measure`);
    else if (Math.abs(chip.centres[0] - chip.centres[1]) > TOLERANCE) out.push(`${where}: the chip "${chip.name}" has its picture at ${fixed(chip.centres[0])} and its words at ${fixed(chip.centres[1])}`);
  }
  return out;
}

/** Measures every bar, the composer and the hero on the page as it stands. */
async function measure(page) {
  await page.evaluate(installInkSource());
  return await page.evaluate(() => {
    const shown = (element) => element !== null && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const controlsOf = (row) =>
      [...row.children]
        .filter((child) => shown(child) && !child.classList.contains('popover'))
        .map((child) => ({ element: child, ink: window.__ink(child) }))
        .filter((entry) => entry.ink !== null);
    const name = (element) => element.getAttribute('aria-label') ?? element.className ?? element.tagName;
    const result = { bars: [], composer: null, hero: null, heading: null, approvals: [] };
    // Every approval card: its ink height, and whether its answers stand on one row of one-line buttons inside it.
    for (const card of document.querySelectorAll('.approval-card')) {
      if (!shown(card)) continue;
      const ink = window.__ink(card);
      const box = card.getBoundingClientRect();
      const row = card.querySelector('.approval-actions');
      const buttons = [...card.querySelectorAll('.answer-btn')].filter(shown).map((button) => button.getBoundingClientRect());
      const input = card.querySelector('.approval-secret');
      const inputBox = input === null ? null : input.getBoundingClientRect();
      result.approvals.push({
        kind: card.classList.contains('inline') ? 'inline' : 'dock',
        // A request for a value only the owner enters: its masked input's height and how far it runs past the card.
        // A question whether a session is a T3 thread: No and Yes, and no More.
        confirm: card.closest('[data-confirm-id]') !== null,
        secret: inputBox === null ? null : { height: Math.round(inputBox.height * 10) / 10, overflow: Math.max(inputBox.right - (box.right - Number.parseFloat(getComputedStyle(card).paddingRight)), (box.left + Number.parseFloat(getComputedStyle(card).paddingLeft)) - inputBox.left) },
        height: ink === null ? 0 : Math.round((ink.bottom - ink.top) * 10) / 10,
        buttons: buttons.length,
        tops: buttons.map((rect) => Math.round(rect.top * 10) / 10),
        heights: buttons.map((rect) => Math.round(rect.height * 10) / 10),
        // How much of the ask line (who, what and the site) is scrolled out of view.
        askHidden: (() => {
          const ask = card.querySelector('.approval-ask');
          return ask === null ? 0 : ask.scrollHeight - ask.clientHeight;
        })(),
        overflow: Math.max(row === null ? 0 : row.scrollWidth - row.clientWidth, buttons.length === 0 ? 0 : buttons.at(-1).right - (box.right - Number.parseFloat(getComputedStyle(card).paddingRight))),
      });
    }
    // Every header, so a screen that draws its own instead of the panel's one bar is caught.
    for (const bar of document.querySelectorAll('header, [data-bar]')) {
      if (!shown(bar) || bar.closest('.composer, .popover') !== null) continue;
      const frame = bar.getBoundingClientRect();
      const controls = controlsOf(bar);
      if (controls.length === 0) continue;
      const first = controls[0];
      const last = controls.at(-1);
      // The glyph of each icon a control carries directly (a button's or the search field's icon), at its drawn size and stroke.
      const svgs = controls.map(({ element }) => (element.matches('button, label') ? element.querySelector(':scope > svg') : null)).filter((svg) => svg !== null);
      const glyphs = svgs.map((svg) => {
        const rect = svg.getBoundingClientRect();
        return Math.round(Math.max(rect.width, rect.height) * 10) / 10;
      });
      const strokes = svgs
        .map((svg) => {
          const style = getComputedStyle(svg.querySelector('path, line, polyline, rect, circle') ?? svg);
          return style.stroke === 'none' ? null : Math.round(Number.parseFloat(style.strokeWidth) * (svg.getScreenCTM()?.a ?? 1) * 100) / 100;
        })
        .filter((stroke) => stroke !== null);
      const boxes = controls.filter(({ element }) => element.matches('button, label')).map(({ element }) => element.getBoundingClientRect());
      const toggle = bar.querySelector(':scope > #btn-threads');
      const crumbs = bar.querySelector(':scope > .crumbs');
      const toggleInk = toggle === null ? null : window.__ink(toggle.querySelector('svg') ?? toggle);
      const crumbInk = crumbs === null ? null : window.__ink(crumbs);
      result.bars.push({
        bar: bar.className || bar.tagName.toLowerCase(),
        unified: bar.hasAttribute('data-bar'),
        first: name(first.element),
        last: name(last.element),
        height: Math.round(frame.height * 10) / 10,
        left: first.ink.left - frame.left,
        right: frame.right - last.ink.right,
        glyphs,
        strokes,
        heights: boxes.map((rect) => Math.round(rect.height * 10) / 10),
        centres: boxes.map((rect) => Math.round((rect.top + rect.height / 2) * 10) / 10),
        toggle: toggleInk === null ? null : toggleInk.left - frame.left,
        crumbLeft: crumbInk === null ? null : crumbInk.left - frame.left,
        // The crumb's text stands on its baseline (the ink's foot, see ink.mjs), measured from the bar's top.
        crumbBaseline: crumbInk === null ? null : crumbInk.bottom - frame.top,
      });
    }
    const form = document.querySelector('.composer');
    const row = document.querySelector('.composer-row');
    if (shown(form) && shown(row)) {
      const frame = form.getBoundingClientRect();
      // A picker is measured by its chip: its menu, open or not, floats over the row and is not part of it.
      const sizer = (element) => element.querySelector(':scope > .model-chip') ?? element;
      const controls = controlsOf(row).map(({ element }) => ({ element, ink: window.__ink(sizer(element)) })).filter((entry) => entry.ink !== null);
      const input = form.querySelector('.composer-input');
      // Each control's own glyph, at its drawn size and stroke weight: the icons, the send arrow and the model's logo.
      const glyphs = controls
        .map(({ element }) => element.querySelector('svg'))
        .filter((svg) => svg !== null)
        .map((svg) => {
          const line = svg.querySelector('path[stroke], path, line, polyline');
          const stroke = getComputedStyle(line ?? svg).strokeWidth;
          const strokeOn = getComputedStyle(line ?? svg).stroke !== 'none';
          return {
            size: Math.round(svg.getBoundingClientRect().width * 10) / 10,
            stroke: strokeOn ? Math.round(Number.parseFloat(stroke) * (svg.getScreenCTM()?.a ?? 1) * 100) / 100 : null,
          };
        });
      // The chip's own parts (its logo and its words) on the row's line too.
      const chip = row.querySelector('.model-chip');
      const parts = chip === null ? [] : [...chip.children].filter(shown).map((part) => window.__ink(part)).filter((ink) => ink !== null);
      result.composer = {
        controls: controls.map(({ element }) => name(element)),
        left: controls[0].ink.left - frame.left,
        right: frame.right - controls.at(-1).ink.right,
        foot: frame.bottom - controls.at(-1).ink.bottom,
        centres: [...controls.map(({ ink }) => (ink.top + ink.bottom) / 2), ...parts.map((ink) => (ink.top + ink.bottom) / 2)].map((value) => Math.round(value * 10) / 10),
        heights: controls.map(({ element }) => Math.round(sizer(element).getBoundingClientRect().height * 10) / 10),
        text: input === null ? null : window.__ink(input)?.left - frame.left,
        glyphs: glyphs.map((glyph) => glyph.size),
        strokes: glyphs.map((glyph) => glyph.stroke).filter((stroke) => stroke !== null),
      };
    }
    const heading = document.querySelector('.hero h1');
    const line = document.querySelector('.hero .hero-picker > button');
    if (shown(heading)) result.heading = { text: heading.textContent, top: heading.getBoundingClientRect().top };
    if (shown(heading) && shown(line)) {
      const a = window.__ink(heading);
      const b = window.__ink(line);
      result.hero = { heading: heading.textContent, line: line.textContent, headingCentre: (a.left + a.right) / 2, lineCentre: (b.left + b.right) / 2 };
    }
    return result;
  });
}

const fixed = (value) => (typeof value === 'number' ? value.toFixed(1) : String(value));
const spread = (values) => (values.length === 0 ? 0 : Math.max(...values) - Math.min(...values));

/** What is wrong on this screen, one line each. */
function problems(screen, found) {
  const out = [];
  for (const bar of found.bars) {
    const where = `${screen}: bar .${bar.bar.split(' ')[0]}`;
    if (!bar.unified) out.push(`${where}: a top bar that is not the panel's one bar ([data-bar])`);
    if (spread(bar.strokes) > 0.25) out.push(`${where}: icon strokes of ${bar.strokes.join(' / ')} px`);
    if (Math.abs(bar.left - bar.right) > TOLERANCE) out.push(`${where}: ink insets ${fixed(bar.left)} (${bar.first}) vs ${fixed(bar.right)} (${bar.last}) px`);
    if (spread(bar.glyphs) > TOLERANCE) out.push(`${where}: icon glyphs of ${bar.glyphs.join(' / ')} px`);
    if (spread(bar.heights) > TOLERANCE) out.push(`${where}: control heights ${bar.heights.join(' / ')} px`);
    if (spread(bar.centres) > TOLERANCE) out.push(`${where}: control centres ${bar.centres.join(' / ')}`);
  }
  if (found.composer !== null) {
    const { composer } = found;
    const where = `${screen}: composer`;
    if (Math.abs(composer.left - composer.right) > TOLERANCE) out.push(`${where}: ink insets ${fixed(composer.left)} (${composer.controls[0]}) vs ${fixed(composer.right)} (${composer.controls.at(-1)}) px`);
    if (Math.abs(composer.foot - composer.right) > TOLERANCE) out.push(`${where}: ${composer.controls.at(-1)} ${fixed(composer.foot)} px from the foot, ${fixed(composer.right)} px from the side`);
    if (spread(composer.centres) > TOLERANCE) out.push(`${where}: ink centres ${composer.centres.join(' / ')} (${composer.controls.join(', ')}, then the chip's logo and words)`);
    if (spread(composer.heights) > TOLERANCE) out.push(`${where}: control heights ${composer.heights.join(' / ')} px`);
    if (composer.text !== null && Math.abs(composer.text - composer.left) > TOLERANCE) out.push(`${where}: text starts at ${fixed(composer.text)} px, the first control's ink at ${fixed(composer.left)} px`);
    if (spread(composer.glyphs) > TOLERANCE) out.push(`${where}: glyphs of ${composer.glyphs.join(' / ')} px`);
    const ranks = composer.controls.map(composerRank);
    if (ranks.some((rank, index) => rank < 0 || (index > 0 && rank < ranks[index - 1]))) out.push(`${where}: controls in the order ${composer.controls.join(', ')}; expected ${COMPOSER_ORDER}`);
    if (spread(composer.strokes) > 0.25) out.push(`${where}: glyph strokes of ${composer.strokes.join(' / ')} px`);
  }
  for (const [index, card] of found.approvals.entries()) {
    const where = `${screen}: ${card.kind} approval card ${index + 1}`;
    if (card.height > CARD_MAX) out.push(`${where}: ${fixed(card.height)} px tall, over ${CARD_MAX}`);
    if (card.secret === null && !card.confirm && card.buttons !== 3) out.push(`${where}: ${card.buttons} answer buttons, expected Decline, the primary answer and More`);
    if (card.confirm && card.buttons !== 2) out.push(`${where}: ${card.buttons} answer buttons, expected No and Yes`);
    if (card.secret !== null && card.buttons !== 2) out.push(`${where}: ${card.buttons} answer buttons, expected Decline and Fill`);
    if (card.secret !== null && Math.abs(card.secret.height - ANSWER_HEIGHT) > TOLERANCE) out.push(`${where}: its masked input is ${card.secret.height} px tall, not ${ANSWER_HEIGHT}`);
    if (card.secret !== null && card.secret.overflow > 0.5) out.push(`${where}: its masked input runs ${fixed(card.secret.overflow)} px past the card`);
    if (spread(card.tops) > TOLERANCE) out.push(`${where}: answers on more than one row (tops ${card.tops.join(' / ')})`);
    if (card.heights.some((height) => Math.abs(height - ANSWER_HEIGHT) > TOLERANCE)) out.push(`${where}: answer heights ${card.heights.join(' / ')} px, a label wrapped`);
    if (card.overflow > 0.5) out.push(`${where}: answers run ${fixed(card.overflow)} px past the card`);
  }
  if (found.hero !== null && Math.abs(found.hero.headingCentre - found.hero.lineCentre) > TOLERANCE) {
    out.push(`${screen}: "${found.hero.line}" ink centre ${fixed(found.hero.lineCentre)} vs heading "${found.hero.heading}" ${fixed(found.hero.headingCentre)}`);
  }
  return out;
}

/** What is wrong with the page as it stands, at its current width and scheme. */
export async function layoutProblems(page, screen) {
  return problems(screen, await measure(page));
}

/**
 * The bars of every screen walked, at one width and scheme, against each other: one height, first and last ink at the
 * same insets, one icon size and stroke weight, the thread toggle's ink in one place, and the breadcrumb's text in one
 * place (its left edge after the toggle, or at the inset where a bar has none, and one baseline for all).
 */
function barProblems(where, bars) {
  const out = [];
  const across = (label, values, tolerance = TOLERANCE) => {
    const present = values.filter((entry) => entry.value !== null && entry.value !== undefined);
    if (spread(present.map((entry) => entry.value)) > tolerance) out.push(`${where}: bars differ in ${label}: ${present.map((entry) => `${entry.screen} ${fixed(entry.value)}`).join(', ')}`);
  };
  across('height', bars.map(({ screen, bar }) => ({ screen, value: bar.height })));
  across('first ink inset', bars.map(({ screen, bar }) => ({ screen, value: bar.left })));
  across('last ink inset', bars.map(({ screen, bar }) => ({ screen, value: bar.right })));
  across('icon size', bars.flatMap(({ screen, bar }) => bar.glyphs.map((value) => ({ screen, value }))));
  across('icon stroke', bars.flatMap(({ screen, bar }) => bar.strokes.map((value) => ({ screen, value }))), 0.25);
  across('thread toggle ink', bars.map(({ screen, bar }) => ({ screen, value: bar.toggle })));
  across('breadcrumb start after the toggle', bars.filter(({ bar }) => bar.toggle !== null).map(({ screen, bar }) => ({ screen, value: bar.crumbLeft })));
  across('breadcrumb start without a toggle', bars.filter(({ bar }) => bar.toggle === null).map(({ screen, bar }) => ({ screen, value: bar.crumbLeft })));
  across('breadcrumb baseline', bars.map(({ screen, bar }) => ({ screen, value: bar.crumbBaseline })));
  return out;
}

/** The roles the panel draws its surfaces, lines and text with; a sheet that opens in another palette has changed one. */
const SHEET_ROLES = ['--app-theme-canvas', '--app-theme-surface', '--app-theme-surface-raised', '--app-theme-border', '--app-theme-text', '--app-theme-muted-foreground', '--app-theme-message-action'];

/**
 * The theme sheet, opened in each colour scheme from Settings: it opens on that scheme (its Light or Dark tab is the one
 * picked, and the page is drawn in that scheme), and it opens in the panel's own palette, so none of the panel's roles
 * differ from a moment before and its fields are painted with the panel's surface and border, not a tint of their own.
 * Picking the other scheme's tab then draws that scheme, which is the preview, and picking the first again restores it.
 */
async function themeSheetProblems(page) {
  const out = [];
  const roles = async () =>
    await page.evaluate((names) => {
      const probe = document.createElement('div');
      document.body.append(probe);
      const resolve = (css) => {
        probe.style.background = css;
        return getComputedStyle(probe).backgroundColor;
      };
      const values = Object.fromEntries(names.map((name) => [name, resolve(`var(${name})`)]));
      probe.remove();
      return { values, dark: document.documentElement.classList.contains('dark') };
    }, SHEET_ROLES);
  await page.setViewportSize({ width: 360, height: 800 });
  for (const scheme of SCHEMES) {
    const where = `theme sheet in ${scheme}`;
    await page.emulateMedia({ colorScheme: scheme });
    await sleep(200);
    const before = await roles();
    await page.locator('.theme-trigger').click();
    await page.locator('.theme-popover').getByRole('button', { name: 'Create theme' }).click();
    await page.locator('.sheet [data-bar]').waitFor();
    await sleep(200);
    const label = scheme === 'dark' ? 'Dark' : 'Light';
    const checked = await page.locator('.sheet [role="radio"][aria-checked="true"]').allInnerTexts();
    if (checked.length !== 1 || checked[0].trim() !== label) out.push(`${where}: opens on the ${checked.join('/') || 'no'} tab, expected ${label}`);
    const opened = await roles();
    if (opened.dark !== (scheme === 'dark')) out.push(`${where}: the page is drawn ${opened.dark ? 'dark' : 'light'}`);
    for (const name of SHEET_ROLES) if (opened.values[name] !== before.values[name]) out.push(`${where}: ${name} ${before.values[name]} before, ${opened.values[name]} once it opens`);
    // Its fields and its page use the panel's own roles: the field's fill is the surface, its edge the border, the sheet the canvas.
    const painted = await page.evaluate(() => {
      const probe = document.createElement('div');
      document.body.append(probe);
      const resolve = (css) => {
        probe.style.background = css;
        return getComputedStyle(probe).backgroundColor;
      };
      const field = getComputedStyle(document.querySelector('.sheet .field input'));
      const result = { field: field.backgroundColor, fieldWant: resolve('var(--surface)'), edge: field.borderTopColor, edgeWant: resolve('var(--line)'), sheet: getComputedStyle(document.querySelector('.sheet')).backgroundColor, sheetWant: resolve('var(--bg)') };
      probe.remove();
      return result;
    });
    if (painted.field !== painted.fieldWant) out.push(`${where}: its fields are ${painted.field}, not the panel's surface ${painted.fieldWant}`);
    if (painted.edge !== painted.edgeWant) out.push(`${where}: its fields' edge is ${painted.edge}, not the panel's border ${painted.edgeWant}`);
    if (painted.sheet !== painted.sheetWant) out.push(`${where}: the sheet is ${painted.sheet}, not the panel's canvas ${painted.sheetWant}`);
    // The other tab previews the other scheme, and the first tab brings this one back.
    const other = scheme === 'dark' ? 'Light' : 'Dark';
    await page.locator('.sheet [role="radio"]').filter({ hasText: other }).click();
    await sleep(150);
    if ((await roles()).dark !== (scheme !== 'dark')) out.push(`${where}: the ${other} tab does not draw ${other.toLowerCase()}`);
    await page.locator('.sheet [role="radio"]').filter({ hasText: label }).click();
    await sleep(150);
    const back = await roles();
    for (const name of SHEET_ROLES) if (back.values[name] !== before.values[name]) out.push(`${where}: back on the ${label} tab ${name} is ${back.values[name]}, not ${before.values[name]}`);
    await page.locator('.sheet [data-bar]').getByRole('button', { name: 'Close' }).click();
    await sleep(150);
    const after = await roles();
    for (const name of SHEET_ROLES) if (after.values[name] !== before.values[name]) out.push(`${where}: after closing, ${name} is ${after.values[name]}, not ${before.values[name]}`);
  }
  return out;
}

/**
 * The new-thread screen's setup card and Connect row: the kinds expected and no others, each in the composer's column and
 * above it, clear of the heading, nothing in it cut off or scrolled sideways; the card at most SETUP_CARD_MAX px tall, and
 * the Connect row one line of text with its button on that line, at most CONNECT_ROW_MAX px.
 */
async function setupCardProblems(page, where, kinds) {
  const out = [];
  const found = await page.evaluate(() => {
    const rect = (element) => {
      const box = element?.getBoundingClientRect();
      return box === undefined ? null : { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height };
    };
    const composer = rect(document.querySelector('.composer'));
    const heading = rect(document.querySelector('.hero h1'));
    const cards = [...document.querySelectorAll('.setup-card')].map((card) => {
      const line = card.querySelector('.setup-card-line');
      const button = card.querySelector('button');
      return {
        kind: card.classList.contains('connect-row') ? 'connect' : 'helper',
        box: rect(card),
        cut: [card, ...card.querySelectorAll('*')].some((element) => element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX !== 'visible' && element !== line),
        lineRects: line === null ? 0 : line.getClientRects().length,
        lineCut: line === null ? false : line.scrollWidth > line.clientWidth + 1,
        button: rect(button),
        lineBox: rect(line),
      };
    });
    return { composer, heading, cards };
  });
  const got = found.cards.map((card) => card.kind);
  if (JSON.stringify(got) !== JSON.stringify(kinds)) out.push(`${where}: setup cards ${got.join(', ') || 'none'}, expected ${kinds.join(', ')}`);
  for (const card of found.cards) {
    const name = `${where}: the ${card.kind === 'connect' ? 'Connect row' : 'setup card'}`;
    if (found.composer !== null) {
      if (Math.abs(card.box.left - found.composer.left) > TOLERANCE || Math.abs(card.box.right - found.composer.right) > TOLERANCE) out.push(`${name} spans ${fixed(card.box.left)}–${fixed(card.box.right)}, the composer ${fixed(found.composer.left)}–${fixed(found.composer.right)}`);
      if (card.box.bottom > found.composer.top + 0.5) out.push(`${name} reaches ${fixed(card.box.bottom)}, over the composer at ${fixed(found.composer.top)}`);
    }
    if (found.heading !== null && card.box.top < found.heading.bottom - 0.5) out.push(`${name} starts at ${fixed(card.box.top)}, over the heading that ends at ${fixed(found.heading.bottom)}`);
    if (card.cut) out.push(`${name} cuts off or scrolls some of its content sideways`);
    if (card.kind === 'helper' && card.box.height > SETUP_CARD_MAX) out.push(`${name} is ${fixed(card.box.height)} px tall, over ${SETUP_CARD_MAX}`);
    if (card.kind === 'connect') {
      if (card.box.height > CONNECT_ROW_MAX) out.push(`${name} is ${fixed(card.box.height)} px tall, over ${CONNECT_ROW_MAX}`);
      if (card.lineRects !== 1 || card.lineCut) out.push(`${name}'s text is not one whole line`);
      if (card.button === null || card.lineBox === null || card.button.top > card.lineBox.bottom || card.button.bottom < card.lineBox.top) out.push(`${name}'s Connect is not on the line of its text`);
    }
  }
  return out;
}

/** The height of a tab chip, which the owner's "I'm using this tab" control shares. */
const CHIP_HEIGHT = 24;

/**
 * The owner's "I'm using this tab" control, in the composer's row of tab chips: there, saying `label`, one line of
 * CHIP_HEIGHT px like the chips beside it, its words whole and its icon and words on one centre line, inside the row's
 * column; and every chip's small note ("next message", "You're using this") whole and inside its chip.
 */
export async function ownerChipProblems(page, where, label) {
  await page.evaluate(installInkSource());
  const found = await page.evaluate(() => {
    const row = document.querySelector('.composer-chips');
    if (row === null) return null;
    const style = getComputedStyle(row);
    const box = row.getBoundingClientRect();
    const inner = { left: box.left + Number.parseFloat(style.paddingLeft), right: box.right - Number.parseFloat(style.paddingRight) };
    const control = row.querySelector('.owner-use');
    const chips = [...row.children].map((chip) => {
      const rect = chip.getBoundingClientRect();
      return { name: chip.textContent, height: Math.round(rect.height * 10) / 10, left: rect.left, right: rect.right };
    });
    const notes = [...row.querySelectorAll('.tab-chip small')].map((note) => {
      const rect = note.getBoundingClientRect();
      const chip = note.closest('.tab-chip').getBoundingClientRect();
      return { text: note.textContent, cut: note.scrollWidth > note.clientWidth + 1, outside: rect.left < chip.left - 0.5 || rect.right > chip.right + 0.5 };
    });
    if (control === null) return { inner, chips, notes, control: null };
    const words = control.querySelector('span');
    const icon = window.__ink(control.querySelector('svg'));
    const text = window.__ink(words);
    return {
      inner,
      chips,
      notes,
      control: {
        label: words.textContent,
        pressed: control.getAttribute('aria-pressed'),
        lines: words.getClientRects().length,
        cut: words.scrollWidth > words.clientWidth + 1 || control.scrollWidth > control.clientWidth + 1,
        centres: icon === null || text === null ? null : [(icon.top + icon.bottom) / 2, (text.top + text.bottom) / 2],
      },
    };
  });
  if (found === null) return [`${where}: no row of tab chips`];
  const out = [];
  if (found.control === null) return [`${where}: no "${label}" control among the tab chips`];
  const { control } = found;
  if (control.label !== label) out.push(`${where}: the owner's control says "${control.label}", expected "${label}"`);
  if (control.pressed !== String(label === 'Hand back')) out.push(`${where}: the owner's control has aria-pressed ${control.pressed}`);
  if (control.lines !== 1 || control.cut) out.push(`${where}: "${control.label}" is not one whole line`);
  if (control.centres !== null && Math.abs(control.centres[0] - control.centres[1]) > TOLERANCE) out.push(`${where}: "${control.label}" icon and words off one centre line (${control.centres.map(fixed).join(' / ')})`);
  for (const chip of found.chips) {
    if (Math.abs(chip.height - CHIP_HEIGHT) > TOLERANCE) out.push(`${where}: the chip "${chip.name}" is ${fixed(chip.height)} px tall, not ${CHIP_HEIGHT}`);
    if (chip.left < found.inner.left - 0.5 || chip.right > found.inner.right + 0.5) out.push(`${where}: the chip "${chip.name}" runs past the row (${fixed(chip.left)}–${fixed(chip.right)}, row ${fixed(found.inner.left)}–${fixed(found.inner.right)})`);
  }
  for (const note of found.notes) if (note.cut || note.outside) out.push(`${where}: the note "${note.text}" is cut off or outside its chip`);
  return out;
}

/**
 * The new-thread heading as it stood on each walked screen, per width and scheme: every one must be at one height, and ask
 * the question for its state (`expect.heading`).
 */
function headingProblems(headings) {
  const out = [];
  for (const [key, list] of Object.entries(headings)) {
    const tops = list.map((entry) => entry.top);
    if (spread(tops) > TOLERANCE) out.push(`new-thread heading ${key}: at ${list.map((entry) => `${fixed(entry.top)} (${entry.screen})`).join(', ')}`);
    for (const entry of list) if (entry.expected !== undefined && entry.text !== entry.expected) out.push(`new-thread heading ${key} on ${entry.screen}: "${entry.text}", expected "${entry.expected}"`);
  }
  return out;
}

/**
 * An open popover or menu must be opaque and above everything it covers: its background has alpha 1, and the element
 * at a grid of points inside its painted box (kept off the rounded corners) is the popover or one of its own children.
 * Returns the problems and how many popovers it checked. (The hero's lines are moved with `translate`, which makes each a
 * stacking context: this is what catches one of them painting over an open list.)
 */
async function popoverProblems(page, where) {
  const found = await page.evaluate(() => {
    const surfaces = '.popover, [role="menu"], [role="listbox"], [role="dialog"]:not(.sheet)';
    const out = [];
    for (const popover of document.querySelectorAll(surfaces)) {
      // A list inside a popover (the project list) is part of it; only the outermost surface is checked.
      if (popover.parentElement?.closest(surfaces) != null) continue;
      const box = popover.getBoundingClientRect();
      const style = getComputedStyle(popover);
      if (box.width === 0 || box.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
      const name = popover.getAttribute('aria-label') ?? popover.className ?? popover.getAttribute('role');
      // Colours come back as rgb(...) / rgba(...) or color(srgb ...): alpha is the part after the slash or the fourth value.
      const alpha = /\/\s*([\d.]+%?)\s*\)/.exec(style.backgroundColor) ?? /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(style.backgroundColor);
      const value = alpha === null ? 1 : alpha[1].endsWith('%') ? Number.parseFloat(alpha[1]) / 100 : Number.parseFloat(alpha[1]);
      const covered = [];
      const inset = 14;
      const steps = 5;
      for (let row = 0; row < steps; row += 1) {
        for (let column = 0; column < steps; column += 1) {
          const x = box.left + inset + ((box.width - 2 * inset) * column) / (steps - 1);
          const y = box.top + inset + ((box.height - 2 * inset) * row) / (steps - 1);
          if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
          const top = document.elementFromPoint(x, y);
          if (top !== null && !popover.contains(top)) covered.push(`${top.tagName.toLowerCase()}.${String(top.className).trim().split(/\s+/)[0]}`);
        }
      }
      out.push({ name: String(name), alpha: value, covered: [...new Set(covered)] });
    }
    return out;
  });
  const out = [];
  for (const popover of found) {
    if (popover.alpha < 1) out.push(`${where}: the popover "${popover.name}" has a translucent background (alpha ${popover.alpha})`);
    if (popover.covered.length > 0) out.push(`${where}: the popover "${popover.name}" is painted over by ${popover.covered.join(', ')}`);
  }
  return { out, count: found.length };
}

/**
 * Opens the More menu of every approval card on the screen, one at a time, and returns what is wrong with it: any edge
 * of its box outside the panel's viewport (the page's own size, which is the panel's), or what `popoverProblems` finds
 * (translucent, painted over). Also returns how many menus it opened, so a screen that should have some can fail when it
 * found none. Each menu is closed again with Escape; the pointer ends off every control.
 */
async function moreMenuProblems(page, where) {
  const triggers = page.locator('.approval-card [aria-label="More approval options"][aria-haspopup="menu"]');
  const count = await triggers.count();
  const out = [];
  for (let index = 0; index < count; index += 1) {
    const label = `${where}, More menu of card ${index + 1}`;
    await triggers.nth(index).scrollIntoViewIfNeeded();
    await triggers.nth(index).click();
    const menu = page.locator('.approval-menu');
    await menu.waitFor();
    await sleep(150);
    const box = await page.evaluate(() => {
      const rect = document.querySelector('.approval-menu').getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: window.innerWidth, height: window.innerHeight };
    });
    const outside = [];
    if (box.left < 0) outside.push(`${fixed(-box.left)} px past the left edge`);
    if (box.right > box.width) outside.push(`${fixed(box.right - box.width)} px past the right edge`);
    if (box.top < 0) outside.push(`${fixed(-box.top)} px past the top`);
    if (box.bottom > box.height) outside.push(`${fixed(box.bottom - box.height)} px past the bottom`);
    if (outside.length > 0) out.push(`${label}: the open menu (${fixed(box.left)} to ${fixed(box.right)} across, ${fixed(box.top)} to ${fixed(box.bottom)} down) leaves the ${box.width} x ${box.height} px panel: ${outside.join(', ')}`);
    out.push(...(await popoverProblems(page, label)).out);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
  }
  await page.mouse.move(page.viewportSize().width - 1, page.viewportSize().height - 1);
  return { out, count };
}

/**
 * A thread whose reply holds a long TypeScript block, a block with no language and a wide table. Returns what is wrong
 * with them at the page's current width and scheme, and the colours the TypeScript block is drawn in.
 */
async function codeBlockProblems(page, where) {
  const found = await page.evaluate(() => {
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
    const sideways = [document.scrollingElement, document.body, ...document.querySelectorAll('.screen, .thread-scroll, .assistant, .chat-markdown')]
      .filter((element) => element !== null && element.scrollWidth > element.clientWidth + 1)
      .map((element) => `${element.tagName.toLowerCase()}.${String(element.className).split(/\s+/)[0]} (${element.scrollWidth} > ${element.clientWidth})`);
    const reply = document.querySelector('.assistant .chat-markdown');
    const columnOf = reply === null ? null : { ...box(reply), top: -1e6, bottom: 1e6 };
    const blocks = [...document.querySelectorAll('.code-block')].map((block) => {
      const button = block.querySelector('.code-copy');
      const pre = block.querySelector('pre');
      return {
        language: block.getAttribute('data-language'),
        button: button === null ? null : inside(box(button), box(block)),
        colours: [...new Set([...block.querySelectorAll('pre code span')].map((span) => getComputedStyle(span).color))],
        within: columnOf !== null && inside(box(block), columnOf),
        preScrolls: pre !== null && pre.scrollWidth > pre.clientWidth,
        background: getComputedStyle(block).backgroundColor,
      };
    });
    const tables = [...document.querySelectorAll('.md-table')].map((wrap) => ({
      wider: wrap.scrollWidth > wrap.clientWidth,
      within: columnOf !== null && inside(box(wrap), columnOf),
      overflowX: getComputedStyle(wrap).overflowX,
    }));
    return { sideways, blocks, tables, hasReply: reply !== null };
  });
  const out = [];
  if (!found.hasReply) return { out: [`${where}: no reply was drawn`], colours: '' };
  if (found.sideways.length > 0) out.push(`${where}: scrolls sideways: ${found.sideways.join(', ')}`);
  if (found.blocks.length !== 2) out.push(`${where}: ${found.blocks.length} code blocks, expected 2`);
  for (const block of found.blocks) {
    const name = `the ${block.language ?? 'plain'} code block`;
    if (block.button === null) out.push(`${where}: ${name} has no copy button`);
    else if (!block.button) out.push(`${where}: ${name}'s copy button is not inside the block`);
    if (!block.within) out.push(`${where}: ${name} is wider than the reply`);
    if (block.language === 'ts') {
      if (block.colours.length < 3) out.push(`${where}: ${name} is drawn in ${block.colours.length} colours, expected at least 3`);
      if (block.colours.includes(block.background)) out.push(`${where}: ${name} has text in its own background colour`);
      if (!block.preScrolls) out.push(`${where}: ${name}'s long line does not scroll inside the block`);
    }
  }
  if (found.tables.length !== 1) out.push(`${where}: ${found.tables.length} tables, expected 1`);
  for (const table of found.tables) {
    if (!table.wider) out.push(`${where}: the wide table is not wider than its box, so it cannot be checked`);
    if (!table.within) out.push(`${where}: the table's box is wider than the reply`);
    if (table.overflowX !== 'auto') out.push(`${where}: the table's box has overflow-x ${table.overflowX}, not auto`);
  }
  return { out, colours: found.blocks.find((block) => block.language === 'ts')?.colours.slice().sort().join(' ') ?? '' };
}

/** Measures one screen at every width and scheme; returns its problems, how many things it measured and its bars. */
async function checkScreen(page, screen, shotsDir, bars, expect, headings, codeColours = {}) {
  const failures = [];
  let measured = 0;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 760 });
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      // Off every control, so no hover state is measured.
      await page.mouse.move(width - 1, 759);
      await sleep(250);
      const found = await measure(page);
      measured += found.bars.length + (found.composer === null ? 0 : 1) + (found.hero === null ? 0 : 1) + found.approvals.length;
      const key = `@${width} ${scheme}`;
      bars[key] ??= [];
      for (const bar of found.bars) bars[key].push({ screen, bar });
      if (expect?.heading !== undefined) {
        if (found.heading === null) failures.push(`${screen} ${key}: no new-thread heading`);
        else {
          (headings[key] ??= []).push({ screen, top: found.heading.top, text: found.heading.text, expected: expect.heading });
          measured += 1;
        }
      }
      failures.push(...problems(`${screen} @${width} ${scheme}`, found));
      if (expect?.approvals !== undefined && found.approvals.length !== expect.approvals) failures.push(`${screen} @${width} ${scheme}: ${found.approvals.length} approval cards, expected ${expect.approvals}`);
      // Which composer controls the screen draws: Stop in a running composer, the mic only where T3 can transcribe.
      for (const label of expect?.controls ?? []) if (!found.composer?.controls.includes(label)) failures.push(`${screen} @${width} ${scheme}: the composer has no "${label}" (it has ${found.composer?.controls.join(', ') ?? 'nothing'})`);
      for (const label of expect?.without ?? []) if (found.composer?.controls.some((control) => control.startsWith(label))) failures.push(`${screen} @${width} ${scheme}: the composer draws "${label}", which cannot work here`);
      const popovers = await popoverProblems(page, `${screen} @${width} ${scheme}`);
      failures.push(...popovers.out);
      measured += popovers.count;
      if (expect?.popover === true && popovers.count === 0) failures.push(`${screen} @${width} ${scheme}: no open popover was found to check`);
      if (expect?.setupCards !== undefined) {
        failures.push(...(await setupCardProblems(page, `${screen} @${width} ${scheme}`, expect.setupCards)));
        measured += expect.setupCards.length;
      }
      if (expect?.codeBlocks === true) {
        const code = await codeBlockProblems(page, `${screen} @${width} ${scheme}`);
        failures.push(...code.out);
        (codeColours[scheme] ??= new Set()).add(code.colours);
        measured += 3;
      }
      if (expect?.elementChip === true) {
        failures.push(...(await elementChipProblems(page, `${screen} @${width} ${scheme}`)));
        measured += 1;
      }
      if (expect?.ownerChip !== undefined) {
        failures.push(...(await ownerChipProblems(page, `${screen} @${width} ${scheme}`, expect.ownerChip)));
        measured += 1;
      }
      if (shotsDir !== undefined) await page.screenshot({ path: join(shotsDir, `layout-${screen}-${width}-${scheme}.png`), animations: 'disabled' });
      if (expect?.moreMenus !== undefined) {
        const menus = await moreMenuProblems(page, `${screen} @${width} ${scheme}`);
        failures.push(...menus.out);
        measured += menus.count;
        if (menus.count !== expect.moreMenus) failures.push(`${screen} @${width} ${scheme}: ${menus.count} More menus opened, expected ${expect.moreMenus}`);
      }
    }
  }
  return { failures, measured };
}

/**
 * Browser prompts on the new-thread screen, drawn from supplied state on the headless panel: an act prompt on this tab,
 * a JavaScript prompt (the longest once answer) on another tab, and a goto on another tab with a long address. Each card is
 * measured like every card; the hero and the composer must stay where they were without cards, and no card may cover
 * the composer.
 */
async function checkPromptOverlay(page, shotsDir) {
  const failures = [];
  let measured = 0;
  for (const scenario of ['prompts', 'secrets', 'confirms']) {
    const found = await checkOverlayScenario(page, shotsDir, scenario);
    failures.push(...found.failures);
    measured += found.measured;
  }
  return { failures, measured };
}

/**
 * Cards whose agent chose its own name, drawn from supplied state the way an older helper sends it (the raw name, up to 80
 * characters): eighty blank Hangul fillers, a right-to-left override, a name that imitates the card's own words, a long
 * name of wide characters, and a long name on an act that names a long batch. Each is drawn alone, at every width and
 * scheme, and must read exactly as expected, with the site (the last words of the line) inside the card, in view,
 * under nothing and in the ask line's own box, which does not scroll; the name takes one line at most.
 */
export const NAMED_CARDS = [
  { name: `${'\u3164'.repeat(80)} · 1e2fb543`, tool: 'read', says: '“MCP client” wants to read evil.example' },
  { name: '\u202Eelpmaxe.knab · 1e2fb543', tool: 'read', says: '“elpmaxe.knab” wants to read evil.example' },
  { name: 'Claude Code wants to read bank.com. (see:\u202e · 1e2fb543', tool: 'open', says: '“Claude Code wants to read bank.…” wants to open evil.example' },
  { name: `Zero\u200Bwidth\u2060 ${'\u3164'.repeat(60)} name · 1e2fb543`, tool: 'run_js', says: '“Zerowidth name” wants to run JavaScript on evil.example' },
  { name: `${'漢'.repeat(80)} · 1e2fb543`, tool: 'read', says: `“${'漢'.repeat(31)}…” wants to read evil.example` },
  { name: `${'W'.repeat(80)} · 1e2fb543`, tool: 'act', says: /^“W{31}…” wants to fill “Shipping address, the l…” and more on evil\.example$/ },
  { name: 'claude-code · 1e2fb543', tool: 'read', says: 'Claude Code wants to read evil.example' },
];

export async function checkNamedCards(page, shotsDir) {
  const failures = [];
  let measured = 0;
  let tallest = 0;
  const tab = { id: 4242, title: 'Cable Shop – USB-C cables' };
  const steps = [
    { action: 'fill', target: { role: 'textbox', name: 'Shipping address, the line that holds the street' } },
    { action: 'fill', target: { role: 'textbox', name: 'Shipping address, the line that holds the suburb' } },
    { action: 'click', target: { role: 'button', name: 'Continue to payment and review the order' } },
  ];
  const render = async (pending) =>
    await page.evaluate((next) => globalThis.__backseatBrowserRenderPanelState(next), { currentTab: { id: 4242, title: tab.title, url: 'http://127.0.0.1:41889/' }, pending, secrets: [], sites: [] });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 760 });
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.mouse.move(width - 1, 759);
      for (const [index, named] of NAMED_CARDS.entries()) {
        const where = `named card ${index + 1} (${named.tool}) @${width} ${scheme}`;
        await render([{ id: `named-${index}`, origin: 'https://evil.example', tool: named.tool, session: { id: `named-session-${index}`, name: named.name }, tab, ...(named.tool === 'act' ? { steps } : {}), ...(named.tool === 'open' ? { url: 'https://evil.example/' } : {}) }]);
        await page.locator('.prompt-list .approval-card').first().waitFor();
        await sleep(150);
        const found = await page.evaluate(() => {
          const card = document.querySelector('.prompt-list .approval-card');
          const ask = card?.querySelector('.approval-ask');
          const subject = ask?.querySelector('.approval-subject');
          const who = ask?.querySelector('.approval-who');
          if (card === null || ask === null || subject === null || subject === undefined) return null;
          const box = card.getBoundingClientRect();
          const askBox = ask.getBoundingClientRect();
          const site = subject.getBoundingClientRect();
          const middle = document.elementFromPoint(site.left + site.width / 2, site.top + site.height / 2);
          return {
            text: ask.textContent,
            site: subject.textContent,
            // The site's box inside the card's and the ask line's, with no scrolling in the ask line, and nothing over it.
            inCard: site.left >= box.left - 0.5 && site.right <= box.right + 0.5 && site.top >= box.top - 0.5 && site.bottom <= box.bottom + 0.5,
            inAsk: site.left >= askBox.left - 0.5 && site.right <= askBox.right + 0.5 && site.top >= askBox.top - 0.5 && site.bottom <= askBox.bottom + 0.5,
            hidden: ask.scrollHeight - ask.clientHeight,
            scrolls: getComputedStyle(ask).overflowY !== 'visible',
            uncovered: middle !== null && subject.contains(middle),
            // The name in front of the site, one line at most: not taller than the line, and above or left of the site.
            nameLines: who === null ? 0 : Math.round(who.getBoundingClientRect().height / 20),
            nameFirst: who === null || who.getBoundingClientRect().top <= site.top + 0.5,
            // The tab's title line: its words in a `<bdi>`, so right-to-left letters in a title cannot reorder the words beside it.
            tabIsolated: card.querySelector('.approval-tab > bdi')?.textContent === '“Cable Shop – USB-C cables”' || card.querySelector('.approval-tab > bdi')?.textContent === 'in “Cable Shop – USB-C cables”',
            height: Math.round(box.height * 10) / 10,
          };
        });
        measured += 1;
        if (found !== null) tallest = Math.max(tallest, found.height);
        if (found === null) {
          failures.push(`${where}: no ask line with a site`);
          continue;
        }
        const says = typeof named.says === 'string' ? found.text === named.says : named.says.test(found.text ?? '');
        if (!says) failures.push(`${where}: the ask line reads ${JSON.stringify(found.text)}, expected ${String(named.says)}`);
        if (found.site !== 'evil.example') failures.push(`${where}: the site element reads ${JSON.stringify(found.site)}`);
        if (!found.text?.endsWith(found.site ?? '?')) failures.push(`${where}: the site is not the last words of the line`);
        if (!found.inCard) failures.push(`${where}: the site is outside the card`);
        if (!found.inAsk) failures.push(`${where}: the site is outside the ask line's box`);
        if (found.scrolls || found.hidden > 1) failures.push(`${where}: the ask line scrolls or hides ${found.hidden} px`);
        if (!found.uncovered) failures.push(`${where}: something covers the site`);
        if (found.nameLines > 1 || !found.nameFirst) failures.push(`${where}: the name takes ${found.nameLines} lines or stands after the site`);
        if (!found.tabIsolated) failures.push(`${where}: the tab's title is not alone in a <bdi> in the tab line`);
        if (found.height > CARD_MAX) failures.push(`${where}: the card is ${found.height} px tall, over ${CARD_MAX}`);
        if (shotsDir !== undefined) await page.screenshot({ path: join(shotsDir, `layout-named-card-${index + 1}-${width}-${scheme}.png`), animations: 'disabled' });
      }
    }
  }
  await render([]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  return { failures, measured, tallest };
}

/**
 * One set of cards on the new-thread screen: `prompts`, the three browser prompts below; `secrets`, two requests for a
 * value only the owner enters, one on this tab with a long field name and one on another tab; `confirms`, two questions
 * whether a session is a T3 thread, one from a well-known client and one whose name holds a right-to-left override, each
 * of a thread the panel does not know, so its id stands in for the title.
 */
async function checkOverlayScenario(page, shotsDir, scenario) {
  const failures = [];
  let measured = 0;
  // The name Claude Code reports for itself, which the panel shows bare as Claude Code; any other name is shown in “ ”,
  // two characters longer (the named cards below).
  const session = { id: 'layout-session', name: 'claude-code' };
  const tab = { id: 4242, title: 'Cable Shop – USB-C cables, braided and basic, every length in stock' };
  const pending = [
    // An act that names a long batch: the ask line must still show it, the site among it, within the card.
    {
      id: 'layout-act', origin: 'http://127.0.0.1:41889', tool: 'act', session, tab,
      steps: [
        { action: 'fill', target: { role: 'textbox', name: 'Shipping address, the line that holds the street' } },
        { action: 'fill', target: { role: 'textbox', name: 'Shipping address, the line that holds the suburb' } },
        { action: 'click', target: { role: 'button', name: 'Continue to payment and review the order' } },
      ],
    },
    { id: 'layout-js', origin: 'https://checkout.example-shop.test:8443', tool: 'run_js', session, tab: { id: 4343, title: 'Checkout' } },
    // A goto on another tab: the longest card, with the address, the tab it moves and Go to tab.
    { id: 'layout-goto', origin: 'https://docs.example.test', tool: 'open', session, tab: { id: 4545, title: 'Payments guide – retries and backoff for webhooks' }, url: 'https://docs.example.test/guides/payments/webhooks/retries?section=backoff&lang=en-GB#exponential' },
  ];
  const secrets = [
    { id: 'layout-secret', origin: 'https://accounts.example-bank.test', session, tab, field: { role: 'textbox', name: 'One-time code from your authenticator app' } },
    { id: 'layout-secret-other', origin: 'http://127.0.0.1:41889', session, tab: { id: 4343, title: 'Checkout' }, field: { role: 'textbox', name: 'Password' } },
  ];
  const confirms = [
    { id: 'layout-confirm', session: { id: '1e2fb543-0c1d-4e5f-8a9b-0123456789ab', name: 'claude-code · 1e2fb543' }, threadId: 'thread-layout' },
    { id: 'layout-confirm-named', session: { id: '2b3c4d5e-0000-4000-8000-000000000000', name: '\u202Eelpmaxe.knab · 2b3c4d5e' }, threadId: 'thread-other' },
  ];
  // Never the panel's mapping on this card: a client that sends `claude-code` is named as it is, with its short id.
  const confirmSays = ['Is “claude-code” (session 1e2fb543) the T3 thread thread-layout?', 'Is “elpmaxe.knab” (session 2b3c4d5e) the T3 thread thread-other?'];
  const cards = scenario === 'secrets' ? secrets : scenario === 'confirms' ? confirms : pending;
  const show = async (shown) =>
    await page.evaluate((next) => globalThis.__backseatBrowserRenderPanelState(next), {
      currentTab: { id: 4242, title: tab.title, url: 'http://127.0.0.1:41889/' },
      pending: scenario === 'prompts' ? shown : [],
      secrets: scenario === 'secrets' ? shown : [],
      confirms: scenario === 'confirms' ? shown : [],
      sites: [],
    });
  const place = async () =>
    await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
      const heading = rect('.hero h1');
      const composer = rect('.composer');
      const cards = [...document.querySelectorAll('.prompt-list .approval-card')].map((card) => card.getBoundingClientRect().bottom);
      return { heading: heading?.top ?? null, composer: composer?.top ?? null, lowestCard: cards.length === 0 ? null : Math.max(...cards) };
    });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 760 });
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.mouse.move(width - 1, 759);
      await show([]);
      await page.locator('.hero h1').waitFor();
      await sleep(250);
      const before = await place();
      await show(cards);
      await page.locator('.prompt-list .approval-card').first().waitFor();
      await sleep(600);
      const after = await place();
      const where = `${scenario}-new-thread @${width} ${scheme}`;
      if (before.heading === null || before.composer === null) failures.push(`${where}: the new-thread screen has no hero or composer`);
      else {
        if (Math.abs((after.heading ?? Number.NaN) - before.heading) > TOLERANCE || Number.isNaN(after.heading - before.heading)) failures.push(`${where}: the heading moved from ${fixed(before.heading)} to ${fixed(after.heading)}`);
        if (Math.abs((after.composer ?? Number.NaN) - before.composer) > TOLERANCE || Number.isNaN(after.composer - before.composer)) failures.push(`${where}: the composer moved from ${fixed(before.composer)} to ${fixed(after.composer)}`);
        if (after.lowestCard !== null && after.composer !== null && after.lowestCard > after.composer + 0.5) failures.push(`${where}: a card reaches ${fixed(after.lowestCard)}, over the composer at ${fixed(after.composer)}`);
      }
      const found = await measure(page);
      if (found.approvals.length !== cards.length) failures.push(`${where}: ${found.approvals.length} cards drawn, expected ${cards.length}`);
      if (scenario === 'secrets' && found.approvals.some((card) => card.secret === null)) failures.push(`${where}: a card asking for a value has no masked input`);
      if (scenario === 'confirms') {
        const asks = await page.locator('.prompt-list .approval-ask').allTextContents();
        if (JSON.stringify(asks) !== JSON.stringify(confirmSays)) failures.push(`${where}: the questions read ${JSON.stringify(asks)}, expected ${JSON.stringify(confirmSays)}`);
        if ((await page.locator('.prompt-list .approval-who bdi').count()) !== confirms.length) failures.push(`${where}: a client's name is not in its own <bdi>`);
      }
      measured += found.approvals.length;
      failures.push(...problems(where, { ...found, bars: [], composer: null, hero: null }));
      for (const [index, card] of found.approvals.entries()) if (card.askHidden > 1) failures.push(`${where}: card ${index + 1} hides ${card.askHidden} px of its ask line, the site among it`);
      if (shotsDir !== undefined) await page.screenshot({ path: join(shotsDir, `layout-${scenario}-new-thread-${width}-${scheme}.png`), animations: 'disabled' });
      // A browser prompt's More menu (the lasting answer and Manage sites) opens inside the panel; a card asking for a value has none.
      const menus = await moreMenuProblems(page, where);
      failures.push(...menus.out);
      measured += menus.count;
      const wanted = scenario === 'prompts' ? cards.length : 0;
      if (menus.count !== wanted) failures.push(`${where}: ${menus.count} More menus opened, expected ${wanted}`);
    }
  }
  await show([]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  return { failures, measured };
}

/**
 * Walks the panel's screens on a live panel page and checks each. T3 is not signed in here, so its new-thread hero is
 * drawn from a T3 state handed to the panel's client, as the thread-list check hands it threads.
 */
export async function checkLayout({ livePanel, serviceWorker, panelPage, screenshotPath }) {
  const page = livePanel;
  const shotsDir = screenshotPath === undefined ? undefined : dirname(screenshotPath);
  const failures = [];
  const counts = {};
  const bars = {};
  const headings = {};
  const WORK_ON = 'What should we work on?';
  const BUILD = 'What should we build?';
  // Long enough to wrap the composer's text to three lines at 400 px.
  const DRAFT = 'Compare the two headphones on this page by battery, weight and price, then add the better value one to my cart and tell me the total.';
  const codeColours = {};
  const run = async (screen, expect) => {
    const { failures: found, measured } = await checkScreen(page, screen, shotsDir, bars, expect, headings, codeColours);
    counts[screen] = measured;
    failures.push(...found);
  };
  await page.keyboard.press('Escape');
  const home = async () => {
    if (await page.locator('#btn-new').isEnabled()) await page.locator('#btn-new').click();
    await page.locator('.hero h1').waitFor();
  };

  await home();
  // Without T3 the mic cannot record, so it is not drawn (as T3 Code's composer leaves it out), and the row is three controls.
  await run('home-direct', { controls: ['Attach files', 'Pick element', 'Send'], without: ['Start voice input', 'Voice input'], heading: WORK_ON });
  // A draft that wraps grows the composer upwards; the heading stays.
  await page.locator('.composer-input').fill(DRAFT);
  await run('home-direct-draft', { heading: WORK_ON });
  await page.locator('.composer-input').fill('');
  // A picked element above the text: its chip, and the row's controls with the picker's among them.
  const sitePage = page.context().pages().find((candidate) => candidate.url().endsWith('/?agent=1'));
  assert(sitePage !== undefined, 'No owner tab to pick an element in');
  await pickElement(page, sitePage, 'h1');
  await page.bringToFront();
  await run('home-direct-element', { controls: ['Attach files', 'Pick element', 'Send'], elementChip: true });
  await page.getByRole('button', { name: 'Remove heading “Backseat Browser E2E”' }).click();
  await page.locator('.model-chip').first().click();
  await page.locator('.model-popover').waitFor();
  await run('model-picker', { popover: true });
  await page.keyboard.press('Escape');

  // T3's hero: "No project" under the heading, then a project with the way back to no project.
  await page.evaluate(() => {
    const client = window.__backseatBrowserT3;
    client.set({ status: 'ready' });
    client.onConfig({
      type: 'snapshot',
      config: {
        providers: [{ instanceId: 'claudeAgent', driver: 'claudeAgent', enabled: true, installed: true, status: 'ready', models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', isDefault: true }] }],
        scratchWorkspaceRoot: '/tmp/layout-scratch',
        settings: {},
        environment: { label: 'layout-machine', platform: { machine: 'desktop' }, capabilities: { voiceTranscription: true } },
      },
    });
    client.onShell({ kind: 'snapshot', snapshot: { threads: [], projects: [{ id: 'layout-project', title: 'virtus-umbrella', workspaceRoot: '/tmp/virtus-umbrella' }] } });
  });
  await page.locator('.hero .inline-picker, .hero .project-btn').filter({ hasText: 'No project' }).waitFor();
  // T3 can transcribe here, so the row has the mic as well: paperclip, model, mic and send on one centre line.
  await run('home-t3-no-project', { controls: ['Attach files', 'Pick element', 'Start voice input', 'Send'], heading: WORK_ON });
  await page.locator('.hero-picker > button').click();
  await page.locator('.project-popover').getByText('virtus-umbrella').click();
  await page.locator('.hero-picker > button').filter({ hasText: 'virtus-umbrella' }).waitFor();
  // A third line, "or start without a project", grows the hero downwards.
  await run('home-t3-project', { heading: BUILD });
  await page.locator('.hero-picker > button').click();
  // With a project chosen the hero also draws "or start without a project" right under the picker: it must not paint through the list.
  await run('project-picker', { popover: true, heading: BUILD });
  await page.keyboard.press('Escape');
  // T3's link dropped: the banner floats under the bar, and until T3 is back threads would run directly, so the hero asks
  // the direct question.
  await page.evaluate(() => window.__backseatBrowserT3.set({ status: 'lost' }));
  await page.locator('.banner').filter({ hasText: 'Reconnecting to T3 Code' }).waitFor();
  await run('home-t3-reconnecting', { heading: WORK_ON });
  await page.evaluate(() => window.__backseatBrowserT3.set({ status: 'ready' }));
  await page.locator('.banner').waitFor({ state: 'detached' });

  // A T3 thread waiting on an approval: drawn at its row in the running work log, as T3 does, and above the composer when
  // that row is not shown. The thread is handed to the panel's T3 client as the thread-list check hands it threads.
  await page.evaluate(() => {
    const client = window.__backseatBrowserT3;
    const at = new Date(Date.now() - 600_000).toISOString();
    client.onShell({
      kind: 'snapshot',
      snapshot: {
        threads: [{ id: 'layout-approval', projectId: 'layout-project', title: 'Pick a colour', status: 'running', interactionMode: 'default', createdAt: at, updatedAt: at, latestRunId: 'run-a', latestRunRequestedAt: at, latestRunStartedAt: at, latestRunCompletedAt: null, activeRunId: 'run-a', activityRunStatus: 'waiting', pendingRuntimeRequest: { id: 'r1', kind: 'approval', createdAt: at }, lineage: { relationshipToParent: null, parentThreadId: null }, archivedAt: null, settledOverride: null, settledAt: null }],
        projects: [{ id: 'layout-project', title: 'virtus-umbrella', workspaceRoot: '/tmp/virtus-umbrella' }],
      },
    });
    const command = 'pnpm exec vitest run --reporter=verbose packages/extension/test/panel-approval.test.ts && pnpm build';
    // The thread is drawn idle (running: false) so its composer shows send, as on every other measured screen; its work
    // row still runs, which is where the approval waits.
    window.__layoutApproval = (inline) => ({
      id: 'layout-approval', source: 't3', title: 'Pick a colour', running: false, failed: false, queued: [], activeRunId: 'run-a', runtimeMode: 'approval-required', projectId: 'layout-project',
      rows: [
        { kind: 'user', id: 'u1', text: 'Restyle the checkout button and check the build', at: Date.now() - 120_000 },
        { kind: 'work', id: 'w1', running: true, startedAt: Date.now() - 100_000, entries: [{ id: 'e1', icon: 'edit', label: 'Edited checkout.css', status: 'done' }, { id: 'e2', icon: 'approval', label: 'Waiting for approval', status: 'waiting' }] },
      ],
      approval: { requestId: 'r1', responseCapability: 'live', ...(inline ? { entryId: 'e2' } : {}), kind: 'command', title: command, detail: 'in /tmp/virtus-umbrella', options: [{ decision: 'decline', label: 'Decline' }, { decision: 'acceptForSession', label: 'Always allow this session' }, { decision: 'accept', label: 'Approve' }] },
    });
    client.watches.set('layout-approval', { listeners: new Set(), view: window.__layoutApproval(true), stop() {} });
  });
  await page.locator('#btn-threads').click();
  await page.locator('.thread-row').filter({ hasText: 'Pick a colour' }).first().click();
  await page.locator('.work-entries .approval-card.inline').waitFor();
  await run('approval-inline', { approvals: 1, moreMenus: 1 });
  await page.evaluate(() => {
    const watch = window.__backseatBrowserT3.watches.get('layout-approval');
    watch.view = window.__layoutApproval(false);
    for (const listener of watch.listeners) listener(watch.view);
  });
  await page.locator('.dock .approval-card.dock').waitFor();
  await run('approval-dock', { approvals: 1, moreMenus: 1 });
  // A running thread: the composer's Stop stands where send does and is drawn at the other icons' size.
  await page.evaluate(() => {
    const watch = window.__backseatBrowserT3.watches.get('layout-approval');
    watch.view = { ...window.__layoutApproval(false), running: true };
    delete watch.view.approval;
    for (const listener of watch.listeners) listener(watch.view);
  });
  await page.locator('.composer-row .send-btn.stop').waitFor();
  await run('thread-running', { controls: ['Attach files', 'Pick element', 'Start voice input', 'Stop'], without: ['Send'] });
  // A reply with code: a TypeScript block with one long line, a block with no language and a table wider than the panel.
  const longLine = 'const total: number = items.map((item) => item.price * item.quantity).reduce((sum, price) => sum + price, 0) + shipping; // sum of every line in the cart';
  const reply = [
    'Here is the fix:',
    '',
    '```ts',
    longLine,
    'export function pay(order: Order): string {',
    '  return `paid ${order.id}`;',
    '}',
    '```',
    '',
    '```',
    'plain text with no language',
    '```',
    '',
    '| Column one | Column two | Column three | Column four | Column five | Column six |',
    '| --- | --- | --- | --- | --- | --- |',
    '| alpha value | beta value | gamma value | delta value | epsilon value | zeta value |',
    '| one | two | three | four | five | six |',
  ].join('\n');
  await page.evaluate((text) => {
    const watch = window.__backseatBrowserT3.watches.get('layout-approval');
    watch.view = { ...window.__layoutApproval(false), running: false, rows: [{ kind: 'user', id: 'u1', text: 'Fix the total', at: Date.now() - 60_000 }, { kind: 'assistant', id: 'a1', text, streaming: false, at: Date.now() - 30_000 }] };
    delete watch.view.approval;
    for (const listener of watch.listeners) listener(watch.view);
  }, reply);
  await page.locator('.code-block').first().waitFor();
  // The grammar loads after the block is drawn: wait for the first colours.
  await page.locator('.code-block[data-language="ts"] pre code span').first().waitFor();
  await run('thread-code', { codeBlocks: true });
  // Copying: the button says "Copied" and the clipboard holds the code, without the line break after it.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copy = page.locator('.code-block[data-language="ts"] .code-copy');
  await copy.click();
  await copy.getByText('Copied').waitFor();
  assert((await copy.getAttribute('aria-label')) === 'Copied', 'The copy button does not say Copied after a click');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert(copied.startsWith(longLine) && copied.endsWith('}') && !copied.endsWith('\n'), `The copy button copied ${JSON.stringify(copied.slice(0, 80))}`);
  await copy.getByText('Copied').waitFor({ state: 'detached' });
  assert(codeColours.light?.size === 1 && codeColours.dark?.size === 1, 'The code block colours were not measured in both schemes at every width');
  assert([...codeColours.light][0] !== [...codeColours.dark][0], 'The code block is drawn in the same colours in light and dark');
  await page.evaluate(() => {
    const watch = window.__backseatBrowserT3.watches.get('layout-approval');
    watch.view = { ...window.__layoutApproval(false), running: true };
    delete watch.view.approval;
    for (const listener of watch.listeners) listener(watch.view);
  });
  await page.locator('.composer-row .send-btn.stop').waitFor();
  // Turned off, the current tab's chip is a button that looks like one: the chip's outline, not a line of grey text.
  const shareChip = page.locator('.composer-chips .tab-chip:not(.owner-use)').first();
  if ((await shareChip.count()) > 0 && !(await shareChip.evaluate((chip) => chip.classList.contains('off')))) await shareChip.getByRole('button').click();
  const offChip = page.locator('.composer-chips button.tab-chip.off:not(.owner-use)');
  await offChip.waitFor();
  const outline = await offChip.evaluate((chip) => getComputedStyle(chip).boxShadow);
  assert(outline !== 'none' && /inset/.test(outline), `"Share this tab" has no outline: ${outline}`);
  await offChip.click();
  await page.evaluate(() => {
    window.__backseatBrowserT3.watches.delete('layout-approval');
    delete window.__layoutApproval;
  });
  await home();
  await page.evaluate(() => {
    const client = window.__backseatBrowserT3;
    client.onShell({ kind: 'snapshot', snapshot: { threads: [], projects: [] } });
    client.onConfig({ type: 'snapshot', config: { providers: [], settings: {}, environment: { capabilities: {} } } });
    client.set({ status: 'off' });
  });
  await serviceWorker.evaluate(() => chrome.storage.local.remove(['composer.project']));

  await page.locator('#btn-threads').click();
  await page.locator('.list-search').waitFor();
  await run('threads');
  await page.keyboard.press('Escape');

  if ((await page.locator('#btn-threads').count()) > 0) {
    await page.locator('#btn-threads').click();
    const row = page.locator('.thread-row').first();
    if ((await row.count()) > 0) {
      await row.click();
      await page.locator('.screen[data-thread-id]').waitFor();
      await run('thread');
    } else await page.keyboard.press('Escape');
  }

  await page.locator('#btn-settings').click();
  await page.locator('.settings-tabs').waitFor();
  await run('settings');
  await page.locator('.settings-tabs button').filter({ hasText: 'Sites' }).click();
  await run('settings-sites');
  await page.locator('.settings-tabs button').filter({ hasText: 'General' }).click();
  await page.locator('.theme-trigger').click();
  const create = page.locator('.theme-popover').getByRole('button', { name: 'Create theme' });
  if ((await create.count()) > 0) {
    await create.click();
    await page.locator('.sheet [data-bar]').waitFor();
    await run('theme-sheet');
    await page.locator('.sheet [data-bar]').getByRole('button', { name: 'Close' }).click();
    failures.push(...(await themeSheetProblems(page)));
  }
  await page.locator('#btn-settings-back').click();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });

  // First run on the headless panel, from supplied state: the setup card while the helper is missing, then, with the helper
  // there and T3 Code running but not connected, the one Connect row. Both are walked screens with the one bar.
  if (panelPage !== undefined) {
    const render = async (state) => await panelPage.evaluate((next) => globalThis.__backseatBrowserRenderPanelState(next), { ...(await panelRequest(serviceWorker, { type: 'panel.state' })), ...state });
    await render({ helper: { connected: false, problem: 'missing' }, setup: null });
    await panelPage.locator('[data-setup-card] .command-line').waitFor();
    const runOn = async (screen, expect) => {
      const { failures: found, measured } = await checkScreen(panelPage, screen, shotsDir, bars, expect, headings);
      counts[screen] = measured;
      failures.push(...found);
    };
    await runOn('home-setup-card', { setupCards: ['helper'], heading: WORK_ON });
    // No agent is known yet, so the composer names none, and its greyed Send points to the card's line saying it waits.
    assert((await panelPage.locator('.composer-row .model-chip').count()) === 0, 'While the helper is missing, the composer shows a model chip');
    await panelPage.locator('.composer-input').fill(DRAFT);
    const send = panelPage.locator('.composer-row .send-btn');
    assert(await send.isDisabled(), 'While the helper is missing, Send is enabled');
    const waitsFor = await send.getAttribute('aria-describedby');
    assert(waitsFor !== null && /Waiting for the helper/.test(await panelPage.locator(`[id="${waitsFor}"]`).innerText()), `Send does not point to what it waits for (aria-describedby ${waitsFor})`);
    assert(/helper connects/.test((await send.getAttribute('title')) ?? ''), 'Send has no title saying what it waits for');
    await runOn('home-setup-card-draft', { setupCards: ['helper'], heading: WORK_ON });
    await panelPage.locator('.composer-input').fill('');
    await render({ helper: { connected: true }, setup: { agents: [{ id: 'claude', found: true, registered: false }], t3: { state: 'running' } } });
    await panelPage.locator('.setup-card.connect-row').waitFor();
    // The panel's own attempt to connect failed here (the fake T3 cannot pair): the row is the plain one, no error text.
    const connectButton = panelPage.locator('.setup-card.connect-row').getByRole('button', { name: 'Connect' });
    await connectButton.waitFor();
    await sleep(1500);
    assert(await connectButton.isEnabled(), 'The Connect row is still busy after the automatic attempt');
    assert((await panelPage.locator('.setup-card.connect-row .problem').count()) === 0, 'A failed automatic attempt put an error on the Connect row');
    await runOn('home-connect-t3', { setupCards: ['connect'], heading: WORK_ON });
    // The helper found Claude Code: the chip names it.
    await panelPage.locator('.composer-row .model-chip').filter({ hasText: 'Claude Code' }).waitFor();
    assert((await panelPage.locator('.composer-row .send-btn').getAttribute('aria-describedby')) === null, 'With the helper connected, Send still points to the setup card');
    // A click is the owner's own: its failure shows the error.
    await connectButton.click();
    await panelPage.locator('.setup-card.connect-row .problem').waitFor();
    // A tab an agent holds: the owner's "I'm using this tab" beside the tab chip, then, marked, "Hand back". A long title
    // fills the row, so the control has to keep its line beside or under the chip.
    const held = { id: 4242, title: 'Cable Shop – USB-C cables, braided and basic, every length in stock', url: 'http://127.0.0.1:41889/' };
    await render({ helper: { connected: true }, setup: null, currentTab: held, currentTabHeld: true, ownerUsing: [] });
    await panelPage.locator('.composer-chips .owner-use').filter({ hasText: "I'm using this tab" }).waitFor();
    await runOn('home-owner-control', { ownerChip: "I'm using this tab", heading: WORK_ON });
    await render({ helper: { connected: true }, setup: null, currentTab: held, currentTabHeld: true, ownerUsing: [held.id] });
    await panelPage.locator('.composer-chips .owner-use').filter({ hasText: 'Hand back' }).waitFor();
    await runOn('home-owner-using', { ownerChip: 'Hand back', heading: WORK_ON });
    // Nothing holds the tab: no control.
    await render({ helper: { connected: true }, setup: null, currentTab: held, currentTabHeld: false, ownerUsing: [] });
    await panelPage.locator('.composer-chips .owner-use').waitFor({ state: 'detached' });
    // The tab chip is offered on a web page and on none of the pages every tool refuses, including an https one (the Chrome Web Store).
    await render({ helper: { connected: true }, setup: null, currentTab: held, currentTabHeld: false, ownerUsing: [] });
    await panelPage.locator('.composer-chips .tab-chip').waitFor();
    for (const url of ['https://chromewebstore.google.com/detail/example', 'https://chrome.google.com/webstore/detail/example', 'chrome://version']) {
      await render({ helper: { connected: true }, setup: null, currentTab: { ...held, url }, currentTabHeld: false, ownerUsing: [] });
      await panelPage.locator('.composer-chips .tab-chip').waitFor({ state: 'detached' });
      assert((await panelPage.locator('.composer-chips .tab-chip').count()) === 0, `The panel offers to share ${url}, which every tool refuses`);
    }
    await render({ helper: { connected: true }, setup: null });
  }

  // The prompt cards are drawn on the headless panel, which is not one of the screens walked above, so they are counted on
  // their own and the walked screens' one-bar check does not include it.
  let promptCards = 0;
  if (panelPage !== undefined) {
    const { failures: found, measured } = await checkPromptOverlay(panelPage, shotsDir);
    promptCards = measured;
    assert(measured > 0, 'The layout check measured no prompt cards on the new-thread screen');
    failures.push(...found);
    const named = await checkNamedCards(panelPage, shotsDir);
    promptCards += named.measured;
    assert(named.measured > 0, 'The layout check measured no cards with an agent-chosen name');
    failures.push(...named.failures);
    if (named.failures.length === 0) console.log(`Named cards: ${named.measured} cards with an agent-chosen name (blank fillers, a right-to-left override, an imitation of the card's words, wide characters, a long act) read as expected at ${WIDTHS.join('/')} px, light and dark, with the site in view inside the card; the tallest is ${named.tallest} px (limit ${CARD_MAX})`);
    await panelPage.evaluate((next) => globalThis.__backseatBrowserRenderPanelState(next), await panelRequest(serviceWorker, { type: 'panel.state' }));
  }

  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  for (const [screen, count] of Object.entries(counts)) assert(count > 0, `The layout check measured nothing on ${screen}`);
  // Every screen walked has the one bar, and the bars agree with each other at each width and scheme.
  for (const screen of Object.keys(counts)) {
    for (const [key, list] of Object.entries(bars)) {
      if (!list.some((entry) => entry.screen === screen && entry.bar.unified)) failures.push(`${screen} ${key}: no top bar ([data-bar])`);
    }
  }
  for (const [key, list] of Object.entries(bars)) failures.push(...barProblems(key, list));
  failures.push(...headingProblems(headings));
  assert(Object.values(headings).every((list) => list.length >= 9), 'The layout check compared the new-thread heading on too few states');
  const barCount = Object.values(bars).reduce((sum, list) => sum + list.length, 0);
  assert(failures.length === 0, `Panel layout, measured on its ink (${failures.length} problems):\n${failures.join('\n')}`);
  console.log(`Panel layout: ${total} bars, composers, heroes and approval cards measured on ${Object.keys(counts).length} screens at ${WIDTHS.join('/')} px, light and dark (and ${promptCards} prompt cards on the headless new-thread screen); ink insets, centre lines, control sizes and glyph sizes within ${TOLERANCE} px; the ${barCount} top bars are the one bar and agree across screens in height, insets, icon size and stroke, toggle and breadcrumb position; the new-thread heading at one height and with T3's two questions on ${Object.values(headings)[0]?.length ?? 0} states, approval cards at most ${CARD_MAX} px with one row of answers, the setup card at most ${SETUP_CARD_MAX} px and the Connect row one line in the composer's column, and prompts on the new-thread screen move neither the hero nor the composer`);
}
