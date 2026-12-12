# Development

How to build and run Backseat Browser from a checkout. The rules for working in the repo are in
[AGENTS.md](../../AGENTS.md); what users install is in
[installing the helper](../internals/02_installing-the-helper.md).

## Commands

Run these from the repository root, with the Node.js and pnpm versions named in `package.json` (`engines`):

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm e2e
pnpm bench
pnpm bench:compare
pnpm bench:agent
```

What `pnpm e2e` checks is in [testing](../internals/11_testing.md); the three benchmarks are in
[benchmarks](./01_benchmarks.md).

## What `pnpm build` writes

`pnpm build` writes the Chromium extension to `packages/extension/.output/chrome-mv3` and the packed helper's bundle
to `packages/helper/dist/cli.js`. The built server is `packages/server/dist/cli.js`;
`node_modules/.bin/backseat-browser` runs it after installation. That is the developer path; users get the helper from
`backseat-browser setup` (see [installing the helper](../internals/02_installing-the-helper.md)).

## The CLI from a checkout

Build before running the CLI:

```sh
pnpm exec backseat-browser install
pnpm exec backseat-browser install --claude --codex --browser chromium
pnpm exec backseat-browser install --print
pnpm exec backseat-browser status
pnpm exec backseat-browser status --json
pnpm exec backseat-browser uninstall
pnpm exec backseat-browser uninstall --claude --codex
pnpm exec backseat-browser daemon
pnpm exec backseat-browser native-host install --browser chromium
pnpm exec backseat-browser native-host install --browser chrome
pnpm exec backseat-browser native-host install --browser brave
pnpm exec backseat-browser mcp
```

`status` only reads: it prints `development build` as the version from a checkout, and what it checks is in
[installing the helper](../internals/02_installing-the-helper.md#what-status-does).

`setup` is what users run ([installing the helper](../internals/02_installing-the-helper.md)); from a checkout it
refuses, because only the bundle can be copied. `install` registers `backseat-browser mcp` as a user-level stdio MCP
server for Claude Code in `~/.claude.json` and Codex in `$CODEX_HOME/config.toml` (`~/.codex/config.toml` when
`CODEX_HOME` is unset), with a 330-second `tool_timeout_sec`, because a browser prompt can wait longer than Codex's
60-second default.

When neither `--claude` nor `--codex` is given, it registers every agent whose CLI or config it finds. When
`--browser` is omitted, it installs the native host for every Chromium, Chrome, Brave, Edge or Vivaldi installation it
finds.

It uses `claude mcp add` or `codex mcp add` when that CLI is on PATH, and otherwise edits the config file directly.
The registered command uses absolute paths to the running Node binary and built `dist/cli.js`, so it works from any
working directory. Running `install` again leaves one entry.

`install --print` describes the same changes, including running profiles, without writing anything. `uninstall`
removes the `backseat-browser` entries, plus the helper, native host manifests and state; `--claude` and `--codex`
limit it to those agents' entries.

The daemon, its port and its tokens are described in
[architecture](../internals/01_architecture.md#the-daemon-and-its-tokens).

## Test builds

`scripts/publish-test-build.sh` builds the helper from the checkout, packs it and uploads it to the GitHub prerelease
`helper-test-build`, replacing the file; it needs `gh` signed in with write access. `scripts/install-test-build.sh`
downloads that file and runs its `setup`; extra arguments go to `setup`, and `BACKSEAT_BROWSER_HELPER_URL` replaces
the download address (any address `curl` can read, such as a `file://` path). Until the package is on npm, this is the
command the panel shows (see [release](./03_release.md#before-the-first-npm-and-store-release)).

## Environment variables

| Variable | What it does | Where |
| --- | --- | --- |
| `BACKSEAT_BROWSER_PORT` | The daemon's port (default `8765`); `--port <number>` does the same. | [Architecture](../internals/01_architecture.md#the-daemon-and-its-tokens) |
| `XDG_STATE_HOME` | Where `daemon.json`, `extension.json` and the claims folder live (`$HOME/.local/state/backseat-browser` without it). | [Architecture](../internals/01_architecture.md#the-daemon-and-its-tokens) |
| `XDG_DATA_HOME` | The helper folder on Linux. | [Installing the helper](../internals/02_installing-the-helper.md#what-setup-does) |
| `CODEX_HOME` | Where `install` writes Codex's `config.toml`. | [The CLI from a checkout](#the-cli-from-a-checkout) |
| `BACKSEAT_BROWSER_BUILD_ID` | Fixes the build ID instead of a new one per build. | [Architecture](../internals/01_architecture.md#panel-and-worker-builds) |
| `BACKSEAT_BROWSER_T3` | The only `t3` the daemon runs, when set. | [T3 Code](../internals/09_t3-code.md#finding-t3) |
| `T3CODE_HOME` | T3's home folder (`~/.t3` without it). | [T3 Code](../internals/09_t3-code.md#finding-t3) |
| `BACKSEAT_BROWSER_E2E_SCREENSHOT` | A file `pnpm e2e` saves a screenshot of the panel to. | [Testing](../internals/11_testing.md#screenshot-and-output) |
| `BACKSEAT_BROWSER_FLOW_SHOTS` | The folder `e2e/panel-flow.mjs` saves its screens to. | [Testing](../internals/11_testing.md#walking-the-panel-with-a-real-agent) |
| `BACKSEAT_BROWSER_CAPTURES_DIR` | The output folder of `pnpm captures`. | [Testing](../internals/11_testing.md#captures) |
| `BACKSEAT_BROWSER_HELPER_URL` | The address `scripts/install-test-build.sh` downloads from. | [Test builds](#test-builds) |
| `BACKSEAT_BROWSER_REPO` | The repository `scripts/publish-test-build.sh` publishes to. | [Test builds](#test-builds) |
