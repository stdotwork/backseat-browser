# Architecture

Backseat Browser runs as four programs on the owner's machine, plus the types they share. This page says what each
does, how they find and trust each other, and how they are kept on the same version. Terms are in the
[glossary](./00_glossary.md).

## Parts

| Part | Where | What it does |
| --- | --- | --- |
| Extension | `packages/extension` | The service worker reads and drives pages over `chrome.debugger`, keeps site settings, approvals and claim codes, and redacts secrets. The side panel starts and continues agent sessions. |
| Native host | `backseat-browser native-host` | Started by the browser through native messaging. It passes the extension its token, and the browser starts the daemon through it. |
| Daemon | `backseat-browser daemon` | Issues sessions, links MCP servers to the extension, builds the text of reads (`packages/server/src/reader`), and runs direct runs and `t3` commands. |
| MCP server | `backseat-browser mcp` | The stdio server each agent starts. It serves the tools and starts the daemon when needed. |
| Protocol | `packages/protocol` | The versioned types the extension and the background programs share. |

The three server commands are one file, `dist/cli.js` from `packages/server`, which `packages/helper` bundles for
users (see [installing the helper](./02_installing-the-helper.md)).

## The daemon and its tokens

`daemon` listens on `127.0.0.1:8765` by default. Set `BACKSEAT_BROWSER_PORT` or pass `--port <number>` to change the
port. Its random token is stored in `$XDG_STATE_HOME/backseat-browser/daemon.json` with mode `0600`, falling back to
`$HOME/.local/state/backseat-browser/daemon.json`. The extension has its own random token in `extension.json` in the
same folder, also `0600`, which the native host passes to the extension. The daemon gives the extension role only to
that token together with the extension's `Origin`, so an MCP client using the `daemon.json` token cannot connect as
the extension. Any program running as the owner can read either file or run `backseat-browser native-host` to get the
extension token. The native host is normally started by Chromium, not by hand.

## Agent connections

When an MCP server's session registers, the daemon records the time against the client it came from, in
`agent-connections.json` in the same folder (written whole through a temporary file; `agent-connections.ts`). The file is
`0600` on Linux and macOS; Windows has no file modes, as [direct runs and claims](./10_direct-runs-and-claims.md#on-windows)
says, so none is set there. When the daemon reads the file, it keeps only times written the way `toISOString` writes
them and none more than 5 minutes after its clock; other entries are dropped.
The client is the `--agent <id>` the entry passed (`backseat-browser mcp --agent claude`, written by `setup`), when that
is one of the setup client ids; any other value is ignored. Without it, the MCP client's own name maps `claude-code` to
Claude Code and `codex-mcp-client` or `codex` to Codex, which also covers the panel's direct runs. Any other name is kept
as the client named it, cleaned as [a session's name](./07_sessions-and-permissions.md#a-sessions-name) is and cut to 80
characters, for at most 20 such names;
the oldest goes first. The file stays on this machine: only two things read it, `setup.status`, which gives each
setup client its `lastConnectedAt` for the side panel's Connections
([adding the tools](./08_side-panel.md#adding-the-tools-to-the-owners-agents)), and the `status` command, which reads the file
itself and needs no daemon ([what `status` does](./02_installing-the-helper.md#what-status-does)). The MCP server registers the session
when the MCP handshake completes (`oninitialized` in `mcp.ts`, on the client's `initialized` notification), before any
`tools/list` or tool call, so the time says the agent started the server, not that it listed or called a tool.

**Entries that do not name their agent.** Only an entry with `--agent <id>` records under its client's id for every
client; without it only Claude Code and Codex are recognised, by client name (above). `setup.status` therefore says
per registered client whether its entry names that client (`tagged`: the entry's arguments hold `--agent <that id>`,
read from the JSON config, Codex's TOML or T3 Code's settings). The panel shows a client with an entry as:

- **Connected <time>**, with Ready, when it has a `lastConnectedAt` that is not more than 5 minutes ahead of the
  panel's clock (a time further ahead counts as none);
- "Added. Restart <client> to use this browser", with no badge, when it has no time and `tagged` is true;
- "Sessions you start in <client> can use this browser", with Ready, when it has no time and `tagged` is not true
  (an entry from an older `setup`, or a helper that does not report `tagged`): the helper cannot tell whether a session
  from it connected. `setup` rewrites such an entry with `--agent <id>`; Add is not offered for it.

A helper that does not report `recordsConnections` gets the third text for every client with an entry.

## The MCP server

`backseat-browser mcp` serves the `tabs`, `read`, `screenshot`, `act` and `run_js` tools over stdio and starts the
daemon when needed.

Its `tools/list` (`listedTools` in `mcp.ts`) is made from the same shapes the calls are checked against
(`tool-schemas.ts`), without the keywords those checks enforce anyway (`$schema`, lengths, ranges, item counts,
`additionalProperties`) and without `read`'s `regex` and `depth` (`READ_UNLISTED`), which a call may still pass: every
call is checked against the whole shape by the SDK in the MCP server and again in the daemon. What `tab` defaults to
is said once, in `read`'s description. Claude Code sends these definitions on every model request, so their wording is
measured with `pnpm bench:agent` before it changes.

A tool call that finds no browser says so, and when the daemon refused the extension's last connection in the past
minute for another protocol version, it names which side is older.

How a session lives and ends is in [sessions and permissions](./07_sessions-and-permissions.md).

## Keeping the service worker alive

The extension sends a WebSocket ping every 20 seconds while the daemon is connected so Chrome does not stop its
service worker. When disconnected and retrying after a delay of 1 second or longer, it also schedules a `chrome.alarms`
wakeup so a sleeping MV3 service worker wakes up to reconnect. Its `browserId` is persisted in `chrome.storage.session`
across service worker restarts, and stale action badge text is cleared on startup.

## Protocol versions

The extension, native host and daemon must speak the same `PROTOCOL_VERSION`. On a mismatch the link closes with a
reason that says which side is behind (`mismatchReason` in the protocol package): when the helper is, the panel shows
the setup command (running it updates the helper, no reload); when the extension is, it points to the browser's
extensions page.

The panel shows the same states while the helper is missing; see
[installing the helper](./02_installing-the-helper.md#finding-the-helper-while-the-browser-runs).

**The helper's version.** The protocol version is only an integer, so an older helper that speaks the same protocol is
invisible to it. The helper therefore also reports its version: the background program sends `helperVersion` (`HELPER_VERSION`)
in its `setup.status` answer, the one the panel already asks for. The field is optional and the protocol version did not
change; nothing on either side validates the answer's fields, so a helper from before it and an extension from before it
both work. It is the version of the running background program, as `daemon.json` also records it. A development build from
a checkout has no version and leaves the field out, as does a helper from before the field. The panel keeps it only in the
release format (`1.2.3` or `1.2.3-rc.1`, at most 32 characters; `cleanHelperVersion` in `lib/helper-version.ts`), because
it is text from outside the panel, and shows it as plain text. How the Helper row uses it is in
[the side panel](./08_side-panel.md#the-helper-row).

## Panel and worker builds

An unpacked extension's panel files are read from disk each time the panel opens, but its service worker keeps the
code it started with until the extension is reloaded (the daemon link's 20-second ping keeps it alive), so after a
rebuild a new panel can talk to an old worker.

Both carry `BUILD_ID` (`src/build-id.ts`, set per build by `wxt.config.ts`; `BACKSEAT_BROWSER_BUILD_ID` fixes it). The
panel asks the worker `panel.build` first (`checkWorkerBuild` in `lib/store.ts`). A different ID, or a worker too old
to know the request (it answers `Invalid panel request`), makes the panel write `backseatbrowser.workerReload` (its
build ID and the time) to `chrome.storage.local` and call `chrome.runtime.reload()`, which closes the panel; opening
it again finds the new worker.

The write comes first and a reload already tried for the same panel build in the last five minutes is not repeated, so
it cannot loop: the panel then says the extension is still an old build and to reload it on the extensions page.

A failed request (the worker restarting) is asked again later and reloads nothing.

`e2e/checks-stale-worker.mjs` swaps the files under a running browser, covers a worker too old to answer and a reload
that does not help, and renders each error. Headless Chromium cannot bring back a `--load-extension` extension after
`chrome.runtime.reload()`, so there the panel's call is recorded and the browser is restarted on the same profile
without its cached worker script; the real call was not exercised in headless Chromium, and whether a real side panel
comes back by itself after it was not checked.
