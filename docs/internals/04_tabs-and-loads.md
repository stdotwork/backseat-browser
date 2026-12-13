# Tabs and loads

Which tab a call uses, how `tabs` moves a tab, and what a load replies. Opening a tab asks the owner first; that
prompt and the session's tab group are in [sessions and permissions](./07_sessions-and-permissions.md).

## The current tab

A call that names no tab uses the session's current tab, marked `[current]`: the last it opened, switched to or was
handed by the owner, else the tab in front, else its first. The owner moving between tabs does not change it, so an
action cannot land on a tab the agent did not mean.

## Moving a tab

`tabs` also moves a tab: `goto` with a `url`, `back`, `forward` and `reload`. `goto` asks like `open` does. `back`,
`forward` and `reload` revisit a page the tab has shown, so they ask only for an origin the session holds no approval
for on that tab. The browser's reload resends a form's POST without asking, so unless the debugger saw the document
come from a GET, `reload` fetches the address with a new GET (`location.replace`, which keeps the history).

## What a load replies

A load (`open`, `goto`, `back`, `forward`, `reload`) replies with the page as `read` would show it, header first
(`Opened tab <id> [current]: <title> — <url>`, with `Redirected from <origin>.` under it when a redirect landed on an
origin the session may read), and that reply is the tab's diff baseline for the MCP server process, as a `read` is;
with `find` it replies with the matching lines instead.

### Pages too long for a load

A page whose view is over `LOAD_REPLY_MAX` (4,000 characters, `page.ts`) is left out of a load's reply, which says how
long it is and sets no baseline: agents send a `read` (or a `find`) in the same turn as the load, before they see its
reply, and that read then gets the page once. So a load without `find` first asks the page how much text it shows
(`innerText`, `pageTextLength` in `settle.ts`), and a page with more than `LOAD_REPLY_MAX` characters of it is not
read for the load at all (`skipReadOver` and `textLength` in the protocol); the reply says how much text it has.

### A `full` read right after

A `read` with `full` right after a load's or an `act`'s reply that showed the whole page (within 5 seconds,
`REPEAT_MS`), with nothing changed, says so in one line instead of sending it again (once; the next one is whole). It
does so only when the reply it would send is the very one the agent got: after an outline, a diff, or an `act` reply
cut short to leave room for the tabs it opened, `full` sends the whole view.

### When the page is read

The extension reads the page in the same request (`describeLanding` in `requests.ts`) as soon as the new document has
loaded and drawn its first frames, without waiting for it to go quiet. If the page moved while it was read (its
content, layout or document per `settleSnapshot`, not only its network traffic) and that read ended within
`LOAD_REREAD_MS` (100 ms), it is read once more after the first read ended, and that read is the answer; a page that
never stops moving costs at most that and one more read. A move within the same document (a fragment) or a dialog that
opened on load is read once.

### Which pages a load may read

A load reads the page only where a `read` would pass without a prompt: the origin the load was approved for, or one
the session already holds on that tab or the owner lets it read. A load that went through on T3's Full access carries
the page only if T3 still confirms the mode once the page was read; otherwise the reply says to read the tab. A
redirect to any other origin replies as before, with the origin only and how to ask; a page that could not be read (a
dialog opened on load, say) replies with the tab and the reason.

## `read` with a url

`read` with a `url` never moves or reloads a tab. A tab of the session already at that address (the fragment aside;
only the tab it names, when it names one), whose page the session may read without a prompt, is read as any `read`
reads it (a diff when there is a baseline) and becomes the current tab. Otherwise the address opens in a new tab
behind the owner's, asking as `open` does, and the reply is that load's (`tabs.open` with `reuse` in the protocol). A
tab the session may not read yet does not count, so which prompt comes up says nothing about where that tab is. A
`ref` does not go with a `url`. Moving a tab is left to `tabs goto`. A `goto` that names no tab, in a session with no
tab, opens one (`opened` in the result), asking as `open` does, so `read {url}` and `tabs goto` work from an empty
session; every other tool says in one line how to get a tab (`NO_TAB_MESSAGE` in the protocol package).

## An http address upgraded to https

Chromium upgrades an `http:` address to `https:` before it sends anything, and when the https site does not answer
within about 5 s or resets the connection the load fails as `net::ERR_BLOCKED_BY_CLIENT` and the tab is left on its
error page, which reads as if something blocked it. A load of an `http:` address that fails that way (`open`, `goto`,
`back`, `forward`, `reload`, and an `act` step that followed a link) says so in one sentence: `Could not load
<address>: the browser upgraded the address to https and the https site did not answer.` (`loadFailure` in `tabs.ts`). For
`open` and `goto`, whose address the agent sent, it says `the address` where the others name it, so an error does not
confirm a guess at a secret ([what a failed step does not quote](./05_actions.md#what-a-failed-step-does-not-quote)).
`goto` and `open` read it from `Page.navigate`'s reply; the others have no reply that carries it, so `cdp.ts` notes a
top frame that ended on the browser's error page after a document request failed as blocked (`blockedLoadSince`). An
extension that blocks requests gives the same error and gets the same sentence, because the browser does not tell them
apart. Any other failure keeps the browser's own error text, and a failed `back`, `forward` or `reload` of another
kind still reports nothing.
