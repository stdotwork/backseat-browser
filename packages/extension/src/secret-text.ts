import { onTreeClosed, treeOfTab } from './opened-tabs';

/** What stands in text for the part of it that held a hidden value. */
export const HIDDEN = '<redacted>';
/** A value shorter than this is only replaced as a whole word, and only in the names tied to its field. */
export const MIN_SUBSTRING = 4;

/** The text lower-cased, keeping every position where it was (a few letters change length when lower-cased as a whole). */
function lowered(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = '';
  for (const character of text) {
    const small = character.toLowerCase();
    out += small.length === character.length ? small : character;
  }
  return out;
}

/** A needle as it is matched: whitespace collapsed. */
export function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export interface Matcher {
  /** Where the needles stand in the text, overlapping matches joined, never inside a marker. */
  ranges(text: string): Array<[number, number]>;
  /** The text with every match replaced by one marker, or `undefined` when there is none. */
  scrub(text: string): string | undefined;
  has(text: string): boolean;
  readonly size: number;
}

/** A value is followed by its first characters only, so no value can make the matcher larger than this. */
const MAX_PATTERN = 256;

const EMPTY_MATCHER: Matcher = {
  size: 0,
  ranges: () => [],
  has: () => false,
  scrub: () => undefined,
};

/**
 * A matcher for values of `MIN_SUBSTRING` characters or more, case-insensitive, built as an Aho-Corasick automaton: the cost
 * of a text is one pass over it, whatever the number of values and however alike they start, so a page of tens of thousands
 * of names and thousands of values costs no more than their size. Shorter values are ignored; see `shortScrubber`.
 */
export function matcher(needles: Iterable<string>): Matcher {
  const unique = new Set<string>();
  for (const needle of needles) {
    const text = lowered(collapse(needle));
    if (text.length >= MIN_SUBSTRING) unique.add(text);
  }
  if (unique.size === 0) return EMPTY_MATCHER;
  const edges = new Map<number, number>();
  const parent: number[] = [0];
  const letter: number[] = [0];
  const depth: number[] = [0];
  /** The length of the longest value that ends at a state (0 for none). */
  const ends: number[] = [0];
  /** For a state that ends a value cut at `MAX_PATTERN`: the whole values it stands for. */
  const whole = new Map<number, string[]>();
  const asciiStarts = new Uint8Array(128);
  let wideStarts: Set<number> | undefined;
  for (const needle of unique) {
    let state = 0;
    const pattern = needle.length > MAX_PATTERN ? needle.slice(0, MAX_PATTERN) : needle;
    for (let index = 0; index < pattern.length; index += 1) {
      const code = pattern.charCodeAt(index);
      if (index === 0) {
        if (code < 128) asciiStarts[code] = 1;
        else (wideStarts ??= new Set()).add(code);
      }
      const key = state * 65_536 + code;
      let next = edges.get(key);
      if (next === undefined) {
        next = parent.length;
        edges.set(key, next);
        parent.push(state);
        letter.push(code);
        depth.push((depth[state] ?? 0) + 1);
        ends.push(0);
      }
      state = next;
    }
    ends[state] = pattern.length;
    if (pattern.length !== needle.length) whole.set(state, [...(whole.get(state) ?? []), needle]);
  }
  const fail = Array.from({ length: parent.length }, () => 0);
  const order = Array.from({ length: parent.length - 1 }, (_, index) => index + 1).sort((a, b) => (depth[a] ?? 0) - (depth[b] ?? 0));
  const step = (from: number, code: number): number => {
    let state = from;
    for (;;) {
      const next = edges.get(state * 65_536 + code);
      if (next !== undefined) return next;
      if (state === 0) return 0;
      state = fail[state] ?? 0;
    }
  };
  for (const state of order) {
    const above = parent[state] ?? 0;
    fail[state] = above === 0 ? 0 : step(fail[above] ?? 0, letter[state] ?? 0);
    if (fail[state] === state) fail[state] = 0;
    if ((ends[state] ?? 0) === 0) ends[state] = ends[fail[state] ?? 0] ?? 0;
  }

  const ranges = (text: string): Array<[number, number]> => {
    const found: Array<[number, number]> = [];
    const lower = lowered(text);
    let state = 0;
    for (let at = 0; at < lower.length; at += 1) {
      const code = lower.charCodeAt(at);
      if (code === 60 && lower.startsWith(HIDDEN, at)) {
        state = 0;
        at += HIDDEN.length - 1;
        continue;
      }
      if (state === 0 && (code < 128 ? asciiStarts[code] === 0 : wideStarts === undefined || !wideStarts.has(code))) continue;
      state = step(state, code);
      const length = ends[state] ?? 0;
      if (length === 0) continue;
      let start = at + 1 - length;
      const long = whole.get(state);
      let end = at + 1;
      if (long !== undefined) {
        // As far as the text follows the whole value, so no part of a value longer than its pattern is left.
        for (const full of long) {
          let same = MAX_PATTERN;
          while (same < full.length && lower.charCodeAt(start + same) === full.charCodeAt(same)) same += 1;
          end = Math.max(end, start + same);
        }
      }
      // Overlapping matches become one range.
      while (found.length > 0) {
        const last = found[found.length - 1];
        if (last === undefined || last[1] <= start) break;
        start = Math.min(start, last[0]);
        end = Math.max(end, last[1]);
        found.pop();
      }
      found.push([start, end]);
      if (end > at + 1) {
        at = end - 1;
        state = 0;
      }
    }
    return found;
  };
  return {
    size: unique.size,
    ranges,
    has: (text) => ranges(text).length > 0,
    scrub: (text) => {
      const found = ranges(text);
      if (found.length === 0) return undefined;
      let out = '';
      let from = 0;
      for (const [start, end] of found) {
        out += text.slice(from, start) + HIDDEN;
        from = end;
      }
      return out + text.slice(from);
    },
  };
}

/**
 * The forms a value takes in an address: as it is, percent-encoded (`encodeURIComponent`, `encodeURI`), and encoded as a
 * form sends it, which also encodes `!'()~` and writes a space as a plus.
 */
export function addressForms(needles: Iterable<string>): string[] {
  const forms = new Set<string>();
  for (const needle of needles) {
    const text = collapse(needle);
    forms.add(text);
    try {
      const component = encodeURIComponent(text);
      forms.add(component);
      forms.add(encodeURI(text));
      forms.add(component.replace(/%20/g, '+'));
      const form = component.replace(/[!'()~]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
      forms.add(form);
      forms.add(form.replace(/%20/g, '+'));
    } catch {
      // A lone surrogate cannot be encoded; the plain form still stands.
    }
  }
  return [...forms];
}

/**
 * Replaces whole-word occurrences of short values (fewer than `MIN_SUBSTRING` characters), around any marker already in the
 * text. The caller keeps the set small; a value with no letters or digits at its ends is matched as written.
 */
export function shortScrub(text: string, needles: Iterable<string>): string | undefined {
  return shortScrubber(needles)(text);
}

const shortCache = new Map<string, (text: string) => string | undefined>();

/** The same, compiled once for a set of values. */
export function shortScrubber(needles: Iterable<string>): (text: string) => string | undefined {
  const list = [...new Set(needles)]
    .map((needle) => collapse(needle))
    .filter((needle) => needle !== '' && needle.length < MIN_SUBSTRING)
    .sort((a, b) => b.length - a.length);
  const key = list.join('\u0000');
  const cached = shortCache.get(key);
  if (cached !== undefined) return cached;
  let scrub: (text: string) => string | undefined = () => undefined;
  if (list.length > 0) {
    // One pass over the text whatever the number of values: at each position only the lengths a value can have are looked up.
    const wanted = new Set(list.map((needle) => lowered(needle)));
    const lengths = [...new Set([...wanted].map((needle) => needle.length))].sort((a, b) => b - a);
    const isWord = (character: string | undefined): boolean => character !== undefined && /^[\p{L}\p{N}]$/u.test(character);
    const before = (text: string, at: number): string | undefined => {
      if (at <= 0) return undefined;
      const low = text.charCodeAt(at - 1);
      return low >= 0xdc00 && low <= 0xdfff && at >= 2 ? text.slice(at - 2, at) : text.charAt(at - 1);
    };
    const after = (text: string, at: number): string | undefined => {
      if (at >= text.length) return undefined;
      return String.fromCodePoint(text.codePointAt(at) ?? 0);
    };
    scrub = (text) => {
      const lower = lowered(text);
      let out = '';
      let from = 0;
      let changed = false;
      for (let at = 0; at < lower.length; ) {
        if (lower.charCodeAt(at) === 60 && lower.startsWith(HIDDEN, at)) {
          at += HIDDEN.length;
          continue;
        }
        let hit = 0;
        if (!isWord(before(lower, at))) {
          for (const length of lengths) {
            if (at + length <= lower.length && wanted.has(lower.slice(at, at + length)) && !isWord(after(lower, at + length))) {
              hit = length;
              break;
            }
          }
        }
        if (hit === 0) {
          at += 1;
        } else {
          out += text.slice(from, at) + HIDDEN;
          at += hit;
          from = at;
          changed = true;
        }
      }
      return changed ? out + text.slice(from) : undefined;
    };
  }
  if (shortCache.size > 500) shortCache.clear();
  shortCache.set(key, scrub);
  return scrub;
}

// What the extension still knows about secrets it saw on a tab, so that text it reports later (a tab's title and address,
// which a form that sends the password in its address puts there) is scrubbed too, with no read between.
//
// A tab's own values are the ones its pages held. They are taken out of everything a read of it reports. A form can also
// be sent by name into another tab of its tree of openers (`opened-tabs.ts`), so the values of every tab of a tree are
// kept once more for the tree, apart from the tabs' own: a tab's tree values are taken out of its title and address only,
// in the forms an address holds them, so a short value does not blank the text of the other tabs. A tree value its address
// holds becomes one of its own, since its page can echo what its address carries.
//
// A value the owner entered from the side panel (a `fill` with `secret`) is none of these: it is kept in a set of its own
// and taken out of what every tab reports, since a copy of it can reach any tab (a page that echoes it elsewhere, or the
// clipboard). That set lives for the browser session, in session storage too, so a worker that restarts gets it back; the
// values pages held never push it out, and only the owner adds to it.
const REMEMBER_MS = 30 * 60_000;
const MAX_TABS = 200;
const MAX_PER_TAB = 400;
const MAX_TREES = 200;

interface Remembered {
  at: number;
  needles: Set<string>;
  /** Matchers built from `needles`, and each address form lower-cased with its value, dropped whenever they change. */
  plain?: Matcher;
  address?: Matcher;
  forms?: Array<[form: string, needle: string]>;
}

const remembered = new Map<number, Remembered>();
const byTree = new Map<number, Remembered>();
onTreeClosed((tree) => byTree.delete(tree));
/** The values the owner entered from the side panel, for the browser session; never dropped for a page's values. */
const owner: Remembered = { at: 0, needles: new Set<string>() };

/** Each of the entry's values in its address forms, lower-cased, kept until the values change. */
function formsOf(entry: Remembered): Array<[string, string]> {
  return (entry.forms ??= [...entry.needles].flatMap((needle) => addressForms([needle]).map((form): [string, string] => [form.toLowerCase(), needle])));
}

/** The entry's values as they are matched in a title or a message (`plain`) or in an address, kept until they change. */
function matcherOf(entry: Remembered, address: boolean): Matcher {
  return address ? (entry.address ??= matcher(formsOf(entry).map(([form]) => form))) : (entry.plain ??= matcher(entry.needles));
}

function needlesOf(needles: Iterable<string>): Set<string> {
  const texts = new Set<string>();
  for (const needle of needles) {
    const text = collapse(needle);
    if (text.length >= MIN_SUBSTRING) texts.add(text);
  }
  return texts;
}

/** An entry still in time, or `undefined` (and dropped) once it lapsed. */
function live(entries: Map<number, Remembered>, key: number | undefined, now: number): Remembered | undefined {
  if (key === undefined) return undefined;
  const entry = entries.get(key);
  if (entry !== undefined && now - entry.at > REMEMBER_MS) {
    entries.delete(key);
    return undefined;
  }
  return entry;
}

/**
 * Adds `texts` to the entry under `key` and makes it the newest, dropping the oldest entry past `max`; other maps are
 * untouched. Within the entry a value seen again becomes its newest, and past `MAX_PER_TAB` its oldest values go, so a
 * page that shows many new values cannot keep a later one out.
 */
function store(entries: Map<number, Remembered>, key: number, texts: Set<string>, now: number, max: number): void {
  const entry = live(entries, key, now) ?? { at: now, needles: new Set<string>() };
  let changed = false;
  for (const text of texts) {
    if (!entry.needles.delete(text)) changed = true;
    entry.needles.add(text);
  }
  for (const oldest of entry.needles) {
    if (entry.needles.size <= MAX_PER_TAB) break;
    entry.needles.delete(oldest);
    changed = true;
  }
  if (changed) {
    delete entry.plain;
    delete entry.address;
    delete entry.forms;
  }
  entry.at = now;
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > max) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/**
 * Remembers values (of `MIN_SUBSTRING` characters or more) seen in secret fields of a tab: as its own, and for its tree of
 * openers when it has one. A tab with no such value gets no entry; one it has already is kept for longer.
 */
export function rememberSecrets(tabId: number, needles: Iterable<string>, now = Date.now()): void {
  for (const [id, entry] of remembered) if (now - entry.at > REMEMBER_MS) remembered.delete(id);
  for (const [tree, entry] of byTree) if (now - entry.at > REMEMBER_MS) byTree.delete(tree);
  const texts = needlesOf(needles);
  // The owner's values are kept apart, so they never count against a tab's or a tree's cap.
  for (const text of owner.needles) texts.delete(text);
  if (texts.size === 0) {
    const entry = remembered.get(tabId);
    if (entry !== undefined) store(remembered, tabId, texts, now, MAX_TABS);
    return;
  }
  store(remembered, tabId, texts, now, MAX_TABS);
  const tree = treeOfTab(tabId);
  if (tree !== undefined) store(byTree, tree, texts, now, MAX_TREES);
}

/** The tab's own values and the owner's: what a read of it takes out of its whole page. */
export function knownSecrets(tabId: number, now = Date.now()): string[] {
  const entry = live(remembered, tabId, now);
  return [...new Set([...(entry?.needles ?? []), ...owner.needles])];
}

export function forgetSecrets(tabId: number): void {
  remembered.delete(tabId);
}

/**
 * Makes the values of the tab's tree that its address holds (in any address form) its own, so a read of its page takes
 * them out of its text too. Called with the address before a read and whenever an address is reported.
 */
export function promoteAddressSecrets(tabId: number, address: string, now = Date.now()): void {
  const tree = live(byTree, treeOfTab(tabId), now);
  if (tree === undefined || address === '' || !matcherOf(tree, true).has(address)) return;
  const own = live(remembered, tabId, now)?.needles;
  const lower = address.toLowerCase();
  const found = new Set<string>();
  for (const [form, needle] of formsOf(tree)) if (own?.has(needle) !== true && lower.includes(form)) found.add(needle);
  if (found.size > 0) store(remembered, tabId, found, now, MAX_TABS);
}

/** Makes every value of the tab's tree its own: a form sent into the tab can have put any of them in its page. */
export function promoteTreeSecrets(tabId: number, now = Date.now()): void {
  const tree = live(byTree, treeOfTab(tabId), now);
  if (tree !== undefined) store(remembered, tabId, tree.needles, now, MAX_TABS);
}

/**
 * What a top-frame commit means for a tab's values: one a form sent (`form_submit`, also a POST into a tab of the tree
 * that echoes what it was sent) makes the tree's values the tab's own.
 */
export function noteCommitted(details: { tabId: number; frameId: number; transitionType?: string }): void {
  if (details.frameId === 0 && details.transitionType === 'form_submit') promoteTreeSecrets(details.tabId);
}

/** The browser swapped a tab for another (a prerendered page): the new tab takes over the old one's own values. */
export function replaceSecretsTab(addedTabId: number, removedTabId: number): void {
  const entry = remembered.get(removedTabId);
  if (entry === undefined) return;
  remembered.delete(removedTabId);
  remembered.set(addedTabId, entry);
}

/** Text the page wrote (a dialog's message), with the tab's own values and the owner's taken out. */
export function scrubKnown(tabId: number, text: string): string {
  if (text === '') return text;
  const own = live(remembered, tabId, Date.now());
  const out = own === undefined ? text : (matcherOf(own, false).scrub(text) ?? text);
  return owner.needles.size === 0 ? out : (matcherOf(owner, false).scrub(out) ?? out);
}

/**
 * A tab's title or address as the agent may see it: its own values taken out (in their address forms in an address), then
 * its tree's values in their address forms, then the owner's, as its own. The matcher leaves the earlier passes' markers
 * alone.
 */
export function scrubReported(tabId: number | undefined, text: string, address: boolean): string {
  if (text === '') return text;
  const withoutOwner = (out: string): string => (owner.needles.size === 0 ? out : (matcherOf(owner, address).scrub(out) ?? out));
  if (tabId === undefined) return withoutOwner(text);
  const now = Date.now();
  if (address) promoteAddressSecrets(tabId, text, now);
  let out = text;
  const own = live(remembered, tabId, now);
  if (own !== undefined) out = matcherOf(own, address).scrub(out) ?? out;
  const tree = live(byTree, treeOfTab(tabId), now);
  if (tree !== undefined) out = matcherOf(tree, true).scrub(out) ?? out;
  return withoutOwner(out);
}

const OWNER_KEY = 'backseatbrowser.ownerSecrets';
let ownerLoad: Promise<void> = Promise.resolve();
let ownerSave: Promise<void> = Promise.resolve();
/** Whether the stored values could not be read when this worker started, so a save must read them first. */
let ownerLoadFailed = false;

function sessionStorage(): chrome.storage.StorageArea | undefined {
  return (globalThis as { chrome?: { storage?: { session?: chrome.storage.StorageArea } } }).chrome?.storage?.session;
}

/**
 * Remembers a value the owner entered (of `MIN_SUBSTRING` characters or more) for every tab, from now until the browser
 * closes: what any read, title, address, dialog message or `run_js` result reports has it taken out. Written to session
 * storage once the stored values were loaded, so a save never drops what an earlier worker kept: when that load failed,
 * the save reads the stored values once more and merges them first, and writes nothing if it cannot read them. Resolves
 * once the save ended or after `SAVE_WAIT_MS`, whichever is first. A save that failed or comes later is not reported,
 * so a worker that restarts then may not have the value; saves run one after another, so one that never settles holds
 * up the saves after it.
 */
export function rememberOwnerSecret(value: string): Promise<void> {
  let added = false;
  for (const text of needlesOf([value])) {
    if (owner.needles.has(text)) continue;
    owner.needles.add(text);
    added = true;
  }
  if (!added) return boundedWait(ownerSave);
  delete owner.plain;
  delete owner.address;
  delete owner.forms;
  ownerSave = ownerSave
    .then(async () => await ownerLoad)
    .then(async () => {
      // Writing now would replace the stored values this worker could not read with only its own.
      if (ownerLoadFailed && !(await mergeStored(readSession))) return;
      ownerLoadFailed = false;
      await sessionStorage()?.set({ [OWNER_KEY]: [...owner.needles] });
    })
    .catch(() => undefined);
  return boundedWait(ownerSave);
}

/** How long the owner's fill waits for the values to be saved before it goes on. */
export const SAVE_WAIT_MS = 2_000;

/** Resolves when `save` has ended or `SAVE_WAIT_MS` has passed; the save carries on either way. */
async function boundedWait(save: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([save, new Promise<void>((resolve) => (timer = setTimeout(resolve, SAVE_WAIT_MS)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** The values the owner entered, as they are matched. */
export function ownerSecrets(): string[] {
  return [...owner.needles];
}

/**
 * Loads the owner's values a worker kept before it restarted, from session storage, adding to any entered since this one
 * started. `ownerSecretsLoaded` waits for it. A read that fails is tried once more; if that fails too, the set holds only
 * what was entered since this worker started, until a save reads them again.
 */
export function loadOwnerSecrets(stored: () => Promise<unknown> = readSession): Promise<void> {
  ownerLoad = (async () => {
    ownerLoadFailed = !(await mergeStored(stored));
  })();
  return ownerLoad;
}

async function readSession(): Promise<unknown> {
  return (await sessionStorage()?.get(OWNER_KEY))?.[OWNER_KEY];
}

/** Adds the stored values to the set, reading twice at most; false when neither read worked. */
async function mergeStored(stored: () => Promise<unknown>): Promise<boolean> {
  let values: unknown;
  try {
    values = await stored();
  } catch {
    try {
      values = await stored();
    } catch {
      return false;
    }
  }
  if (!Array.isArray(values)) return true;
  const before = owner.needles.size;
  for (const text of needlesOf(values.filter((value): value is string => typeof value === 'string'))) owner.needles.add(text);
  if (owner.needles.size === before) return true;
  delete owner.plain;
  delete owner.address;
  delete owner.forms;
  return true;
}

/** Resolves once the owner's values kept before a worker restart are back; requests from the agent wait for it. */
export async function ownerSecretsLoaded(): Promise<void> {
  await ownerLoad;
}

/**
 * A `run_js` result with the owner's values taken out of every string and key in it, as they are or in an address form.
 * Only a value written out whole is found: the agent's own script can still change it on the way.
 */
export function scrubOwnerValues(value: unknown): unknown {
  if (owner.needles.size === 0) return value;
  const match = matcherOf(owner, true);
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return match.scrub(item) ?? item;
    if (Array.isArray(item)) return item.map(walk);
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, inner]) => [match.scrub(key) ?? key, walk(inner)]));
    }
    return item;
  };
  return walk(value);
}
