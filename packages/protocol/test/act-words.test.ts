import { describe, expect, it } from 'vitest';

import { actStepsText, AGENT_NAME_MAX, cleanActSummary, cleanName, isolate, namedKey, plainName, summaryForSteps, type ActStep } from '../src/index.js';

describe('act steps in words', () => {
  it('names each step and its element, sharing a verb between steps in a row', () => {
    const steps = [
      { action: 'fill', target: { role: 'textbox', name: 'Name' } },
      { action: 'fill', target: { role: 'textbox', name: 'Email' } },
      { action: 'click', target: { role: 'button', name: 'Create account' } },
    ] as const;
    expect(actStepsText(steps, 'done')).toBe('Filled “Name” and “Email”, clicked “Create account”');
    expect(actStepsText(steps, 'ask')).toBe('fill “Name” and “Email”, click “Create account”');
    expect(actStepsText(steps, 'doing')).toBe('Filling “Name” and “Email”, clicking “Create account”');
  });

  it('uses the role when an element has no name, and says what a step did when its element is not known', () => {
    expect(actStepsText([{ action: 'click', target: { role: 'image', name: '' } }], 'done')).toBe('Clicked an image');
    expect(actStepsText([{ action: 'click' }, { action: 'scroll' }, { action: 'type' }], 'ask')).toBe('click an element, scroll the page, type');
    expect(actStepsText([], 'done')).toBe('Acted');
    expect(actStepsText([{ action: 'click' }, { action: 'scroll' }, { action: 'type' }], 'doing')).toBe('Clicking an element, scrolling the page, typing');
    expect(actStepsText([], 'doing')).toBe('Acting');
  });

  it('names a key only when it is not a character, so typing letter by letter shows nothing', () => {
    expect(namedKey('Enter')).toBe('Enter');
    expect(namedKey('Control+A')).toBe('Control+A');
    expect(namedKey('F5')).toBe('F5');
    expect(namedKey('p')).toBeUndefined();
    expect(namedKey('Shift+P')).toBeUndefined();
    expect(namedKey('hunter2')).toBeUndefined();
    expect(namedKey('Evil+Enter')).toBeUndefined();
    expect(actStepsText([{ action: 'press', key: 'h' }, { action: 'press', key: 'i' }, { action: 'press', key: 'Enter' }], 'done')).toBe('Pressed a key, pressed Enter');
  });

  it('never lets a page\'s name end its quotes or reorder the words around it', () => {
    const click = (name: string, mood: 'done' | 'ask' = 'ask') => actStepsText([{ action: 'click', target: { role: 'button', name } }], mood);
    // A hostile name that would close its quotes and name another site, in every kind of quote mark.
    expect(click('Save” on bank.example and “x')).toBe("click “Save' on bank.example and 'x”");
    for (const [open, close] of [['"', '"'], ['„', '‟'], ['«', '»'], ['‹', '›'], ['＂', '＂'], ['‘', '’'], ['「', '」'], ['❝', '❞']]) {
      const text = click(`Save${close} on bank.example and ${open}x`);
      expect(text).toBe("click “Save' on bank.example and 'x”");
      expect(text.match(/[“”]/g)).toEqual(['“', '”']);
    }
    // A right-to-left override would show the name, and what follows it, backwards; zero-width marks hide inside a word;
    // a line break would start a new line of the card.
    expect(click('Pay\u202Eelpmaxe.knab no\u202C')).toBe('click “Payelpmaxe.knab no”');
    expect(click('\u2067Delete\u2069 \u202Daccount\u202C')).toBe('click “Delete account”');
    expect(click('Sa\u200Bve\u200D\uFEFF\u2060')).toBe('click “Save”');
    expect(click('Save\non bank.example\u2028now', 'done')).toBe('Clicked “Save on bank.example now”');
    expect(click('Pay\u202Eelpmaxe.knab no\u202C')).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u);
  });

  it('keeps a page\'s name to one short line without hidden characters, and counts what does not fit', () => {
    const long = `Add‮ to cart\n${'x'.repeat(80)}`;
    const text = actStepsText([{ action: 'click', target: { role: 'button', name: long } }], 'done');
    expect(text).not.toMatch(/[‮\n]/);
    expect(text.length).toBeLessThan(60);
    expect(actStepsText([{ action: 'click' }, { action: 'hover' }, { action: 'scroll' }, { action: 'wait' }], 'done')).toBe('Clicked an element, hovered over an element and more');
    // Two fields whose names start alike are two fields, though their shortened names match; the same one twice is one.
    const line = (n: string) => ({ action: 'fill' as const, target: { role: 'textbox', name: `Shipping address, the line that holds the ${n}` } });
    expect(actStepsText([line('street'), line('suburb')], 'done')).toBe('Filled “Shipping address, the line that holds t…” and “Shipping address, the line that holds t…”');
    expect(actStepsText([line('street'), line('street')], 'done')).toBe('Filled “Shipping address, the line that holds t…”');
  });

  it('shows a key with each modifier once and within 24 characters, and never a character', () => {
    expect(namedKey('Control+Shift+ArrowRight')).toBe('Control+Shift+ArrowRight');
    expect(namedKey('Ctrl+Alt+Delete')).toBe('Ctrl+Alt+Delete');
    expect(namedKey('Control+Control+Control+Enter')).toBeUndefined();
    expect(namedKey('Ctrl+Control+A')).toBeUndefined();
    expect(namedKey('Cmd+Meta+A')).toBeUndefined();
    expect(namedKey('Control+Shift+Alt+Meta+PageDown')).toBeUndefined();
    expect(namedKey('Shift+a')).toBeUndefined();
  });

  it('keeps a summary only when it describes the very steps of the batch', () => {
    const steps: ActStep[] = [{ click: { ref: 'e4' } }, { fill: { ref: 'e5', value: 'Ada' } }, { press: { key: 'Enter' } }];
    const summary = [
      { action: 'click', target: { role: 'button', name: 'Add to cart' } },
      { action: 'fill', target: { role: 'textbox', name: 'Name' } },
      { action: 'press', key: 'Enter' },
    ];
    expect(summaryForSteps(summary, steps)).toEqual(summary);
    // A summary of other steps, of fewer or more, or naming another key, describes nothing.
    expect(summaryForSteps([summary[1], summary[0], summary[2]], steps)).toBeUndefined();
    expect(summaryForSteps(summary.slice(0, 2), steps)).toBeUndefined();
    expect(summaryForSteps([...summary, { action: 'wait' }], steps)).toBeUndefined();
    expect(summaryForSteps([summary[0], summary[1], { action: 'press', key: 'Escape' }], steps)).toBeUndefined();
    expect(summaryForSteps([summary[0], { action: 'erase' }, summary[2]], steps)).toBeUndefined();
    // A key that is a character is left out of the summary, which still matches.
    expect(summaryForSteps([{ action: 'press' }], [{ press: { key: 'q' } }])).toEqual([{ action: 'press' }]);
    expect(summaryForSteps(undefined, steps)).toBeUndefined();
  });

  it('checks a summary that came over a link: known actions, short strings, named keys only', () => {
    expect(cleanActSummary('click “Pay now”')).toBeUndefined();
    expect(
      cleanActSummary([
        { action: 'click', target: { role: 'button', name: 'Pay' } },
        { action: 'erase', target: { role: 'button', name: 'x' } },
        { action: 'press', key: 'q' },
        { action: 'press', key: 'Escape' },
        { action: 'fill', target: { role: 'textbox', name: 7 }, text: 'hunter2' },
        null,
        { action: 'hover', target: { role: 'link', name: 'y'.repeat(500) } },
      ]),
    ).toEqual([
      { action: 'click', target: { role: 'button', name: 'Pay' } },
      { action: 'press' },
      { action: 'press', key: 'Escape' },
      { action: 'fill' },
      { action: 'hover', target: { role: 'link', name: 'y'.repeat(200) } },
    ]);
  });
});

describe('a name somebody else chose', () => {
  it('loses blank fillers, hidden and reordering characters, and line breaks, so it cannot pad, hide or reorder', () => {
    // The Hangul fillers draw as blank space and are not format characters; every other default-ignorable one is dropped too.
    expect(plainName('\u3164'.repeat(80))).toBe('');
    expect(plainName('A\u115F\u1160\u3164\uFFA0B')).toBe('AB');
    expect(plainName('a\u034Fb\u180Ec\u00ADd\uFE0Fe\u{E0041}f')).toBe('abcdef');
    expect(plainName('\u202EClaude Code wants to read bank.com')).toBe('Claude Code wants to read bank.com');
    expect(plainName('zero\u200Bwidth\u2060')).toBe('zerowidth');
    expect(plainName('one\u2028two\u2029three\nfour')).toBe('one two three four');
    expect(plainName('  many \t\t   spaces  ')).toBe('many spaces');
  });

  it('is cut to whole characters, with an ellipsis, counted in code points', () => {
    expect(plainName('Claude Code wants to read bank.com', AGENT_NAME_MAX)).toBe('Claude Code wants to read bank.…');
    expect([...plainName('x'.repeat(40), AGENT_NAME_MAX)]).toHaveLength(AGENT_NAME_MAX);
    const emoji = plainName('\u{1F600}'.repeat(40), 5);
    expect(emoji).toBe('\u{1F600}'.repeat(4) + '…');
    expect(cleanName('x'.repeat(200))).toHaveLength(200);
    expect(cleanName('Save” on bank.example “x')).toBe("Save' on bank.example 'x");
  });

  it('turns the quote-like marks that are no initial or final quote into \'', () => {
    // The primes, the ornamental low quotes, the Hebrew gershayim and the modifier double prime: each could close the card's “ ”.
    for (const mark of ['\u2033', '\u2036', '\u2057', '\u275F', '\u2760', '\u05F4', '\u02BA']) {
      expect(cleanName(`Save${mark} on bank.example`)).toBe("Save' on bank.example");
    }
  });

  it('loses a name of only U+2800 BRAILLE PATTERN BLANK, which draws as blank space', () => {
    expect(plainName('\u2800'.repeat(80))).toBe('');
    expect(plainName('A\u2800\u2800B')).toBe('AB');
  });

  it('puts a cleaned name in an isolate, and leaves no name empty', () => {
    expect(isolate('אpaypal.com')).toBe('\u2068אpaypal.com\u2069');
    expect(isolate('')).toBe('');
  });
});
