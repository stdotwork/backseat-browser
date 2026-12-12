/**
 * An `act` batch in words, for the owner: the side panel's work log ("Clicked “Add to cart”") and the permission prompt
 * that asks for it ("click “Add to cart”"). Built only from each step's action, the element it targets as a read printed it
 * (role and name), and a key name; what a step types or chooses is never part of it, because it can be a password.
 */
import type { ActAction, ActStep } from './index.js';

/** The element a step acts on, as a read printed it: `e12 button "Add to cart"` is `{ role: 'button', name: 'Add to cart' }`. */
export interface ActTarget {
  role: string;
  name: string;
}

export interface ActStepSummary {
  action: ActAction;
  /** Absent when the step names no element, or the element is not known. */
  target?: ActTarget;
  /** The key a `press` step sends, only when it names a key rather than a character (see `namedKey`). */
  key?: string;
}

/** Most characters of an element's name in a description. */
const NAME_MAX = 40;
/** Most phrases a description lists before "and N more". */
const PHRASES_MAX = 3;

/** Most steps a summary carries, and most characters of a role or name in one; more is not shown anyway. */
const SUMMARY_STEPS_MAX = 100;
const SUMMARY_TEXT_MAX = 200;
const ACTIONS = new Set<string>(['click', 'type', 'fill', 'press', 'select', 'scroll', 'hover', 'wait']);

/**
 * A summary as it arrives over a link, checked: known actions only, a role and name as short strings, a key only when
 * `namedKey` shows it. Anything else in it is dropped; a summary that is not a list is none.
 */
export function cleanActSummary(value: unknown): ActStepSummary[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, SUMMARY_STEPS_MAX).flatMap((step): ActStepSummary[] => {
    if (typeof step !== 'object' || step === null) return [];
    const { action, target, key } = step as Record<string, unknown>;
    if (typeof action !== 'string' || !ACTIONS.has(action)) return [];
    const role = (target as { role?: unknown } | undefined)?.role;
    const name = (target as { name?: unknown } | undefined)?.name;
    const cleanTarget = typeof role === 'string' && typeof name === 'string' ? { role: role.slice(0, SUMMARY_TEXT_MAX), name: name.slice(0, SUMMARY_TEXT_MAX) } : undefined;
    const cleanKey = action === 'press' && typeof key === 'string' ? namedKey(key.slice(0, SUMMARY_TEXT_MAX)) : undefined;
    return [{ action: action as ActAction, ...(cleanTarget === undefined ? {} : { target: cleanTarget }), ...(cleanKey === undefined ? {} : { key: cleanKey }) }];
  });
}

/**
 * A batch's summary, checked against the batch itself: kept only when it has one entry per step, each with that step's
 * action and, for a key, the key the step presses. The names in it are the MCP server's, from its own redacted read; a
 * summary that does not describe these steps describes nothing.
 */
export function summaryForSteps(value: unknown, steps: readonly ActStep[]): ActStepSummary[] | undefined {
  const summary = cleanActSummary(value);
  if (summary === undefined || summary.length !== steps.length) return undefined;
  const matches = summary.every((entry, index) => {
    const step = steps[index];
    if (step === undefined || !(entry.action in step)) return false;
    return entry.key === undefined || ('press' in step && entry.key === namedKey(step.press.key));
  });
  return matches ? summary : undefined;
}

/** Controls and line breaks (a newline, a tab, U+2028 and U+2029), which become a space. */
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
/**
 * Format characters and default-ignorable code points, which are dropped: the bidirectional marks, embeddings,
 * overrides and isolates (U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), which can reorder the words around them,
 * the site's name included; the zero-width ones (U+200B to U+200D, U+2060, U+FEFF), which hide in a word; and the
 * default-ignorable ones that are not format characters, such as the Hangul fillers (U+115F, U+1160, U+3164, U+FFA0),
 * which draw as blank space a name can be padded with. Variation selectors are among them, so an emoji loses its
 * presentation selector (U+FE0F), as it already loses its joiner (U+200D). U+2800 BRAILLE PATTERN BLANK is dropped the
 * same way: it is a symbol (not a format character) that draws as blank space.
 */
const FORMAT = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/**
 * Quote marks of every kind: the initial and final quotes (“ ” ‘ ’ « » ‹ › ‟ ‛), the low and straight ones („ ‚ " ＂ ＇)
 * and the CJK and ornamental ones, and the ones that are not in Pi or Pf: the double and triple primes and their
 * reversed forms (U+2033 ″, U+2036 ‶, U+2057 ⁗), the heavy ornamental low quotes (U+275F ❟, U+2760 ❠), the Hebrew
 * gershayim (U+05F4 ״) and the modifier letter double prime (U+02BA ʺ). A name is shown inside “ ”, so one of its own
 * could end the quotes and pass the rest of the name off as the card's words (`Save” on bank.example and “x`); each
 * becomes '.
 */
const QUOTES = /[\p{Pi}\p{Pf}"＂＇„‚〝〞〟❛❜❝❞❮❯「」『』﹁﹂﹃﹄\u2033\u2036\u2057\u275F\u2760\u05F4\u02BA]/gu;

/** Most characters of an agent's or session's name the panel and the notification show, in a card, a list or a title. */
export const AGENT_NAME_MAX = 32;

/** A name as `plainName` cleans it, whatever its length: one line, no hidden characters, no quote marks of its own. */
export function cleanName(name: string): string {
  return name.replace(FORMAT, '').replace(BREAKS, ' ').replace(QUOTES, "'").replace(/\s+/g, ' ').trim();
}

/**
 * A cleaned name in a bidirectional isolate (U+2068 FIRST STRONG ISOLATE … U+2069 POP DIRECTIONAL ISOLATE), for a plain
 * string that has no `<bdi>` (a notification, a tab group's title, a tooltip): right-to-left letters in the name then
 * cannot reorder the words, digits or marks around it. Apply it to a name that is already cleaned, because cleaning
 * drops these two marks. An empty name stays empty.
 */
export function isolate(name: string): string {
  return name === '' ? '' : `\u2068${name}\u2069`;
}

/**
 * A name somebody else chose (a page's element, an MCP client, a thread), safe to show: one line, no hidden characters,
 * no quote marks of its own, at most `max` characters (`NAME_MAX` by default), counted in whole characters, with an
 * ellipsis in the last place of a cut name.
 */
export function plainName(name: string, max = NAME_MAX): string {
  const characters = [...cleanName(name)];
  return characters.length <= max ? characters.join('') : `${characters.slice(0, max - 1).join('').trimEnd()}…`;
}

const NAMED_KEYS = new Set([
  'Enter',
  'Escape',
  'Esc',
  'Tab',
  'Backspace',
  'Delete',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Up',
  'Down',
  'Left',
  'Right',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
]);
/** Each modifier, by the names a key may give it. */
const MODIFIERS = new Map([
  ['Control', 'control'],
  ['Ctrl', 'control'],
  ['Shift', 'shift'],
  ['Alt', 'alt'],
  ['Option', 'alt'],
  ['Meta', 'meta'],
  ['Cmd', 'meta'],
  ['Command', 'meta'],
]);
/** Most characters of a key shown: four modifiers and a named key, as `Control+Shift+ArrowRight`. */
const KEY_MAX = 24;

/**
 * The key a `press` step sends, when it is safe to show: a named key (Enter, Escape, an arrow, F5) or a shortcut with
 * Control, Alt or Meta (Control+A), each modifier once and the whole within `KEY_MAX`. A bare character, or one with Shift
 * alone, is typing, so it is never shown.
 */
export function namedKey(key: string): string | undefined {
  const parts = key.trim().split('+');
  const last = parts.at(-1) ?? '';
  const modifiers = parts.slice(0, -1);
  if (modifiers.some((part) => !MODIFIERS.has(part))) return undefined;
  if (new Set(modifiers.map((part) => MODIFIERS.get(part))).size !== modifiers.length || parts.join('+').length > KEY_MAX) return undefined;
  if (NAMED_KEYS.has(last) || /^F\d{1,2}$/.test(last)) return parts.join('+');
  const chord = modifiers.some((part) => part !== 'Shift');
  return chord && /^[A-Za-z0-9]$/.test(last) ? parts.join('+') : undefined;
}

type Mood = 'done' | 'doing' | 'ask';

const VERBS: Record<ActAction, Record<Mood, string>> = {
  click: { done: 'clicked', doing: 'clicking', ask: 'click' },
  fill: { done: 'filled', doing: 'filling', ask: 'fill' },
  type: { done: 'typed in', doing: 'typing in', ask: 'type in' },
  select: { done: 'chose an option in', doing: 'choosing an option in', ask: 'choose an option in' },
  hover: { done: 'hovered over', doing: 'hovering over', ask: 'hover over' },
  scroll: { done: 'scrolled', doing: 'scrolling', ask: 'scroll' },
  press: { done: 'pressed', doing: 'pressing', ask: 'press' },
  wait: { done: 'waited', doing: 'waiting', ask: 'wait' },
};

/** What a step does without its element: `clicked an element`, `scrolled the page`, `typed`, `pressed a key`. */
const WITHOUT_TARGET: Record<ActAction, Record<Mood, string>> = {
  click: { done: 'clicked an element', doing: 'clicking an element', ask: 'click an element' },
  fill: { done: 'filled a field', doing: 'filling a field', ask: 'fill a field' },
  type: { done: 'typed', doing: 'typing', ask: 'type' },
  select: { done: 'chose an option', doing: 'choosing an option', ask: 'choose an option' },
  hover: { done: 'hovered over an element', doing: 'hovering over an element', ask: 'hover over an element' },
  scroll: { done: 'scrolled the page', doing: 'scrolling the page', ask: 'scroll the page' },
  press: { done: 'pressed a key', doing: 'pressing a key', ask: 'press a key' },
  wait: { done: 'waited', doing: 'waiting', ask: 'wait' },
};

const ARTICLE = /^[aeiou]/i;

/** An element in words: its name in quotes, or its role when it has none (`a button`). */
function targetWords(target: ActTarget, nameMax: number): string {
  const name = plainName(target.name, nameMax);
  if (name !== '') return `“${name}”`;
  const role = plainName(target.role) || 'element';
  return `${ARTICLE.test(role) ? 'an' : 'a'} ${role}`;
}

/** A field as a card names it: its name in quotes, or its role when it has none (`a textbox`), or `a field`. */
export function fieldWords(target: ActTarget | undefined, nameMax = NAME_MAX): string {
  return target === undefined ? 'a field' : targetWords(target, nameMax);
}

const joinAnd = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * The steps in words. `done` is for a finished step in the work log, capitalised (`Filled “Name” and “Email”, clicked
 * “Create account”`); `doing` for one still running or waiting on the owner, capitalised (`Filling “Name” and “Email”,
 * clicking “Create account”`); `ask` is for a prompt, after "wants to" (`fill “Name” and “Email”, click “Create account”`).
 * Steps in a row with the same verb share it; past three phrases the rest are "and more".
 */
export function actStepsText(steps: readonly ActStepSummary[], mood: Mood, limits: { phrases?: number; name?: number } = {}): string {
  const phrasesMax = limits.phrases ?? PHRASES_MAX;
  const nameMax = limits.name ?? NAME_MAX;
  const phrases: string[] = [];
  // Targets are told apart by their whole role and name, so two fields whose shortened names match are both listed.
  let last: { action: ActAction; targets: string[]; seen: Set<string> } | undefined;
  const flush = (): void => {
    if (last === undefined) return;
    phrases.push(`${VERBS[last.action][mood]} ${joinAnd(last.targets)}`);
    last = undefined;
  };
  for (const step of steps) {
    const key = step.action === 'press' && step.key !== undefined ? namedKey(step.key) : undefined;
    if (step.action === 'press' && key !== undefined) {
      if (last?.action === 'press') last.targets.push(key);
      else {
        flush();
        last = { action: 'press', targets: [key], seen: new Set() };
      }
      continue;
    }
    if (step.target === undefined || step.action === 'press' || step.action === 'wait') {
      flush();
      const words = WITHOUT_TARGET[step.action][mood];
      if (phrases.at(-1) !== words) phrases.push(words);
      continue;
    }
    const words = targetWords(step.target, nameMax);
    const id = `${step.target.role}\n${step.target.name}`;
    if (last?.action === step.action) {
      if (!last.seen.has(id)) {
        last.seen.add(id);
        last.targets.push(words);
      }
    } else {
      flush();
      last = { action: step.action, targets: [words], seen: new Set([id]) };
    }
  }
  flush();
  if (phrases.length === 0) return { done: 'Acted', doing: 'Acting', ask: 'act' }[mood];
  const text = phrases.length > phrasesMax ? `${phrases.slice(0, Math.max(1, phrasesMax - 1)).join(', ')} and more` : phrases.join(', ');
  return mood === 'ask' ? text : `${text[0]?.toUpperCase() ?? ''}${text.slice(1)}`;
}
