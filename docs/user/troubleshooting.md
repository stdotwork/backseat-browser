# Troubleshooting

The side panel's setup card, and **Settings → General → Connections → Helper**, show what the connection to the
helper last ran into and what to do about it. The common cases:

## See what is installed and connected

`backseat-browser status` says in a few lines which helper is installed, whether its background program is running and is
the same version, which browsers are connected, and for each agent whether Backseat Browser is added and when a session
from it last connected. Run the installed helper's launcher with `status` (the same launcher as in
[uninstall](./install.md#uninstall)), for example on Linux:

```sh
~/.local/share/backseat-browser/backseat-browser status
```

On macOS and Windows the launcher is in the helper folder, as [uninstall](./install.md#uninstall) says. From a clone,
`node packages/helper/dist/cli.js status` does the same, and once the package is on npm so does
`npx backseat-browser@latest status`. It only reads: it changes nothing, starts nothing and runs no agent. It exits 1
when the helper is not installed. `status --json` prints the same as one JSON object; paste either into an issue (they
hold the helper folder's path, browser names and tab counts, and no tokens).

## The panel says the helper is missing

Install the helper as [install](./install.md#2-install-the-helper) describes (the panel shows the test build's
command; from a clone, `node packages/helper/dist/cli.js setup` does the same). The panel checks again every few
seconds and needs no reload. If the shell says `npx` or `node` is not found, install Node.js 20 or newer from
<https://nodejs.org>. The macOS and Linux test command also needs `curl` and `tar`; the Windows PowerShell one needs `tar.exe`.

## The helper is not registered, or registered for another extension

Run `setup` again so it registers the helper for this browser. If the browser runs with its own
`--user-data-dir`, pass that folder to `setup` (see [install](./install.md#a-browser-with-its-own-profile-folder)).
If `setup` says it found no browser, name it with `--browser`.

## The helper or the extension is behind

The two must speak the same protocol version, and the panel says which one is older. If it is the helper, run
`setup` again; no reload is needed. If it is the extension, update or reload it on the browser's extensions page.

A helper that is only one release behind still works, so the panel does not refuse it. Open **Settings → General →
Connections** and look at the Helper row: it says "Running, version …", and when that version is older than the
extension, it shows the command to run. When the helper is newer than the extension, it says to reload or update the
extension. A development build or a helper from before this check shows no version and no note.

## After a rebuild, the panel closes or says it is still an old build

The panel reloads the extension by itself once when its build differs from the extension's background worker. If it
still says it is an old build, reload the extension on the extensions page.

## An agent says no browser is connected

Run `status` ([above](#see-what-is-installed-and-connected)). "No browser connected" with the background program not
running means the browser is closed or the extension is off: open the browser with the extension turned on, since the
browser starts the helper by itself. If the agent still says so, open the side panel to see the helper's state. If
`status` or the message says the extension was refused, the helper and the extension are out of step: see above.

## An agent does not have the browser tools

Run `status` ([above](#see-what-is-installed-and-connected)): it prints one line for each agent it found, with the same
states as **Settings → General → Connections** (below). Or open **Settings → General → Connections** and find the agent
under "Your own agents":

- **Add** (`status`: "found, not added"): Backseat Browser is not in that agent's config yet. Press Add, or run `setup` again.
- **Added. Restart … to use this browser** (`status`: "added, no session since; restart …"): the entry is there, but no session from that agent has connected since.
  Agents read their MCP servers when a session starts, so quit the agent and start a new session; a session that was
  already running keeps the tools it started with. In T3 Code, start a new thread.
- **Sessions you start in … can use this browser**, with Ready (`status`: "added by an older setup"): the entry is there, but an older `setup` wrote it
  without the agent's name, so Backseat Browser cannot tell whether a session from that agent has connected. It
  may work already. To see when a session connects, run `setup` again: it rewrites the entry with the agent's name, and
  the row then shows one of the other lines.
- **Connected … ago** (`status`: "added, connected … ago"): a session from that agent started Backseat Browser at that time. If the agent you are talking
  to has no browser tools, it is an older session, or it was started some other way (another config folder, another profile); start a
  new one.

An agent that is not listed is not one `setup` knows. Add the configuration from "Use with any MCP client" to it
yourself, as [install](./install.md#any-other-mcp-client) describes.

## An agent says the earlier session ended

The helper restarted, so the agent's tab group, approvals and shared tabs are gone. It can open tabs again, or you can
share one from the panel.

## A page cannot be read

Browser pages (`chrome:` and the like), other extensions' pages, `view-source:` addresses and the Chrome Web Store are
refused by every tool, and the panel does not offer to share them.

## "The browser upgraded the address to https and the https site did not answer"

The browser tries `https` before it loads an `http` address, and the load fails when the site does not answer on
`https` in time. The browser does this, not Backseat Browser. An extension that blocks requests gives the same error,
because the browser reports both the same way.

## A call waits, then fails

A prompt was declined, or waited too long: a card you leave for 60 seconds is declined, and the agent's call fails
with it. The agent waits for the card as long as it is up. When the agent stops waiting first (its app cancelled the
call), the card goes away and Backseat Browser sends the page nothing more for that call. Only what it had already sent
goes ahead: a click, a key, typed text or a script already under way is not undone. Let the agent call again. The
extension's toolbar badge shows how many prompts are waiting; a card for another tab has a **Go to tab** button.

This needs the helper and the extension from the same build. With an older one of either, a read, a screenshot,
opening or moving a tab, or a script still gives up after 30 seconds while its card stays up, and an answer after that
runs without the agent seeing the result.

## "The click on e5 did not land"

Another program connected to the browser's debugger, such as a screen recorder or a test tool, is taking screenshots of
that tab with a device scale factor other than the screen's. While each screenshot is taken, Chromium sends clicks
from other debugger clients to the wrong place on the page. Backseat Browser holds such a click back, so nothing else
on the page is pressed, and tries again for 2 seconds before it gives up with this error. Stop the other program's
screenshots, then let the agent try again. When part of the click had already reached the page, the error says it
"reached it only in part" and the click is not tried again, because the page may have acted on that part.

## Which version do I have?

The helper: the Helper row in **Settings → General → Connections** says "Running, version …", or `status` prints it. The extension:
its version is on the browser's extensions page. You can also run the helper's launcher with `--version` (on Linux, `~/.local/share/backseat-browser/backseat-browser --version`; on Windows, `backseat-browser.cmd --version` in `%LOCALAPPDATA%\Backseat Browser`),
or look at `install.json` in the [helper folder](./install.md#2-install-the-helper).

Still stuck? [Open an issue](https://github.com/stdotwork/backseat-browser/issues/new/choose) with the browser, system,
the output of `status` and the panel's message. Do not post passwords or private page content.
