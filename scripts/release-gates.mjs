// Settings that must not ship in a release, shared by `check-versions.mjs` and its test.
//
// Reads the source as text, like `versions.mjs` does, so it runs before dependencies are installed.

/** Where `HELPER_CHANNEL` is set: it chooses the install command the extension's panel shows. */
export const HELPER_CHANNEL_FILE = 'packages/extension/src/helper-command.ts';

/** The value `HELPER_CHANNEL` is set to (`'test'` or `'product'`) in the source text, or undefined when it is not found. */
export const readHelperChannel = (text) => /^export const HELPER_CHANNEL\s*=\s*'([^']*)'/m.exec(text)?.[1];

/**
 * What stops a release build, as a list of messages (empty when nothing does). Without a `tag` (ordinary CI) nothing is
 * gated. For a tag, `HELPER_CHANNEL` must be `'product'`: otherwise the panel would send users to the GitHub test build
 * instead of npm.
 */
export function releaseGateProblems({ tag, helperChannelSource }) {
  if (tag === undefined) return [];
  const channel = readHelperChannel(helperChannelSource);
  if (channel === 'product') return [];
  const found = channel === undefined ? 'was not found' : `is '${channel}'`;
  return [
    `${HELPER_CHANNEL_FILE}: HELPER_CHANNEL ${found}, but a release (${tag}) must ship 'product', or the panel tells users to install the helper from the GitHub test build instead of npm. Set it to 'product' in a pull request, merge it, then tag the new commit.`,
  ];
}
