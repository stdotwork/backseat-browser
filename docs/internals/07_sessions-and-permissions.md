# Sessions and permissions

How the daemon ties an agent to a session, which tabs a session may see, where its tab group shows, and how site
settings, per-tab approvals and prompts decide what it may do. What Backseat Browser does and does not protect against
is in [trust model](./06_secrets-and-redaction.md#trust-model).

## Sessions

The daemon issues each session id, binds it to the control connection that registered it, and pins it to the connected
browser it registered with (falling back to the latest connected browser only if that browser disconnects); tool
requests on another socket, or with another id, are refused. Tabs a session opens go into its own Chromium tab group.
It can list and use only tabs in that group or tabs the owner shares from the side panel.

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
before claiming, or a thread that could not be proven, off Linux) has its group expanded once, when it redeems the
code or when the panel binds the code to its proven thread (`expandStartedCollapsedGroup`). Only a group Backseat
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
load.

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

The daemon gives a browser request 30 seconds of its own, 300 for `page.act` (`REQUEST_TIMEOUT_MS` in
`browser-link.ts`), and does not count the time one of its prompts waits: the extension names the request in its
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
the thread the agent runs in. The first answer counts and closes the other. An accepted question allows that one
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
