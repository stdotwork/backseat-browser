# Sessions and permissions

How the daemon ties an agent to a session, which tabs a session may see, where its tab group shows, and how site
settings, per-tab approvals and prompts decide what it may do. What Backseat Browser does and does not protect against
is in [trust model](./06_secrets-and-redaction.md#trust-model).

## Sessions

The daemon issues each session id, binds it to the control connection that registered it, and pins it to the connected
browser it registered with (falling back to the latest connected browser only if that browser disconnects); tool
requests on another socket, or with another id, are refused. Tabs a session opens go into its own Chromium tab group.
It can list and use only tabs in that group or tabs the owner shares from the side panel.

### A session's name

A session is named by its MCP client, which picks the name itself (`clientInfo.name`), so the name is the client's own
words and can say anything. The daemon cleans it once, when the session registers (`makeSessionName` and
`visibleClientName` in `daemon-messages.ts`), as an element's name is cleaned (`cleanName` and `plainName` in
`packages/protocol/src/act-words.ts`). The cleaning does these things, and only these:

- Control characters, line and paragraph separators (U+2028, U+2029) become a space, and runs of white space become
  one space.
- Every format character is dropped (the bidirectional marks, embeddings, overrides and isolates, which reorder the words
  around them, and the zero-width ones), and so is every default-ignorable code point (which includes the blank Hangul
  fillers U+115F, U+1160, U+3164 and U+FFA0, and the variation selectors) and U+2800 BRAILLE PATTERN BLANK.
- The initial and final quote marks, the low, CJK and ornamental ones, the primes (U+2033, U+2036, U+2057), U+275F,
  U+2760, the Hebrew gershayim (U+05F4) and U+02BA become `'`. A look-alike that is on none of these lists is not
  caught.

The letters of a name are not touched: it can still hold right-to-left letters, so a place that shows it without a
`<bdi>` puts it in a bidirectional isolate (see below). The name is then cut to 32 characters (`AGENT_NAME_MAX`, counted
in whole characters) with `…` in the last place, followed by ` · ` and the first 8 letters and digits of the session
id, and a name with nothing left is `MCP client`.

Three places show the name as plain text, which cannot hold a `<bdi>`. Each cleans and cuts the name as above and then
puts it between U+2068 (first strong isolate) and U+2069 (pop directional isolate), so right-to-left letters in it
cannot reorder the words, digits or quote marks next to it (`isolate` in `act-words.ts`; the marks go on after the
cleaning, which drops them):

- The notification's message, with the name inside its quotes (`notificationText` in `prompt-notify.ts`).
- The title of the session's tab group (`groupTitle` in `sessions.ts`). The name is split at its last ` · `; the part
  before it is cleaned, cut to 32 whole characters (a surrogate pair is never split) and isolated, and the id after it
  is kept, so the title has at most 50 visible characters (32, the separator and at most 15 of the id; the two isolate
  marks draw nothing). A name with no ` · ` is just the cleaned, cut and isolated name.
- The tooltips of the "Using the browser" rows and the label of a row's share button (`sessionRowTitle` in
  `approval-model.ts`, and `Sessions.tsx`), and the tab chip's text (`tabChipName`, see the
  [side panel](08_side-panel.md)).

The panel cleans and cuts the name again wherever it shows one (`clientName` and `askerOf` in `approval-model.ts`),
because an older helper sends it as the client chose it, up to 80 characters. A T3 thread's title, which the panel
shows as the asker for a session that runs for the thread, is cleaned and cut the same way, and a title with nothing
left falls back to the client's name. The panel's own mapping makes a few names from well-known client ids (`claude-code`
is Claude Code, `codex-mcp-client` and `codex` are Codex, `t3code` is T3 Code); any other name, a thread's title and a
client that sends the text `Claude Code` itself are not that client's, which is how the card tells them apart
([approval cards](./08_side-panel.md#approval-cards)). The mapping goes by what the client reports, so a program that
reports `claude-code` is shown as Claude Code: the name says what the client claims, not who it is
([trust model](./06_secrets-and-redaction.md#trust-model)).

A control connection needs no session for the `status` method, which lists the connected browsers and, while recent, why
the extension's last connection was refused (`browserRefused`, the same text a tool call's error names). `backseat-browser
status` asks that way, so it gets no session and records no agent connection.

## Where a session's tab group shows

Where that group shows depends on who started the session (`startedFromPanel` in `claims.ts`, `attachToSessionGroup`
in `tabs.ts`). A session is panel-started when a claim grant lists it (a direct run redeems its code before its first
tool call) or when the T3 thread the daemon proved it runs for is one the panel bound a claim to. Its group is created
expanded, and subsequent tabs added to an existing group respect the owner's collapse state.

Any other session reached for the tools by itself (an MCP client of the owner's own, a T3 thread not started from the
panel): its group is created collapsed with its first tab, one chip in the owner's tab strip, and Backseat Browser
never collapses it again, so a group the owner expanded stays open.

A session taken for self-started whose claim arrives after its first tab (a panel-launched T3 agent that opened a tab
before claiming, or, where no thread can be proven, as on Windows, a panel-launched thread's agent until the owner
confirms it is the thread) has its group expanded once, when it redeems the code or when the panel binds the code to its
proven thread (`expandStartedCollapsedGroup`). Only a group Backseat
Browser created collapsed is expanded that way; the owner's own groups are never collapsed or expanded.

The tabs open in the background either way, and act, screenshots and scrolling work in a collapsed group's tab as in
any background tab; `tabs switch` brings the tab to the front, which expands its group, as Chrome does. A later turn
of a direct run that has no tabs left to share gets no code, so it holds no grant and its group starts collapsed.

## Opening a tab

`tabs open` asks first, for the requested address: nothing is created, fetched or run until the owner says yes. Then
the page loads in a new tab behind the one the owner is on, with the debugger attached on `about:blank` first. If a
redirect takes it to another origin, the tab stays in the session's group unapproved, and the reply names the origin
and says to read it to ask for access; an origin that is already allowed just carries on. `read` with a url that no
readable tab of the session shows, and `tabs goto` with a url in a session that has no tab, ask the same `open`
prompt, with no tab named, before anything is created.

The new tab always opens in a normal browser window, because the browser groups only the tabs of normal windows and
fails with "Grouping is not supported" for a popup or an app window. When the session already has a group in an open
normal window, the new tab is created in that group's window so it joins the existing group. Otherwise it is the window
the owner last focused when it is a normal one; when a popup (an extension page, a site's popup) holds the focus, the
normal window whose front tab the owner used most recently; and when no normal window is open, a new one. A session's
new tab group is created in that same window: left to itself the browser creates it in the window last in use, which is
the popup.

## When a session ends

When the control connection closes (the daemon stopped or restarted), that session is over: the daemon forgot it, with
its tab group, approvals and shared tabs. An MCP server does not resume it. A call that was in flight fails, and the
next tool call starts a new session on a new connection, through `ensureDaemon`, which restarts the daemon if needed;
if that fails, the error says why and the call after it tries again. The first browser tool reply after that says the
earlier session ended and that its tabs and approvals are gone, so the agent opens tabs again or asks the owner to
share one. A claim code, and a claim-file report, go with the first registration that succeeds and are never sent
again, because a code works once: a direct run's new session starts without the owner's tabs. The new session id is
bound to its new socket like any other. No tool reports the link on its own: the next call is how an agent learns it
ended.

## Site settings and approvals

Site permissions are stored per HTTP(S) origin: `ask` by default (removed from storage rather than stored), `read` or
`allow`. `read` lets sessions read the site without a prompt and never covers opening, acting or `run_js`; `allow`
covers all four. A read prompt's lasting choice sets `read`; the lasting choice of an open, act or `run_js` prompt sets
`allow`. Every prompt and site button says what it grants.

Each session also records the origins approved for each tab by opening it, reading it, acting on it, or sharing it. A
tab commit to a different origin clears those approvals; `read` and `screenshot` then show a `read` prompt, while
`act` and `run_js` keep prompting for action. `tabs list`, `switch` and `open` show only the origin and
`[needs approval]` for a member tab whose current origin the session has not approved (and the site is not set to
`read` or `allow`). A tab opened from a tab of a session, through `chrome.webNavigation.onCreatedNavigationTarget`,
joins that session's group without inheriting origin approval; a tab opened from any other tab, such as one of the
owner's own (shared or not), is left alone.

## Prompts

A prompt names its site and its tab's title, or, for a page being opened (which has no tab yet), the address it would
load. That is what the side panel's card shows, and only the owner sees it there. The card cleans the title as it
cleans an agent's name ([a session's name](#a-sessions-name); [side panel](08_side-panel.md#approval-cards)), because a
site chooses it.

The agent's side (the `browser.promptOpened` notice, which the daemon keeps and passes to the session's MCP server, and
the question the agent's app asks; see [answers given in the agent's app](#answers-given-in-the-agents-app)) is told
less, from a notice built apart from the card (`promptNotice` in `permissions.ts`, `reportedTab` in `requests.ts`):

- The tab's title only when the session may already read the tab without a prompt (an origin it holds on the tab, or a
  site set to `read` or `allow`), as `tabs list` would show it, with the tab's own values and the owner's taken out
  (`scrubReported`). Any other tab is named by its id with an empty title, as `tabs list` shows it, so nothing of the
  page passes its origin.
- An address only when the agent sent it (`tabs open`, `goto`), with the same values taken out before it is cut at 300
  characters. A `back`, `forward` or `reload` loads a history entry's address or the tab's own, so only the origin it
  would load is said.

The question in the agent's app then reads `Allow Backseat Browser to read https://bank.example? The Backseat Browser
side panel names the tab. Allow covers this one request only.` for a tab the session may not read yet, and `Allow
Backseat Browser to act on https://shop.example in tab “Cart”? Allow covers this one request only.` for one it may
(`elicitationMessage` in `prompt-message.ts`; the title is cleaned as the card's is, with `plainName`, and cut to 80
characters). A prompt that is declined, times out or is withdrawn fails its request
with a line that names the origin only (`Permission declined for <origin>.`, `Permission for <origin> timed out and was
declined.`). The daemon cuts a title to 300 characters (`parsePromptNotice`). `PROTOCOL_VERSION` was not raised: an
older extension still sends the title and address the browser reports, and an older daemon or MCP server words an empty
title as `(untitled)`.

An act prompt also says what the batch will do (`click “Add to cart”`): the MCP server builds that from each step's
action and the role and name its reads printed for the step's ref (`RefTable.targetOf`, `actSummary` in `tools.ts`),
sends it with `page.act` as `summary`, and the extension keeps it only when it describes that very batch
(`summaryForSteps`: one entry per step, each with that step's action and, for a key, its key, every field checked as
`cleanActSummary` does), else the prompt says "act on". It never holds the text a step types, the option it picks, or
a key that is a character (a key is shown only as a named key or a shortcut with each modifier once, at most 24
characters), and its names are the MCP server's own, from its read of the tree the extension redacted; the extension
cannot tell them from names a program running as the owner made up, which is outside Backseat Browser's
[trust model](./06_secrets-and-redaction.md#trust-model). The daemon passes the steps on with the prompt, checked the
same way (`parsePromptNotice`), so the question in the agent's thread names the action too.

A prompt can time out (60 seconds by default, `permissionTimeoutMs` in `chrome.storage.local`, `runtime.ts`) or be
declined, and one session may have at most three waiting prompts.

The daemon gives a browser request 30 seconds of its own, 300 for `page.act` and `session.claim` (`REQUEST_TIMEOUT_MS`
in `browser-link.ts`): those two can wait on a card the daemon is not told about, a
[request for a value](./06_secrets-and-redaction.md#the-card) and the question whether a session is a T3 thread
([a T3 thread's code](./10_direct-runs-and-claims.md#a-t3-threads-code)). It does not count the time one of its prompts
waits: the extension names the request in its
`browser.promptOpened` notice, and the request's own time starts again when its last prompt closes. No request
waits more than 300 seconds in all, prompts included (`MAX_REQUEST_MS`), which is under the MCP server's 310
(`TOOL_TIMEOUT_MS` in `client.ts`), so the daemon's error comes first.

When the daemon stops waiting for a request, it sends the extension `browser.cancel`: the request ran out of time, or
the MCP server cancelled its tool call, because the agent's client sent `notifications/cancelled` or the call passed the
MCP server's 310 seconds (`control.cancel`). The extension then withdraws a prompt or a
[request for a value](./06_secrets-and-redaction.md#the-card) still waiting for that request (`requester` in
`PermissionPrompts.authorize`), its question in the agent's thread closes, and a later answer finds nothing to decide.
A control connection that closes cancels its tool calls the same way, a link to the daemon that closes cancels the
requests that came over it, and a session that ends cancels its own prompts (`cancelSession`).

A cancelled request sends the page no command it has not sent yet (`assertStillWanted` in `src/cancel.ts`), whether a
prompt, a site setting or Full access let it through, and also when the owner's Allow once was applied just before the
cancel arrived. The check runs after `authorize`, and again immediately before each command that changes or reads the
page, with no wait in between: the load (`Page.navigate`, a reload or a step through history, in `navigated` in
`tabs.ts`), the start of a read (`readPage`), `Page.captureScreenshot`, the `run_js` script's `Runtime.evaluate`, closing
a tab, and in each `act` step every scroll into view, focus, value set, click, mouse move, key, typed text, wheel scroll
and dialog answer, typing a value the owner entered included. A request Full access let through is listed among the
requests it allowed only once it passes that check. Not covered: a command already sent runs to its end and is not
taken back (a click's press and release, a key's down and up, a wheel scroll, a script; a read or screenshot already
under way finishes and its result is dropped). A tab already created for an open whose load was cancelled is closed
again.

Both ends must have this change: an extension without it sends no request id, so the prompts of a read, a screenshot, a
load and `run_js` still count against their request's 30 seconds (an `act` keeps its 300), and a daemon without it
never cancels. `PROTOCOL_VERSION` was not raised for it.

The side panel keeps
prompt rows stable and disables a prompt's buttons for 500 ms when it appears, again whenever a row is removed or
inserted above another, whenever it becomes the card Enter and Escape answer, and when the panel is shown again after
it was hidden. A thread's T3 approval is in the same lock list as the browser prompts (after them), so a prompt
answered above it locks it too.

A permission prompt shows as a card in the side panel and, when the agent's client supports MCP form elicitation, in
the thread the agent runs in. The question whether a session is a T3 thread is not a permission prompt: only the side
panel shows and answers it, whatever the setting below says
([a T3 thread's code](./10_direct-runs-and-claims.md#a-t3-threads-code)). The first answer counts and closes the other. An accepted question allows that one
request; site-wide grants are made only in the side panel. `claude -p` and `codex exec` cancel these questions, so a
direct run asks in the side panel only.

### Answers given in the agent's app

An answer given in the agent's app counts as the owner's. The MCP client's `accept` is taken as Allow once and its
`decline` as Decline (`ThreadPrompts.ask` in `prompt-elicitation.ts`); `cancel` and any error are taken as no answer.
Nothing checks that a person gave it: Backseat Browser trusts the app to show the question to a person, because the app is the
owner's own program (see the [trust model](./06_secrets-and-redaction.md#trust-model)).

The owner can turn this off in Settings → General → **Answer prompts in the agent's chat**. It is on by default, and the
panel keeps it in `chrome.storage.local` under `prompts.answerInChat` (`src/chat-answers.ts`). While it is off, only the
side panel answers prompts, and a Decline from the app is ignored as well as an Allow:

- **The extension decides.** `prompt.decide`, the request an answer from the app becomes, fails with a line saying chat
  answers are off, before it looks at the prompt, and the prompt stays open. The setting is read at each answer, so a
  question asked while it was on does nothing once it is off, and a change takes effect for the next answer. When the
  setting cannot be read, chat answers do not count.
- **The app is not asked.** A prompt that opens while the setting is off carries `chatAnswers: false` in
  `browser.promptOpened`. The daemon then tells the session nothing about it, so no question shows in the thread, and it
  refuses a `prompt.answer` for it. This spares the owner a question that would do nothing; the extension's refusal does
  not depend on it, so a daemon that ignores the field (an older one) changes nothing but the useless question.
  `PROTOCOL_VERSION` was not raised: the field is optional and the daemon's checks accept any other field.
- **Not covered.** A question asked while the setting was on stays in the app until its prompt ends, and answering it does
  nothing. The setting does not change T3 Code's Full access, which is not an answer to a prompt.

T3 Code's Full access can answer a prompt instead of the owner; see [Full access](./09_t3-code.md#full-access).

### Notifications for a prompt that waits

A permission prompt, a [request for a value](./06_secrets-and-redaction.md#the-card) or a question whether a session is
a [T3 thread](./10_direct-runs-and-claims.md#a-t3-threads-code) that starts waiting while the owner cannot see a side
panel shows one system notification (`chrome.notifications`, `src/prompt-notify.ts`). The
owner counts as seeing a panel when a browser window has the focus (`chrome.windows.getLastFocused`) and a side panel
(`chrome.runtime.getContexts`, type `SIDE_PANEL`) is open on that window's front tab; every panel shows every waiting
prompt, so the window the prompt is about does not matter. When the browser cannot say, the owner counts as not
looking. Whether the owner is looking is checked once, when the prompt appears; nothing is shown again later.

The notification's title is the site and the product, `shop.example — Backseat Browser`, and its text is the card's ask
line without the site, built by the same code (`promptApproval`, `secretApproval` in `approval-model.ts`):
`Claude Code wants to read`, `Codex wants to click “Add to cart”`, `Claude Code wants you to enter “Password”`. The site
is in the title so that nothing the agent sends can push it out of the notification or pose as it. A host longer than 40
characters is cut from its start, with a leading `…`, because a toast clips a long title from its end and the end is the
part that says whose site it is: `www.paypal.com.signin.secure.account.update.confirm.session.evil.example` reads
`…unt.update.confirm.session.evil.example — Backseat Browser`. An IPv6 address (in brackets, at most 47 characters
with a port) is shown whole, since its start is the network rather than a label. The agent's name is
the card's (`askerText`; [a session's name](#a-sessions-name), [approval cards](./08_side-panel.md#approval-cards)):
cleaned, at most 32 characters and in “ ” unless the panel's own mapping made it, so a client that names itself
`paypal.com` reads `“paypal.com” wants to read`, and one that names itself `Claude Code wants to read bank.example. (see:`
reads `“Claude Code wants to read bank.…” wants to read`, with the title still naming the real site. Unlike the card, the notification has no full address and no tab title: the system keeps notifications in its own history (some setups
mirror them to a phone), and an address can carry a token in its query and a title a mail subject. The agent is named by
its MCP client (`clientName`); unlike the card, it is never a T3 thread's title, which only the panel knows. A request
for a value names the field and the site; the value does not exist until the owner types it in the panel, and never
reaches a notification. A question whether a session is a T3 thread has no site and no tab: its title is
`Which T3 thread? — Backseat Browser` and its text names the session as the card does, by its client's name and short id,
`“Bob” (session b0b0b0b0) presented a T3 thread's claim code` (`threadConfirmText`). Clicking it brings forward the front tab of the window last used, as for a
page being opened.

It is cleared when its prompt ends, however it ends (answered, declined, timed out, withdrawn, its session ended), when
a panel comes on screen (`panel.seen`, sent when a panel opens and each time it is shown again), when the owner turns
the setting off, and when it is clicked. When the system fails to clear one (an error, or an answer of false), whether
on a panel, on the setting or because its prompt ended, it is kept, and the next such clear tries again; one whose prompt
has ended is marked so at once, before its clear is even tried, and a click on it (also while that clear is still running), or on one this worker does not know, only clears it: no window comes forward
and no panel opens. A worker that starts clears the ones a stopped worker left, since their
prompts ended with it. **Settings → General → Notify me when an agent is waiting** (`notify.whenWaiting` in
`chrome.storage.local`, on unless set to `false`) turns them off; the toolbar badge still counts waiting prompts.

Clicking one makes its tab the active one, opens the side panel there and focuses the tab's window; a page being opened,
which has no tab yet, uses the front tab of the last-used normal (non-popup) window. A tab that is gone by the click (closed, or
never known: the browser gave no tab id) is replaced the same way: the last-used normal window comes to the front and
the panel is asked for on its front tab. An incognito window is never that window: when the last-used normal window is
incognito, nothing comes forward (the browser's `windows.getLastFocused` gives only that one window, so the next most
recent one is not looked for) and the notification stays up. That request comes after the browser has answered, when the click's user
gesture is spent, so Chrome may refuse the panel there; the window comes forward all the same. When there is no such
window to focus, the notification stays up and the prompt keeps waiting. A click never answers a prompt.
`chrome.sidePanel.open` needs a user gesture,
and Chromium dispatches `notifications.onClicked` with one (`ExtensionNotificationHandler::OnClick` sends it with
`UserGestureState::kEnabled`) that lasts only while the listener runs, so the panel is asked for before anything is
awaited for a tab that is still there. Not checked: that a real click opens the panel, and how the browser's
`windows.getLastFocused` with `windowTypes` answers when the window last used is not a normal one (the unit tests' fake
returns the most recently focused window of the wanted type; if the browser returns an
error instead, the notification stays up). The headless end-to-end run cannot click a system notification;
it checks that a waiting prompt gets one notification and loses it when answered. If Chrome refuses to open the panel,
the tab and its window still come to the front.

## Checks during a call

Membership, restricted-page and approved-origin checks run again after every permission wait and before every `act`
step. `run_js` runs only in the main frame's JavaScript context after the browser reports that context's origin as the
approved one, pinned by `uniqueContextId` (`mainWorldContext` in `packages/extension/src/cdp.ts`), so a navigation
that replaced the page makes the call fail; the agent's text is never part of a check. A screenshot records the
document epoch and address before the capture and discards the image if either changed. An `act` batch stops if a
document from another origin replaced the page during a step other than `wait`, checked after the step's input and
again after it settles (for the step before a `wait` for a time, after that wait), so a page that came and went is
caught too; a new document on the approved origin, such as the page a `press Enter` submits to, is fine. CDP input
cannot be aimed at one document, so input that reached such a page is reported, not prevented. A tab that moves while
approval is pending or between steps is refused until its new origin is approved. Site setting writes are serialised.

## Restricted pages

Every browser tool refuses `chrome:`, `brave:`, `edge:`, `devtools:`, `chrome-extension:`, `view-source:`, the Chrome
Web Store and other non-HTTP(S) pages.

## The owner's mark on a tab

The owner can mark a tab an agent holds as theirs while they work in it ("I'm using this tab" in the side panel,
`owner-use.ts`; the tab ids in `chrome.storage.session` under `ownerUsing`, a mark dropped when its tab closes and
moved when `tabs.onReplaced` swaps the tab). While it is marked, `act`, `run_js` and a load that moves the tab
(`goto`, `back`, `forward`, `reload`) refuse at once, before any prompt, with one line (`ownerUsingMessage` in the
protocol package): `The owner is using tab <id>; ask them to hand it back, or work in another tab.`

The check runs again after every permission wait and before every `act` step, where the origin check runs, so a batch
already running stops at its next step with that line as the step's failure; a step already sent is not taken back. A
`fill` with `secret` in such a batch fails the same way before the owner is asked for its value.

`read`, `find` and `screenshot` still work, `tabs open` is unaffected (a new tab is not the owner's), and so is
`tabs switch`, which only brings the tab to the front; `tabs close` refuses with the same line, since closing the tab
would take the owner's work away. `tabs list` shows the tab as `<id> [owner using] <title> — <url>` (after
`[current]`, before `[needs approval]`), only to sessions that hold it. The mark stays until the owner hands the tab
back with the same control.
