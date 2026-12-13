import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { HELPER_CHANNEL_FILE, readHelperChannel, releaseGateProblems } from './release-gates.mjs';
import { root } from './versions.mjs';

const source = (channel) => `export const HELPER_CHANNEL = '${channel}' as 'test' | 'product';\n`;

describe('release gates', () => {
  it('fails a tag while the helper channel is test, and says what to change', () => {
    const problems = releaseGateProblems({ tag: 'v0.2.0', helperChannelSource: source('test') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(HELPER_CHANNEL_FILE);
    expect(problems[0]).toContain("is 'test'");
    expect(problems[0]).toContain("'product'");
  });

  it('passes a tag when the helper channel is product', () => {
    expect(releaseGateProblems({ tag: 'v0.2.0', helperChannelSource: source('product') })).toEqual([]);
  });

  it('gates nothing without a tag, whatever the channel', () => {
    expect(releaseGateProblems({ tag: undefined, helperChannelSource: source('test') })).toEqual([]);
    expect(releaseGateProblems({ tag: undefined, helperChannelSource: source('product') })).toEqual([]);
  });

  it('fails a tag when the channel cannot be read, instead of letting it through', () => {
    for (const helperChannelSource of ['', 'export const HELPER_CHANNEL = channelFromEnv();', source('beta')]) {
      expect(releaseGateProblems({ tag: 'v0.2.0', helperChannelSource })).toHaveLength(1);
    }
    expect(releaseGateProblems({ tag: 'v0.2.0', helperChannelSource: '' })[0]).toContain('was not found');
  });

  it('can read the real source file, so a reformatted constant does not turn the gate into a silent failure', () => {
    expect(['test', 'product']).toContain(readHelperChannel(readFileSync(join(root, HELPER_CHANNEL_FILE), 'utf8')));
  });
});
