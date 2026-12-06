import { describe, expect, it } from 'vitest';

import {
  detectPlatform,
  helperCommandFor,
  helperTerminalName,
  PRODUCT_HELPER_COMMAND,
  TEST_HELPER_COMMAND,
  TEST_HELPER_COMMAND_WIN,
} from '../src/helper-command';

describe('helper command platform detection', () => {
  it('detects Windows, macOS, and Linux from platform hints', () => {
    expect(detectPlatform('Windows')).toBe('windows');
    expect(detectPlatform('Win32')).toBe('windows');
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(detectPlatform('macOS')).toBe('macos');
    expect(detectPlatform('MacIntel')).toBe('macos');
    expect(detectPlatform('Darwin')).toBe('macos');
    expect(detectPlatform('Linux x86_64')).toBe('linux');
    expect(detectPlatform('')).toBe('linux');
  });

  it('returns the right setup command and terminal name per platform and channel', () => {
    expect(helperCommandFor('windows', 'test')).toBe(TEST_HELPER_COMMAND_WIN);
    expect(helperCommandFor('macos', 'test')).toBe(TEST_HELPER_COMMAND);
    expect(helperCommandFor('linux', 'test')).toBe(TEST_HELPER_COMMAND);
    expect(helperCommandFor('windows', 'product')).toBe(PRODUCT_HELPER_COMMAND);
    expect(helperCommandFor('linux', 'product')).toBe(PRODUCT_HELPER_COMMAND);
    expect(helperTerminalName('windows')).toBe('PowerShell');
    expect(helperTerminalName('macos')).toBe('a terminal');
    expect(helperTerminalName('linux')).toBe('a terminal');
  });
});
