# Actions

How `act` runs a batch of steps, waits for the page, and reports what changed, and how it copes with dialogs, hidden
tabs and other extensions' frames. The checks that stop a batch on another origin are in
[sessions and permissions](./07_sessions-and-permissions.md#checks-during-a-call); a `fill` the owner answers is in
[secrets and redaction](./06_secrets-and-redaction.md#values-only-the-owner-enters).

## Steps

`act` takes its steps as flat objects, `{ "action": "fill", "ref": "e7", "text": "Ada" }`, with the fields `ref`,
`text`, `key`, `dx`, `dy`, `ms` and `secret` (`packages/server/src/tool-schemas.ts`): the schema the agent reads is
one object so the tool definition stays small, and `convertStep` there refuses a step that is missing a field its
action needs, carries one it does not take, or is out of range, then turns the step into the nested form the extension
runs (`ActStep` in `packages/protocol`).

## A ref the session does not hold

A batch with a ref the session does not hold runs nothing. When such a ref is not shaped like one (`ref: "State"`, a
name in place of `e12`), the error says what refs look like and lists, for up to three such names, the elements of the
tab as it is now whose name (unescaped) or line holds the name, case-insensitive, links written into text included, as
`find` prints them with their refs: those named exactly so first, five a name, then how many more match in all, so the
agent can send the batch again without a separate read (`unknownRefError` in `tools.ts`). When the page was replaced
since the session's refs were made, it lists nothing and says to read the page, because the new page's refs start
again from `e1` and an old ref sent again would name another element. That read is `page.read` with `ifReadable`,
which reads only when no prompt is needed (an origin the session holds on the tab, or a site set to `read` or `allow`,
from one read of the site's setting) and otherwise fails without asking anyone; Full access alone never gives it,
since it lets a request through without recording the origin. The error then only says to read the page.

## How steps run and settle

`act` resolves refs to backend DOM node ids, runs its steps through Chrome DevTools Protocol input and DOM commands,
and settles after a click, a key press, a scroll, a hover, a wait and the last step by waiting for network, DOM and
layout activity to stay quiet.

A `fill`, `type` or `select` between other steps does not settle on its own: the batch settles once before the next
step of the kinds above. The settle ends after 150 ms of quiet, so a check the page runs within about 150 ms of the
field change (a short debounce) is in before the click, and a longer one may not be: the agent adds a `wait` step,
which the `act` description says. A field step settles at once when a document was replaced or a request began while
it ran, and the stale-ref error then names that step.

A `wait` for a time is itself a settle that lasts at least that long (`settlePage` with `minMs`): it watches the page
all the while and ends once the time has passed and the page has been quiet for the last 150 ms, quiet that began
during the wait included, so a change in the wait's last 150 ms keeps it going. The step just before such a wait does
not settle on its own, and the checks it would have run after its settle (another origin, a replaced page) run after
the wait instead. A `wait` for text keeps the settle before it.

### Waiting for text

A `wait` for text looks at the page every 100 ms for up to 10 seconds (`waitForText` in `actions.ts`). It matches the
page's text as a read shows it: the body's `innerText`, from the main frame's context pinned to the approved origin,
with its whitespace collapsed and every value the tab or the owner holds as a secret taken out first (`scrubKnown`; see
[secrets and redaction](./06_secrets-and-redaction.md#the-owners-values)). Before each look the page's secret fields are
collected again (`rememberPageSecrets`), as a read collects them. The wait's own text has its whitespace collapsed too,
so text that runs across lines matches as a read prints it.

So a wait for a hidden value, for text that holds one, or for part of one never matches, and it ends as a wait for text
that is not there does: after 10 seconds, with `The text did not appear within 10 seconds.`, which quotes no text (an
error that quoted it would have the secrets taken out, and so say which guesses were secrets). Refusing at once a wait
whose text holds a known secret was rejected: the quick refusal would itself tell the agent that its guess was a secret,
and it would not catch a guess of part of a value. Not covered: a value of fewer than four characters, which a read
hides only on its own field's line, so a wait matches it in the page's text as a read shows it there.

A navigation invalidates refs held from before it.

### What a failed step does not quote

The error of a failed step has the values the tab and the owner hold as secrets taken out (`stepError`;
[secrets and redaction](./06_secrets-and-redaction.md#the-owners-values)). An error that quoted what the agent sent would
therefore show `<redacted>` for a guess that is a secret, and so confirm the guess, which is what a `wait` for text did
before [it was fixed](#waiting-for-text). No error of a step quotes a value the agent sent: it says what went wrong, with
the ref when there is one, so a guess at a secret and any other value fail with the same text. The agent knows what it
sent.

- `select`: `e5 has no option whose value, label or text is the one given, so nothing was selected.`, `e5 is not a select,
  so nothing was selected.` or, for any other answer, `Could not select an option in e5.` The page function answers
  with one of three words and never puts the value in a message (`selectOption` in `actions.ts`).
- `fill` and `type` into an input the browser draws: the line [above](#inputs-the-browser-draws), which names the
  format and not the value (`formatError` in `field-values.ts`).
- `press`: `Unknown key name. Use a character or a name such as Enter, Escape, Tab, ArrowDown or F5.`, whatever the
  name was (`parseKey`).
- `wait` for text: the one line [above](#waiting-for-text).

The same holds for other tools, whose errors have the owner's values taken out on their way to the agent
(`background.ts`): `tabs open` and `goto` fail with `Could not load the address: <reason>` and no address
(`loadAddress` in `tabs.ts`; a `back`, `forward`, `reload` or a followed link, whose address is the page's, still
names it, with the values taken out), a tab that does not exist is `No tab with that id`, one outside the session is
`That tab is not available to this session.` and an address with a made-up scheme says `its scheme is not supported`
(`restrictedPageReason` in `permissions.ts`). `step-errors-no-echo.test.ts` sends a guess that is a secret and a value
that is not for each of these and compares the two errors.

Not changed, because the text cannot be left out or is not the agent's to guess at: the tab's title and address in the
reply header, `tabs list` and `switch` (a tab the agent sent to an address that holds a secret shows it as
`<redacted>`, as does one a form put it in), the address of an `open` or `goto` in the notice a permission prompt sends
to the agent's side ([prompts](./07_sessions-and-permissions.md#prompts)), and `run_js`, whose code the agent wrote
([what redaction does not cover](./06_secrets-and-redaction.md#what-it-does-not-cover)).

## Inputs the browser draws

An input the browser draws as its own control (`time`, `date`, `datetime-local`, `month`, `week`, `color`, `range`)
takes no inserted text, so `fill`, and `type` into one (with its ref, or after a click on it has focused one of its
parts), sets its value whole in the format its `value` uses (`19:30`, `2026-12-01`, `2026-12-01T19:30`, `2026-12`,
`2026-W49`, `#ff8800`, `70`) through the input's own setter and sends `input` and `change` (`field-values.ts`). A
value in another format, or one the browser empties (`25:00`), fails the step in one line that says the format and
does not quote the value (`e14 is a time input and takes a time as HH:MM, 24-hour, such as 19:30; the value given is not
one it accepts`; [what a failed step does not quote](#what-a-failed-step-does-not-quote)), and leaves the field as it
was. `read` prints such an input as one field with its value,
`e14 inputtime "Delivery time" value="19:30"`, without the hour, day or year spinbuttons and the picker button the
browser draws inside it (`VALUE_ONLY_CHILDREN` in `format.ts`).

## Typing text

A `fill`, and a `type` with a ref, put their text into the field in the same page call that focuses it
(`SET_VALUE_IN` in `field-values.ts`, sent by `setFieldValue` in `actions.ts`), not as browser input afterwards.
`Input.insertText` goes to whichever frame holds the focus when it arrives, and a frame of another site runs in a
process of its own, so its script can take the focus between two commands. Replaying the commands `fill` used to send
(focus, select, `Input.insertText`) in headless Chromium, a frame of another site that focused its own input again 0 ms
after losing the focus got the text in 20 fills out of 20, and one that took the focus every 1 ms got it in 2 of 20.
The page call runs as one task of the field's page, and the insert edits that document only: with the shipped page
function in its place, the same two frames got the text in 0 of 20 and the field got it in 20 of 20.

The call, with `userGesture` set:

1. refuses an input or a textarea inside editable content (a `contenteditable` element that holds one) before it
   focuses or selects it, in a `fill`'s first call as well as in the call that types: the page function answers
   `notTyped: 'editable'`, so in a window with the focus the editable gets no `blur` or `focusout` from that call,
   the control no `focus` or `focusin`, and the caret does not move (what the step sends before the call is in Not
   covered, below). A wrapper that hands the focus to such a control is focused first, since where the focus goes is
   known only then, and refused before the select and the typing. Otherwise it focuses the field (a `type` types at the
   caret). A `fill` selects what the field holds in a call of its own just before, so the page sees the selection
   first: an editor such as Draft.js or CKEditor 5 takes its selection from the document on `selectionchange`, which the
   browser sends once the call that changed it has ended, and an editor that has not seen the selection puts the text in
   at its old caret instead of over what was selected;
2. checks that the field takes text: an input of type `text`, `search`, `url`, `tel`, `email`, `password` or
   `number`, or a textarea, that is not read-only or disabled, or editable content; when the ref'd element does not (a
   `div` with a role and a `tabindex` that hands the focus to an input inside it), the text goes into the element that
   holds the focus after the focus call, if that one takes text and is a descendant of the ref'd element in the same
   document (found through open shadow roots, and from inside a closed one, but not into a closed root of the ref'd
   element, which the page cannot see into), and any other focus, a sibling or a frame, fails the step;
3. checks that the field is the focused element of its document, through any shadow roots, open or closed, and that it
   holds the document's selection, where `execCommand` inserts: a text field shows in the selection as itself in its
   parent, and editable content holds both ends of it, read through the shadow roots the field is in
   (`getComposedRanges`). In a window without the focus the selection can stay in another field while this one shows as
   focused, and focusing a field that already shows as focused does not move it; the text then went into the other
   field. When the field does not hold the selection, a `type` puts the caret at the end of the field, and a `fill`,
   whose selection of what the field held is gone, fails the step: selecting again in this call would leave Draft.js or
   CKEditor 5 typing at their old caret. An email or a number input has no selection API (`setSelectionRange` throws),
   so in a window without the focus a `type` there focuses it again (`blur`, then `focus`), which moves the document's
   selection into it, and moves the selection to its end (`Selection.modify`); the page gets no `blur`, `focus`,
   `focusin` or `focusout` event from it. In a window with the focus those four events reach the page, and its `blur`
   handlers run on the value the field still holds, so the `type` fails the step as a lost focus instead, with the field
   and the selection left as they were. Selecting the input as a node of its parent instead passes the check but does
   not type into it: in headless Chromium 159 `execCommand` then inserted nothing, or, in editable content, replaced the
   input with the text. After the caret is moved, the focus and selection checks run again, and the step fails if they
   do not pass. A browser without `getComposedRanges` (Chromium before 137) skips this check;
4. sends `beforeinput` and `textInput`, as typing does: Chromium's `Input.insertText` sends both, trusted, and
   `execCommand` sends neither. When a handler of the page cancels one, the page took the typing, and nothing more is
   inserted, so the text never goes in twice. The call then answers with a promise, settled no sooner than a microtask
   and a timer turn later: editors change the field after their handler returns (in headless Chromium 159, Lexical and
   Draft.js a microtask later and Slate a task later), and a page may change it again in that time. The step counts as
   typed once the field's text (its value, or the text of editable content) holds the text: for a `fill`, the text
   itself, and for a `type`, what the field held with one copy of the text put in at some position (taking one copy
   of the text out of the new text, at some position, gives the old text) and a changed value. Both compare letters
   and digits only, without case, so a page that formats what it takes counts (a mask that puts `1234` in as `123-4`,
   or one that capitalizes); a text with no letters or digits compares whole, by the same rule. The page checks every
   10 ms until the field holds the text or 500 ms have passed (`CANCELLED_TYPING_WAIT_MS`), by its clock or by the
   number of checks, so a page whose clock stands still still answers. A field that does not then hold the text fails
   the step;
5. checks the focus and the selection again, since those handlers may have moved them, and inserts the text with
   `document.execCommand('insertText')`, which sends a trusted `input` event, so a framework such as React takes the
   change as typing.

`userGesture` gives the page the user activation that typing gives it, so a form a script sends into a new tab after
the change still opens one. `execCommand` alone gives none, and the browser blocks that tab.

The extension reads the call's answer as an object (`typeInPage` in `actions.ts`). The call has the usual 15 s command
deadline, since the insert itself can take seconds: in headless Chromium 159, a 1,000-line fill (75,000 characters)
took 4.5 s in CKEditor 5 and about 1.1 s in ProseMirror, Quill, TipTap and a textarea. When the answer is a promise
(the page cancelled the typing), it is awaited with `Runtime.awaitPromise` and a deadline of its own, 3 s
(`TYPING_ANSWER_DEADLINE_MS`): a page that replaced its timers before the step never settles it. The page's wait took
about 500 ms in a foreground tab and in a hidden tab with focus emulation, which the tab reports as visible, and about
1 s in a hidden tab without focus emulation, whose timers run once a second, also after it had been hidden for 5½
minutes (Chrome's once-a-minute timers for long-hidden tabs did not show there; not checked in a headed browser). When
a deadline passes, the step fails with `The page did not answer in time while the text was typed into e8, so it may or
may not have gone in. Read the page before trying again.`, which does not quote the text.

When a check fails or the browser does not take the text, nothing is typed and the step fails with one of these lines,
none of which quotes the text: `e8 lost the focus before the text went in, so nothing was typed: the page or a frame in
it moved the focus. Read the page and try again.` (also when the selection left the field), `e8 does not take typed
text (it is not a text field, or it is read-only or disabled), so nothing was typed.`, `e8 is a text box inside editable
content, which this step cannot type into safely; nothing was typed.`, `The page cancelled the typing in e8 and the
field does not hold the text, so it may not have gone in. Read the page before trying again.` or `The browser did not
take the text for e8, so nothing was typed.` The step is not tried again.

A `fill` with empty text selects what the field holds in that call, then sends Backspace as a key press. A `type`
without a ref and a `press` go to whatever holds the focus, by design, as `Input.insertText` and key events. A value
only the owner enters never goes that way: `convertStep` takes `secret` only on a `fill`, which always has a ref. A
`press` that copies, cuts or selects all (Control or Meta with A, C, X or Insert, Shift with Delete) is refused while
the focus or the selection is on a value the owner entered
([copying the value](./06_secrets-and-redaction.md#copying-the-value)).

### Not covered

- The Backspace of an empty `fill`, a `type` without a ref and a `press` are browser input: a frame of another site
  that took the focus gets them.
- `beforeinput` and `textInput` are sent from script, so their `isTrusted` is false; a page that ignores untrusted
  events gets the text from the insert alone, and a page that cancels them without putting the text in fails the step
  (step 4), where `Input.insertText` typed. No key events are sent, as `Input.insertText` sent none. A handler of
  `textInput` that adds the event's text itself without cancelling it gets the text twice, as it does from
  `Input.insertText`, whose `textInput` it also handles.
- A page that cancels the typing and puts the text in more than 500 ms later fails the step, and the text still goes
  in. A `fill` of the text the field already holds counts as typed when the page cancels the typing and leaves the
  field as it was, whether or not the page handled it.
- The check of a cancelled typing reads only the field's text. Comparing letters and digits without case, a page that
  puts in other text with the same letters and digits (`a-d-a` for `Ada`) counts as typed. For a `type` the copy can
  be anywhere in the field, but nothing else may change: a page that puts `Invalid` where `in` was typed into `x`,
  or `Adapted` for `Ada` into an empty field, fails the step, although the text's letters are in the new text. A mask
  that drops or changes letters or digits of the text, or of what the field held (a 10-digit phone mask given 11
  digits), fails the step although part of the text went in. A `type` of a text with no letters or digits counts only
  when taking one exact copy of it out of the field's text gives what the field held (a no-break space counts as a
  space).
- A page whose handler, or the insert itself, runs past the 15 s command deadline fails the step with the error above,
  and the text may still go in after the step failed: in headless Chromium 159, a 2,000-line fill (151,000
  characters) into CKEditor 5 took 15.6 s. A page that cancelled the typing and is busy for more than 3 s after it
  fails the same way.
- An element that does not take text (a checkbox, a `div` with `tabindex`) fails the step unless it hands the focus
  to a field inside it (step 2). `Input.insertText` used to type wherever the document's selection was, which in
  headless Chromium was another field.
- An input or a textarea inside editable content (a `contenteditable` element that holds an input) is not typed into, by
  a `fill` or a `type`: the step fails at the first call of the page function (step 1), before that call focuses or
  selects it. The step's own `DOM.focus` of the element, which it sends before that call, is not prevented: in a window
  with the focus it sends the editable `blur` and `focusout`, the control `focus` and `focusin`, and moves the caret
  (checked in headless Chromium 159 with a `DOM.focus` and then the page function on an input and on a textarea in
  editable content; not checked as a whole step through the tools). A wrapper that hands the focus to such a control
  sends those events too, since it is focused to find where the focus goes. Its own selection and a range a page selects
  around it both show in `getComposedRanges` as the input's index and the next in its parent, and `execCommand` at a
  range around it replaced the input with the text, and after the page function's own repair of the selection put the
  text beside it, in the editable, not into the input, which is why it is not typed into. In headless Chromium 159 the
  two differ in `Selection.anchorOffset` and `focusOffset` (equal for the input's own selection, one apart for a range
  around it), so typing into the one and not the other may be possible there; that rests on how that browser reports it,
  was not checked in other versions, and is not used. Such an input took no `fill` or `type` before either: in a window
  with the focus the step failed, and in one without it a `type` put its text beside the input and answered that it
  typed.
- A visible tab in a window without the focus: `holdInputFocus` turns on focus emulation only for a hidden tab, so
  there `document.hasFocus()` is false. In headless Chromium 159 a tab opened in the foreground reports true, and the
  first tab of a new browser and a tab in a new window opened in the background report false while visible, until
  `Emulation.setFocusEmulationEnabled` is on. In such a window, with the shipped page function, a `focus` event does not
  reach the page, so a wrapper that hands the focus to its field on `focus` fails the step (step 2), and Draft.js
  0.11.7 and CodeMirror 6 (view 6.44.3) put a `fill`'s text before what they held (`WorldHello` for `World` over
  `Hello`); the text stays in the field. CodeMirror reports it typed. Draft.js cancels the typing, so its `fill`
  fails the step (step 4) with the text in the field. The same happens with the page function before the selection
  check, where Draft.js reported it typed too.
- Checked in headless Chromium 159 with the shipped page function, one `fill` and one `type` each, in a foreground
  tab and in a visible window without the focus: text, email and number inputs, a React 19 controlled input, a
  textarea, editable content, fields in open, closed and nested shadow roots and in a same-origin frame, a wrapper that
  hands the focus to its input, and Lexical 0.54.0, ProseMirror (prosemirror-view 1.44.3), Slate 0.147.8, Draft.js
  0.11.7, CKEditor 5 49.2.1, Quill 2.0.3, TipTap 3.35.2 and CodeMirror 6 (view 6.44.3): no text typed twice or lost,
  apart from the window without the focus above. Also checked there: pages that cancel the untrusted events and put
  the text in at once, a microtask later or a task later, or not at all, and handlers that move the selection into
  another field. Checked again in a foreground tab after the check of a cancelled typing changed, with the answer read
  as the extension reads it: the same results for each editor and field. Also checked there: a page that cancels the
  typing and empties the field a microtask later (a `fill` of the text it held) or puts other text in fails the step;
  a page whose clock stands still answers in 500 ms; a page that replaced `setTimeout` never answers; a mask that
  cancels the typing and formats it (`123-4`, capitals) counts as typed; Maskito 5.7.0 lets the browser insert what
  fits its mask and cancels only what it refuses, which then fails the step; and email and number inputs with the
  selection in another field, in a window without the focus, get the text at their end. Checked in an earlier round:
  password and `maxlength` inputs. `pnpm e2e` checks the focus-taking frame through the real tools
  (`e2e/checks-real-use.mjs`).

## `run_js`

`run_js` evaluates an expression or async function body in the page for cases the structured tools do not cover.

Where it may run is in [checks during a call](./07_sessions-and-permissions.md#checks-during-a-call). A value the owner
entered is taken out of its result and error where it is written out whole
([the owner's values](./06_secrets-and-redaction.md#the-owners-values)).

## What an `act` reply shows

### Tabs the batch opened

An `act` reply names the tabs its steps opened (`noteOpenedTab` in `packages/extension/src/opened-tabs.ts`, from
`chrome.webNavigation.onCreatedNavigationTarget`, once the tab is adopted), each as a load's reply shows a tab: a tab
that joined the session shows only its origin and `[needs approval]` until the session may read it without a prompt
(its site set to `read` or `allow`, or, on the origin the batch was let through for and only there, Full access), and
the first one it may read comes with its page under a load's rules: up to `LOAD_REPLY_MAX`, read again for Full
access, redacted as any read. What Full access let through this way is listed in `autoAllowed`.

The whole reply stays within the cap: the batch's own part is cut first to leave the opened tabs their room, and a
failed step's line (its error held to 1,000 characters) counts in it. The reply waits up to 5 seconds in all for those
tabs to commit and load (`describeOpenedTabs` in `requests.ts`), and a tab still on its blank page after a second is
said to be loading. A tab the session does not hold (opened from a tab the owner shared, or not adopted in time) is
only counted.

The opened tab carries no approval and does not become the current tab. It joins its opener's tree of openers
(`joinTree` in `opened-tabs.ts`, from `adoptPopupTab`), and the secret values of a tree's tabs are taken out of the
title and address of all of them (see [title and address](./06_secrets-and-redaction.md#title-and-address)), so a GET
form sent into it, or by name into a tab a link opened earlier, does not show its password there.

### With `find`

With `find`, a batch that went through replies with the matching lines only, as `read` with `find`, and sets no
baseline; an empty `find` is none.

### Values the batch set

An `act` reply leaves out what the batch itself set: a changed line whose only change is the value a `fill`, a `type`
with a ref or a `select` gave it (`packages/server/src/reader/echo.ts`) is settled against the earlier read, so it is
not a change, and the reply names those refs on one line (`Set e7, e8, e10.`). A line the page changed in any other
way, or to another value (a mask, a rejected option, an `invalid` flag), and any line it cannot match to the step,
stays in the reply.

## JavaScript dialogs

A dialog pauses the page, so every command that reaches it would hang. `cdp.ts` tracks `Page.javascriptDialogOpening`
and fails such commands at once with a notice naming the dialog. `act` answers it: `press Enter` accepts,
`press Escape` dismisses (in any of the usual spellings), and a `type` step without a ref holds a prompt's text until
Enter. A step that opens a dialog counts as done, so the same batch can answer it. Answers run one at a time per tab
and are refused if another dialog replaced the one checked; the browser's command names no dialog, so a replacement in
the instant before it lands cannot be caught. A dialog from a frame of another origin is named by origin only and can
only be dismissed. `tabs open` attaches the debugger on `about:blank` before loading the page, because a dialog opened
before the debugger attached cannot be answered through it; on a tab the owner already had open, the tool says to ask
the owner to answer it.

## Background tabs

Chromium never acknowledges wheel input on a hidden page and holds mouse input for seconds, so an `act` batch on a
hidden tab turns on `Emulation.setFocusEmulationEnabled` while its steps run and off afterwards. So do a screenshot
and a load through `tabs`, because a hidden page gets no animation frames and would stay blank if it renders from
script. A load holds the tab visible from before it starts until the page settles (at most 4 seconds), which goes on
after its reply. The page sees itself as visible and focused for that long.

### Clicks in a hidden tab

Focus emulation does not make a hidden page draw, and a page dispatches a mouse move only with a frame, so the browser
can take up to a second to answer a move there. A click therefore sends its press without waiting for the move's
answer: the press is a discrete event, and the page dispatches the queued move before it (`clickAt` in `actions.ts`).
The click still fails with the move's error when the move failed. A `hover`, which is a move alone, still waits. A
click whose move opens a dialog (a `mouseover` handler's `alert`) has already sent its press, which the page gets once
the dialog is answered; its release is not sent.

### Scrolling a tab the owner cannot see

A tab the owner cannot see (not the active tab of its window, or in a window that is minimised, `visibility.ts`; a
window that is merely not in focus is still on screen) that has been in the background for a few seconds can ignore
the mouse wheel and draw no frame. There a wheel scroll reads the scroll position of the page and of the elements
under the pointer (`scroll.ts`, in Backseat Browser's own world) before and after, and the step fails with a reason
when nothing moved although the page or one of them had room. The reading stops at a scroller that overflows on the
wheel's axis and whose `overscroll-behavior` keeps the wheel, and treats a page with `overflow` hidden or clipped as
having no room; a page at its end or one that does not scroll is not an error. In a tab the owner can see a scroll is
never failed, because a page may take the wheel itself.

### Screenshots of a tab the owner cannot see

A screenshot of a tab the owner cannot see gives up after 4 seconds (a `CommandTimeoutError` for
`Page.captureScreenshot`) and says the tab is in the background; a tab the owner can see keeps the browser's 15 second
limit. The messages do not tell the agent to `tabs switch`, which moves the owner's view.

### The settle probe

The settle probe runs in an isolated world (`privateWorld` in `cdp.ts`), so its observer and counter are not on the
page.

## Clicks while another debugger client takes screenshots

Each `click` step checks, from inside the page, where the click arrived (`click-guard.ts`, called from `clickLanding`
in `actions.ts`).

The reason is a Chromium behaviour. When another debugger client has set a device metrics override and calls
`Page.captureScreenshot`, Chromium sets the emulation's `scale` to the override's device scale factor divided by the
screen's, until that capture ends (`PageHandler::CaptureScreenshot` in `content/browser/devtools/protocol/page_handler.cc`).
An override that sets `scale` itself does the same for as long as it is set. A device scale factor without a capture
does not. While the scale is set, the page gets every injected mouse event at the sent point divided by that scale.
With a device scale factor of 2, a click sent to (450, 320) reaches the page at (225, 160) and presses whatever is
there. A recorder that took screenshots back to back made every click miss its button, and `act` reported the clicks
as done. A scale below 1 sends the click beyond the point instead: with an override's `scale` of 0.5, and while
captures run that emulate a device scale factor below the screen's (1 on a 2x screen, or 0.5 on headless Chromium's
1x one), a click sent to (450, 320) reached the page at (900, 640), in headless Chromium 159. A capture with a `clip`,
and an override's `viewport`, left input where it was sent.

### The guard

Before each try, a guard starts in Backseat Browser's own world of the top document and, when the element is inside a
same-origin frame, of every frame from the top down to the element's. Each listens on its frame's window, in the
capture phase, for `pointerdown`, `mousedown`, `pointerup`, `mouseup` and `click`, and looks only at events of this
try: those within 2 pixels of the point sent, or of that point divided by a scale between 1/8 and 8 (on the line from
the viewport's corner through it, before the point and beyond it, in the top frame's coordinates). Every other event
passes untouched, so the owner's own clicks are never held back, even in the middle of the agent's.

An event of the try that arrives within 2 pixels of the element's point, or on the element, reaches the page. One that
arrives anywhere else is held back with `preventDefault` and `stopImmediatePropagation`, and so is every later event of
the try. A guard stops at its try's `click`, when it is stopped after the try, or 3 seconds after it started, on a
timer in the page. A dialog that opens during the try pauses the page, so the guard is stopped again once the dialog
closes.

### Trying again

- A try the page got none of is sent again 50 ms later. When the miss was the sent point divided by one scale, the next
  try goes to the element's point times that scale (twice the point for a scale of 2, half of it for 0.5), so it lands
  while the scale lasts. A try sent that way after the scale went away is held back in turn, and the next one goes to
  the point itself.
- A try the page got part of (the press landed, then a capture began or ended before the release) is never sent
  again, because the page may have acted on the press. The step fails in one line that says so. The extension cannot
  prevent this: the press and the release are two `Input.dispatchMouseEvent` commands, the page's renderer applies the
  other client's change between any two input events, and nothing tells the extension beforehand. So while another
  client takes screenshots back to back, a click fails this way now and then: 7 and 12 of 360 in two runs of the end-to-end
  check's loop, with four test browsers running at once on one machine, and 17 of 360 in one run with captures
  emulating a device scale factor of 0.5. With a `scale` of 0.5 held, 120 of 120 clicks landed in that loop.
- After 2 seconds without a try that lands, the step fails in one line that gives both points.
- The scale is not measured before the press, with a mouse move, say. A capture can begin or end between that move and
  the press, so the guard would still have to check the press; the press would have to wait for the move's answer,
  which a tab the owner cannot see gives only with its next frame (up to about a second); and the owner's own mouse
  moves would have to be told apart from it. The first try at a scaled point is held back instead, and the next goes
  to the corrected point.
- When the element is inside a frame whose guard cannot start, the click is not sent and the step fails in one line.

### Not covered

- An element in a frame of another origin gets no ref, so `act` never clicks inside one. A misdirected click that
  lands in a frame of another origin, or in a same-origin frame that is not on the way to the element, is not seen.
- A listener the page added on `window` in the capture phase before the guard started still gets a held-back event,
  and may act on it; the next try then acts again.
- An owner's click that happens to fall within 2 pixels of the line from the viewport's corner through the agent's
  point, out to 8 times its distance, during a try counts as the agent's.
- The guard tells the agent's events from the owner's only by where they arrive. A try that arrives off that line,
  through a scale outside 1/8 to 8 or a change that moves input other than by scaling it, is not seen and passes.
- A guard that a dialog kept from stopping, and that the debugger left before the dialog closed, stops on its timer.
- A `hover` step and a wheel `scroll` go through the same Chromium path and are not checked.

## Other extensions' frames

Chromium drops `chrome.debugger` from a tab, and refuses to attach, while any frame in it belongs to another
extension, such as a password manager's autofill menu; blocking the frame's request does not prevent it.
`clearForeignFrames` (`foreign-frames.ts`) points those frames at `about:blank`, including inside closed shadow roots,
and the debugger attaches again. This is the only use of the `scripting` permission and `<all_urls>` host access, and
it runs only while the tab is on the origin the running tool call was approved for. Refs stay valid after a reattach
only when the main document's loader id is unchanged and `chrome.webNavigation` saw no top-frame commit in between.
Input that was in flight when the debugger dropped is not sent again; only the reattach is retried, since the frame
can drop the debugger again during the reattach.
