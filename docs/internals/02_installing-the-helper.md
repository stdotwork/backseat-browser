# Installing the helper

The helper is the part of Backseat Browser that lives on the machine: the daemon, the native host and the MCP server
in one bundled file. This page describes how an owner gets it, what `setup` and `uninstall` write and remove, and how
the panel reports a missing or broken helper. Running the CLI from a checkout is in
[development](../operations/00_development.md).

Users add the extension from the browser's store and run one command from any folder:
`npx backseat-browser@latest setup`.

## The welcome tab

On a fresh install (`runtime.onInstalled` with reason `install`) the extension opens a tab of its own, `welcome.html`,
whose one button, "Copy the command and open Backseat Browser", copies the command and opens the side panel on that
tab, so the owner does not have to find the toolbar icon, which the browser keeps under the puzzle piece until it is
pinned. The browser opens a side panel only from a user gesture: called from the service worker with none,
`sidePanel.open` fails with "may only be called in response to a user gesture", so `onInstalled` cannot open the panel
itself; from a click on the extension's own page it opens, also after an `await` of 200 ms (checked in headless
Chromium; a `--load-extension` browser counts every launch as an install, so every test browser gets the tab).

## The setup card

The panel opens on the new-thread screen; while the helper is not connected, one setup card above the composer says
why, shows the command with a copy button and the live state, and the composer stays usable: a task typed meanwhile is
kept, Send waits, and the card goes by itself once the helper connects (`SetupCard` in `Setup.tsx`; there is no setup
screen and no Start).

## The command

The command is held in `packages/extension/src/helper-command.ts`, with the test command the prototype build shows
until the package is published, behind one constant, `HELPER_CHANNEL`. On Windows, the test channel shows the
PowerShell command (`TEST_HELPER_COMMAND_WIN`, `scripts/install-test-build.ps1`) and asks the owner to run it once in
PowerShell; on macOS and Linux it shows the shell command (`TEST_HELPER_COMMAND`, `scripts/install-test-build.sh`) and
asks the owner to run it once in a terminal (`detectPlatform`, `helperCommandFor`, `helperTerminalName`). It needs
Node.js 20 or newer; without it the shell reports `npx` or `node` not found and the panel keeps showing the command.

Switching `HELPER_CHANNEL` to npm is part of the first
[release](../operations/03_release.md#before-the-first-npm-and-store-release), and the release workflow fails a version
tag until it is switched.

## What `setup` does

`setup` runs from the bundled file (an unbundled build refuses; `__BACKSEAT_BROWSER_VERSION__` is set only by the
bundler):

- It copies the bundle to the per-user helper folder (`helperLayout` in `packages/server/src/helper-layout.ts`:
  `$XDG_DATA_HOME` or `~/.local/share/backseat-browser` on Linux, `~/Library/Application Support/Backseat Browser` on
  macOS, `%LOCALAPPDATA%\Backseat Browser` on Windows) and writes the launchers `backseat-browser` and `native-host`
  (`.cmd` on Windows) that run it with the Node that ran `setup`, or `node` on PATH if that one is gone.
  A `package.json` of `{"type":"module"}` beside `cli.js` lets Node 20 before 20.19 and Node 22 before 22.7, which do not
  detect module syntax themselves, run the bundle. `install.json` records the version and everything `setup` wrote.
- It registers the native host for every browser it finds (`install-native-host.ts`): Chromium, Chrome, Brave, Edge,
  Vivaldi, Arc and Opera. Linux and macOS write `NativeMessagingHosts/com.backseatbrowser.native.json` in the browser's
  profile folder (Linux honours `XDG_CONFIG_HOME` and checks Snap/Flatpak profile folders when present), and also in the
  profile folder of a browser process running with its own `--user-data-dir`, which a browser reads instead of its usual
  folder (`runningProfiles`: `/proc` on Linux, `ps` on macOS). Only a process of the user running `setup` counts
  (the owner of `/proc/<pid>` on Linux, the `uid` column of `ps` on macOS), because a process's program name is
  whatever the process that started it says, so another user's process could name a folder. A folder that is not an
  absolute path is dropped, as it would resolve against `setup`'s own working folder. Browsers running headless and
  profiles under a temporary folder are test browsers and are skipped; `--user-data-dir <folder>` names a folder to serve whatever it is, running
  or not. A manifest is written only into a real `NativeMessagingHosts` folder (not a symbolic link) that belongs to the
  user, and the file is opened without following a link, with its mode set on the open file. A profile where that does
  not hold, or where the write fails (no permission, say), is left out with one line,
  `Skipped the browser link: <manifest path> (<reason>)`, and the other profiles are still written; `setup` exits 1 only
  when no browser link was written at all. A `NativeMessagingHosts` folder that is a link to somewhere else (a
  dotfiles manager's, for instance) is therefore skipped too: replace the link with a folder or copy the manifest
  yourself. Windows checks both profile folders and standard install paths, and adds an HKCU key per distinct native-host
  location (`Software\Google\Chrome\NativeMessagingHosts\com.backseatbrowser.native` for Chrome, Brave, Vivaldi, Arc and
  Opera — they inherit Chromium's `launch_context_win.cc` lookup and read Chrome's key on Windows —
  `Software\Chromium\...` for Chromium, and `Software\Microsoft\Edge\...` for Edge, through `reg.exe`) pointing at one
  manifest file in the helper folder. The manifest allows `EXTENSION_IDS` (the manifest `key`'s ID, plus
  `STORE_EXTENSION_ID` once set in `packages/protocol/src/index.ts`).
- It stops a running daemon whose `daemon.json` shows another helper or protocol version, or any running daemon when
  the `cli.js` it installs differs byte for byte from the one it replaces, since rebuilds and test builds keep the
  same version (after an authenticated health
  check, via authenticated `POST /shutdown` with `SIGTERM` fallback, so a reused process number is never signalled and
  Windows daemons run cleanup), so the browser's next connection starts the new one.
- It adds Backseat Browser to every supported MCP client found on this machine (Claude Code, Codex, Claude Desktop,
  Cursor, Windsurf, VS Code, OpenCode, Gemini CLI, Antigravity and T3 Code) unless `--no-agents` is passed (`--agents` is still
  accepted and changes nothing); the panel's Add buttons do the same one client at a time (`Setup.addAgent`). Detection checks both CLI executables and each client's app or config folder.
  The entry is the launcher with `mcp --agent <id>` (`mcpCommand`, then `agentServer` in `install.ts`), or Node and
  the installed file on Windows, never a checkout path or the npx cache. `--agent` names the client the entry is for, so
  the daemon can record when that client last connected ([agent connections](./01_architecture.md#agent-connections)).
  An entry without it, from an older `setup` or written by hand, still counts as added (the panel offers no Add for it),
  and running `setup` again replaces it with the new one; there is only ever one `backseat-browser` entry per config. Claude Code and Codex keep one server per
  name, so in a T3 Code thread T3's entry (`--agent t3`) takes the place of the thread's own entry of the same name
  instead of adding a second server (checked with Claude Code 2.1.339 through `--mcp-config` and the SDK's
  `mcp_set_servers`, which T3 Code uses, and Codex 0.174.0 through a `-c mcp_servers.backseat-browser=...` override, each
  with a stand-in server in a temporary `HOME`; Codex's per-thread config, which T3 Code uses, was not run). If one client's entry cannot be written, `setup` prints `<Name>: could not add Backseat Browser (<error>)`, still
  tries the others and finishes the helper and the browser link, then exits 1. A run that wrote a browser link ends with the suggested line for the owner's agent instructions
  (`AGENTS_MD_TIP` in the protocol package, the same text Connections copies); it writes no instruction file. `--print`
  describes without writing. T3 Code's entry goes in `mcpServers` of
  `<T3 home>/userdata/settings.json`, the list T3 Code gives every agent it runs (Settings → Tools in T3 Code 0.1.14 and
  later; earlier versions ignore it). That is the only way an agent T3 Code starts with a config folder of its own, such
  as Antigravity, gets the tools; Claude Code and Codex threads also read their user configs.
- `uninstall` (also from the installed `backseat-browser`) first removes every registration in `install.json` and the
  usual places and the native host launcher, so the browser can no longer start the helper, then stops the daemon,
  removes agent entries, the helper folder, stops a daemon that started in between, and removes the state folder; a
  manifest that is not Backseat Browser's is left alone, and a manifest that is itself a link is removed as the link, never
  its target (a linked `NativeMessagingHosts` folder is followed, but only a file of that name that is Backseat
  Browser's manifest is removed from it). With one or more client flags (`--claude`, `--codex`,
  `--claude-desktop`, `--cursor`, `--windsurf`, `--vscode`, `--opencode`, `--gemini`, `--antigravity`, `--t3`) it removes only
  those entries and keeps the rest, which other clients and the browser still use.
- With no browser link written, `setup` says how to name one (`--browser`, `--user-data-dir`) and exits 1. `--help`,
  `-h` and `help` print usage and exit 0, for the program and for each command.

## What `status` does

`backseat-browser status` says what is installed and what is connected, for an agent that has no browser tools. It
prints one fact per line (`statusLines` in `packages/server/src/status.ts`):

- The helper: the program's version (`development build` when it runs from a checkout), the helper folder and, when the
  installed version differs, that version. The folder and version come from `install.json`; without it (or with a file
  that is not Backseat Browser's) it says the helper is not installed, names the setup command and exits 1. Every other
  case exits 0, so a script can tell "not installed" from the rest.
- The background program: running or not. It counts as running when `daemon.json` names a daemon that answers an
  authenticated health check with that file's token, as `setup` and the MCP server decide, so a file left by a daemon
  that is gone says "not running". A running one that is not the installed helper's version or protocol version gets a
  line saying to run `setup` again, which stops the older one (`status` does not stop anything; a rebuild that keeps the
  version number is not noticed, as `setup` compares the program's bytes and `status` does not).
- The browsers: asked of a running daemon with the control `status` method over its WebSocket, which needs no session
  ([sessions](./07_sessions-and-permissions.md#sessions)), so the question registers nothing and records no connection.
  It names each connected browser and its tab count, or says none is connected, and says why the extension was refused
  when the daemon saw that in the last minute. A daemon that speaks another protocol version is not asked. With no
  daemon running it says no browser is connected: the browser starts the daemon when it is open with Backseat Browser turned
  on (the extension's service worker asks the native host at startup and on every reconnect), so with no daemon the
  browser is closed, the extension is off, or the browser cannot start the helper (the side panel says why).
- The agents: one line for each agent `setup` knows that is found on this machine or has the entry, from the same
  detection as `setup.status` (`agentRows` in `setup.ts`: config files and a lookup of executables, no agent command
  runs) and the last-connection times in `agent-connections.json`, read directly. The wording follows the side panel's
  Connections row (see [agent connections](./01_architecture.md#agent-connections)); a time older than a week is a date.

`--json` prints the same data as one object (`StatusReport`: `helper`, `daemon`, `browsers`, `agents`) with no
tokens, no environment and no paths other than the helper folder; a version of `null` is a development build.
`status` writes nothing and starts nothing. Run on Linux only; macOS and Windows were not checked (it uses the
same path and state helpers as `setup`).

## Finding the helper while the browser runs

A browser reads the native host manifest again on every `sendNativeMessage`, so a helper installed while the browser
runs is found without a reload (checked in headless Chromium, in the end-to-end run). The panel asks every three
seconds while the helper is missing; the browser starts the daemon through the native host. The panel's helper state
says why it is missing (`HelperProblem` in `daemon-link.ts`): not registered, registered for another extension ID, the
native host stopped, or the helper or the extension is behind (the side that sees the other's newer or older protocol
version says so), and shows the command or a pointer to the extensions page accordingly.

## Helper connection errors

A helper that is connected but older than the extension is not an error and is not shown here: its row says so and shows the
command ([the helper row](./08_side-panel.md#the-helper-row)).

Whatever the helper connection last hit is shown in the setup card and in the helper row of Settings → Connections
(`helperNote` in `Setup.tsx`, from `HelperState` in `daemon-link.ts`): a native messaging error, a `native.error` from
the host, or a WebSocket that never opened or was closed, with its code and reason (`noteSocketClosed`), each with its
one action; "Run this once in a terminal" (or "Run this once in PowerShell" on Windows) appears only when the browser
reports no helper registered, and "Connecting" while no attempt has failed yet.

`e2e/checks-stale-worker.mjs` renders each of these errors (see
[panel and worker builds](./01_architecture.md#panel-and-worker-builds)).

## Platforms

Linux, Windows and macOS have been run.

The macOS run was on macOS 15 (Apple Silicon) with Node.js 25.9, in a fresh HOME, in headless Chrome for Testing 159
with the built extension loaded and nothing else debugging its pages. It went through: the welcome tab; the real side
panel opened from its button (no tab sender) with the setup card and no folder picker; `scripts/install-test-build.sh`
from a `file://` tarball with `--user-data-dir` for the test profile (plus the registration for the installed Chrome,
which no browser used); the running browser finding the helper through native messaging with no reload and the setup
card going away; Settings → Connections listing only the agents present (Claude Code, Claude Desktop, Cursor, VS Code,
OpenCode) with the manual snippet; the panel's Add for Claude Desktop, Cursor, VS Code and OpenCode, with each config
file read back; the theme editor's Cancel and Escape; an MCP server started from the written launcher entry reading a
local page with the permission prompt docked in Settings and the password redacted; `act` typing with punctuation and
`Meta+a` followed by Backspace or typing; `screenshot`; and `uninstall --vscode` and `uninstall`, which removed the
helper folder, daemon, state, manifests and entries. `runningProfiles` and `splitMacCommand` were run on real `ps`
output of a headed browser with a profile folder whose path has spaces (before `ps` was also asked for the user id: the
`uid=,args=` form and the filter on it have only been run with injected output, not on macOS), and `findBrowsers` on the real `/Applications`.
The T3 Code connection check (`confirmedFetch`, `darwinProcessView`, `t3ThreadOfPeer`) was run against real
`/usr/sbin/lsof` and `/bin/ps` with a stand-in server process: it accepted the real owner and refused a wrong owner
pid, a record newer than the process, a spoofed listener (nothing was sent to it), a forged or missing thread id and a
client outside the T3 process tree.

Not run on macOS: Chrome, Brave, Edge, Vivaldi, Arc or Opera as the browser; Intel Macs; the T3 Code app itself; the
agent apps (only their config files were read back); a headed browser with the extension. A test browser started in a
fresh HOME on macOS needs `--use-mock-keychain --password-store=basic` (Playwright adds both), or all its network
requests wait for a Keychain that is not there, including the extension's connection to the helper. The macOS
registrations are also unit-tested (`helper-install.test.ts`) and the install is checked in CI.
