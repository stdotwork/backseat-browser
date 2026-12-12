# Release

How a version is numbered and released, and what changes once the helper is on npm and the extension is in a store.
Nothing here publishes anything; publishing to a web store or npm needs the owner's yes
([AGENTS.md](../../AGENTS.md#what-agents-may-do)).

## Version numbers

`scripts/set-version.mjs <version>` writes one version (such as `0.2.0` or `0.2.0-rc.1`) into every place
`scripts/check-versions.mjs` looks at: the `package.json` of the root and of each package, the extension's manifest
(`packages/extension/src/manifest.ts`, numeric part only) and the MCP server's version in
`packages/server/src/mcp.ts`. `scripts/check-versions.mjs [tag]` fails when they differ, or, given a tag, when any is
not that version. Given a tag, it also fails while `HELPER_CHANNEL` is not `'product'`
([the helper's command](#before-the-first-npm-and-store-release)); without a tag, as in CI, it gates nothing beyond the
versions agreeing.

The side panel compares the helper's version with the extension's (numeric parts, so a prerelease counts as its release) and
tells the owner when the helper is older or newer ([the helper row](../internals/08_side-panel.md#the-helper-row)). Because
the extension updates itself from the store and the helper does not update from npm, publish the extension first or
together with the helper: while the store's review lags behind an npm release, an owner who ran the new `setup` sees "This
extension is older than the helper" until the browser updates the extension.

The protocol version is separate: see [protocol versions](../internals/01_architecture.md#protocol-versions).

## The release workflow

`.github/workflows/release.yml` runs on pushing a tag `v*`.

It checks that `scripts/check-versions.mjs <tag>` finds every version number equal to the tag and `HELPER_CHANNEL` set to
`'product'` (so a tag cannot be built while the panel still sends users to the GitHub test build), runs the `Checks`
steps, then zips the built extension as `backseat-browser-extension-<version>.zip`, packs the helper, writes
`SHA256SUMS` and creates a draft GitHub release with those files and generated notes. It publishes nothing and uses no
secrets beyond the job's own token.

## Steps

1. On a branch, run `node scripts/set-version.mjs 0.2.0` and open a pull request. `node scripts/check-versions.mjs`
   runs in CI and fails when any version disagrees.
2. After it is merged, tag the merge commit and push the tag: `git tag v0.2.0 && git push origin v0.2.0`. A version
   with a dash (`0.2.0-rc.1`) makes a pre-release; the extension manifest keeps only its numeric part.
3. The `Release` workflow drafts a release with `backseat-browser-extension-<version>.zip`, the packed helper
   `backseat-browser-<version>.tgz`, `SHA256SUMS` and generated notes. Read the draft, edit the notes, and publish it
   from the GitHub page. A tag that fails a check drafts nothing: fix it on a branch, delete the tag
   (`git push origin :v0.2.0`) and tag again. While `HELPER_CHANNEL` is `'test'`, every tag fails this way.

## Before the first npm and store release

- **The helper's command.** The panel shows the test build's install command until `HELPER_CHANNEL` in
  `packages/extension/src/helper-command.ts` is switched from `'test'` to `'product'`, which makes it
  `npx backseat-browser@latest setup`. The release workflow enforces this: `scripts/check-versions.mjs <tag>` fails
  with the file and the value to set (`scripts/release-gates.mjs`, tested in `scripts/release-gates.test.mjs`). See [the command](../internals/02_installing-the-helper.md#the-command).
- **The store's extension ID.** Not checked by the release workflow: the store assigns the ID only once the listing
  exists, which is after a first build has been uploaded, so a tag cannot require it. The native host manifest allows `EXTENSION_IDS`: the ID of the manifest `key`, plus
  `STORE_EXTENSION_ID` once it is set in `packages/protocol/src/index.ts`. See
  [what `setup` does](../internals/02_installing-the-helper.md#what-setup-does).
- **The npm package.** `packages/helper` is the npm package `backseat-browser`, not published yet. Until it is, test
  builds go through a GitHub prerelease ([test builds](./00_development.md#test-builds)).
