# Secrets and redaction

What Backseat Browser protects and from whom, how a value only the owner enters reaches a field without passing
through the agent, and how secret values are kept out of everything a read, a diff or a reply sends. The checks on
which tabs and origins a session may use are in [sessions and permissions](./07_sessions-and-permissions.md).

## Trust model

Backseat Browser protects the browser from websites and from other users or machines. It does not protect it from
programs running as the owner, which can already read the owner's home folder, browser profile and T3's own data. For the
same reason an answer to a permission prompt given in the agent's own app counts as the owner's, unless the owner turns that
off; see [Prompts](./07_sessions-and-permissions.md#answers-given-in-the-agents-app).

## Values only the owner enters

`{ "action": "fill", "ref": "e8", "secret": true }` has no `text`: the owner types the value in the side panel and the
extension fills the field with it, so the value never reaches the agent, the MCP server or the daemon. `convertStep`
takes `secret` only on `fill`, and never with `text`. The act prompt comes first, as for any batch.

### The card

When the batch reaches the step (`actOnPage`, `askSecret` from `requests.ts`), the extension's `SecretRequests`
(`src/secret-fill.ts`) shows a card in the side panel and waits like a permission prompt: up to the prompt timeout,
and with the panel closed too. The card says who asks, the field as the MCP server's summary of the batch named it and
the site, then the tab; a masked input, Decline and Fill on one row.

How the card is drawn and answered is in [side panel](./08_side-panel.md#approval-cards).

### Typing the value

The panel sends the value to the service worker (`panel.secretFill`), which types it as `fill` does, after the step's
own checks run on the page as it is then: in two page calls, one that focuses the field and selects what it holds, then
one, with `userGesture`, that focuses it again and inserts the value only while the field holds the focus and the
document's selection, or through the setter of a drawn input. It is never sent as browser input, which a frame of
another site that took the focus would get; when the field lost the focus, nothing is typed and the step fails ([typing
text](./05_actions.md#typing-text)). When the page does not answer that call in time, the step fails saying the value
may or may not have gone in, and the error does not hold the value. Before typing it, the value is remembered for every
tab ([the owner's values](#the-owners-values)) and the field's node as one the owner filled (`noteOwnerFilled` in
`page.ts`), which a read of that document redacts whatever kind of field it is, so a value of under four characters in a
plain text field is hidden on that field's line too. Anywhere else (another node, a title, an address, a dialog's
message, in this tab or any other) only a value of four characters or more is taken out, as for any secret. A failed
step's error has the value taken out. The owner is asked only while the step's ref still holds: when an earlier step of
the batch replaced the page, the step fails as stale without a card.

### Declining and the reply

Decline, the timeout, the end of the session or the daemon no longer waiting for the batch
([withdrawn](./07_sessions-and-permissions.md#prompts)) fails the step in one line
(`The owner declined to enter the value on <origin>.`), and nothing is typed. The reply has one line under its header,
`e8 filled by the owner.`, and a line that only went to `value=<redacted>` is no change. The request never goes to the
daemon, so the agent's thread is not asked; it is the same in T3 threads and direct runs.

### The owner's values

A value the owner entered is kept in a set of its own (`rememberOwnerSecret` in `secret-text.ts`), not as a value of
the tab, because a copy of it can reach any tab: pasted there, or echoed by a page. Every value of four characters or
more in that set is taken out of what every tab reports, as a tab's own values are: its page in a read, `find`, diffs
and the `act` reply; its title and address, in their address forms (`scrubReported`: `tabs list`, `open`, `switch`,
the header of every reply, and a permission prompt's notice to the agent's side, which carries a title or an address only
where [prompts](./07_sessions-and-permissions.md#prompts) say); the page's text a `wait` for text is matched against
([waiting for text](./05_actions.md#waiting-for-text)); a dialog's message and the error of every failed step of an `act` batch (`scrubKnown`:
whatever the step threw, such as an exception the page raised); the reason a page could not be read after a load
(`unread`); the HTML of a picked element; and the result and error of `run_js` (`scrubOwnerValues`: every string and key
of the returned value, in the address forms too, but only where the value is written out whole; the error the script threw
and the description of a result that cannot be returned as JSON also go through `scrubKnown`, for the tab's own values).
A tab outside the tree of openers of the one the owner filled is covered the same way.

A dialog's message is cleaned where the notice is made (`dialogNotice` in `cdp.ts`), as the page wrote it: the tab's own
values and the owner's, the owner's in their address forms too, are taken out of the raw message, and only then is it cut at
300 characters and quoted. A value with a quote, a backslash or a line break, or one the cut would have split, is so found
whole. Every error that quotes the notice is covered by that, including the one `read`, `find` or any other request
fails with when a dialog is open. The error of a request that fails goes through `scrubReported` with no tab, in
`background.ts`, as a last pass: it knows no tab, so it takes out the owner's values only, as written, not in their address
forms and not the values a tab remembered. The messages that quote page text and have a tab are cleaned where they are built
(the places above); the other errors say fixed words or name an origin (a page's host name, which is not
cleaned). None quotes what the agent sent (an option, a field's text, a key's name, an address, a tab id, a scheme):
the pass above would take a value out of it, and the `<redacted>` would tell the agent that its guess is a secret, as a
`wait` for text did before ([what a failed step does not quote](./05_actions.md#what-a-failed-step-does-not-quote)).
That was found by reading the extension's `throw` sites that put text into a message, not proven. Not covered: the
address of a tab the agent moved to an address that holds a secret, shown in the reply header and in `tabs list` with the
value taken out, and the address of an `open` or `goto` in a prompt's notice to the agent's side, with the value taken out
(an agent that guesses a secret as part of an address learns from both whether it is one); and `run_js`, below.

The set lasts until the browser closes: it has no 30-minute limit, and closing the tab the owner filled does not drop
it. It is also written to `chrome.storage.session`, which the browser keeps in memory, not on disk, and only the
extension's own pages and worker can read. The fill waits until the save has ended, or for 2 seconds (`SAVE_WAIT_MS`), before it types the value. A worker
that starts again loads it (`loadOwnerSecrets`) before it answers any request from the agent (`ownerSecretsLoaded` in
`requests.ts`) and before a picked element is cleaned (`element-pick.ts`), so a worker restart does not lose it, where it
loses a tab's own values. Reloading, updating or turning off the extension empties it, as does closing the browser.

Three failures are not reported to anyone. A save that fails, or does not end within 2 seconds, does not stop the fill, and
a worker that restarts before it ends does not have that value; saves run one after another, so one that never ends holds up
the ones after it. A read of session storage that fails when a worker starts is tried once more; if that fails too, the
worker has only the values entered since it started. The next save then reads session storage again (twice at most) and
merges what it finds before it writes, so it never replaces the earlier values with its own; if it cannot read them, it
writes nothing, and the values stay in memory only. Until the stored values are read, the values the owner entered earlier
are not taken out of what the agent sees or checked by the key check below.

The values pages hold never push an owner's value out: they are kept apart and not counted in a tab's or a tree's 400
([which values](#which-values)). The set has no limit of its own, because only the owner adds to it, one value each
time they press Fill, of at most 5,000 characters (`MAX_SECRET_LENGTH` in `secret-fill.ts`), and the matcher follows
each value by its first 256 characters. A value of fewer than four characters is not in the set; it is hidden only on
the line of the field the owner filled, as above.

An owner's value also hides the same text everywhere else for the rest of the browser session (a four-digit code hides
those four digits on every page): a false positive, on purpose.

### Copying the value

A `press` of a key that copies, cuts or selects all is refused while the focus or the selection is on a value the owner
entered. The keys are Control or Meta with A, C, X or Insert (with any other modifiers too), Shift with Delete, and any
key sent with the `copy`, `cut` or `selectAll` editing command (the commands a Meta shortcut carries for macOS). Before
such a key, one call in Backseat Browser's own world of the page (`OWNER_VALUE_IN_FOCUS` in `owner-copy.ts`) checks
whether:

- the focused element, followed through open shadow roots and frames of the same site, is a field the owner filled on
  this document, or holds one (the page's body does, so a select-all with nothing else focused is refused on that
  page);
- the selection of a document the focus is in covers such a field;
- or the focused field's value, the focused element's text or the selection holds one of the owner's values (of four
  characters or more as stored, which is how a value is kept), from any tab, with whitespace and case left aside: the
  value `1 2 3` is stored, and found as `123`. This also covers a field the page replaced
  after the owner filled it, and a field after a worker restart, which forgets which node the owner filled.

When one holds, no key is sent and the step fails with `Copy, cut and select-all keys are refused while the focus or the
selection is on a value the owner entered, so the key was not pressed.`, which names no value. When the check cannot be
made (the page does not answer, or the browser cannot resolve a field the owner filled in that world), the key is refused
too, and the line says so. A field the page has let go of (the browser answers `No node with given id`) is skipped: it
can hold neither the focus nor the selection. While the owner has entered no value in the browser, nothing is checked. A password field already
refuses copy and cut in the browser.

`act` has no other way to select text and copy it: a click is one press and release with a click count of 1, so no
step double-clicks, triple-clicks or drags, and only these keys carry an editing command.

### What it does not cover

Not covered:

- `run_js`, which runs the agent's own code in the page: it can read the field, change the value on the way out (encode
  it, split it), which the scrub of its result does not find, and put it on the clipboard with
  `document.execCommand('copy')` or `navigator.clipboard.writeText` (it runs with a user gesture). A copy pasted into a
  page is then taken out of what that tab reports, as above, but it stays on the operating system's clipboard;
- a screenshot of a field that shows it;
- the value in a form other than the one entered (reformatted or encoded otherwise), and a value of fewer than four
  characters anywhere but its field's line;
- keys that only move the selection (Shift with an arrow, Home or End), which copy nothing, and the context menu that
  Shift+F10 opens: whether key events sent through the debugger can choose its Copy was not checked;
- the owner's values after the browser restarts or the extension is reloaded or updated: the set is empty then;
- the owner's values after a worker restart when session storage could not be read twice, or the earlier save failed or
  did not end within 2 seconds ([the owner's values](#the-owners-values)).

A dialog open when the step comes takes the step as it does any fill, and nobody is asked.

## Redacted fields

The check is in `packages/extension/src/password.ts`, called from `readPage` on the raw tree, before `slimAxNodes`
trims it. Every node that holds a value, and every field the reader prints a value for (textbox, searchbox, combobox,
spinbutton, slider, and a date, time or color input), is checked, whatever its ARIA role: one `DOM.resolveNode` each
into Backseat Browser's own isolated world, so a page cannot change what `type`, `autocomplete` or `getComputedStyle`
answer, then one `Runtime.callFunctionOn` per batch of 25, which also reads the value the field really holds. The
value is removed and the line renders as `value=<redacted>`, with no length, when the field is:

- a password input (the check is the element's `type`, not its role);
- masked by `-webkit-text-security` (a PIN or card number in `type=text`, set on the field or inherited);
- or marked by its `autocomplete` as a secret: `current-password`, `new-password`, `one-time-code`, `cc-number` or
  `cc-csc` (any token of the attribute). This also catches a password field a show-password toggle turned into
  `type=text`, and costs the agent the value of such a field when it is plain text on purpose (decided: safety over
  convenience). **A show-password toggle on a password field that has no `autocomplete` attribute is not covered**:
  once it is `type=text` nothing marks it;
- or one the owner filled for a `fill` with `secret` on the document now shown (see
  [values only the owner enters](#values-only-the-owner-enters)).

A run of password bullets as a value is redacted under any role without asking (a `button`, for one), and a redacted
node loses its children, because the bullets the browser draws for a password are a text child that would show the
length. A field that cannot be checked (the browser could not resolve it, or the batch failed) is redacted too, and
its value is looked for like a secret's; a dialog that opens during the read stops the read instead. When the private
world was destroyed by a navigation, it is made again and the batch asked once more. `slimAxNodes` keeps a node's
value only for the roles the reader prints one for, so no other role's value leaves the extension. The layout snapshot a
read takes to join text ([joining text](./03_reading-pages.md#joining-text)) holds every field's value too; only the ids
of the elements laid out as boxes are kept from it.

A standalone script making the calls of the first version of this check in headless Chromium (median of 5 alternating
runs, Chromium 159, Node 26.12) took 12 ms instead of 9 ms for 30 fields, 80 ms instead of 58 ms for 260, and 0.76 s
instead of 0.57 s for 3,000, against the old `DOM.describeNode` per field, next to 0.5 s, 0.9 s and 4.6 s to fetch the
accessibility trees of those pages (the shipped code was not timed on its own).

`find`, diffs and the `act` reply are built from the same lines, so they show nothing a read does not.

## Names and text that took a hidden value in

The browser puts a field's value into other elements' names, and a page can echo it in its text, so each secret is
followed wherever it can have gone, with the value taken whole from the raw tree before any cut. The analysis
(`redactPasswordValues`) does each step once for the whole page, so what it costs follows the size of the tree and of
the values, not their product.

### Which values

The fields the checks above found, the values of the hidden fields inside what names were built from, and the page's
own list: before the tree is read, one `Runtime.evaluate` in Backseat Browser's world (`COLLECT_SECRETS` in `page.ts`)
lists the value of every input and textarea that is a password input, marked by `autocomplete` or masked, in the
document, open shadow roots and same-origin frames, **hidden fields included whether or not a name was built from
them** (up to 3,000 values, at most 5,000 fields asked about their style, 200,000 elements). A failed call leaves that
list empty and the read goes on. The values seen in a tab are also remembered for it (`rememberSecrets` in
`secret-text.ts`, memory of the extension's worker: 400 values a tab, 30 minutes, dropped when the tab closes or the
worker restarts), so a later read of the same tab, whose form is gone, still hides them. Past 400 the oldest go, and a
value seen again counts as new, so a page that shows hundreds of new values cannot keep a later one out; it can push an
older one out. The values the owner entered are kept apart, for every tab, and never counted here
([the owner's values](#the-owners-values)). A tab with no such value gets
no entry, so tabs without secrets do not push out those of one.

### Where a name came from

Each source of a name that the browser did not set aside carries the nodes it was built from (`relatedNodes` with
`backendDOMNodeId`, under `attributeValue` for `aria-labelledby` and a script's `ariaLabelledByElements` and under
`nativeSourceValue` for `<label for>`). A name built from a hidden field, or from a node that is an ancestor of one in
the tree (a `LabelText`, a shadow host, an ignored wrapper), is cleaned of the values, and becomes `<redacted>` whole
when none is found in it or a node it was built from is not in the tree. A field's own label around it is not part of
its name; a field that names itself is. A name built from content (a button, link, heading, cell or tab around the
field, a `fieldset`'s legend) is treated the same way, for every ancestor of the field that holds it.

### Hidden content

The tree marks hidden, `aria-hidden`, `display:none`, `visibility:hidden` and closed-dialog content as ignored and
gives its nodes no role or value, yet a name built from it still holds what is in it. So the ignored nodes inside any
element some name was built from (up to 1,000 a read, in one walk of the tree) are checked as well. If there are more,
or the check fails, the names built from them are hidden whole, when the page holds a secret or the check failed.

### How a secret travels

A name that took a secret in passes it on the same two ways, to the names above it built from content and to the names
whose sources list it or an element around it. Each node is expanded once (not once per value), so a form of thousands
of fields named by hundreds of buttons costs one pass. A name that had to be hidden whole, because no value could be
found in it, is passed on as unknown: the names above it that are built from content are hidden whole.

### The net

Every value of four characters or more, including the value the field really holds and not only the bullets the tree
shows, is replaced in every name, value, link address and line of text on the page, tied to a field or not, so a path
not modelled cannot print a secret the extension knows. The matcher (`matcher` in `secret-text.ts`) is an Aho-Corasick
automaton: one pass over a text whatever the number of values or how alike they start, case-insensitive (a page that
upper-cases its text is caught), overlapping matches joined into one marker, never inside a marker; a value over 256
characters is found by its first 256 and then hidden as far as the text follows it.

**Text is matched as a stream**: the lines of text of the page in document order are joined with nothing between, as
the reader joins inline text, so a value a page wrote one element per character, or with its first letters in a
`<b>`, is found, and every line it covers loses its part (the first keeps the marker, the rest go empty). This also
joins text across blocks, so two separate lines that together spell a value are hidden too (a rare false positive, on
purpose). The reader does not always join pieces with nothing: it puts a space between boxes side by side and around a
block or flex item ([joining text](./03_reading-pages.md#joining-text)), so `correct` and `horse` in two blocks print as
`correct horse`. A value with whitespace in it is therefore also looked for with its whitespace taken out, in the stream
with its whitespace taken out (`spacedForms` and `bareRanges` in `password.ts`): it is found whether its pieces were
joined with a space, with none, or with both, and every line it covers loses its part, the spaces in it too. The same
characters with other spacing (`correcthorse`) are hidden too, the same kind of false positive. A value that has fewer
than four characters once its whitespace is taken out is only looked for as it is.

A link address is also matched in these forms of a value (`addressForms`): as it is, `encodeURIComponent`,
`encodeURI`, the form encoding a GET form uses (which also encodes `!'()~`), and the last two with `+` for a space; an
address that holds a value another way (a script's own encoding, say) is not matched. A value of fewer than four
characters is replaced only as a whole word and never in plain text, only in names tied to a hidden field (the names
that took a value in, and those around the field that holds it; in a tied name every short value of the page is looked
for, not only its own field's).

### Title and address

The tab's title and address come from the browser, not the tree, and a form that sends a password in its address (a
GET login) puts it in both, in the header of every later reply and in `tabs list`. `scrubReported` takes the tab's
remembered values out of the title and address (in their address forms) in `readPage`, `tabInfo` (`tabs list`, `open`,
`switch`), the dialog branch of `act`, whose dialog message also loses the tab's own values (`dialogNotice`), and the
title and address a permission prompt tells the agent's side (`reportedTab` in `requests.ts`; a tab the session may not
read yet is told by its origin only, see [prompts](./07_sessions-and-permissions.md#prompts)). Both
also take out the values the owner entered, in any tab ([the owner's values](#the-owners-values)).

A form can also be sent into another tab, a new one or one it names (`target="results"`), which puts the values in that
tab's title and address. So the extension keeps each open tab's tree of openers (`opened-tabs.ts`: from
`onCreatedNavigationTarget`, written to `chrome.storage.session` and loaded again when the worker starts, for the tabs
the browser still lists; the browser's `openerTabId` is the tab strip's opener, which it reassigns and clears, so it is
not used) and remembers every value of a tree's tabs once more for the tree (400 values, the oldest going first, 200
trees, dropped when the tree's last tab closes, apart from the tabs' own entries, which a tree never pushes out). A
tab's tree values are taken out of its title and address only, in the address forms above, never out of its page. One
its address holds becomes one of its own (`promoteAddressSecrets`), and a top-frame commit the browser reports as
`form_submit` makes all of the tree's values the tab's own (`noteCommitted`), since a page a form was sent into, by GET
or POST, can echo them.

When `tabs.onReplaced` reports a tab swapped for another (a prerendered page), the new tab joins the old one's tree
before the old one leaves and takes over its own values; if the browser reports the old tab's removal first, its own
values are gone (the order was not checked in a real browser). Each entry keeps the matchers built from its values,
and their address forms, until the values change; finding which tree values an address holds compares the address with
those kept forms.

### Collecting again before a step

Before a `click`, `press`, `select`, `fill` or `type` step, `act` collects the page's secret values again
(`rememberPageSecrets`, about 1 ms on a small form and 12 ms on a page of 3,000 masked fields; the whole collection,
making Backseat Browser's world on a new document included, is given up after 2 s), and before a `scroll`, `hover` or
`wait` only when a field step ran or the document changed since the last collection, so a form the owner or an earlier
step filled after the last read is covered whatever sends it: a click, a key press, or page script a step sets off,
such as a `select` whose change submits.

### The time budget

The steps after the checks run under a time budget of 1.5 s (`budgetMs`). Past it, the analysis stops and every name,
value, link address and line of text that holds a value the extension knows (or a run of two or more password bullets)
is hidden whole, and past a second budget every name built from content or from other nodes is hidden whole. The
fallback never reads a text more than once.

## Measured

Measured with a stub inspector and synthetic trees in the unit tests (Node 26.12, vitest, one run each, tree building
included): 3,000 masked fields in a form with 200 buttons named from it, 0.59 s; groups 500 deep with 20 fields each,
0.15 s; 30 deep with 300 each, 0.10 s. The version before took 29 to 31 s on shapes like those (as a review measured
them, with its own stub). In headless Chromium (`e2e/checks-real-use.mjs`, one run, wall time of the `read` call) the
real 3,000-field, 200-button page read in 3.4 s, 12,083 characters, and `tabs list` answered straight after; the
version before did not answer within 25 s.

## Not covered

Redaction does not cover:

- a show-password toggle on a field with no `autocomplete` attribute (see [redacted fields](#redacted-fields));
- `aria-describedby` (a description is not part of the tree the reader gets, so it never leaves the extension);
- a name or text that holds the value in another form than the field showed it (the match is the value with its
  whitespace collapsed, in any case, with the encoded forms in addresses only);
- a secret that is in none of the ways above a field's value, such as one a script types into plain text or builds
  from other values;
- a field masked another way (a text input drawn as dots by a script or a font), and the bullets a masked field
  outside the value roles draws as text (its length);
- a secret field inside a closed shadow root that no name was built from (the page's list cannot reach it; the checks
  above reach it only through the tree) and fields past the caps above;
- secrets of a tab after the extension's worker restarted or 30 minutes passed (the memory is gone; the tab's address
  from before then shows as the browser reports it), and a tab's or a tree's older values once 400 newer ones came in;
  the values the owner entered are kept apart and last longer ([the owner's values](#the-owners-values));
- a form sent by name into a tab the extension did not see opened (one opened before the extension was running, or
  after the browser restarted, which empties session storage);
- `run_js`, which is the agent's own code (a value the owner entered is taken out of its result only where written whole);
- and a screenshot, which shows what the page draws.

A short value of one tab also hides the same text in the titles and addresses of the other tabs of its tree (a false
positive, on purpose).

[Pick element](./08_side-panel.md#pick-element) and [values only the owner enters](#values-only-the-owner-enters) list
their own gaps.
