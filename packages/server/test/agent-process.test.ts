import type { ChildProcess, SpawnOptions } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { cmdQuoteArg, cmdQuoteCommand, isWindowsBatchFile, spawnCommand } from '../src/agents/process.js';

describe('Windows command spawning helpers', () => {
  it('recognizes .cmd and .bat only on win32', () => {
    expect(isWindowsBatchFile('C:\\Users\\a\\.t3\\bin\\t3.cmd', 'win32')).toBe(true);
    expect(isWindowsBatchFile('C:\\tools\\codex.BAT', 'win32')).toBe(true);
    expect(isWindowsBatchFile('C:\\tools\\claude.exe', 'win32')).toBe(false);
    expect(isWindowsBatchFile('/usr/bin/codex.cmd', 'linux')).toBe(false);
  });

  it('escapes quotes, backslashes, and percent signs for cmd.exe /s /c', () => {
    expect(cmdQuoteArg('')).toBe('""');
    expect(cmdQuoteArg('plain')).toBe('"plain"');
    expect(cmdQuoteArg('a"b')).toBe('"a\\"b"');
    expect(cmdQuoteArg('100%PATH%')).toBe('"100%%PATH%%"');
    expect(cmdQuoteCommand('C:\\Users\\a\\codex.cmd', ['exec', '{"a":1}'])).toBe(
      '""C:\\Users\\a\\codex.cmd" "exec" "{\\"a\\":1}""',
    );
  });

  it('routes Windows .cmd scripts through cmd.exe /d /s /c with windowsHide and windowsVerbatimArguments', () => {
    const calls: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
    const fakeSpawn = (command: string, args: string[], options: SpawnOptions): ChildProcess => {
      calls.push({ command, args, options });
      return {} as ChildProcess;
    };

    spawnCommand(
      'C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd',
      ['mcp', 'add', 'backseat-browser'],
      { env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, stdio: 'pipe' },
      fakeSpawn,
      'win32',
    );
    expect(calls[0]).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '""C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd" "mcp" "add" "backseat-browser""'],
      options: {
        env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        stdio: 'pipe',
        windowsHide: true,
        windowsVerbatimArguments: true,
      },
    });

    spawnCommand('C:\\tools\\claude.exe', ['--version'], { stdio: 'pipe' }, fakeSpawn, 'win32');
    expect(calls[1]).toEqual({
      command: 'C:\\tools\\claude.exe',
      args: ['--version'],
      options: { stdio: 'pipe', windowsHide: true },
    });
  });
});
