/*
 * What one approval card shows, for both kinds of ask: a browser permission prompt from any MCP session, and a T3
 * thread's own approval (a command, a file read or change, a permission). Both take T3 Code's approval anatomy
 * (`ComposerPendingApprovalActions` in T3's web app): Decline and the primary answer on the row, every other answer
 * under More. A browser prompt's lasting choice is one of those others, so it is kept but never the dominant button.
 */
import { actStepsText, AGENT_NAME_MAX, cleanName, fieldWords, isolate, plainName, type ActStepSummary, type ToolSession } from '@backseat-browser/protocol';

import type { PermissionDecision, PermissionPrompt } from '../../src/permissions';
import type { SecretRequest } from '../../src/secret-fill';
import type { ThreadConfirm, ThreadConfirmDecision } from '../../src/thread-confirm';
import type { PendingApproval } from './lib/thread-model';
import { promptChoices, rowsShifted } from './prompt-choices';

/** How long a card takes no answer after it appears, after cards shift around it, and after it becomes the keyed card. */
export const BUTTON_DELAY_MS = 500;

export interface ApprovalAction<D extends string = string> {
  decision: D;
  /** Says exactly what the answer grants. */
  label: string;
  /** The rest of what a lasting choice means, under its label. */
  detail?: string;
  /** T3's caution for this answer, shown on it as T3 shows it. */
  warning?: string;
}

export interface ApprovalModel<D extends string = string> {
  /**
   * The one line saying what is asked. `subject` is the part set in mono: a site, a command or a path. `who` is the
   * asker's name, already cleaned and short (see `Asker`); the card and the notification show it in “ ” unless `known`.
   */
  ask: {
    /** Words before `who`, for an ask that is a question (`Is`). */
    lead?: string;
    who?: string;
    known?: true;
    /** The asking session's short id, shown after `who` so two sessions of one client can be told apart (the thread question). */
    whoId?: string;
    verb: string;
    subject: string;
    mono: boolean;
    /** The subject is a name somebody else chose, already cleaned: shown in “ ” and in a `<bdi>`. */
    quoted?: true;
    /** What ends the line (`?`). */
    end?: string;
  };
  /** A line under it: the address a prompt would load, or T3's reason. */
  detail?: { text: string; mono: boolean };
  /** The tab the ask is about, by its title: `“Title”`, or `in “Title”` under an address (the quotes the action's names use). */
  tab?: string;
  /** Absent when the asker offers no such answer: nothing is drawn for it and no key gives it. */
  decline?: ApprovalAction<D>;
  primary?: ApprovalAction<D>;
  /** Everything else, in T3's order, behind More. */
  more: ApprovalAction<D>[];
  /** Why no answer can be given now; every answer is disabled while it is set. */
  unanswerable?: string;
}

const plain = (text: string): string => [...text].filter((character) => (character.codePointAt(0) ?? 0) >= 32).join('');
/**
 * A tab's title as the card shows it, in the curly quotes the action's names use: the page chooses it, so it is cleaned
 * as an agent's name is (`cleanName`): one line, no hidden, blank-filler or reordering characters, and no quote mark of
 * its own. It is not cut here: the card's line shows it on one row and ends it with an ellipsis.
 */
const plainTitle = cleanName;

const CLIENT_NAMES: Record<string, string> = { 'claude-code': 'Claude Code', 'codex-mcp-client': 'Codex', codex: 'Codex', t3code: 'T3 Code' };

/**
 * Who asks, for a card, a list or a notification. A plain string is a name somebody else chose (an MCP client, a T3
 * thread), so it is cleaned, cut to `AGENT_NAME_MAX` characters and shown in “ ” like an element's name. Only a name
 * this panel's own mapping made from a well-known client id is `known` and shown bare (`askerOf`); a client that sends
 * the text `Claude Code` itself is not.
 */
export type Asker = string | { name: string; known?: true };

/** What a name with nothing left after cleaning (a name of only blanks) is called, as the server calls it. */
const UNNAMED = 'MCP client';

/** The name a well-known MCP client's id maps to (`claude-code · 1e2fb543` is Claude Code), else undefined. */
export function mappedClientName(sessionName: string): string | undefined {
  const client = sessionName.split(' · ')[0]?.trim() ?? sessionName;
  return Object.hasOwn(CLIENT_NAMES, client) ? CLIENT_NAMES[client] : undefined;
}

/** An MCP client's name for people, as a card or a list shows it: `claude-code · 1e2fb543` is Claude Code; any other is cleaned and cut (`Asker`). */
export function clientName(sessionName: string): string {
  return clientAsker(sessionName).name;
}

function clientAsker(sessionName: string): { name: string; known?: true } {
  const mapped = mappedClientName(sessionName);
  if (mapped !== undefined) return { name: mapped, known: true };
  // The server cleans and cuts a name, but an older helper sends what the client chose: up to 80 characters of anything.
  return { name: plainName(sessionName.split(' · ')[0] ?? sessionName, AGENT_NAME_MAX) || UNNAMED };
}

/**
 * Who a card or a row names for a session: the title of the T3 thread it runs for when it has one (the thread's title
 * is not known to be the agent's name, so it is shown in “ ” as any chosen name is), else the MCP client's name. A
 * title with nothing left after cleaning is no name.
 */
export function askerOf(sessionName: string, threadTitle?: string): { name: string; known?: true } {
  const title = threadTitle === undefined ? '' : plainName(threadTitle, AGENT_NAME_MAX);
  return title === '' ? clientAsker(sessionName) : { name: title };
}

/**
 * The asker's name as the card and the notification show it: in “ ” unless this panel's own mapping made it. The card
 * puts it in a `<bdi>`; a plain string (the notification) asks for `isolated`, which puts the chosen name in an isolate
 * inside the quotes.
 */
export function askerText(ask: Pick<ApprovalModel['ask'], 'who' | 'known' | 'whoId'>, isolated = false): string {
  if (ask.who === undefined || ask.who === '') return '';
  const name = ask.known === true ? ask.who : `“${isolated ? isolate(ask.who) : ask.who}”`;
  return ask.whoId === undefined ? name : `${name} (session ${ask.whoId})`;
}

/**
 * The tooltip of a "Using the browser" row: the row's name, then the client's name when a thread names the row, then
 * the tabs. A tooltip is plain text, so each chosen name is in its own isolate (the row's JSX has a `<bdi>` for each).
 */
export function sessionRowTitle(name: string, client: string | undefined, tabs: string): string {
  return `${isolate(name)} · ${client === undefined ? tabs : `${isolate(client)} · ${tabs}`}`;
}

/** The ask line's `who`, and whether it is a known client's, from whatever asker the caller has. */
function whoOf(asker: Asker): { who: string; known?: true } {
  const { name, known } = typeof asker === 'string' ? { name: asker, known: undefined } : asker;
  return { who: plainName(name, AGENT_NAME_MAX) || UNNAMED, ...(known === true ? { known } : {}) };
}

const VERB: Record<PermissionPrompt['tool'], string> = {
  read: 'wants to read',
  open: 'wants to open',
  act: 'wants to act on',
  run_js: 'wants to run JavaScript on',
};

/** Most characters of what an act prompt says it will do, so the ask line, site and all, stays within the card's three lines. */
const ACT_ASK_MAX = 48;

/**
 * What an act prompt asks to do, from the steps the MCP server described (`click “Add to cart”`): all of it when it is
 * short, else its first part and "and more", else its first step alone with a shorter name and "and more". Whatever the
 * steps, the words stay within `ACT_ASK_MAX`, so "on <site>" is never pushed off the line: when even the first step with
 * a name of 8 characters is longer, the card asks to act.
 */
function actVerb(steps: readonly ActStepSummary[] | undefined): string {
  if (steps === undefined || steps.length === 0) return VERB.act;
  for (const limits of [{}, { phrases: 1 }]) {
    const words = actStepsText(steps, 'ask', limits);
    if (words.length <= ACT_ASK_MAX) return `wants to ${words} on`;
  }
  const [first] = steps;
  if (first === undefined) return VERB.act;
  for (const name of [24, 16, 8]) {
    const words = `${actStepsText([first], 'ask', { name })}${steps.length > 1 ? ' and more' : ''}`;
    if (words.length <= ACT_ASK_MAX) return `wants to ${words} on`;
  }
  return VERB.act;
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/**
 * A browser permission prompt: who asks, the verb and the site; then the address it would load, if any, and the tab it is
 * about by its title (a `goto`, `back`, `forward` or `reload` has both).
 */
export function promptApproval(prompt: PermissionPrompt, asker: Asker): ApprovalModel<PermissionDecision> {
  const choices = promptChoices(prompt.tool);
  const pick = (test: (decision: PermissionDecision) => boolean): ApprovalAction<PermissionDecision> => {
    const found = choices.find((choice) => test(choice.decision));
    if (found === undefined) throw new Error(`No ${prompt.tool} prompt choice`);
    return { decision: found.decision, label: found.label, ...(found.detail === undefined ? {} : { detail: found.detail }) };
  };
  const address = prompt.url === undefined ? undefined : plain(prompt.url);
  const quoted = prompt.tab === undefined ? undefined : `“${plainTitle(prompt.tab.title) || '(untitled)'}”`;
  const tab = quoted === undefined ? undefined : address === undefined ? quoted : `in ${quoted}`;
  return {
    ask: { ...whoOf(asker), verb: prompt.tool === 'act' ? actVerb(prompt.steps) : VERB[prompt.tool], subject: hostOf(prompt.origin), mono: true },
    ...(address === undefined ? {} : { detail: { text: address, mono: true } }),
    ...(tab === undefined ? {} : { tab }),
    decline: pick((decision) => decision === 'decline'),
    primary: pick((decision) => decision === 'allow-once'),
    more: [pick((decision) => decision !== 'allow-once' && decision !== 'decline')],
  };
}

/**
 * What a request for a value asks, with the field's name shortened until the words fit `ACT_ASK_MAX`, as an act prompt's do,
 * so the ask line keeps the site and the card its height with the input row under it.
 */
function secretVerb(request: SecretRequest): string {
  for (const name of [40, 24, 16, 8]) {
    const words = `wants you to enter ${fieldWords(request.field, name)} on`;
    if (words.length <= ACT_ASK_MAX) return words;
  }
  return 'wants you to enter a value on';
}

/** The answers to a request for a value only the owner enters. */
export type SecretDecision = 'fill' | 'decline';

/**
 * A request for a value only the owner enters (`fill` with `secret`): who asks, the field as the agent's reads named it and
 * the site, then the tab by its title; Decline and Fill, nothing under More. The masked input is the card's own.
 */
export function secretApproval(request: SecretRequest, asker: Asker): ApprovalModel<SecretDecision> {
  return {
    ask: { ...whoOf(asker), verb: secretVerb(request), subject: hostOf(request.origin), mono: true },
    tab: `“${plainTitle(request.tab.title) || '(untitled)'}”`,
    decline: { decision: 'decline', label: 'Decline' },
    primary: { decision: 'fill', label: 'Fill' },
    more: [],
  };
}

/**
 * The session as the thread question names it: the MCP client's own name, cleaned and cut, always in “ ” (never the
 * panel's mapping of a well-known client id, which any client can send), and the session's short id: the first 8
 * letters and digits of its id, as the server ends the session's name with them (`claude-code · 1e2fb543`).
 */
export function confirmAsker(session: ToolSession): { who: string; whoId?: string } {
  const whoId = session.id.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  const suffix = ` · ${whoId}`;
  const client = whoId !== '' && session.name.endsWith(suffix) ? session.name.slice(0, -suffix.length) : session.name;
  return { who: plainName(client, AGENT_NAME_MAX) || UNNAMED, ...(whoId === '' ? {} : { whoId }) };
}

/**
 * Whether a session is the T3 thread whose claim code it presented, asked where no thread can be proven (Windows): "Is
 * “<client>” (session <id>) the T3 thread “<title>”?". The session is named by `confirmAsker` (never a thread's title,
 * never the panel's mapping), and the title is the thread's as the panel knows it, cleaned and cut as a chosen name is;
 * when the panel does not know the thread, its id stands in, in mono. No and Yes, nothing under More; it is answered by
 * click only.
 */
export function threadConfirmApproval(confirm: ThreadConfirm, threadTitle: string | undefined): ApprovalModel<ThreadConfirmDecision> {
  const title = threadTitle === undefined ? '' : plainName(threadTitle, AGENT_NAME_MAX);
  const subject = title === '' ? { subject: plainName(confirm.threadId, AGENT_NAME_MAX) || 'unknown', mono: true } : { subject: title, mono: false, quoted: true as const };
  return {
    ask: { lead: 'Is', ...confirmAsker(confirm.session), verb: 'the T3 thread', ...subject, end: '?' },
    detail: { text: "It presented that thread's claim code. Yes gives it the thread's shared tabs and Full access.", mono: false },
    decline: { decision: 'no', label: 'No' },
    primary: { decision: 'yes', label: 'Yes' },
    more: [],
  };
}

const T3_VERB: Record<string, { verb: string; mono: boolean }> = {
  command: { verb: 'Run', mono: true },
  'file-change': { verb: 'Change', mono: true },
  'file-read': { verb: 'Read', mono: true },
  permission: { verb: 'Allow', mono: false },
  'mcp-elicitation': { verb: 'Allow', mono: false },
};

/** T3's answer order: Cancel, Decline, the lasting ones, Approve. Decline and Approve go on the row, the rest under More. */
const T3_ORDER = ['cancel', 'decline', 'acceptForSession', 'acceptAlways', 'accept'];

/**
 * A T3 thread's approval: the command or path asked about, T3's reason under it, and only the answers T3 offers. With no
 * `accept` there is no primary answer and Enter gives nothing; with no `decline`, Escape gives nothing.
 */
export function t3Approval(approval: PendingApproval): ApprovalModel {
  const kind = T3_VERB[approval.kind] ?? { verb: 'Allow', mono: false };
  const options = [...approval.options].sort((a, b) => rank(a.decision) - rank(b.decision));
  const action = (option: (typeof options)[number]): ApprovalAction => ({ decision: option.decision, label: option.label, ...(option.warning === undefined || option.warning === '' ? {} : { warning: option.warning }) });
  const decline = options.find((option) => option.decision === 'decline');
  const primary = options.find((option) => option.decision === 'accept');
  return {
    ask: { verb: kind.verb, subject: approval.title, mono: kind.mono },
    ...(approval.detail === undefined || approval.detail === '' ? {} : { detail: { text: approval.detail, mono: false } }),
    ...(decline === undefined ? {} : { decline: action(decline) }),
    ...(primary === undefined ? {} : { primary: action(primary) }),
    more: options.filter((option) => option.decision !== 'decline' && option.decision !== 'accept').map(action),
    // T3's own words when the provider can no longer take an answer (TimelinePendingApprovalRow).
    ...(approval.responseCapability === 'live' ? {} : { unanswerable: 'Provider process is gone. Interrupt or restart the run to respond.' }),
  };
}

function rank(decision: string): number {
  const index = T3_ORDER.indexOf(decision);
  return index === -1 ? T3_ORDER.length - 1.5 : index;
}

export interface KeyLike {
  key: string;
  repeat: boolean;
  defaultPrevented: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target: unknown;
}

/** True for Enter and Escape, the two keys that can answer a card. */
export const isAnswerKey = (key: string): boolean => key === 'Enter' || key === 'Escape' || key === 'Esc';

/** Open popovers, menus and dialogs: while one is open it may cover a card, so no key answers one. */
export const COVERING = '.popover, [role="dialog"], [role="menu"]';

/**
 * Which answer a key gives the keyed card, if any: Enter the primary answer, Escape Decline. Only with no modifier, not
 * held down, not mid-composition, never while something `covered` the panel (`COVERING`), and never while the owner
 * types in a field or works a menu or dialog. Enter on a button or link is that control's own. Escape declines only from
 * the panel's body or from inside the card itself.
 */
export function approvalKey(event: KeyLike, card?: { contains: (node: never) => boolean } | null, covered = false): 'primary' | 'decline' | undefined {
  if (covered) return undefined;
  if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return undefined;
  if (event.isComposing === true || event.keyCode === 229) return undefined;
  const answer = event.key === 'Enter' ? 'primary' : event.key === 'Escape' || event.key === 'Esc' ? 'decline' : undefined;
  if (answer === undefined) return undefined;
  const target = event.target as { closest?: (selector: string) => unknown; tagName?: string } | null;
  if (target === null || typeof target !== 'object' || typeof target.closest !== 'function') return answer;
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="menu"], [role="listbox"]') !== null) return undefined;
  if (answer === 'primary') return target.closest('button, a[href], summary, [role="button"], [role="menuitem"]') === null ? answer : undefined;
  const onBody = target.tagName === 'BODY' || target.tagName === 'HTML';
  return onBody || card?.contains(target as never) === true ? answer : undefined;
}

/**
 * Brings the locks up to date for one screen's cards, all in one list in key order (browser prompts, then the thread's T3
 * approval), so one card leaving shifts the others whichever kind they are. A card is locked for `BUTTON_DELAY_MS` when
 * it appears, every card when one above another appeared or went away, and a card whenever it becomes the keyed one.
 * `locks` maps a card's id to the time its lock ends; `before` is what the last call saw.
 */
export function updateLocks(locks: Map<string, number>, before: { order: readonly string[]; keyed: string | undefined }, order: readonly string[], keyed: string | undefined, now: number): void {
  const until = now + BUTTON_DELAY_MS;
  if (order.join('\n') !== before.order.join('\n')) {
    const shifted = rowsShifted(before.order, order);
    const seen = new Set(before.order);
    for (const id of order) if (shifted || !seen.has(id)) locks.set(id, until);
    for (const id of locks.keys()) if (!order.includes(id)) locks.delete(id);
  }
  if (keyed !== undefined && keyed !== before.keyed) locks.set(keyed, Math.max(locks.get(keyed) ?? 0, until));
}

/**
 * Locks every card for `BUTTON_DELAY_MS`, as when the panel is shown again after it was hidden: the owner has not seen
 * what the cards hold now.
 */
export function lockAll(locks: Map<string, number>, order: readonly string[], now: number): void {
  for (const id of order) locks.set(id, Math.max(locks.get(id) ?? 0, now + BUTTON_DELAY_MS));
}

/**
 * The card Enter and Escape answer: the first in key order that is fully on screen. None when no card is. Only browser
 * prompts take keys; a T3 approval, as in T3's own client, is answered by click.
 */
export function keyedCard(order: readonly string[], visible: ReadonlySet<string>): string | undefined {
  return order.find((id) => visible.has(id));
}

/**
 * Lets a key answer only a press that began after the card became keyed. An Enter or Escape still held from before the
 * change (the press that answered the card before it, say) answers nothing until it is released.
 */
export class KeyGate {
  private readonly held = new Set<string>();
  private armed = true;

  /** The keyed card changed. */
  changed(): void {
    this.armed = ![...this.held].some(isAnswerKey);
  }

  /** A key went down. True when this press may answer the keyed card. */
  down(key: string): boolean {
    const may = this.armed;
    this.held.add(key);
    return may;
  }

  up(key: string): void {
    this.held.delete(key);
    if (![...this.held].some(isAnswerKey)) this.armed = true;
  }

  /** The panel lost focus, so the key-ups it missed cannot be waited for. */
  reset(): void {
    this.held.clear();
    this.armed = true;
  }
}

/** The least room the open More menu leaves between itself and the panel's edges (the panel's `--gutter`), and its gap to the button. */
const MENU_EDGE = 12;
const MENU_GAP = 4;

/**
 * Where the open More menu stands, in the panel's viewport: its right edge on the button's right edge, above the button
 * (below it when the room above is too small), then moved to keep `MENU_EDGE` clear of every edge of the panel. The
 * button sits wherever the card's answers end, not at the panel's right edge, so the menu's own width decides whether
 * a right-aligned menu would leave the panel.
 */
export function menuPlace(button: { right: number; top: number; bottom: number }, menu: { width: number; height: number }, viewport: { width: number; height: number }): { left: number; top: number } {
  const inside = (value: number, size: number, room: number): number => Math.max(MENU_EDGE, Math.min(value, room - MENU_EDGE - size));
  const above = button.top - MENU_GAP - menu.height;
  return {
    left: inside(button.right - menu.width, menu.width, viewport.width),
    top: inside(above >= MENU_EDGE ? above : button.bottom + MENU_GAP, menu.height, viewport.height),
  };
}
