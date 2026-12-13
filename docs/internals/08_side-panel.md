# Side panel

The side panel starts and continues agents with the owner's tabs; Backseat Browser never runs a model. When T3 Code is
connected the panel is a T3 client and T3 starts and runs every thread. When it is not, the picked provider runs
directly through the daemon and feeds the same thread view.

This page covers what the panel draws and how it behaves. Connecting to T3 is in [T3 Code](./09_t3-code.md), and runs
without T3 are in [direct runs and claims](./10_direct-runs-and-claims.md). How the panel is checked is in
[testing](./11_testing.md).

## Code and look

The side panel lives in `packages/extension/entrypoints/sidepanel` (React: a new-thread screen, which carries the
setup card until the helper connects, the thread view, and the thread list and settings behind icons, coloured only
from T3's theme roles); every screen has the same top bar in T3's anatomy (`Bar` in `Frame.tsx`): T3's sidebar toggle,
which opens and closes the thread list, then a breadcrumb, then the screen's icons (New thread and Settings), or, on
Settings and its sheets, the breadcrumb (`Settings / General`) and Close, as T3's settings have. T3 Code's built-in
theme is painted as T3's app paints it, not as its palette file lists it: in dark a black canvas with the thread list
on the card surface, so the list sits lighter than the canvas in dark and darker in light (`T3_CODE_PAINTED_DARK` in
`lib/theme.ts`); its sharing and prompt calls live in `packages/extension/src/panel.ts`, and the policy is in
`permissions.ts`, `sessions.ts` and `tabs.ts`.

The extension's icon is Backseat Browser's own: `packages/extension/icon-source.svg`, rendered to `public/icons/`. T3
Code's mark appears only on the row that names T3 Code.

## Fonts, code blocks and tables

The panel bundles Inter Variable's Latin and Latin-ext faces only (`entrypoints/sidepanel/inter.css`); text in another
script is drawn by the system's fonts through the `--font-sans` fallbacks. The panel loads the markdown renderer and
Settings when they are first needed. The syntax highlighter (Shiki's fine-grained core with its JavaScript regex
engine, so no WebAssembly and no change to the extension's content security policy) is a chunk of its own that a reply
loads only when it holds a fenced code block in a language the panel has a grammar for (`lib/code-language.ts`: Bash,
C, CSS, diff, Go, HTML, Java, JavaScript, JSON, JSON with comments, JSX, Python, Rust, SQL, TOML, TSX, TypeScript, XML
and YAML, each grammar a file loaded the first time a block needs it); a block in another language, or over 20,000
characters, stays plain, and so does one whose grammar fails to load. Until the colours arrive the code is shown
plain. Shiki's CSS-variables theme paints each kind of token with a `--code-token-*` variable, and `styles.css` gives
those variables colours mixed from the theme's accent, warning, error, muted and code roles, so every theme and both
schemes work. Each fenced block (`CodeBlock.tsx`) has a bar with the language and a copy button that says "Copied" for
about a second; a GFM table sits in its own box (`.md-table`) that scrolls sideways, so a wide table never widens the
panel. `e2e/checks-layout.mjs` walks a thread with both at 320, 360 and 400 px in light and dark.

## Keeping in step with the worker

The panel asks the worker on a timer only as a safety net: the worker's `panel.changed` message,
`chrome.storage.onChanged` and tab events bring changes at once. The timers are 5 seconds for prompts and sessions, 10
seconds for the helper (3 while it is missing or a screen shows setup details), 15 seconds for the list of direct runs
(1.5 while one runs) and one minute for the agent and T3 checks. Each timer's next time is set from the answer it just
merged, so a list that first shows a run running is asked again 1.5 seconds later, not 15. An open direct run is
fetched every 400 ms only while it runs. A hidden panel slows every timer to at least 15 seconds, or 5 for a missing
helper.

## One panel per tab

The panel belongs to the tab it was opened on (`panel-tab.ts`). The worker turns the manifest's window-wide panel off,
and the toolbar button calls
`chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html?tabId=<id>', enabled: true })` and `open` for that tab, so
other tabs show no panel until the owner opens one there. The tab chip is always that tab. Each tab's panel keeps its
draft, its project and the screen it was on in session storage, removed when the tab closes. Opened on a tab a thread
holds, the panel shows that thread. Opened on any other tab it shows a new thread; threads working elsewhere are on
the Threads screen, not listed there. A permission card for another tab says so and has a Go to tab button.

## The new-thread heading

The new-thread heading asks T3's two questions: "What should we build?" in a project and "What should we work on?"
everywhere else, direct runs included, so the first screen keeps its question when T3 connects. It does not move when
the setup card, the Connect row, a draft that wraps, browser prompts or the banner come and go: the dock floats over
the screen's foot, the banner under the bar, and the hero hangs from a fixed line, so a line added under the heading
grows downwards. It moves up only when the dock would otherwise cover it, in a panel too short for both
(`useSteadyHero` in `NewThread.tsx`).

## Tab chips and "I'm using this tab"

The tab chip shows what the next message shares before it is sent: the tab, or the whole tab group when the owner made
that group. In a thread, a tab waiting for the next message is outlined and says so, and a tab already shared is
filled; a tab not shared is the button "Share this tab", the chip's shape outlined in the line colour with a plus.
When an agent session or a conversation holds the panel's tab (`currentTabHeld` in `panel.state`), or the tab is
marked, the chips end in the button "I'm using this tab", outlined like "Share this tab" with a hand; pressed
(`panel.ownerUse`), it is filled and says "Hand back", and in a thread the tab's chip says "You're using this" until
the owner hands it back.

What the mark does to an agent's calls is in
[the owner's mark on a tab](./07_sessions-and-permissions.md#the-owners-mark-on-a-tab).

## The Threads screen

The Threads screen is T3's sidebar: the search row, then the threads, each row ending in its provider's logo. Under
it, where T3's sidebar keeps its own status, "Using the browser" lists every connected agent session in one slim row,
named by its T3 thread when it has one and otherwise by its agent, with how many tabs are shared with it
(`sharedTabIds`, not the tabs it opened) and a toggle that shares the current tab with it. The toggle is left out on a
page every tool refuses (`canShareTab` in `lib/store.ts`, which asks `restrictedPageReason`: a `chrome:` page, another
extension's page, the Chrome Web Store, anything that is not `http:` or `https:`). The tab chip, the "Using the
browser" toggles, what a message shares and "Pick element" all use that one test. A green dot on the Threads
button says at least one session is connected, and an orange dot says a thread waits on the owner or a browser prompt,
secret request or question whether a session is a T3 thread is pending (`useNeedsOwner`). Escape in the Threads search box clears a non-empty query first before
closing the list; the snooze menu opens in a fixed viewport layer (`menuPlace`) so scrolling rows cannot clip it.

## A thread

A thread shows why a turn failed, using T3's failure message or the direct run's error. Follow-ups queued in a T3
thread are listed above the composer, where they can be removed; after a Stop, T3 holds them and the first has a Send
now button. A direct run cannot queue, so its composer says to wait and keeps Stop visible.

The running step is T3's live row: its icon in the text colour and a light sweeping over its words, resting on its
first words, so a still frame shows it too (with reduced motion, its words in the text colour).

### Browser steps in a thread

Browser steps name the action and the element it was on (`Clicked “Add to cart”`, `Filled “Email” and “Password”`;
`actStepsText` in `packages/protocol`), taken from what the thread's earlier Backseat Browser replies printed for that
ref on that tab (`RefNames` in `lib/thread-model.ts`), or the site when the element is not known, with one icon per
tool; never the text typed into a field, an option chosen or a key that is a character. An element's name is the
page's own words, so it is shown on one line of at most 40 characters, with its quote marks of every kind turned into
`'` and its bidirectional and zero-width marks and its blank fillers dropped (`plainName` in `act-words.ts`): a name cannot end the quotes
it is shown in or reorder the words after it, such as the site a permission card names. A reply's part about each tab
starts at its `tab <id>` or `Opened tab <id>` line (a failed step's error before it names no element), and a tab's
names start again with a load, a document the session sees for the first time (its head names title and address) or a
whole read, so a ref of an earlier page is not named after the page changed.

Only a finished step is in the past tense (`browserStepLabel` in `lib/thread-model.ts`). A step still running, which is
also a step waiting on the owner's answer to a browser prompt, says what it is doing (`Clicking “Add to cart”`), so the
work log never reports an action the permission card is still asking about. A step whose reply is the extension's
"Permission … declined" or "The owner declined …" error reads `Not allowed to click “Add to cart”`, naming the site
from that error when nothing else does; another failed step reads `Couldn't click “Add to cart”`, and a T3 step T3
marks `interrupted` or `cancelled` reads `Stopped while clicking “Add to cart”`. A T3 step counts as running while T3
marks it `running`, `pending` or `waiting`; a direct run's step while the helper marks it `running`.

Each step's reply is taken apart once, not again on every event that redraws the thread. T3 leaves a tool's reply out
of the thread it streams, so the panel fetches each finished Backseat Browser step's reply with
`orchestration.getTurnItem`, as T3's own client fetches a step's detail: at most four at a time, each given up after
ten seconds, and one that failed or timed out keeps the words it has and is not asked again while the panel is open
(`lib/turn-replies.ts`). The replies stay on the panel's T3 client, by thread and step, for the 50 threads shown last,
so a thread opened again fetches only its new steps.

## Approval cards

Browser prompts and a T3 thread's approvals share one card (`Approval.tsx`, built from `approval-model.ts`) in T3
Code's anatomy: a line saying what is asked (who asks, the action and the site, for an act what it will do to which
element, kept to three lines: its first part and "and more" when it is long, then its first step with a shorter name,
and "act on" when even that is over 48 characters, so the site is never pushed off; or the command or path T3 asks
about), then the address a prompt would load or T3's reason, then the tab it is about by its title in the curly quotes
the action's names use (`in “<title>”` under an address, as for `goto`, `back`, `forward` and `reload`). The site
chooses the title, so the card cleans it exactly as it cleans an agent's name (`cleanName`, see
[a session's name](./07_sessions-and-permissions.md#a-sessions-name)): one line, the bidirectional, zero-width and
default-ignorable characters dropped (the Hangul fillers and U+2800, which draw as blank space, among them), every quote
mark and look-alike of one turned into `'`, and runs of blanks made one. Unlike a name, the title is not cut to 32
characters: the line holds one row and ends in `…`. The title line (with its `in`) is in a `<bdi>`, so right-to-left
letters in a title cannot reorder the words next to it (`On another tab ·`). The request for a value (`fill` with
`secret`) shows its tab the same way. A look-alike quote that is on none of the lists in `cleanName` is not caught. The last row is Decline, the primary
answer (Allow once, or T3's Approve) and More, in T3's order.

A browser prompt's ask line starts with who asks, and the agent chose that name
([a session's name](./07_sessions-and-permissions.md#a-sessions-name)). The card shows it cleaned and cut to 32
characters, in “ ” as an element's name is, so a name that imitates the card's own words or a site reads as a name:
`“Claude Code wants to read bank.…” wants to read evil.example`. Only a name the panel's own mapping made from a
well-known client id is bare (`Claude Code wants to read evil.example`); a thread's title and a client that sends the
text `Claude Code` itself are quoted. A name with nothing left shows as `“MCP client”`. The name is in its own
bidirectional isolate (`<bdi>`) and takes one line at most, cut with `…`, and a browser prompt's ask line never scrolls,
so the site, the last words of the line, is always in view and in the card, which stays within the 160 px every card is
held to (the layout check, `checkNamedCards`, draws crafted names at 320, 360 and 400 px). A T3 approval has
no name in its ask line, and its command or path still scrolls inside three lines. The Threads screen's "Using the
browser" rows are cleaned the same way, and the row's names are each in a `<bdi>`; their tooltips and the share button's
label are plain text, so each name there is in a bidirectional isolate instead. The tab chip of a group names it by
`plainName(group, 50)` (`tabChipName` in `lib/tab-chip.ts`): the group's title, which for an agent's group is built by
`groupTitle` (the name cleaned and cut to 32 characters, in an isolate, then ` · ` and the id; see
[sessions and permissions](07_sessions-and-permissions.md)), cleaned again, which drops that isolate, and cut to 50
characters, then each ` · ` part isolated again, since the chip's text has no `<bdi>`, so the id and the count keep their places.

More holds the other answers with what each grants: for a browser prompt the lasting choice and Manage sites, for T3
its own (such as Always allow this session and Cancel), with T3's warning on an answer shown as T3 shows it.
The menu opens above its button (below it when there is no room above), with its right edge on the button's right
edge, then moves so that it stays 12 px (the panel's gutter) inside every edge of the panel; the button sits where the
card's answers end, so on a narrow panel the menu is placed by its own 272 px width, not by the button. It is placed
again when the panel is resized while it is open (`menuPlace` in `approval-model.ts`).

A T3 approval draws only the answers T3 offers: with no `accept` there is no primary answer, with no `decline` no
Decline; with no options at all it offers T3's own defaults. Unless T3 reports the request's `responseCapability` as
`live`, its answers are disabled and the card says, in T3's words, that the provider process is gone. A card about
another tab says so and has a Go to tab button.

A card asking the owner for a value (`fill` with `secret`) takes the same anatomy (`secretApproval`): "<agent> wants
you to enter “<field>” on <site>", the field's name shortened until those words are within the act prompt's 48
characters, the tab, then a masked input (`type=password`, no autocomplete, never focused by itself) filling the
answers' row before Decline and Fill, and no More; Fill waits until the input holds something. It sits after the
browser prompts in the same list and lock list.

A card asking whether a session is a T3 thread (`threadConfirmApproval`; asked only where no thread can be proven, see
[a T3 thread's code](./10_direct-runs-and-claims.md#a-t3-threads-code)) reads "Is “<client>” (session <id>) the T3
thread “<title>”?" (`confirmAsker`). The client's name is the session's own MCP client name as the client sent it
(the session's name without its short id, never a thread's title), cleaned, cut to 32 characters, and always in “ ”:
unlike every other card, it never uses the panel's mapping of a well-known client id, since the question is whether to
trust the session, and any client can send `claude-code`. The id is the session's short id, the first 8 letters and
digits of its id, as the server ends the session's name with them, so two sessions of one client can be told apart.
Both are in a `<bdi>`, as on every card. The title is the thread's as the panel knows it from T3, cleaned and cut to 32 characters (`plainName`), in “ ”
and its own `<bdi>`; when the panel does not know the thread, its id stands in, in mono and cleaned the same way. Under
the question: "It presented that thread's claim code. Yes gives it the thread's shared tabs and Full access." Then No
and Yes, and no More. It sits after the requests for a value, in the same list and lock list, and on the same screens.
It is answered only here (`panel.confirmThread`), never from the agent's chat.

## Keys and locks

The cards of a screen share one `ApprovalStack`: their locks are one list. Only browser prompts take keys: a T3
approval is answered by click, as in T3's own client. Enter (the primary answer) and Escape (Decline) answer only the
keyed card, the first browser prompt that is at least 98% on screen (an `IntersectionObserver`, so a card scrolled out
of the prompt list is never answered). A key answers only a press that began after that card became keyed: an Enter or
Escape still held from before the change answers nothing until it is released.

Keys never act while a popover, menu or dialog is open, from a text field (the composer included), during composition,
with a modifier, held down, or while the card is locked; Enter on a button is that button's own, and Escape declines
only from the panel's body or from inside the card.

A card asking whether a session is a T3 thread is never the keyed card either: it is answered by click only.

A card asking for a value is never the keyed card: it is answered by click, and Enter in its own masked input gives
Fill (under the card's lock, not held down, with no modifier, not during composition); no other key answers it. The
keyed card shows the two keys, hidden below 360 px.

A T3 approval is drawn at its row in the running work log, as T3 does, and above the composer when that row is not
among the last eight steps shown; browser prompts, secret requests and questions whether a session is a T3 thread sit above the composer (floating over the hero's
lower part on the new-thread screen so nothing moves) and also dock at the foot of Settings and Threads, so a pending
request is never hidden while browsing those screens.

In a question card, keys 1 to 9 choose an option unless the owner is typing, and Enter in the answer box moves on or
submits.

## Projects and Settings

A new tab's thread starts in no project, which is T3's Scratch project (`projects.ensureScratch`), and Settings can
change that default to the last used project or a fixed one. Settings has two pages: General (default project when T3
is connected, whether a waiting prompt shows a [system notification](./07_sessions-and-permissions.md#notifications-for-a-prompt-that-waits),
answering prompts in the agent's chat, Connections folded away, appearance) and Sites. Sites lists this tab's site and the sites with a grant,
since a site left on `ask` is the same as one never seen, and the last requests Full access let through.

## The composer

The bottom row is T3's: the paperclip at the left end, then Pick element (below), the model, the mic and send (Stop in
its place while a turn runs, drawn at the same 16 px as the other icons), every control 32 px and the row 8 px from
the box's edges. A direct run whose model is the agent's own default names the agent on the chip ("Claude Code"), not
"Default", since Backseat Browser never learns which model that is. Until an agent is known (the helper is still
missing, or found none) there is no chip at all, the working-folder picker stays hidden while the setup card is shown,
and the greyed Send points to the setup card's line saying it waits for the helper (`aria-describedby`, and its title)
only while that line is rendered. Messages can be sent or queued with attachments or picked elements alone, without
accompanying text. A running turn's header reads "Working…" until its first full
second, then "Working for 7s" in whole seconds, as T3's timer counts; it never shows "0.0s". The access level (runtime
mode) is in the model picker's footer, as in T3; a running T3 thread's model chip opens the same footer, and a change
there is sent at once with `thread.runtime-mode.set`.

## Attachments

Paperclip, paste and drop add files. Files dragged anywhere over a screen with a composer (the new-thread screen and a
thread) show T3's whole-workspace drop overlay and go to that composer; on any other screen a drop does nothing. For a
T3 thread each file is uploaded the way T3's own composer does it: `attachments.createUploadUrl` over the socket signs
a ten-minute upload address, the bytes are POSTed there (the address is the only credential), and the message carries
the returned ids; a launch with uploads also sends the thread id T3 files them under. PNG, JPEG, GIF and WebP up to 10
MB go as images, anything else up to 50 MB as a file. A direct run takes PNG, JPEG, GIF and WebP only, up to 5 MB each
and 6 MB a message (`lib/attachments.ts`, checked again in `agents/images.ts`). Any other file is shown as one that
cannot go to that agent and holds the message until it is removed; nothing is dropped silently.

## Pick element

The control after the paperclip (same 32 px circle) lets the owner point at an element of the panel's own tab, and the
next message carries it, as T3 Code does in its built-in browser. Only on an http(s) page a tool may read
(`restrictedPageReason`); the owner's own pick needs no site approval, and nothing leaves the panel until the message
is sent.

The worker (`src/element-pick.ts`) turns on the browser's own picker over the debugger it already uses,
`Overlay.setInspectMode` with `searchForNode`: the browser draws the highlight on hover and takes the click
(`Overlay.inspectNodeRequested`), so the page gets no click, no script and no change to its DOM (the end-to-end run
compares the page's globals and DOM before and after). Escape in the page (`Overlay.inspectModeCanceled`) or in the
panel, the control again, a new document, the tab closing or the panel closing (a port it holds while picking) stops
it.

The element is then read as `read` reads the page (`readTab` in `page.ts`, so every redaction applies): the nearest
node a read keeps (a `<span>` in a button reads as the button; a node in a frame of another site fails the pick), its
lines as `read` prints them one level deep without refs (`value=<redacted>` for a secret field), a short CSS selector
and its tag found in Backseat Browser's own world, its outer HTML with every `<input>`'s `value` and every
`<textarea>`'s text taken out and the tab's known secret values removed (`scrubKnown`), cut to 2,000 characters, and a
crop of the part of it on screen (`Page.captureScreenshot` with a clip, at most 800 px, JPEG). The worker holds it
until the panel takes it (`panel.pickTake`); `panel.state` says only where the pick is (`pick`). It shows as a chip
above the text (`button “Add to cart”`, with the crop; its lines on hover), removable, and several can be picked.

On send, a T3 thread gets T3's own composer context: an `element` record (version 1, every field T3 requires, with
`componentName`, `source` null and `styles` empty; T3 drops a record missing one) in the message's `context`, the link
`[label](t3-context://v1/element/<id>)` after the owner's words, from which T3's server writes the element into the
provider's prompt (checked against T3 0.1.14-nightly.20261130 with a recording provider), and the crop as an uploaded
image. The read lines go at the head of the record's `htmlPreview` as an HTML comment, since the record has no field
for them. A direct run gets a block of text after the message (`Picked element:`, `url:`, `title:`, `as read:`,
`selector:`, `html:`) and the crop as an image (`lib/element-context.ts`). Sending a picked element shares the tab
with a new thread or a T3 thread, as the tab chip does; a direct run's later turn keeps the tabs it had. The owner's
message in the thread shows each element as its label: a T3 thread's context link, and a direct run's blocks at the
end of the message (`withoutElementBlocks`), so the crop is named once, on the helper's `[image: …]` line.

Not covered: an attribute value that holds a secret in another form than the field showed it (HTML-escaped, say), and
a crop that shows what the page draws, a filled field included.

## Dictation

The mic records 16 kHz mono PCM in an audio worklet (`public/pcm-capture.js`) and streams it to T3's `/ws/voice`,
where T3 transcribes it on this machine with the model chosen in its Settings → Voice, the same route T3's composer
takes. The media ticket and `GET /api/voice/status` go through the daemon's `t3.session` like the RPC ticket. As in
T3's composer, the mic is not drawn where it cannot work: T3 not connected, no `voiceTranscription` capability, a
voice status that says unsupported (asked once when T3 connects, so a refused one never appears), or a page that
cannot record. A downloaded voice model that is missing keeps the button, as T3 opens its setup there: pressing it
says where to download one. A blocked microphone keeps it too, and says how to allow it. A side panel cannot show the
browser's microphone prompt, so the first press opens `microphone.html` in a tab, where the browser asks once for the
extension; after that the panel records without asking. Nothing uses the browser's Web Speech service.

## Themes

Settings shows the color scheme as one segmented row and the theme as one menu (every theme with its light and dark
swatches, then Create theme and Add theme); edit, duplicate, export and remove for the current theme sit in a menu
beside it. A fresh install uses T3 Code's built-in theme with the System scheme. The panel does not follow T3's theme,
and a stored "follow T3 Code" choice from an earlier version, or a theme that is gone, falls back to that default
(`known` in `lib/theme.ts`). The theme sheet (Create, Duplicate and Edit) opens on the scheme the panel is drawn in
and in the panel's own palette: a new theme starts as a copy of the theme in use for that scheme (`currentPalette` in
`lib/theme.ts`), so the sheet looks the same a moment after it opens as before, and picking a new Canvas or Accent is
what makes the other colours from the two seeds. While it is open the whole panel previews the draft, as T3's editor
does: its Light and Dark tabs preview those schemes, and closing it (with Close, Cancel or Escape, which closes only
the sheet and not Settings) brings the saved theme back. Theme files exported from T3 Code or Backseat Browser can be
imported. The owner's themes can be edited, and any theme can be duplicated with all its colours and both of its
modes. A name already in use gets a number instead of replacing that theme. A change reaches panels open on other tabs
through `chrome.storage.onChanged`. Custom CSS goes through T3's own filter, which removes rules that load remote
files.

## The helper row

Settings → General → Connections → Helper shows the helper's state (`HelperStep` in `Setup.tsx`). While it is connected, it
says "Running, version 0.2.0" with Ready, using the `helperVersion` the helper reports
([protocol versions](./01_architecture.md#protocol-versions)). The panel compares its numbers with the extension's own
version (`chrome.runtime.getManifest().version`, which holds only the numeric part for a prerelease, so `0.2.0-rc.1` counts as
`0.2.0`; `helperAge` in `lib/helper-version.ts`):

- **Older helper**: "Running, version 0.1.0. The helper on this machine is older than this extension. Run this to update it:"
  and the setup command with Copy. The helper works, so this is a note in the row only: the Ready badge stays, and neither
  the banner nor the setup card, which are for a helper that is not connected, appears.
- **Newer helper**: "Running, version 0.3.0. This extension is older than the helper. Reload Backseat Browser on your
  browser's extensions page, or update it." The same words as a refused older extension.
- **Same numbers, or the extension's version unreadable**: "Running, version 0.2.0".
- **No version** (a development build, a helper from before the field, or a value not in the release format): "Running",
  and nothing is compared, so a development build is never told to update.

The row text is in `helperVersionNote`; the command is the one in [the command](./02_installing-the-helper.md#the-command).
Unit tests cover the comparison and the texts (`panel-helper-version.test.ts`). `e2e/checks-helper-version.mjs` draws the row
on the headless panel from a made-up helper version for each case above and reads its text; it was not looked at in a
real side panel or with a real older helper.

## Adding the tools to the owner's agents

Settings → General → Connections lists only the supported MCP clients detected on this machine (Claude Code, Codex,
Claude Desktop, Cursor, Windsurf, VS Code, OpenCode, Gemini CLI, Antigravity and T3 Code). A client the panel does not
know, reported by a newer helper, is not listed. Pressing Add registers `backseat-browser mcp --agent <id>` in that client's
user config; threads started in the panel do not need it. A client with the entry shows **Connected** and how long ago a
session from it last connected, with Ready; with no time it shows "Added. Restart <client> to use this browser" (clients
read their MCP config when a session starts) or the earlier "Sessions you start in <client> can use this browser" with
Ready. Which of the three applies is in [agent connections](./01_architecture.md#agent-connections)
(`agentStatus` in `lib/agent-status.ts`). The Connections summary counts the clients showing Ready, else the clients with
the entry ("added"), else the clients found. The panel has no
Remove button, so it never removes entries itself; Connections shows the command to remove each registered entry
(`claude mcp remove -s user backseat-browser`, `codex mcp remove backseat-browser`, or `backseat-browser uninstall
--<client>`). Below the detected clients, Connections also provides a copyable generic MCP config snippet and an
optional `AGENTS.md` instruction tip.
