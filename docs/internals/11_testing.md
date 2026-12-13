# Testing

What the end-to-end run checks, script by script, and the two panel runs that are not part of it. Which checks a
change needs is in [AGENTS.md](../../AGENTS.md#checks); how CI runs them is in [CI](../operations/02_ci.md).

## What `pnpm e2e` checks

`pnpm e2e` runs `e2e/extension.e2e.mjs`, which runs the checks below.

### Installing as a user does (`checks-product-install.mjs`)

`pnpm e2e` first installs the helper the way a user does (`e2e/checks-product-install.mjs`): `npm pack` of
`packages/helper`, then `npx --package <tarball> backseat-browser setup` run from a temporary folder outside the
repository with a temporary HOME, into a headless Chromium that is already running with the extension and no helper.

It checks that the extension opened its welcome tab on install and that the tab's one button copies the command it
shows and opens the real side panel on that tab (read over the DevTools protocol, since Playwright does not list side
panels): the new-thread screen with the setup card and no setup screen or Start, where a task typed before the helper
exists waits with Send off; that the panel's helper state goes from missing to connected with no reload and the
background program started by the browser, and that the side panel's setup card then goes by itself with the typed
task kept, and Send turns on when the helper found Claude Code or Codex (with neither, the screen says no agent was
found and Send stays off); that Add for Claude Code writes an entry naming the installed launcher and that entry's
`mcp` server sees the browser, that running `setup` again over a daemon of another version stops it and the browser
reconnects to a new one, that `uninstall` removes the helper folder, manifest, state and agent entry and stops the
daemon, that `scripts/install-test-build.sh` (through a `file://` address) installs the same helper, and that a
browser started with its own `--user-data-dir` finds it once `setup` names that folder.

### A worker from an older build (`checks-stale-worker.mjs`)

See [panel and worker builds](./01_architecture.md#panel-and-worker-builds).

### The Helper row (`checks-helper-version.mjs`)

Draws Settings → Connections on the headless panel with a made-up `helperVersion` and reads the Helper row: the same
version, a prerelease of it, none, one that is not a version, a newer one and an older one. See
[the helper row](./08_side-panel.md#the-helper-row). `checks-product-install.mjs` also checks that the real helper's
`setup.status` reports the version `daemon.json` holds.

### Real use (`checks-real-use.mjs`)

Then `e2e/checks-real-use.mjs` runs in a headless Chromium only the extension debugs, because Playwright answers
dialogs itself and makes hidden tabs act focused: dialogs, background input, another extension's frame
(`e2e/fixtures/frame-injector`), `run_js` parsing, plain-text diffs, image refs, same-origin frames, and password
inputs under other ARIA roles and text fields masked by `-webkit-text-security` staying redacted in `read`, `find`, a
diff and an `act` reply, with the names built from them (a button, link, heading, label, `aria-labelledby` and a
script's `ariaLabelledByElements`, open and closed shadow roots, 205 referrers), a 260-character value, show-password
toggles by `autocomplete`, a short value that must not scrub other names, secrets in hidden, `aria-hidden`,
`display:none`, `visibility:hidden` and closed-dialog content, fields under the roles link, checkbox and switch, a
secret passed on through a label and a button, one echoed in the page's text, split over one element per character,
upper-cased or taken from a hidden field no name was built from, a password a GET form puts in the address, also of a
new tab it opens, of a tab a link opened earlier that the form names as its target, and of a new tab a `select`'s
change sends the form into (the reply header, a read and `tabs list` leave it out), and a page of 3,000 masked fields
with 200 buttons named from them read in bounded time. It also clicks a button three times, in the top
document and inside a same-origin frame, while another debugger client takes screenshots of the tab back to back with
a device scale factor of 2, and again with one of 0.5, below the headless screen's 1: each click must land on the button
once or fail in one line, as a click does when a capture begins or ends between its press and its release, and none may
press the buttons at half and at twice its point. With that client's emulation holding a `scale` of 2, which halves
injected input as a capture does while it lasts, a click in the top document and one in the frame must land; with it
holding a `scale` of 0.5, which doubles injected input, each must land or fail in one line, and never press the button
at twice its point. A click from that client, standing in for the owner's mouse, in the
middle of the agent's click and after a dialog the agent's click opened must reach the page, and the agent's press
must reach its button once. Beside a frame of another site (`localhost` against the test pages' `127.0.0.1`) that
takes the focus back whenever it loses it, a `fill` and a `fill` the owner answers in the panel must reach their
fields and nothing of either the frame; on a page that hands the focus to that frame as a field gets it, both must fail
with nothing typed in the field or the frame ([typing text](./05_actions.md#typing-text)).

It also fills a password from the panel's card for a `fill` with `secret` (answered over the worker as the panel
does), a GET form then sending it in the address, a short value into a plain text field, and a declined card, and
checks that neither value is in any MCP reply, in a later read, `find` or `tabs list`, or in any message the
extension's worker hands its socket to the daemon.

### Agent tools (`checks-agent-tools.mjs`)

`e2e/checks-agent-tools.mjs`, in such a browser too, checks that `tabs open` asks before anything loads and opens
behind the owner's tab, that its reply carries the page (drawn by script too) and is the baseline of the next `read`,
that `read` and `goto` with a url open a tab in an empty session behind the same prompt and take `find`, that `read`
with the address of a tab the session has reads that tab without loading it again and opens a new tab for any other
address, leaving the first where it was, that `tabs open`, `read` with a url and `goto` still open their tab in a
normal window, and group it, while a popup window holds the focus, that a load's reply leaves out a page too long for
it (a page of long text without reading it) and a page a redirect took to an unapproved origin and names a dialog the page opened, that every
tool works on that hidden tab, that the session's group is created collapsed and a click, a scroll and a screenshot
work in it while it stays collapsed, that a new tab leaves a group the owner expanded open and the owner's own groups
as they were, redirects, `find` past a display cut, link addresses, key spellings, `goto`, `back`, `forward` and a
`reload` that never resends a form, the `depth` mark, that an `act` reply names the tabs a click opened (with the page
on an allowed site, by origin only on one set to ask or after a redirect to one, as loading while blank), an `act`
with `find`, that a long page is read as an outline that keeps its form, that the `act` sending that form to a page
that flags its field shows the flag and the error, and that `full` then gets the whole view, that `read` shows `time`,
`date`, `datetime-local`, `month`, `week`, `color` and `range` inputs as one field each, that `fill` (and a click then
a `type`) sets each whole with `input` and `change`, and that a value in another format fails in one line and leaves
the field as it was, that a tab the owner marked as theirs (through `panel.ownerUse`) refuses `act`, `run_js`, `goto`,
`reload`, `back` and `close` with the one line and asks nothing, still reads, takes a screenshot and switches to it,
shows `[owner using]` in `tabs list`, stops a batch that was running at its next step, acts again once handed back and
loses its mark when it closes, and that an action leaves no global in the page.

### The tools against a test site

Then `e2e/extension.e2e.mjs` itself launches headless Playwright Chromium with that built extension, starts the real
native host and two MCP clients, and checks the loopback link and the browser tools against a local test site (a form,
links and a section that appears on a click): `tabs`, `read` with its diff, `find` and ref subtrees, and `screenshot`,
`act` and `run_js`. A page of boxes (`/boxes`: a flex cart link, a block title before its stars, inline text and an
inline block) checks that `read` joins text as it is laid out ([joining text](./03_reading-pages.md#joining-text)),
and that a passphrase with a space, once typed into its field, is taken out of its echo in two blocks and of a link
made of them ([text is matched as a stream](./06_secrets-and-redaction.md)).

It also checks session tab groups, socket-bound session ids, tab sharing, read and action prompts, cross-origin
navigation and `window.open`, restricted pages, password redaction and a regex timeout.

It also checks the review fixes: a read-only site grant that act, run_js and open still prompt past, a `run_js` escape
expression, a screenshot and a key press that land on a page that changed, popups opened by the owner and by a session
tab, member tabs shown only by origin until approved, a cross-origin iframe left out of `read`, and prompt buttons
locked when rows shift.

Three act prompts are answered from the panel's own card: Enter allows once and Escape declines (each after the same
key typed in the composer answered nothing), and the More menu's "Always allow everything on this site" sets the site
to `allow`. Other tool checks run with the site still set to ask and the harness answering prompts with Allow once.

A `run_js` prompt answered after 32 seconds still returns its result to the agent, past the daemon's 30 seconds for a
request of its own. An `act` call the MCP client cancels while its prompt waits has its prompt withdrawn: a later
Allow once is refused and the page counts no click.

The action run fills and submits the test form, checks a stale ref after navigation, evaluates page JavaScript and
waits past the extension worker's idle timeout, then asks the daemon whether the browser is still connected and makes
another `tabs` call.

It checks the install command through direct config edits, `--print`, a second install, uninstall and, when both agent
CLIs are available, their CLI path and `mcp list` output. The `daemon.json` token sent with the extension's `Origin`
is refused.

### Side-panel sessions (`panel-sessions.mjs`)

It then checks side-panel sessions (`e2e/panel-sessions.mjs`) with fake `t3`, `claude` and `codex` commands
(`e2e/fakes/`) first on the daemon's PATH, which record their arguments and drive the real `backseat-browser mcp`
server. As T3's server does, the test process (recorded as the fake T3 server) starts each thread's agent with the
thread's `T3CODE_THREAD_ID`, so the daemon proves the agent's session runs in that thread. A T3 thread started with
project, provider and model claims the owner's tab and reads it, is continued with `t3 thread send` and polled with
`t3 thread show`, and, its thread switched to Full access, opens a page with no prompt (the thread was started through
the daemon's CLI route, so this checks that its claim keeps the thread's Full access); a session with no proven thread is refused the thread's code, and a made-up code and a used one are
refused to a session of the thread; T3 stopped and T3
missing are reported; direct Claude Code and Codex runs start with their isolating flags, read the tab, and are
resumed with the session id they printed and a new claim code; a direct run that opens a tab gets an expanded group,
and a T3 thread's agent that opens a tab before it claims gets a collapsed one (the panel opened on that tab opens that
thread and lists the session under "Using the browser"), which opens when the claim arrives.

A thread's code goes only to the session proven to run in it: a session with no proven thread is refused, one proven
to run in another thread waits for the panel to tie the code and is then refused, and neither is let through by the
thread's Full access. Where no thread can be proven (Windows, faked by answering `chrome.runtime.getPlatformInfo` with
`win` in the extension's worker; the sessions carry no `T3CODE_THREAD_ID`, so the daemon proves none), a session that
presents the thread's code gets the side panel's question and no permission prompt: No refuses its claim and is
remembered (its next try is refused with no question), and Yes, given after 32 seconds, longer than the daemon's own 30
for a request, shares the tab with its origin approved, binds the session to the thread, and lets the thread's Full
access open a page with no prompt. Full access is confirmed with a fake T3 per request with no live panel, and a lowered mode or a
stopped T3 prompts; a tab the owner unshares during a direct turn is not shared with the next turn, and neither is one
removed between turns with the conversation's Remove button, and before that removal the thread's "I'm using this tab"
marks the tab, its chip says "You're using this" (measured as the layout check measures the control, at 320, 360 and
400 px in light and dark) and Hand back clears it; a missing, world-readable or replaced claim file warns in the
conversation and in the agent's first tool reply.

The thread list, given T3 threads as one shell snapshot, shows T3's sidebar sections in T3's order (pinned, active,
then the Working, Snoozed and Settled shelves), leaves archived threads out, ends each row in its provider's logo
(none when T3 lists no such provider) and names no machine, and the threads button carries a dot only while a thread
waits on the owner's answer or approval.

The composer keeps the paperclip, Pick element, model, mic and send in that order at 320, 360 and 400 px with no
access row under it; without T3 there is no mic and the model chip names the agent, never "Default"; a PDF for a
direct run is named and holds the message; a pasted image is attached; a PNG dragged over the heading shows the
whole-panel drop overlay, is attached when dropped there and reaches the fake Claude Code as an image block, while a
file dropped on Settings is refused; Settings has a 28 px color scheme row, T3 Code's built-in theme with T3's shared
theme ignored, and a theme menu with swatches, Create theme and Add theme, and each theme's actions beside it; and
with T3's config handed to the panel, the access level is chosen in the model picker.

### Picking elements (`checks-element-pick.mjs`)

`e2e/checks-element-pick.mjs` then picks elements on the owner's tab (`/pick`, a sign-in form with a filled password
the page also echoes into attributes) with the panel's control and a real click in the page: Escape in the panel and
the control again stop the picker, a click after that reaches the page and the picking click does not, the chips read
`button “Add to cart”` and `form “Sign in”`, the page has no new global and an unchanged DOM, the fake Claude Code
gets the message with both blocks (address, title, the lines as `read` prints them with `value=<redacted>`, selector,
HTML) and two JPEG image blocks while the owner's message in the thread shows the words, both labels and each crop's
name once, and, with the panel's T3 client recording its commands, the launch carries one
`element` record referenced from its text, the crop as an upload and a claim for the tab; the password is in none of
it.

### Layout (`checks-layout.mjs`)

The layout check (`e2e/checks-layout.mjs`, measuring with `e2e/ink.mjs`) walks the new-thread screen (direct, with no
mic, and T3, with the mic, with and without a project), the model and project pickers, the thread list, a thread, a T3
thread waiting on an approval (at its work-log row and above the composer), a running thread (its composer's Stop at
the size of the icons beside it), three browser prompts on the new-thread screen (one a `goto` on another tab), two
cards asking the owner for a value (`fill` with `secret`; one with a long field name, one on another tab), two
cards asking whether a session is a T3 thread (one from a well-known client, one whose name holds a right-to-left
override; each must read exactly "Is “claude-code” (session 1e2fb543) the T3 thread thread-layout?" and "Is
“elpmaxe.knab” (session 2b3c4d5e) the T3 thread thread-other?", with the client's name in a `<bdi>`), the
new-thread screen's setup card (helper missing) and Connect row (T3 Code running, not connected) drawn on the headless
panel, the new-thread screen with a picked element's chip (one 24 px line, its crop and words on one centre line,
inside the row), the new-thread screen on a tab an agent holds with "I'm using this tab" and then "Hand back" beside a
long tab chip (each one whole line of the chip's 24 px, its icon and words on one centre line, inside the row of
chips), Settings and a theme sheet at 320, 360 and 400 px in light and dark (and the sheet opened from each scheme,
which must open on that scheme's tab with every panel role unchanged and its fields painted with the panel's surface
and border), and measures visible ink (SVG strokes and fills, text glyphs on their baseline, painted boxes), never
padding boxes.

It fails when:

- an open popover or menu (the model and project pickers) has a background that is not opaque, or the element at a
  grid of points inside it is not the popover, which is how the hero's "or start without a project" line painting over
  the open project list is caught (the hero's lines are moved with `translate`, which makes each a stacking context,
  so `.hero-picker` carries its own `z-index`);
- a bar's or the composer row's first and last controls sit at ink distances from its edges more than 1 px apart;
- the composer's send circle is not as far from the frame's foot as from its side;
- the composer's controls are not one size or their ink (and the model chip's logo and words) is off one centre line,
  or not in the order paperclip, Pick element, model chip, mic, then Stop and Send;
- its text does not start on the paperclip's ink;
- the hero's project line is off the heading's ink centre;
- one bar's icons, or the composer row's glyphs, are drawn at different sizes or stroke weights;
- an approval card's ink is over 160 px tall or its three answers are not on one row of one-line 28 px buttons inside
  it;
- an approval card's More menu, opened on each card of a T3 approval (at its work-log row and above the composer) and
  of the three browser prompts, has any edge of its box outside the panel (the page's own width and height), is not
  opaque, or is painted over; a card asking for a value has no More menu, and the check fails if one is drawn or if
  a card that should have a menu opens none;
- the setup card or the Connect row is not in the composer's column between the heading and the composer, cuts off any
  of its content, or is over 260 px tall (the Connect row: over 42 px or more than one line);
- a failed automatic attempt leaves error text on the Connect row;
- browser prompts on the new-thread screen move its heading or composer or cover the composer;
- or the new-thread heading is not at one height (within 1 px) across the nine states it walks (direct, with a draft
  that wraps, the setup card with and without a draft, the Connect row, T3 with no project, with a project, with the
  project picker open, and reconnecting with the banner) or asks anything but T3's two questions.

Every screen it walks must draw the one top bar (`Bar` in `Frame.tsx`, marked `data-bar`), and at each width and
scheme the bars of all those screens must agree within 1 px (0.25 px for strokes): height, first and last ink insets,
icon size and stroke, the thread toggle's ink, and the breadcrumb's start and baseline.

### Approval keys (`checks-approval-keys.mjs`)

`e2e/checks-approval-keys.mjs` then, on the headless panel with the panel's answers recorded, checks that a T3
approval under a browser prompt is locked when the prompt goes (a second click and an Enter at once answer nothing)
and takes no keys at all, only a click; that an Enter held through the change of card answers nothing until released;
that Enter answers nothing while a popover is open; that showing the panel again locks its cards; that a card scrolled
out of the prompt list takes no key; that a T3 approval without `accept` or `decline` draws only More; that one T3
cannot take an answer for (not `live`) has its answers disabled and says why; that Escape on another control does
nothing; that T3's warning shows on its answer; and that a `goto` card names its address, its tab and that it is
another tab.

### Screenshot and output

It renders the panel from that state and, when `BACKSEAT_BROWSER_E2E_SCREENSHOT` names a file, saves a screenshot
there. It prints each reply and its size.

### Isolation

Every process it starts uses a temporary HOME and XDG directories without the caller's `T3CODE_*` and
`BACKSEAT_BROWSER_*` variables, `t3` is pinned to the fake through `BACKSEAT_BROWSER_T3`, and every browser is
headless, with a short temporary folder of its own, because Chromium aborts when its socket path gets too long.

### Reconnecting (`checks-reconnect.mjs`)

Last of all it stops the daemon (`e2e/checks-reconnect.mjs`) and checks that an MCP client that was already running
gets a new session on its next call, is told once, in the first reply of its new session, that the earlier one ended,
and, with the browser's native host manifest moved aside so the browser cannot reach the new daemon, that each call
that fails until it is put back and the browser reconnects says no browser is connected.

### Waiting for the browser

Before an MCP client calls a tool, the e2e and bench harness wait for the browser with the daemon's own `status`
control request (`daemonBrowsers` in `e2e/harness.mjs`, with `daemon.json`'s token), which no MCP tool exposes.

## Walking the panel with a real agent

`e2e/panel-flow.mjs` (not part of `pnpm e2e`, because it needs a real agent login) walks the panel from first open to
finished threads against a real throwaway T3 and again with T3 absent, and saves each screen at 400 px in light and
dark to the folder named by `BACKSEAT_BROWSER_FLOW_SHOTS`.

## Captures

`pnpm captures` (after `pnpm build`, with `BACKSEAT_BROWSER_CAPTURES_DIR` naming an output folder; not part of
`pnpm e2e`) renders every panel view at 400 x 800 in light and dark from one fixed shopping scenario with the e2e
fakes and the product's `npx backseat-browser@latest setup` command, and writes it three ways: `panel/` as drawn,
`framed/` on one browser-window frame with the product's and T3 Code's names masked (for blind rating beside other
products), `framed-named/` on the same frame unmasked, and the welcome tab as a 1280 x 800 browser tab in `welcome/`
(`e2e/captures.mjs`).
