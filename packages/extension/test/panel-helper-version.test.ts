import { describe, expect, it } from 'vitest';

import {
  cleanHelperVersion,
  EXTENSION_OLDER_TEXT,
  HELPER_OLDER_TEXT,
  helperAge,
  helperVersionNote,
} from '../entrypoints/sidepanel/lib/helper-version';

describe('comparing the helper with the extension', () => {
  it('says older, same or newer by the numbers', () => {
    expect(helperAge('0.1.9', '0.2.0')).toBe('older');
    expect(helperAge('0.2.0', '0.2.0')).toBe('same');
    expect(helperAge('0.10.0', '0.9.0')).toBe('newer');
    expect(helperAge('1.0.0', '0.99.99')).toBe('newer');
    expect(helperAge('0.2.0', '0.2.0.1')).toBe('older');
  });

  it('counts a prerelease as its release, because the manifest keeps only the numbers', () => {
    expect(helperAge('0.2.0-rc.1', '0.2.0')).toBe('same');
    expect(helperAge('0.2.0-rc.3', '0.2.0')).toBe('same');
    expect(helperAge('0.1.0-rc.9', '0.2.0')).toBe('older');
  });

  it('says unknown when either version is missing or not a version', () => {
    expect(helperAge(undefined, '0.2.0')).toBe('unknown');
    expect(helperAge('0.2.0', undefined)).toBe('unknown');
    expect(helperAge('latest', '0.2.0')).toBe('unknown');
    expect(helperAge('0.2.0', 'dev')).toBe('unknown');
  });
});

describe('a version from the helper is untrusted text', () => {
  it('keeps a version in the release format', () => {
    for (const version of ['0.1.0', '12.345.6789', '0.2.0-rc.1', '1.0.0-beta']) expect(cleanHelperVersion(version)).toBe(version);
  });

  it('drops anything else: markup, other types, extra text, a long string', () => {
    const bad: unknown[] = [
      '<img src=x onerror=alert(1)>',
      '1.2.3<b>',
      '1.2.3 ',
      ' 1.2.3',
      '1.2.3\n4.5.6',
      'v1.2.3',
      '1.2',
      '1.2.3.4',
      '1.2.3+build',
      '1.2.3-',
      '1.2.3-rc..1',
      '1234567890.0.0',
      `1.2.3-${'a'.repeat(40)}`,
      '',
      42,
      null,
      { toString: () => '1.2.3' },
      ['1.2.3'],
    ];
    for (const value of bad) expect(cleanHelperVersion(value), JSON.stringify(value)).toBeUndefined();
  });
});

describe('the Helper row for a connected helper', () => {
  it('shows the version and nothing to do when it matches the extension', () => {
    expect(helperVersionNote('0.2.0', '0.2.0')).toEqual({ text: 'Running, version 0.2.0', command: false });
    expect(helperVersionNote('0.2.0-rc.1', '0.2.0')).toEqual({ text: 'Running, version 0.2.0-rc.1', command: false });
  });

  it('shows the update command when the helper is older: it still runs, so the text says so first', () => {
    expect(helperVersionNote('0.1.0', '0.2.0')).toEqual({ text: `Running, version 0.1.0. ${HELPER_OLDER_TEXT}`, command: true });
    expect(HELPER_OLDER_TEXT).toBe('The helper on this machine is older than this extension. Run this to update it:');
  });

  it('points to the extension when the helper is newer, with no command', () => {
    expect(helperVersionNote('0.3.0', '0.2.0')).toEqual({ text: `Running, version 0.3.0. ${EXTENSION_OLDER_TEXT}`, command: false });
  });

  it('says only Running for a development build, an older helper that reports nothing, or a version it cannot trust', () => {
    const plain = { text: 'Running', command: false };
    expect(helperVersionNote(undefined, '0.2.0')).toEqual(plain);
    expect(helperVersionNote('<script>alert(1)</script>', '0.2.0')).toEqual(plain);
    expect(helperVersionNote(7, '0.2.0')).toEqual(plain);
  });

  it('shows the version but says nothing about age when the extension version is unknown', () => {
    expect(helperVersionNote('0.1.0', undefined)).toEqual({ text: 'Running, version 0.1.0', command: false });
  });
});
