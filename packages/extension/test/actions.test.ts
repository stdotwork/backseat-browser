import { describe, expect, it } from 'vitest';

import { parseKey } from '../src/actions';

describe('keyboard steps', () => {
  it('maps named keys and single characters to CDP key events', () => {
    expect(parseKey('Enter')).toEqual({ key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' });
    expect(parseKey('Control+A')).toEqual({ key: 'A', code: 'KeyA', keyCode: 65, text: 'A' });
    expect(parseKey('ArrowDown')).toEqual({ key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 });
  });

  it('takes the usual spellings of a key, and keeps a single character as typed', () => {
    const named = (value: string): string => parseKey(value).key;
    expect(['enter', 'ENTER', 'return'].map(named)).toEqual(['Enter', 'Enter', 'Enter']);
    expect(['esc', 'Escape', 'ESC'].map(named)).toEqual(['Escape', 'Escape', 'Escape']);
    expect(['up', 'pgdn', 'del', 'space', 'ctrl+f5'].map(named)).toEqual(['ArrowUp', 'PageDown', 'Delete', ' ', 'F5']);
    expect(parseKey('f12')).toEqual({ key: 'F12', code: 'F12', keyCode: 123 });
    expect(parseKey('a').key).toBe('a');
    expect(parseKey('A').key).toBe('A');
    expect(parseKey('+').key).toBe('+');
    expect(parseKey(' ')).toEqual({ key: ' ', code: 'Space', keyCode: 32, text: ' ' });
    expect(parseKey('Control++').key).toBe('+');
  });

  it('maps digits and common punctuation accurately instead of sending VK_DELETE or VK_INSERT', () => {
    expect(parseKey('0')).toEqual({ key: '0', code: 'Digit0', keyCode: 48, text: '0' });
    expect(parseKey('9')).toEqual({ key: '9', code: 'Digit9', keyCode: 57, text: '9' });
    expect(parseKey('.')).toEqual({ key: '.', code: 'Period', keyCode: 190, text: '.' });
    expect(parseKey(',')).toEqual({ key: ',', code: 'Comma', keyCode: 188, text: ',' });
    expect(parseKey('-')).toEqual({ key: '-', code: 'Minus', keyCode: 189, text: '-' });
    expect(parseKey('=')).toEqual({ key: '=', code: 'Equal', keyCode: 187, text: '=' });
    expect(parseKey('/')).toEqual({ key: '/', code: 'Slash', keyCode: 191, text: '/' });
    expect(parseKey(';')).toEqual({ key: ';', code: 'Semicolon', keyCode: 186, text: ';' });
    expect(parseKey("'")).toEqual({ key: "'", code: 'Quote', keyCode: 222, text: "'" });
    expect(parseKey('[')).toEqual({ key: '[', code: 'BracketLeft', keyCode: 219, text: '[' });
    expect(parseKey(']')).toEqual({ key: ']', code: 'BracketRight', keyCode: 221, text: ']' });
    expect(parseKey('\\')).toEqual({ key: '\\', code: 'Backslash', keyCode: 220, text: '\\' });
    expect(parseKey('`')).toEqual({ key: '`', code: 'Backquote', keyCode: 192, text: '`' });
  });

  it('rejects an unknown key name', () => {
    expect(() => parseKey('F13')).toThrow('Unknown key name. Use a character or a name such as Enter, Escape, Tab, ArrowDown or F5.');
  });
});
