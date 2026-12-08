import { describe, expect, it } from 'vitest';

import { parseSetupArguments } from '../src/cli.js';
import { BROWSERS, isSupportedBrowser } from '../src/install-native-host.js';

const parse = (args: string[]) => parseSetupArguments(args, BROWSERS, isSupportedBrowser);

describe('setup arguments', () => {
  it('adds the agents found by default, so T3 Code threads and agent sessions get the tools with no extra step', () => {
    expect(parse([]).agents).toBe(true);
  });

  it('skips the agents with --no-agents, and still accepts the older --agents', () => {
    expect(parse(['--no-agents']).agents).toBe(false);
    expect(parse(['--agents']).agents).toBe(true);
    expect(parse(['--print', '--no-agents']).print).toBe(true);
  });

  it('names --no-agents in its usage', () => {
    expect(() => parse(['--bogus'])).toThrow(/\[--no-agents\]/);
  });
});
