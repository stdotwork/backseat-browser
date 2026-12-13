import { describe, expect, it } from 'vitest';

import { approvalKey, askerOf, askerText, BUTTON_DELAY_MS, clientName, KeyGate, keyedCard, lockAll, menuPlace, promptApproval, secretApproval, sessionRowTitle, t3Approval, threadConfirmApproval, updateLocks, type ApprovalModel } from '../entrypoints/sidepanel/approval-model';
import { t3ThreadView, type PendingApproval } from '../entrypoints/sidepanel/lib/thread-model';
import type { PermissionPrompt } from '../src/permissions';

const session = { id: 's', name: 'claude-code · 1234' };
const prompt = (tool: PermissionPrompt['tool'], extra: { tab?: PermissionPrompt['tab'] | null; url?: string; steps?: NonNullable<PermissionPrompt['steps']> } = {}): PermissionPrompt => {
  const tab = extra.tab === undefined ? { id: 7, title: 'Cable Shop – USB-C cables' } : extra.tab;
  return { id: `p-${tool}`, origin: 'http://127.0.0.1:41889', tool, session, ...(tab === null ? {} : { tab }), ...(extra.url === undefined ? {} : { url: extra.url }), ...(extra.steps === undefined ? {} : { steps: extra.steps }) };
};
/** The answers in the order a card draws them: Decline, the primary one, then each under More. */
const answers = (model: ApprovalModel): string[] => [model.decline?.decision, model.primary?.decision, ...model.more.map((action) => action.decision)].filter((decision): decision is string => decision !== undefined);
const t3 = (options: PendingApproval['options'], extra: Partial<PendingApproval> = {}): PendingApproval => ({ requestId: 'r1', responseCapability: 'live', kind: 'command', title: 'npm run build', options, ...extra });

describe('one approval card for both kinds of ask', () => {
  it('draws a browser prompt and a T3 approval with the same parts in T3 order', () => {
    const browser = promptApproval(prompt('act'), 'Claude Code');
    const command = t3Approval(
      t3(
        [
          { decision: 'accept', label: 'Approve' },
          { decision: 'acceptForSession', label: 'Always allow this session' },
          { decision: 'decline', label: 'Decline' },
          { decision: 'cancel', label: 'Cancel' },
        ],
        { detail: 'in /home/dev/shop-site' },
      ),
    );
    expect(answers(browser)).toEqual(['decline', 'allow-once', 'always-allow']);
    // T3's own order: Decline and Approve on the row, Cancel and the lasting answer under More.
    expect(answers(command)).toEqual(['decline', 'accept', 'cancel', 'acceptForSession']);
    expect(command.ask).toEqual({ verb: 'Run', subject: 'npm run build', mono: true });
    expect(command.detail).toEqual({ text: 'in /home/dev/shop-site', mono: false });
  });

  it('says who asks, what and on which site, then the tab', () => {
    const model = promptApproval(prompt('run_js'), 'Claude Code');
    expect(model.ask).toEqual({ who: 'Claude Code', verb: 'wants to run JavaScript on', subject: '127.0.0.1:41889', mono: true });
    expect(model.tab).toBe('“Cable Shop – USB-C cables”');
    expect(model.detail).toBeUndefined();
  });

  it('names what an act will do, from the steps the server described, and keeps it to the card', () => {
    const steps = [{ action: 'click' as const, target: { role: 'button', name: 'Add to cart' } }];
    expect(promptApproval(prompt('act', { steps }), 'Claude Code').ask).toEqual({ who: 'Claude Code', verb: 'wants to click “Add to cart” on', subject: '127.0.0.1:41889', mono: true });
    // A long batch keeps its first part and says there is more; one with nothing known says "act on".
    const long = [
      { action: 'fill' as const, target: { role: 'textbox', name: 'Shipping address line one' } },
      { action: 'fill' as const, target: { role: 'textbox', name: 'Shipping address line two' } },
      { action: 'click' as const, target: { role: 'button', name: 'Continue to payment' } },
    ];
    expect(promptApproval(prompt('act', { steps: long }), 'Codex').ask.verb).toBe('wants to fill “Shipping address line o…” and more on');
    expect(promptApproval(prompt('act', { steps: long.slice(2) }), 'Codex').ask.verb).toBe('wants to click “Continue to payment” on');
    expect(promptApproval(prompt('act', { steps: [{ action: 'click' as const }] }), 'Codex').ask.verb).toBe('wants to click an element on');
    expect(promptApproval(prompt('act'), 'Codex').ask.verb).toBe('wants to act on');
  });

  it('never lets what an act will do push "on <site>" off its line', () => {
    const verb = (steps: NonNullable<PermissionPrompt['steps']>): string => promptApproval(prompt('act', { steps }), 'Codex').ask.verb;
    const named = (name: string) => ({ action: 'select' as const, target: { role: 'combobox', name } });
    // The first step alone, its name shortened until the words fit.
    expect(verb([named('Delivery window for the second address'), named('Gift wrap')])).toBe('wants to choose an option in “Delivery window…” and more on');
    // A key is shown only with each modifier once and within 24 characters; a longer chain is a key, unnamed.
    expect(verb([{ action: 'press' as const, key: 'Control+Shift+Alt+Meta+ArrowRight+Control+Shift+Alt+Meta' }])).toBe('wants to press a key on');
    for (const steps of [[named('x'.repeat(200))], [named('x'.repeat(200)), named('y')], [{ action: 'press' as const, key: 'K'.repeat(200) }]]) {
      expect(verb(steps).length - 'wants to  on'.length).toBeLessThanOrEqual(48);
    }
  });

  it('shows a tab\'s title so its own quote marks and bidirectional marks cannot change what the card says', () => {
    const title = (text: string) => promptApproval(prompt('read', { tab: { id: 7, title: text } }), 'Codex').tab;
    expect(title('Shop” on bank.example “x')).toBe("“Shop' on bank.example 'x”");
    expect(title('Shop\u202Eelpmaxe.knab\u202C\u200B')).toBe('“Shopelpmaxe.knab”');
  });

  it('drops the blank fillers a page pads its title with, as an agent\'s name does', () => {
    const title = (text: string) => promptApproval(prompt('read', { tab: { id: 7, title: text } }), 'Codex').tab;
    // Hangul fillers and U+2800 draw as blank space: a title padded with them reads as the words alone.
    expect(title('\u3164\u3164\u3164Sign in\u3164\u3164\u3164')).toBe('“Sign in”');
    expect(title('\u115F\u1160Sign\uFFA0in\u2800\u2800')).toBe('“Signin”');
    expect(title('\u3164'.repeat(60))).toBe('“(untitled)”');
    expect(title('\u2800\u2800')).toBe('“(untitled)”');
    const request = { id: 'r1', origin: 'https://bank.test', session, tab: { id: 7, title: '\u3164\u3164Sign in\u3164' }, field: { role: 'textbox', name: 'Password' } };
    expect(secretApproval(request, 'Codex').tab).toBe('“Sign in”');
  });

  it('turns a look-alike of a closing quote in a tab\'s title into \', as an agent\'s name does', () => {
    const title = (text: string) => promptApproval(prompt('read', { tab: { id: 7, title: text } }), 'Codex').tab;
    // A double prime ends the quotes as well as ” does, so it is turned into ' like the rest.
    expect(title('Shop\u2033 on bank.example \u2033x')).toBe("“Shop' on bank.example 'x”");
    for (const mark of ['\u2033', '\u2036', '\u2057', '\u275F', '\u2760', '\u05F4', '\u02BA']) expect(title(`a${mark}b`)).toBe("“a'b”");
    // The request for a value shows the tab the same way.
    const request = { id: 'r1', origin: 'https://bank.test', session, tab: { id: 7, title: 'Sign in\u2033 now' }, field: { role: 'textbox', name: 'Password' } };
    expect(secretApproval(request, 'Codex').tab).toBe("“Sign in' now”");
  });

  it('names the address for a page not opened yet', () => {
    const model = promptApproval(prompt('open', { tab: null, url: 'http://127.0.0.1:41889/cart?id=1' }), 'Codex');
    expect(model.detail).toEqual({ text: 'http://127.0.0.1:41889/cart?id=1', mono: true });
    expect(model.tab).toBeUndefined();
  });

  it('names both the address and the tab for a goto, back, forward or reload', () => {
    const model = promptApproval(prompt('open', { tab: { id: 9, title: 'Checkout' }, url: 'https://shop.test/cart' }), 'Codex');
    expect(model.detail).toEqual({ text: 'https://shop.test/cart', mono: true });
    expect(model.tab).toBe('in “Checkout”');
    expect(promptApproval(prompt('open', { tab: { id: 9, title: '' }, url: 'https://shop.test/' }), 'Codex').tab).toBe('in “(untitled)”');
  });

  it('keeps each answer saying what it grants, the lasting one under More', () => {
    const read = promptApproval(prompt('read'), 'Claude Code');
    expect(read.primary?.label).toBe('Allow once');
    expect(read.more).toEqual([{ decision: 'always-allow-read', label: 'Always allow reading on this site', detail: 'Opening, acting and JavaScript still ask' }]);
    const act = promptApproval(prompt('act'), 'Claude Code');
    expect(act.primary?.label).toBe('Allow once');
    expect(act.more).toEqual([{ decision: 'always-allow', label: 'Always allow everything on this site', detail: 'Reading, opening, acting and JavaScript' }]);
    expect(act.decline?.label).toBe('Decline');
  });

  it('strips control characters a page or an agent put in a title', () => {
    const model = promptApproval(prompt('act', { tab: { id: 7, title: 'Shop\u0007\u001b[2J' } }), 'Claude\u0000 Code');
    // A control character is a line break or a blank, as in a name, so it becomes a space and not nothing.
    expect(model.tab).toBe('“Shop [2J”');
    expect(model.ask.who).toBe('Claude Code');
  });
});

describe('who asks, when the agent chose its own name', () => {
  const read = (asker: Parameters<typeof promptApproval>[1]) => promptApproval(prompt('read'), asker).ask;
  const text = (asker: Parameters<typeof promptApproval>[1]) => askerText(read(asker));

  it('shows a name of blank fillers as no name, not as blank space that pushes the site out', () => {
    expect(read('\u3164'.repeat(80)).who).toBe('MCP client');
    expect(text('\u3164'.repeat(80))).toBe('“MCP client”');
    expect(clientName(`${'\u3164'.repeat(80)} · 1e2fb543`)).toBe('MCP client');
    expect(clientName(`${'\u115F\u1160\uFFA0'.repeat(30)} · 1e2fb543`)).toBe('MCP client');
    expect(clientName(`${'\u2800'.repeat(80)} · 1e2fb543`)).toBe('MCP client');
  });

  it('puts the name in an isolate inside the quotes only when the text is plain (a notification), and a known name never', () => {
    const ask = read('אpaypal.com');
    expect(askerText(ask)).toBe('“אpaypal.com”');
    expect(askerText(ask, true)).toBe('“\u2068אpaypal.com\u2069”');
    expect(askerText(read(askerOf('claude-code · 1e2fb543')), true)).toBe('Claude Code');
  });

  it('puts each name in a row\'s tooltip in its own isolate', () => {
    expect(sessionRowTitle('אb', undefined, '2 tabs')).toBe('\u2068אb\u2069 · 2 tabs');
    expect(sessionRowTitle('אb', 'בc', '1 tab')).toBe('\u2068אb\u2069 · \u2068בc\u2069 · 1 tab');
  });

  it('shows a reordering or hidden character as nothing, so the words keep their order', () => {
    expect(read('\u202Eelpmaxe.knab').who).toBe('elpmaxe.knab');
    expect(read('Zero\u200Bwidth\u2060').who).toBe('Zerowidth');
    expect(clientName('\u202Ebank.com · 1e2fb543')).toBe('bank.com');
  });

  it('quotes and shortens a name that imitates the card\'s own words, so it reads as a name', () => {
    const crafted = 'Claude Code wants to read bank.com';
    expect(read(crafted).who).toBe('Claude Code wants to read bank.…');
    expect(text(crafted)).toBe('“Claude Code wants to read bank.…”');
    expect(clientName(`${crafted} · 1e2fb543`)).toBe('Claude Code wants to read bank.…');
    // Its own quote marks cannot end the quotes the card puts around it.
    expect(text('Save” on bank.example “x')).toBe("“Save' on bank.example 'x”");
  });

  it('shows a name the panel\'s own mapping made bare, and the same text sent by a client quoted', () => {
    expect(askerOf('claude-code · 1e2fb543')).toEqual({ name: 'Claude Code', known: true });
    expect(text(askerOf('claude-code · 1e2fb543'))).toBe('Claude Code');
    expect(text(askerOf('t3code · 1e2fb543'))).toBe('T3 Code');
    expect(askerOf('Claude Code · 1e2fb543')).toEqual({ name: 'Claude Code' });
    expect(text(askerOf('Claude Code · 1e2fb543'))).toBe('“Claude Code”');
    expect(text('Claude Code')).toBe('“Claude Code”');
    // A known name is still cleaned, and a thread's title is never known.
    expect(read({ name: 'Claude\u202E Code', known: true })).toMatchObject({ who: 'Claude Code', known: true });
    expect(text(askerOf('claude-code · 1e2fb543', 'Claude Code'))).toBe('“Claude Code”');
  });

  it('cleans and shortens a T3 thread\'s title shown as the asker, and falls back to the client when nothing is left', () => {
    expect(askerOf('claude-code · 1e2fb543', 'Fix\u202E the checkout')).toEqual({ name: 'Fix the checkout' });
    expect(askerOf('claude-code · 1e2fb543', 'Claude Code wants to read bank.com')).toEqual({ name: 'Claude Code wants to read bank.…' });
    expect(askerOf('claude-code · 1e2fb543', '\u3164'.repeat(80))).toEqual({ name: 'Claude Code', known: true });
    expect(askerOf('x · 1e2fb543', '')).toEqual({ name: 'x' });
  });

  it('is the same for a request for a value, and never longer than 32 characters', () => {
    const request = { id: 'r1', origin: 'https://bank.test', session, tab: { id: 7, title: 'Sign in' }, field: { role: 'textbox', name: 'Password' } };
    expect(secretApproval(request, '\u202E'.repeat(5) + 'a'.repeat(100)).ask.who).toBe(`${'a'.repeat(31)}…`);
    expect(secretApproval(request, '\u3164'.repeat(80)).ask.who).toBe('MCP client');
  });
});

describe('a request for a value only the owner enters', () => {
  const request = { id: 'r1', origin: 'https://bank.test', session, tab: { id: 7, title: 'Sign in “now”' }, field: { role: 'textbox', name: 'Password' } };

  it('says who wants which field entered on which site, then the tab, with Decline and Fill only', () => {
    const model = secretApproval(request, 'Claude Code');
    expect(model.ask).toEqual({ who: 'Claude Code', verb: 'wants you to enter “Password” on', subject: 'bank.test', mono: true });
    expect(model.tab).toBe("“Sign in 'now'”");
    expect(answers(model)).toEqual(['decline', 'fill']);
    expect(model.primary?.label).toBe('Fill');
  });

  it('names a field with no name by its role, and one the server did not describe as a field', () => {
    expect(secretApproval({ ...request, field: { role: 'textbox', name: '' } }, 'Codex').ask.verb).toBe('wants you to enter a textbox on');
    const { field: _field, ...unnamed } = request;
    expect(secretApproval(unnamed, 'Codex').ask.verb).toBe('wants you to enter a field on');
  });

  it('keeps a field name from closing its quotes', () => {
    expect(secretApproval({ ...request, field: { role: 'textbox', name: 'PIN” on evil.test “x' } }, 'Codex').ask.verb).toBe("wants you to enter “PIN' on evil.test 'x” on");
  });

  it('shortens a long field name so the site stays on the ask line', () => {
    const verb = secretApproval({ ...request, field: { role: 'textbox', name: 'One-time code from your authenticator app' } }, 'Codex').ask.verb;
    expect(verb).toBe('wants you to enter “One-time code from your…” on');
    expect(verb.length).toBeLessThanOrEqual(48);
  });
});

describe('the question whether a session is a T3 thread', () => {
  const confirm = { id: 'c1', session: { id: '1e2fb543-0c1d-4e5f-8a9b-0123456789ab', name: 'claude-code · 1e2fb543' }, threadId: 'thread-1' };

  it('asks whether the client is the thread, by the thread\'s title, with No and Yes only', () => {
    const model = threadConfirmApproval(confirm, 'Fix the checkout');
    expect(model.ask).toEqual({ lead: 'Is', who: 'claude-code', whoId: '1e2fb543', verb: 'the T3 thread', subject: 'Fix the checkout', mono: false, quoted: true, end: '?' });
    expect(answers(model)).toEqual(['no', 'yes']);
    expect(model.more).toEqual([]);
  });

  it('names a well-known client id as the client sent it, in quotes, with the session\'s short id: never as the panel\'s mapping would', () => {
    for (const client of ['claude-code', 'codex', 'codex-mcp-client', 't3code']) {
      const model = threadConfirmApproval({ ...confirm, session: { ...confirm.session, name: `${client} · 1e2fb543` } }, 'Fix the checkout');
      expect(model.ask.known).toBeUndefined();
      expect(askerText(model.ask)).toBe(`“${client}” (session 1e2fb543)`);
    }
  });

  it('tells two sessions of one client apart by their short ids', () => {
    const other = { ...confirm, session: { id: '9a8b7c6d-0000-4000-8000-000000000000', name: 'claude-code · 9a8b7c6d' } };
    expect(askerText(threadConfirmApproval(confirm, 'T').ask)).toBe('“claude-code” (session 1e2fb543)');
    expect(askerText(threadConfirmApproval(other, 'T').ask)).toBe('“claude-code” (session 9a8b7c6d)');
  });

  it('takes the short id from the session\'s id, so a client that ends its own name with another id shows that as part of its name', () => {
    const model = threadConfirmApproval({ ...confirm, session: { ...confirm.session, name: 'claude-code · 9a8b7c6d · 1e2fb543' } }, 'T');
    expect(askerText(model.ask)).toBe('“claude-code · 9a8b7c6d” (session 1e2fb543)');
  });

  it('cleans and shortens the names both sides chose: the client\'s in quotes, the title with no marks that reorder or close quotes', () => {
    const model = threadConfirmApproval({ ...confirm, session: { ...confirm.session, name: 'Evil\u202E” client · 1e2fb543' } }, '\u202EYes” the “thread' + 'x'.repeat(80));
    expect(model.ask.who).not.toMatch(/[\u202E“”]/u);
    expect(askerText(model.ask)).toMatch(/^“[^“”]*” \(session 1e2fb543\)$/u);
    expect(model.ask.subject).not.toMatch(/[\u202E“”]/u);
    expect([...model.ask.subject].length).toBeLessThanOrEqual(32);
  });

  it('names the thread by its id, in mono, when the panel does not know its title', () => {
    const model = threadConfirmApproval(confirm, undefined);
    expect(model.ask).toMatchObject({ verb: 'the T3 thread', subject: 'thread-1', mono: true });
    expect(model.ask.quoted).toBeUndefined();
  });
});

describe('a T3 approval draws only the answers T3 offers', () => {
  it('has no primary answer when T3 offers no accept, and no Decline when it offers no decline', () => {
    const model = t3Approval(t3([{ decision: 'acceptForSession', label: 'Always allow this session' }, { decision: 'cancel', label: 'Cancel' }]));
    expect(model.primary).toBeUndefined();
    expect(model.decline).toBeUndefined();
    expect(answers(model)).toEqual(['cancel', 'acceptForSession']);
  });

  it('carries T3\'s warning on an answer', () => {
    const model = t3Approval(t3([{ decision: 'accept', label: 'Approve', warning: 'Runs outside the sandbox' }, { decision: 'decline', label: 'Decline' }]));
    expect(model.primary).toEqual({ decision: 'accept', label: 'Approve', warning: 'Runs outside the sandbox' });
    expect(model.decline).toEqual({ decision: 'decline', label: 'Decline' });
  });

  it('offers no answer unless T3 says the provider can still take one, in T3\'s words', () => {
    expect(t3Approval(t3([{ decision: 'accept', label: 'Approve' }])).unanswerable).toBeUndefined();
    const gone = t3Approval(t3([{ decision: 'accept', label: 'Approve' }], { responseCapability: 'not_resumable' }));
    expect(gone.unanswerable).toBe('Provider process is gone. Interrupt or restart the run to respond.');
    const view = (capability?: { type: string }) =>
      t3ThreadView({
        thread: { id: 't', title: 'Thread' },
        runs: [],
        runtimeRequests: [{ id: 'r8', kind: 'approval', status: 'pending', ...(capability === undefined ? {} : { responseCapability: capability }) }],
        visibleTurnItems: [{ item: { id: 'item-8', type: 'approval_request', status: 'waiting', requestId: 'r8', requestKind: 'command', prompt: 'ls' } }],
      } as never).approval?.responseCapability;
    expect(view({ type: 'live' })).toBe('live');
    expect(view({ type: 'message' })).toBe('not_resumable');
    expect(view()).toBe('not_resumable');
  });

  it('gives an approval without options T3\'s own default answers', () => {
    const view = t3ThreadView({
      thread: { id: 't', title: 'Thread' },
      runs: [],
      runtimeRequests: [{ id: 'r9', kind: 'approval', status: 'pending', responseCapability: { type: 'live' } }],
      visibleTurnItems: [{ item: { id: 'item-9', type: 'approval_request', status: 'waiting', requestId: 'r9', requestKind: 'file-read', prompt: '/etc/hosts' } }],
    } as never);
    expect(view.approval).toMatchObject({ requestId: 'r9', entryId: 'item-9' });
    const model = t3Approval(view.approval!);
    expect(answers(model)).toEqual(['decline', 'accept', 'cancel', 'acceptForSession']);
    expect(model.ask).toEqual({ verb: 'Read', subject: '/etc/hosts', mono: true });
  });
});

describe('locks shared by every card of a screen', () => {
  const step = (locks: Map<string, number>, before: { order: string[]; keyed: string | undefined }, order: string[], keyed: string | undefined, now: number) => {
    updateLocks(locks, before, order, keyed, now);
    return { order, keyed };
  };
  const lockedAt = (locks: Map<string, number>, id: string, now: number): boolean => (locks.get(id) ?? 0) > now;

  it('locks a T3 approval when the browser prompt above it is answered and goes', () => {
    const locks = new Map<string, number>();
    let seen = step(locks, { order: [], keyed: undefined }, ['prompt:a', 't3:r1'], 'prompt:a', 0);
    expect(lockedAt(locks, 't3:r1', 1_000)).toBe(false);
    seen = step(locks, seen, ['t3:r1'], 't3:r1', 1_000);
    expect(lockedAt(locks, 't3:r1', 1_000 + BUTTON_DELAY_MS - 1)).toBe(true);
    expect(lockedAt(locks, 't3:r1', 1_000 + BUTTON_DELAY_MS)).toBe(false);
    expect(locks.has('prompt:a')).toBe(false);
  });

  it('locks a card whenever it becomes the keyed card, even when the list did not change', () => {
    const locks = new Map<string, number>();
    let seen = step(locks, { order: [], keyed: undefined }, ['prompt:a', 'prompt:b'], 'prompt:a', 0);
    seen = step(locks, seen, ['prompt:a', 'prompt:b'], 'prompt:b', 5_000);
    expect(lockedAt(locks, 'prompt:b', 5_000 + BUTTON_DELAY_MS - 1)).toBe(true);
    expect(lockedAt(locks, 'prompt:a', 5_000)).toBe(false);
    step(locks, seen, ['prompt:a', 'prompt:b'], undefined, 9_000);
    expect(lockedAt(locks, 'prompt:b', 9_000)).toBe(false);
  });

  it('locks every card when the panel is shown again', () => {
    const locks = new Map<string, number>([['prompt:a', 0]]);
    lockAll(locks, ['prompt:a', 't3:r1'], 2_000);
    expect(lockedAt(locks, 'prompt:a', 2_000 + BUTTON_DELAY_MS - 1)).toBe(true);
    expect(lockedAt(locks, 't3:r1', 2_000 + BUTTON_DELAY_MS - 1)).toBe(true);
    expect(lockedAt(locks, 't3:r1', 2_000 + BUTTON_DELAY_MS)).toBe(false);
  });

  it('keys the first card fully on screen, and none when none is', () => {
    expect(keyedCard(['prompt:a', 'prompt:b', 't3:r1'], new Set(['prompt:b', 't3:r1']))).toBe('prompt:b');
    expect(keyedCard(['prompt:a'], new Set())).toBeUndefined();
  });
});

describe('a key answers only a fresh press', () => {
  it('ignores an Enter held through the change of keyed card until it is released', () => {
    const gate = new KeyGate();
    expect(gate.down('Enter')).toBe(true);
    gate.changed();
    expect(gate.down('Enter')).toBe(false);
    gate.up('Enter');
    expect(gate.down('Enter')).toBe(true);
  });

  it('takes the first press on a new card when no key was held', () => {
    const gate = new KeyGate();
    expect(gate.down('Enter')).toBe(true);
    gate.up('Enter');
    gate.changed();
    expect(gate.down('Enter')).toBe(true);
  });

  it('does not wait on keys that cannot answer, and forgets held keys when the panel loses focus', () => {
    const gate = new KeyGate();
    gate.down('a');
    gate.changed();
    expect(gate.down('Enter')).toBe(true);
    gate.changed();
    gate.reset();
    expect(gate.down('Escape')).toBe(true);
  });
});

describe('the keys that answer a card', () => {
  const element = (tag: string, matches: (selector: string) => boolean = () => false) => ({ tagName: tag, closest: (selector: string) => (matches(selector) ? {} : null) });
  const field = element('TEXTAREA', (selector) => selector.includes('textarea'));
  const button = element('BUTTON', (selector) => selector.startsWith('button'));
  const body = element('BODY');
  const inCard = element('DIV');
  const card = { contains: (node: never) => node === (inCard as never) || node === (button as never) };
  const key = (name: string, extra: Record<string, unknown> = {}) => ({ key: name, repeat: false, defaultPrevented: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: body, ...extra });

  it('answers Enter with the primary answer and Escape with Decline', () => {
    expect(approvalKey(key('Enter'), card)).toBe('primary');
    expect(approvalKey(key('Escape'), card)).toBe('decline');
    expect(approvalKey(key('a'), card)).toBeUndefined();
  });

  it('leaves keys typed in a field, held down, with a modifier, mid-composition or already handled', () => {
    expect(approvalKey(key('Enter', { target: field }), card)).toBeUndefined();
    expect(approvalKey(key('Escape', { target: field }), card)).toBeUndefined();
    expect(approvalKey(key('Enter', { repeat: true }), card)).toBeUndefined();
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) expect(approvalKey(key('Enter', { [modifier]: true }), card)).toBeUndefined();
    expect(approvalKey(key('Escape', { defaultPrevented: true }), card)).toBeUndefined();
    expect(approvalKey(key('Enter', { isComposing: true }), card)).toBeUndefined();
    expect(approvalKey(key('Enter', { keyCode: 229 }), card)).toBeUndefined();
  });

  it('takes no key while a popover, menu or dialog is open over the panel', () => {
    expect(approvalKey(key('Enter'), card, true)).toBeUndefined();
    expect(approvalKey(key('Escape'), card, true)).toBeUndefined();
  });

  it('leaves Enter on a button to that button', () => {
    expect(approvalKey(key('Enter', { target: button }), card)).toBeUndefined();
  });

  it('declines on Escape only from the panel body or inside the card, never from another control', () => {
    expect(approvalKey(key('Escape', { target: inCard }), card)).toBe('decline');
    expect(approvalKey(key('Escape', { target: button }), card)).toBe('decline');
    const elsewhere = element('BUTTON', (selector) => selector.startsWith('button'));
    expect(approvalKey(key('Escape', { target: elsewhere }), card)).toBeUndefined();
    expect(approvalKey(key('Escape', { target: elsewhere }), null)).toBeUndefined();
  });
});

describe('where the More menu opens', () => {
  // Measured in a headless panel before the fix: the More button of a browser prompt's card stood at 228 to 256 px across
  // a 400 px panel (191 to 219 at 320 px), and the 272 px menu, right-aligned to it, began at -16 px (-53 px).
  it('keeps a menu wider than the room left of its button inside the panel', () => {
    expect(menuPlace({ right: 256, top: 400, bottom: 428 }, { width: 272, height: 94 }, { width: 400, height: 760 }).left).toBe(12);
    expect(menuPlace({ right: 219, top: 400, bottom: 428 }, { width: 272, height: 94 }, { width: 320, height: 760 }).left).toBe(12);
  });

  it('keeps a menu right-aligned to its button when that fits, and clear of the right edge when the button is past it', () => {
    expect(menuPlace({ right: 380, top: 400, bottom: 428 }, { width: 272, height: 94 }, { width: 400, height: 760 }).left).toBe(108);
    expect(menuPlace({ right: 399, top: 400, bottom: 428 }, { width: 272, height: 94 }, { width: 400, height: 760 }).left).toBe(116);
    expect(menuPlace({ right: 460, top: 400, bottom: 428 }, { width: 272, height: 94 }, { width: 400, height: 760 }).left).toBe(116);
  });

  it('opens above its button, or below it when the room above is too small, and never past the top or the bottom', () => {
    expect(menuPlace({ right: 256, top: 400, bottom: 428 }, { width: 272, height: 94 }, { width: 400, height: 760 }).top).toBe(302);
    expect(menuPlace({ right: 256, top: 60, bottom: 88 }, { width: 272, height: 94 }, { width: 400, height: 760 }).top).toBe(92);
    // 300 px tall below a button at 88 px in a 380 px panel: 68 px, so that it ends 12 px above the bottom.
    expect(menuPlace({ right: 256, top: 60, bottom: 88 }, { width: 272, height: 300 }, { width: 400, height: 380 }).top).toBe(68);
    expect(menuPlace({ right: 256, top: 60, bottom: 88 }, { width: 272, height: 400 }, { width: 400, height: 380 }).top).toBe(12);
  });
});
