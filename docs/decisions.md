# Design decisions (v1)

This document records the lasting design decisions, tradeoffs and scope boundaries for Backseat Browser v1.
For current behaviour, module paths and commands, see the [docs index](./README.md).

## What Backseat Browser is and is not

- **No built-in agent loop.** Backseat Browser exposes the user's own signed-in Chromium browser as Model
  Context Protocol (MCP) tools and adds a side panel that starts and continues real coding-agent
  sessions. Backseat Browser never runs a model itself: the agent the user picks does the reasoning, with the
  browser tools injected, and delegation stays in T3 Code (an app that manages coding-agent
  threads). Building a custom agent loop or embedding T3 Code's web UI inside the side panel was
  rejected so Backseat Browser stays small and works with every provider T3 Code supports.
- **Reach T3 Code threads via user-level MCP config.** `backseat-browser setup` (by default; `--no-agents`
  skips it), the panel's Add buttons and `backseat-browser install` from a checkout register `backseat-browser mcp` in Claude Code
  (`~/.claude.json`) and Codex (`~/.codex/config.toml`), preferring `claude mcp add` and `codex mcp add`
  and falling back to non-destructive file edits. From the installed helper the entry runs the helper's
  launcher, so it names no checkout and no Node path. T3 Code's Claude Code and Codex threads load those user-level
  configs. T3 Code runs some agents, such as Antigravity, with a config folder of its own, so `setup` also adds the
  entry to T3 Code's own server list (`mcpServers` in its `settings.json`), which T3 Code gives every agent it runs.
- **Four-package TypeScript workspace.** `packages/extension` holds the browser service worker and
  side panel; `packages/server` is one Node.js CLI providing the background daemon, Chrome native
  host and stdio MCP server; `packages/helper` bundles that CLI into the one file users install;
  `packages/protocol` holds the versioned message types shared between them. Keeping page reading, ref tracking, diffs and agent process management in Node keeps the
  extension small and easy to unit-test.

## Browser target and reference boundaries

- **Chromium first, Firefox later.** v1 targets Chromium-based browsers (Chromium, Chrome, Brave,
  Edge and Vivaldi). The extension is built with WXT (a WebExtension build framework) so Firefox support can
  be added later without rewriting the extension.
- **Behavioural reference only for proprietary tools.** The permission model—per-site prompts,
  confirmation for risky actions, session tab groups and explicit tab sharing—follows Claude in
  Chrome's behaviour. Proprietary products (Claude in Chrome and the Codex Chrome plugin) are
  studied for behaviour and tool design only; their code is never copied. Code adapted from openly
  licensed projects keeps its licence and copyright notices and is listed in
  [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Backseat Browser is licensed under Apache-2.0.

## MCP tools and token budget

- **One core tool set for every model.** Every MCP client receives the same five tools: `tabs`,
  `read`, `screenshot`, `act` and `run_js`. MCP identifies the client rather than the model,
  so per-model tool profiles were rejected. Rarer actions are left to optional future tool packs to
  keep prompt overhead small. A `status` tool (connected browsers and their tab counts) was dropped:
  agents almost never called it, its tab count covered the owner's unshared tabs too, and what an
  agent needs from it comes back in tool replies anyway (no browser connected, and why, in the
  error; a restarted session in the first reply after it).
- **The listed schemas are lean; the checks are not.** Claude Code sends every tool definition on
  every model request, so `tools/list` leaves out what the server checks on each call anyway (the
  JSON Schema dialect, lengths, ranges, item counts, the refusal of unknown step fields) and two
  `read` parameters no agent was seen to use (`regex`, `depth`), which calls may still pass. Every
  call is still checked against the full shape, in the MCP server and again in the daemon.
- **Accessibility-tree reading with short refs.** `read` fetches the Chrome DevTools Protocol (CDP)
  accessibility tree (`Accessibility.getFullAXTree`) instead of raw HTML or DOM dumps. By default
  it returns interactive elements with short refs (`e1`, `e2`, ...) held in the daemon and
  invalidated when the tab's document is replaced, headings, and the page's text. Text is held to a
  budget (4,000 characters, and never more than the cap leaves after the elements), the text of live
  regions and dialogs first, and a reply says what it left out and how to get it, so an agent sees an
  error message, a list or a table row without a second read or a screenshot. Links in running prose are written into
  its line (`[name](e12)`) instead of a line each, and when the elements would leave the text no room, long lists of
  links or buttons (sidebars, menus, footers, file tables) fold to one line with a count and a ref that lists them,
  those around the content first; a page that is mostly links keeps them. A page whose default view is still over 7,000
  characters (a news site, a long article, a repository page) is sent as an outline instead: headings, landmarks,
  fields, everything inside a form (its errors too), the buttons beside a field, live regions and dialogs, the first 40
  links and the first 1,500 characters of the main text, with one line saying what it left out and that `find`, a ref
  read or `read` with `full` gets the rest. Measured on saved pages it is a fifth to a half of the view (a Hacker News
  item 6,515 → 1,272 tokens), and it is sent only when it is at most three quarters of it. Since a form is kept whole, a
  page wrapped in one form (ASP.NET WebForms) or with a large form is never outlined: it loses nothing, only the saving.
  The threshold is 7,000 and not lower because near it an outline saves little and an answer in the text it drops costs
  a whole extra request (a docs page at 6,270 characters did, at 6,000). Loads keep their own rule; `full`, a ref read,
  `depth`, `all`, `find` and diffs are never outlined, and the diff baseline still holds the whole page. Replies are
  capped at 12,000 characters. Password
  field values are stripped before the tree leaves the extension and rendered as `value=<redacted>`
  so neither the value nor its length leaks.
- **Literal search by default, bounded regex opt-in.** `find` does case-insensitive literal
  matching in-process. Passing `regex: true` (at most 200 characters) runs in a worker terminated
  after 500 ms so a slow pattern cannot stall the shared daemon.
- **`find` shows the matches, not the lines around them.** A search prints only the lines that match. A short match (a
  price, a label, a button) also keeps the one line before it, which says whose it is, and a link on a printed line keeps
  its address: without the address an agent ran a script to get a title that only the address held whole. On saved pages a
  `find` reply is 0.61x the size it was (geometric mean of 11 searches).
- **Line diffs and short repeat headers.** After the first read of a tab, `read` and `act` return a
  line diff, falling back to full text when at least half of the lines changed or the diff is no
  shorter. Semantic ref-keyed diffs were rejected for v1 unless measurements show line diffs fall
  short. Each MCP server process keeps its own diff baseline so two agents reading the same tab do
  not consume each other's diffs. Repeat replies whose title and URL have not changed print only
  `tab <id>` instead of repeating both.
  A long run of removed lines (8 or more, such as a closed combobox's options) is counted in one line naming its first
  and last, since an agent needs to know the list went, not what was on it; changed elements, fields, and live-region
  and dialog lines in such a run still print, and added lines always print whole. In the agent runs measured, removed
  runs were 1 or 2 lines, or a whole option list (59 lines), so the threshold was set at the size of a folded list.
- **Flat batched `act` steps with settle waits.** `act` runs a batch of steps (`click`, `type`,
  `fill`, `press`, `select`, `scroll`, `hover`, `wait`) on one tab, waits for network, DOM and
  layout activity to settle after each step that can change the page (field steps settle with the next such step), and
  returns the resulting page diff. Steps use one flat
  object schema (`{ action, ref, text, ... }`) rather than a tagged union of per-action schemas:
  flattening cut the `act` tool definition by more than half while one server-side validator still
  rejects missing, extra or out-of-range fields and converts to the protocol's nested step format.
  `run_js` is the escape hatch for page checks and actions the structured tools do not cover.
- **Less waiting in `act`, and the page still comes back.** Replaying agents' own calls with no model showed that on local
  pages most of an `act`'s time went to waits the model asked for (40%), mouse input (32%) and settles (22%). Two changes
  cut tool time per task to 0.65x in that replay, with the same replies:
  - A click sends its press without waiting for the browser to answer the mouse move. In a background tab the move waits
    for a frame, up to a second, and the press is delivered after the move anyway. Tradeoff: when the move itself opens a
    dialog (a `mouseover` handler's `alert`), the page now gets the press once the dialog is answered.
  - A `wait` for a time watches the page while it waits and ends once the time has passed and the last 150 ms were quiet,
    and the step before it no longer settles on its own. Tradeoff: the quiet used to be watched after the wait, so a change
    that shows no sign until just after the wait ends could now be missed.
  The 150 ms quiet window was kept: 100 ms would save about 50 ms a settle, and a page that fills a table from a timer
  already shows a settle can end too soon. The settle itself is the price of returning the page after an action, which
  saves the model request a tool without it needs to see the result.
- **Tried and left out.**
  - `read` with an address as the only way to open a page (no `tabs open`): real-site model requests fell to 0.88x, but
    agents then tried to navigate inside `act` and to read before any tab was open, new errors, and local runs got worse.
  - A page JavaScript step in `act`: a script stays a `run_js` call (see "An action says what it did").
  - Replying to a load at DOMContentLoaded instead of the `load` event: estimated at up to a quarter of real-site tool
    time, not built. Content a script adds after DOMContentLoaded could be missed, and dialogs and redirects later in the
    load need care. Loads wait on the network for every tool, and a competitor that waits for `load` takes as long.
  - Rewording the `act` description so agents wait for text instead of a fixed time: a replay with no waits took 0.30x the
    time, but one task, whose data comes from a timer, then acted before the data was there. Fewer waits may also mean more
    reads and model requests, so it waits for a measurement with a real model.
  - Agent tabs that draw (in front, or in a window of their own), which would make hover and background screenshots fast:
    see the tab group entry under "Permissions and trust model".
- **Downscaled JPEG screenshots and iframe boundaries.** `screenshot` captures JPEG downscaled to a
  1280 px long edge by default to limit image token cost. `read` returns the main frame and
  same-origin child frames only, replacing cross-origin frames with `frame omitted: <origin>`.
  Screenshots are not filtered for iframes because CDP captures the rendered viewport.
- **Token measurements enforced in CI.** `pnpm bench` runs the real tools over fixed local pages,
  measuring character counts, estimated `o200k_base` text tokens, JPEG bytes and estimated image
  tokens. CI fails if any metric exceeds `bench/budget.json`.

## Extension-to-daemon link

- **Loopback daemon with a random token and free-port fallback.** The daemon listens only on
  `127.0.0.1` (default port 8765, falling back to any free loopback port when 8765 is taken unless
  a port was explicitly requested) and writes its port and random bearer token to `daemon.json`
  (mode `0600` under `$XDG_STATE_HOME/backseat-browser/` or `~/.local/state/backseat-browser/`). Falling back to a free
  port was chosen over failing hard on 8765 because every client reads the port from `daemon.json`.
- **Native messaging bootstrap and a separate extension token.** Chrome native messaging (Chromium's
  mechanism for an extension to start a registered local helper process, `backseat-browser native-host`) hands
  the extension the daemon's port and its own random token from `extension.json` (mode `0600`).
  This avoids manual pairing codes. The daemon grants the browser role only when both the extension
  token and the extension's `Origin` match, so an MCP client holding `daemon.json` cannot connect as
  the extension.
- **Keepalive and strict protocol versioning.** The extension pings the WebSocket every 20 seconds
  while connected so Chromium does not stop the idle Manifest V3 service worker mid-session. The
  extension, native host and daemon require an exact `PROTOCOL_VERSION` match; a mismatch closes
  the link and the panel says which side is behind (see "Installing the helper").

## Installing the helper

- **The product is installed from the extension store plus one command.** A store extension cannot write a
  native host manifest, so the part that lives on the machine (the helper: native host, daemon and MCP server)
  is one command that runs from any folder, `npx backseat-browser@latest setup`, shown in the panel with a copy button.
  Native-host products do the same through their own CLI or app (Claude Code, 1Password, KeePassXC); MCP products
  run `npx <package>@latest`. No git checkout, no repository, no administrator rights.
- **npm package `backseat-browser`, bundled into one file.** `packages/helper` bundles the server and all its
  dependencies into `dist/cli.js`, so the package has no dependencies and starts fast under `npx`. `setup`
  copies that file into a per-user folder (`~/.local/share/backseat-browser`, `~/Library/Application Support/Backseat Browser`,
  `%LOCALAPPDATA%\Backseat Browser`) and writes two launchers next to it: one the native host manifest names, one agents'
  MCP entries name. The launchers run the file with the Node that ran `setup` and fall back to `node` on PATH if
  that Node moved. The npx cache is never referenced, because it can be cleared at any time.
  Alternatives rejected: `npx backseat-browser@latest mcp` in every agent entry (starts slower, needs the network on each
  launch, and the browser's native host cannot use it); a self-updating binary from `curl | sh` (needs a release
  pipeline per platform, and Node is already needed for the agents' own tools).
- **Updating is running the command again.** It replaces the file, rewrites the launchers and registrations, and
  stops a running background program that is from another version (`daemon.json` records the helper version), or
  any running one when the program file it installs differs from the one it replaces (rebuilds and test builds keep
  the same version), so the browser starts the new one. A helper that updated itself from the browser's launch would run downloaded
  code without being asked, so it does not. When the two sides disagree, the helper or the extension names the
  one that is behind (its protocol version is older); the panel then shows the command, or points to the
  browser's extensions page. Agents that were using the old background program need restarting.
- **Registration covers every Chromium-family browser found, and running browsers with their own profile.**
  Linux and macOS: a manifest in the browser's profile folder (Linux honours `XDG_CONFIG_HOME`); Windows: an HKCU
  registry key per browser pointing at one manifest. A browser started with `--user-data-dir` reads
  `<that folder>/NativeMessagingHosts` instead of its usual folder, so `setup` also registers in the profile
  folder of every browser process it finds running (from `/proc` or `ps`) and takes `--user-data-dir <folder>`.
  This was the cause of the helper shown as missing on a machine where the manifest and launcher worked by hand.
- **No reload or restart is needed.** Chromium reads the manifest again each time the extension asks for the
  native host, which the panel makes every three seconds while the helper is missing (checked in headless
  Chromium: a manifest written after the browser started was used on the next attempt). The panel's step needs
  no button, and the browser starts the background program through the native host whenever it is not running.
- **One extension ID.** The manifest `key` gives an unpacked build the same ID on every machine. The native host
  manifest and the daemon accept a list of IDs: the key's, and `STORE_EXTENSION_ID` in
  `packages/protocol/src/index.ts`, which stays empty until the store listing exists (the store assigns its own
  ID; its dashboard shows a public key to put in `EXTENSION_KEY`, after which both are the same). Filling in the
  constant is the only change needed.
- **Uninstall is one command and removes what install added.** Setup records every file and registry key it wrote
  in `install.json`; `uninstall` removes those, the usual locations, agent entries and the state folder, and
  leaves other products' native host manifests alone. Naming an agent (`--claude`, `--codex`) removes only that
  agent's entry, because the other agent and the browser still use the helper.
- **Test browsers are left alone.** Setup also serves browsers running with their own `--user-data-dir`, but not
  headless ones or profiles under a temporary folder, which belong to test runs. A folder the user names is always
  served.
- **Setup trusts only this user's browser processes.** A browser process's program name is set by whoever starts it, so
  `setup` takes a profile folder from a process only when the process belongs to the user running it (and only an
  absolute folder), and writes the manifest only into a real `NativeMessagingHosts` folder of that user without
  following a link. Another local user can then neither make `setup` write into a file of this user nor stop it; a
  profile it refuses costs one output line, not the run. The price: a `NativeMessagingHosts` folder that is a symbolic
  link (a dotfiles manager's) is skipped rather than followed.
- **Until the package is published, the panel shows a test command.** One constant (`HELPER_CHANNEL` in
  `packages/extension/src/helper-command.ts`) chooses between the product command and a script that downloads
  the packed helper from a GitHub prerelease and runs the same `setup`. Plain `npx <tarball url>` was rejected for
  the test build because `npx` caches by address and would not fetch a refreshed file. Windows has its own
  script, `scripts/install-test-build.ps1`, which does the same in PowerShell. A version tag fails the release
  workflow's version check while the constant is not `'product'`, so a release cannot ship the test command.

## Permissions and trust model

- **Threat boundary.** Backseat Browser protects the browser from websites, other local OS users and remote
  machines. It does **not** protect the browser from programs running as the same OS user (including
  coding agents), which can already read the user's home folder, browser profile, T3 data and `0600`
  state files (`daemon.json`, `extension.json`) or run `backseat-browser native-host`.
- **`scripting` and `<all_urls>` to survive other extensions' frames.** Chromium detaches
  `chrome.debugger` from a tab as soon as a frame of another extension starts loading in it, and no
  DevTools setting stops that, so a password manager's autofill menu made login pages unusable.
  Backseat Browser asks for `scripting` with host access and uses it for one fixed function that points those
  frames at `about:blank`, which also blanks that extension's menu on a tab an agent is using.
  `debugger` already reaches every page, so this adds no reach, but it is a wider declared permission.
- **`notifications` so a waiting prompt is not missed.** An agent that asks waits until the owner answers, and with
  the side panel closed or the browser in the background the toolbar badge was the only sign. A system notification for
  each prompt that starts waiting while no panel is in view keeps the owner in control without watching the browser.
  Chrome shows "Display notifications" for it on install, and an update that adds it disables the extension until the
  owner accepts. It is on by default and can be turned off in Settings; the text says who asks, what and on which site,
  never a value. Details: [prompts](./internals/07_sessions-and-permissions.md#notifications-for-a-prompt-that-waits).
- **Dialogs are answered through `act`.** Enter accepts, Escape dismisses and `type` fills a prompt,
  so the tool schema did not grow. A dialog from a frame of another origin shows no text and can
  only be dismissed.
- **Opening a page asks first, and does not take the owner's tab.** The prompt names the address and nothing is
  fetched or run until the owner says yes, because a page loaded before the answer has already used their cookies. The
  page opens behind the tab they are on, so the side panel stays in view for the answer. A hidden page gets no animation
  frames, so it counts as visible until it has settled and for a screenshot, then goes back to hidden; the reply waits
  for the first frames, not for the page to settle, then carries the page. A redirect to
  another origin keeps the tab, unapproved, rather than failing: the approval covers only the origin asked for.
- **A load replies with the page.** Agents followed every `open` with a `read`, and some called `read`, `goto` or `act`
  before opening any tab and were refused, each a model request that re-reads the whole context. So `open`, `goto`,
  `back`, `forward` and `reload` reply with what `read` would show (or the lines a `find` matches), and `read` and `goto`
  with an address open a tab when the session has none. The page is in the reply only where a `read` would need no
  prompt, and, for a load Full access let through, only while T3 still confirms the mode after the read; the
  empty-session path asks the same `open` prompt before anything loads. A load now also takes the accessibility fetch,
  which the `read` it replaces took anyway. It does not wait for the page to go quiet: a page that never does (a poll, an
  animation) would hold every load for the whole wait. A page that moved while it was read is read once more if that
  first read was quick, so a load does at most two reads. Models send a `read` or `find` with the load in the same turn,
  before they see its reply, so a page over 4,000 characters is left out of the load's reply and comes with that read (a
  page whose text alone is longer is not even read for the load), and a `read` with `full` right after a load that
  showed the page says it is unchanged instead of resending it. The same holds after an `act` whose reply was the whole
  page (a new screen): models send `full` with an action as they do with a load. It holds only when the agent got that
  very reply: an outline, a diff or a reply cut short for opened tabs showed less, so `full` then sends the whole view.
  The `tabs` description says a load replies with "the page", not "a short page": with "short", Haiku asked for `full`
  with the load and after every action, and paid for each page twice.
- **An action says what it did, so no read follows it.** A click that opened a tab used to reply "No changes", and the
  agent then listed tabs and read the new one. Now an `act` reply names every tab its steps opened that joined the
  session, as a load's reply shows a tab: by origin and `[needs approval]` until the session may read it, and the first
  one it may read with its page, under a load's rules (size, the Full access re-check, redaction). Full access counts
  there only on the origin the batch was let through for, as it covers only the origin a load asked for; another origin
  needs its site setting. The tab stays unapproved, and the session's current tab stays the one it acted on. `act` also
  takes `find`, so the reply is the matching lines, as `read` with `find`. It does not take page JavaScript: a script
  stays a `run_js` call, so an agent client's rule that asks before `run_js`, and a thread's approval label for `act`,
  keep their meaning.
- **`read` with an address never moves a tab.** It reads a tab of the session already at that address, or opens a new
  one, asking as `open` does. Going to the address in the current tab would load the owner's shared tab elsewhere, or
  load a page again and lose what was typed into it, from a call that reads like a read. Moving a tab stays with `tabs
  goto`, which says it moves one. A tab the session may not read yet is not reused, so the prompt that comes up does not
  tell the agent where that tab is.
- **A session has a current tab.** With tabs opening in the background, the tab in front no longer says what the agent
  is working on. Calls that name no tab use the last one the session opened, switched to or was handed. The owner moving
  between tabs does not change it, so an action cannot land on a tab the agent did not mean.
- **Moving a tab follows the rules for opening one.** `goto` asks like `open` every time unless the site is allowed,
  including on the same origin: the agent chooses the address, and a GET can change things, so a read grant or an earlier
  approval does not cover it. `back`, `forward` and `reload` revisit what the tab has shown and ask only for an origin
  the session holds no approval for there. `reload` never resends a form: the browser's own reload would, without asking.
- **Socket-bound sessions and tab groups.** The daemon issues each session id and binds it to the
  control socket that registered it; requests on another socket or with another id are refused.
  Tabs a session opens go into its own Chromium tab group. A session can list and use only tabs in
  that group or tabs explicitly shared from the side panel. A popup opened from a session's tab
  joins its group without inheriting origin approval; popups from user tabs are left alone.
- **Per-site permissions and per-tab origin approvals.** Site settings are stored per HTTP(S)
  origin as `ask` (default), `read` (read and screenshot without prompting; never open, act or
  `run_js`), or `allow` (all four). Sessions also record approved origins per tab. Committing a tab
  to another origin clears those approvals rather than treating group membership as lasting access;
  unapproved member tabs show only their origin and `[needs approval]` in `tabs`.
- **Checks around waits, actions, scripts and screenshots.** Membership, restricted-page (`chrome:`,
  `brave:`, `edge:`, `devtools:`, `chrome-extension:`, `view-source:`, Chrome Web Store and other
  non-HTTP(S) pages) and approved-origin checks run again after every prompt wait and before every
  `act` step:
  - `run_js` runs only in the main frame's JavaScript context pinned by `uniqueContextId` after the
    browser confirms that context's origin matches the approved one.
  - `screenshot` records the document epoch and URL before capture and discards the image if either
    changed.
  - `act` stops a batch if a step other than `wait` leaves the page on another origin (checked after
    input and again after settling). CDP input cannot target a single document, so input that
    reached a navigating page is reported rather than prevented.
- **The owner can take a tab for a while without taking it away.** While the owner works in a tab an agent holds, they
  mark it "I'm using this tab" in the side panel. Until they hand it back, `act`, `run_js` and the loads that move the tab
  (`goto`, `back`, `forward`, `reload`) and `tabs close` refuse at once with one line that says to ask for it back or work in another tab;
  `tabs list` marks the tab `[owner using]`. Reads and screenshots still work, so the agent can follow what the owner does,
  and `tabs open` is unaffected, since a new tab is not the owner's. The check runs where the origin checks run, so a batch
  already running stops at its next step. Unsharing the tab was the alternative, but it drops the session's approvals and
  the tab with them, and a session-opened tab cannot be unshared at all. The idea is T3 Code's "take control" for its
  preview browser. The mark is kept per tab in the extension's session storage and goes when the tab closes.
- **Prompt UI safeguards.** Prompts name the tab id and title, keep arrival order, cap waiting
  prompts at three per session, accept messages only from the real side-panel sender, and lock
  buttons for 500 ms when a prompt appears or rows shift above it.
- **A secret follows the tabs a tab opens.** A form can send a password into the address of another tab: a new one (a
  GET form with `target=_blank`), one it names, or its opener. So the extension keeps a tree of each tab's openers, from
  the browser's navigation events (the tab strip's `openerTabId` is reassigned and cleared, so it is not used), and a
  secret seen in any tab of a tree is taken out of the title and address of every tab in it, wherever a reply shows them.
  A page a form was sent into can echo what was sent, so after a form submit the tree's secrets are hidden in that page
  too. `act` collects the page's secrets before every step, since any step can submit a form. A tree is forgotten when its
  last tab closes. A lookup along the opener chain at reply time was rejected: an opener's secrets are dropped when it
  closes, and a form can be sent sideways or upward in the tree, not only down.
- **The owner types secrets, not the agent.** An agent that needs a password, a PIN or a one-time code in a field sends
  `fill` with `secret: true` and no text. The side panel then shows a card ("<agent> wants you to enter “Password” on
  <site>") with a masked input, Decline and Fill, as T3 Code asks for a sudo password itself rather than passing it through
  the model. The value goes from the panel to the extension's service worker and into the page, and to nothing else: not
  the daemon, the MCP server, the agent or its thread. The reply says only that the owner filled the field. The value is
  remembered as a secret of the tab, and the field as one the owner filled, so later reads, titles and addresses hide it.
  A value under four characters is hidden only on the field's own line, also when the field is plain text: matching so short
  a value anywhere else would blank unrelated text. `run_js` runs the agent's own code in the page and can still read the
  field, as it can any password field; that is not covered. The ordinary act prompt still comes first, and Decline or the prompt
  timeout fails the step. Asking in the agent's own thread (MCP elicitation) was rejected for this: the answer would go
  through the MCP server, which is the path the value must not take. The card is answered by click or by Enter in its own
  input, never by the keys that answer browser prompts, so a key meant for something else cannot send a value. The tool
  schema grows by one optional field, which every model request carries.
- **Agents that reach for the tools by themselves get a collapsed tab group, not a window of their own.** A session not
  started from the side panel (an MCP client of the owner's own, a T3 thread not started from the panel) has its tabs
  in its tab group in the owner's window, created collapsed; panel-started sessions keep an expanded group. A separate
  window for those agents was studied and rejected:
  - On Wayland (the default session on GNOME and KDE, and the only one on Hyprland and Sway) a new window always shows
    up: it cannot be created minimized or without focus, and tiling desktops fit it into the owner's workspace.
  - Chromium refuses a window placed off screen.
  - The agent's own clicks raise a window whose agent tab is in front, taking focus from the owner (measured on X11 and
    KDE; Windows and macOS do the same in Chromium's code).
  - Keeping the agent's tabs as background tabs of that window stops the raising, but then they are throttled exactly
    like background tabs in the owner's window, so the window gains nothing and still sits in the taskbar or Dock.
  A collapsed group behaves the same on every platform, never moves or focuses a window, and keeps tool behaviour as it
  was. A panel-launched agent that opens a tab before it claims its tabs is taken for self-started until the claim
  arrives, and its group then expands once. Worth revisiting only if Chromium lets a hidden page draw without being the
  front tab of a window, or stops focusing a window on injected mouse presses.
- **An answer in the agent's chat counts as the owner's, with a switch.** When an agent's app supports MCP form
  elicitation, a prompt is also asked there, and the app's `accept` allows the request exactly as the owner's click
  does; nothing checks that a person pressed it. The owner chose to keep it, say so plainly in the docs (the app is the
  owner's own program and is trusted to show the question to a person), and add Settings → General → "Answer prompts in
  the agent's chat" (on by default). Off, the extension ignores every answer from the chat, Decline too, and the daemon
  does not ask there; the panel's card is unaffected. Making the chat able only to decline was rejected: an agent that
  runs where the owner is already reading its thread would have to switch to the panel for every Allow, which is the
  friction the question in the thread exists to remove.
- **No overlay in the page while an agent works.** Anything drawn into the page is visible to the site's scripts, so the
  agent's tabs sit in a tab group named for its session, and the side panel lists the sessions using the browser.

## Side-panel sessions

- **The panel is a small T3 client.** With T3 Code present, the panel holds its own client session and T3 starts and
  runs its threads; without T3, the picked provider runs directly and feeds the same thread view. This replaces the
  older read-only sign-in, which is removed, and the `t3 thread` polling below, which stays in the daemon unused by
  the panel. The panel does not load T3's web app: it is its own small client that reuses T3's theme code.
- **The panel connects to T3 by itself.** While T3 runs and the panel holds no session, it pairs once per panel page with
  no click. That takes the first run with T3 from six actions to five. It is the same pairing as the Connect button,
  through the same process check. A failed attempt is not tried again in that page and shows no error, so it cannot loop
  or nag; Disconnect holds until the panel is opened again.
- **T3's Full access counts as yes for browser requests, while T3 confirms it.** A Full access thread can already run
  any command as the owner, so asking again adds nothing. The extension asks T3 for the thread's mode with
  `t3 thread show --json --messages 0 <threadId>` when a request needs a prompt, rather than trusting a flag the panel set,
  so it holds with the panel closed and fails to a normal prompt when T3 cannot answer. A yes counts for two seconds, on a monotonic
  clock, from when its read started, and a request passes only at a moment when all the session's threads have a live yes, so two
  seconds is the longest a request can pass after any of them leaves Full access. A request waits at most five seconds
  for that, then prompts, and a read stuck for five seconds no longer blocks a fresh one. A pass records no
  origin approval, so reads and tab titles follow the live mode as well. Other requests show in both the side panel and the agent's thread, and the first answer
  counts.
- **Full access covers every T3 thread, identified by its process.** A thread the owner runs in T3 should not get browser
  prompts just because the panel did not start it. T3 puts `T3CODE_THREAD_ID` in the environment of a thread's provider
  processes. The daemon believes it only when the process holding the control socket carries one valid id and its parent
  chain reaches the recorded T3 server, avoids the daemon, and names no other thread. Tradeoff: an agent started by hand in
  a T3 terminal counts as that terminal's thread, and a program running as the owner could still forge its environment.
  Such a program is already outside the trust model. The live per-request mode check is unchanged.
- **The side panel stays on the tab it was opened on.** A window-wide panel followed the owner to every tab and made "this
  tab" ambiguous. Each tab now opens its own panel and keeps its own draft, project and screen. A thread keeps running when
  the owner moves away; other tabs' new-thread screens list it, and permission cards from other tabs say so.
- **The panel lines up what people see, not boxes.** The first and last controls of every bar and of the composer's
  row sit with their visible ink on the screen's 12 px gutter, and the hero's lines centre on the heading's ink. The
  panel measures this when it lays out (`useInkAlign` and `useInkCentre`), so a new control needs no numbers of its
  own; sizes come from shared tokens (one control size, one gap, one icon scale, one type scale).
- **The composer row is one size on one centre line.** Paperclip and mic sit in tinted 32 px circles that mirror the
  32 px send circle, the model chip is a 32 px pill, every glyph is 16 px at one 1.5 px stroke, and every control's
  ink (and the chip's logo and words) is centred on one line. The circles sit 12 px from the frame at the sides and
  the foot, where the chips and the text start. Standing the controls on one baseline instead left the small glyphs
  hanging below the send circle's middle; T3 Code's own row at the panel's width (32 px ghost buttons with 18 px icons,
  a 36 px send) puts its paperclip twice as far from the edge as send, so the panel does not copy it.
- **The thread list follows T3's sidebar.** Rows carry T3's project avatar, status or time, title, the machine and the
  provider; hovering offers T3's snooze presets and Settle (Wake and Un-settle on the shelves), sent as T3's own client
  sends them. The Working, Snoozed and Settled shelves sit at the foot of the list as in T3. T3's custom snooze time is
  left out; its presets, including the owner's own list from T3's settings, are offered.
- **Appearance settings are compact.** T3's Settings shows the color scheme as three large preview cards and themes as a
  grid of cards; in a side panel that pushed everything else off screen, so the panel uses one segmented row for the
  scheme and one select-style menu for the theme, as T3 uses for its other settings, with the current theme's actions
  in a menu beside it.
- **The panel does not follow T3's theme** until T3's plugin system offers a supported way: T3 keeps the desktop's theme
  in the app window's own storage, and clients cannot set the environment theme.
- **Files can be dropped anywhere on a screen with a composer.** As in T3's workspace drop, a file dragged over the
  new-thread screen or a thread shows a dashed overlay over the whole panel and goes to the composer; on other screens a
  drop is refused so the panel never opens the file in its place.
- **A new tab starts in no project.** That is T3's Scratch project. The default can be changed in Settings to the last used
  project or a fixed one. A pick made on a tab holds for that tab only.
- **T3 credentials travel on checked connections.** The daemon spends the pairing credential and sends token renewals
  and WebSocket ticket requests through its process check. The panel signs their proofs, so its key stays in the
  browser. The WebSocket itself is opened by the browser and cannot be checked, which is an accepted gap.
- **Two routes from the panel.** With T3 connected, the panel talks to T3 directly over its WebSocket. For setup, T3
  session requests, direct runs and tab sharing it talks to the extension service worker, which relays to the daemon
  where needed. Direct-run conversations live in daemon memory and end when the daemon stops.
- **T3 Code threads via CLI polling (older route, unused by the panel).** The daemon starts, continues and follows threads with
  `t3 thread start|send|show --json`, polling `show` every 3 seconds while active and slowing up to
  30 seconds while waiting on an answer (stopping after 6 hours). `t3` is located via `BACKSEAT_BROWSER_T3`,
  `PATH` and standard install folders, or T3's runtime launchers and versions directories. Polling
  was chosen over streaming for v1; moving to T3's `/mcp` incremental reads is deferred.
- **Isolated direct runs.** When T3 Code is stopped or missing, the panel runs Claude Code
  (`claude -p`) or Codex (`codex exec`) directly, one process per turn resumed with the session id
  printed by the CLI. Direct runs expose **only** Backseat Browser's browser tools: built-in shell, file, web
  search, hook and plugin tools are disabled, and Codex runs with `--ignore-user-config` and
  `sandbox_mode="read-only"`. Leaving read-only local file tools enabled was rejected because an
  agent able to read private files and drive a browser could exfiltrate them to a website. Work
  that needs the repository belongs in a T3 Code thread.
- **Direct Codex custom provider carryover.** While a direct Codex run ignores the user's
  `config.toml`, Backseat Browser carries over only the active top-level `model_provider`, its `model` (unless
  overridden) and that single `[model_providers.<name>]` table so users on custom providers do not
  fall back to OpenAI. Profiles and other config sections are not read. Bearer tokens and static
  HTTP headers move into child process environment variables (`env_key` and `env_http_headers`),
  never onto the command line; credentials that have no route off the command line fail clearly
  instead of falling back.
- **One-time claim codes for tab handoff.** Starting a session shares the active tab (or its
  user-created tab group) via a random, single-use, expiring, route-bound claim code issued by the
  extension:
  - Direct runs pass the code in a `0600` file (`backseat-browser mcp --claim-file <path>`) that the MCP
    server deletes as it reads it, keeping the code out of command lines, environment variables and
    prompt text. Each resumed turn gets a new code reflecting tabs still shared.
  - On Windows a file mode says nothing, so "private" means the folder's access list instead: the daemon gives the
    run folder an access list with the owner alone, not inherited, and the MCP server accepts only a regular file, not a
    link, whose real path is inside Backseat Browser's own claims folder. This was chosen over relying on the default access of
    the user's profile folder, which an administrator or another program may have widened.
  - T3 Code threads include a claim line in their first message asking the agent to call `tabs` with
    `{"claim": "<code>"}` (hidden in the panel). Passing the code in the message was chosen over
    matching sessions by environment variables because T3 starts MCP servers from its own config
    with no cross-provider env-var hook. The code works once and expires after 10 minutes, so the
    copy left in T3's transcript cannot share tabs again. Because another agent may read that transcript before the
    thread uses the code, the code is also tied to the thread it was sent to: on Linux and macOS only a session the
    daemon proved runs in that thread can redeem it. On Windows, where no thread can be proven, the owner confirms
    once, in the side panel only, whether the session presenting the code is that thread: Yes binds the session to the
    thread for its life (the tabs with their origins approved, and the thread's Full access), No refuses it and keeps
    the code for the thread. This was chosen over sharing the tabs unapproved with whichever session redeems first,
    which left panel-started threads on Windows without Full access, and over refusing the code there. The cost is that
    the owner can say Yes to a session that read the code first; the card names that session's own client.
- **The read-only OAuth sign-in to T3 `/mcp` is removed.** It existed to list projects and models before the panel had
  its own T3 session, and it was about a tenth of the helper's bundle. The daemon deletes the token an older version
  left. T3 provides no client self-revoke, so that grant stays in T3's Settings → Sharing & access until it expires,
  at most 30 days after it was made.

- **The panel looks and works like T3 Code.** It has a new-thread screen, a thread view, and a thread list and settings
  behind icons. It is React, styled only from T3's theme roles, so any T3 theme applies in full. Waiting permission and
  question cards sit above the composer, because that is where the owner is already looking. Prompts can come from any
  MCP session, so the Threads screen also lists every connected session, named by its thread.
- **One approval card, in T3 Code's anatomy.** Browser prompts and a T3 thread's approvals use one card: what is asked,
  where, then Decline, the primary answer and More on one row, as T3 orders them. It stays small (at most 160 px) so the
  conversation stays in view. The lasting browser choice lives under More, stated in full, rather than as a third button:
  at 320 px three buttons whose labels say what they grant do not fit on one row, and T3 also keeps its lasting answer
  under More. A T3 approval is drawn at its work-log row, where T3 draws it, and falls back above the composer when that
  row is not shown. A T3 approval draws only the answers T3 offers, and none unless T3 says the provider can still take
  one. It is answered by click only, as in T3's own client. On browser prompts Enter answers with the primary answer and
  Escape declines, only when no field has focus and nothing covers the panel, only on the first prompt fully on screen,
  and only with a press that began after that card became keyed, so a key meant for the composer, a card the owner
  cannot see or a double press never answers a card. All of a screen's cards share one lock list, so a card answered
  above another locks the one that moves, and every card is locked again when the panel is shown after being hidden.
- **The panel does little while idle.** Changes reach it through a message from the worker, stored-state events and tab
  events, and its timers are only a safety net. Markdown and Settings load on first use. It adds nothing a website can
  see: no content script, no web-accessible resource and no page change.
- **Pick element uses the browser's own picker.** The owner points at an element in their real tab and the next message
  carries it, as T3 Code, React Grab and Agentation do. The browser's inspect mode (the one DevTools uses) draws the
  highlight and takes the click over the debugger Backseat Browser already attaches, so there is no content script, nothing changes
  in the page and the page never sees the click. The pick is the owner's own act, so it needs no site approval, but it works
  only where a tool may read, and the element is read through the same reader and redaction as `read`; its HTML loses field
  values and known secrets. Nothing leaves the panel before the message is sent. To a T3 thread it goes as T3's own
  `element` context record, which T3's server turns into the provider's prompt, so T3 shows and stores it as its own picks;
  a direct run gets the same facts as a block of text. The crop goes as an image either way. Rejected: a content script
  overlay (it would add a script and DOM to every page the owner picks on) and sending the element as plain text to T3
  too (T3 already has a structured kind for it).
- **No Remove button for an agent in the panel.** Removing means editing the owner's Claude Code or Codex configuration,
  which the panel never does itself. It shows the command that removes the entry instead.
- **Backseat Browser has its own icon.** Two stacked frameless tabs—a slate user tab with a white-rimmed black cursor and a cobalt agent tab with a sky-blue cursor and co-pilot arc—forming a subtle "B". T3 Code's mark is used only where the panel names T3 Code.

## How it is checked

- **One end-to-end seam backed by unit tests.** `pnpm e2e` launches headless Playwright Chromium
  with the built extension, real native host, real daemon and real MCP clients against a local test
  site, an install of the packed helper into a temporary home from a folder outside the repository (into a
  browser that is already running, with no reload), plus fake `t3`, `claude` and `codex` CLIs for side-panel
  sessions. Unit tests (`pnpm test`, Vitest) cover page reading, diffs, refs, permissions, agent
  config installation, Codex provider parsing and T3 connection checks underneath.
- **Efficiency is measured with a real model, net of what every tool pays.** `pnpm bench:agent` runs the same local and
  public-site tasks through headless Claude Code with one browser tool at a time, and checks success from the page or a
  known answer. Claude Code sends about 3,400 tokens of its own context on every request whatever the tool, which hides
  the differences, so a tool is judged on tool-attributable tokens (a run's tokens minus the first-request input of a
  no-tool run of the same task), on model requests (each one re-reads the whole context), and on cost per finished task
  (a failed run's spend counts against its tool). Ratios are geometric means of per-task ratios, with 90% bootstrap
  intervals, over 5 repeats. Time is compared as tool-busy time per run (calls running together counted once): the
  median single call is not like for like, because one tool's `act` includes the settle and the read that another tool
  leaves to further calls and model requests.
- **The target, and how it was split.** The goal was half the tokens and time of the best competitor at the same or better
  success. The best competitor was `chrome-devtools-mcp --slim`: three tools, most work done with a script tool. A study
  found it cannot be halved overall (the floor was about 0.6x locally and 0.7x on real sites, since on lookups it already
  makes the fewest requests), so the target was split by task type: interactive tasks (forms, dialogs, multi-step flows)
  at 0.5x of the best competitor's tool-attributable tokens, lookups at parity or better with fewer requests, and success
  never lower.
- **Where it ended (Haiku 5.5, 5 repeats).** Before the latency changes, Backseat Browser finished every task (50 of 50 local, 40 of
  40 on public sites); `--slim` finished 45 and 38, stopped by JavaScript dialogs. Against `--slim`, Backseat Browser used 0.89x
  the tool-attributable tokens and 0.83x the requests locally (interactive tasks 0.76x, lookups 1.28x), and 1.20x the tokens and 0.97x the requests
  on public sites. Per finished task it used 0.70x `--slim`'s tokens locally and 0.99x on public sites. So the split target
  was met on success and missed on tokens against `--slim`. Against Chrome DevTools MCP's default, Playwright MCP,
  agent-browser and Playwriter, Backseat Browser used 0.22x to 0.57x of their tool-attributable tokens locally. It still loses where
  one short script answers the task (load more items until one appears, search a long page, page through a catalogue):
  there a script's output is smaller than any view of the page. The latency changes then cut Backseat Browser's tool-busy time per
  local run to 0.65x (30 of 30 runs, 3 repeats). For people, the first run takes five actions (it took eight; the best
  competitor measured took six), and a blind rating of screenshots by three models put the panel first of four products,
  at 8 out of 10, before the last polish.
- **Temporary HOME for config and agent tests.** Every test that touches `~/.claude`, `~/.codex`,
  T3 settings or launched agents uses a temporary `HOME` and XDG directories, never live user
  configuration.
- **No desktop browser runs.** Automated browser checks run headless or on another machine, never on
  the user's desktop display.

## Not in v1

- Remote machines, and listeners on anything but loopback.
- Firefox support.
- Backseat Browser plugins, or adopting T3 Code's plugin system.
- Direct runners beyond Claude Code and Codex (such as pi).
- Loading T3 Code's web UI inside the side panel.
- Persisting side-panel conversation history across daemon restarts.
- Per-model tool profiles or on-demand tool packs.
- Benchmarks against Claude in Chrome or the Codex Chrome plugin (the agent bench compares Backseat Browser with open-source browser
  MCP servers; Claude in Chrome needs a signed-in claude.ai account, and was not run).
- Publishing to browser web stores or npm (the install is built and packed for it, and waits for the owner).
