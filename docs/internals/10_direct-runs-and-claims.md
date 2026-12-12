# Direct runs and claims

Without T3 Code, the daemon runs Claude Code or Codex itself, one process a turn, with Backseat Browser's tools and no
others. This page covers those runs, how they stop, and the claim codes that hand the owner's tabs to an agent the
panel started, directly or in a T3 thread.

For direct runs and the older routes, the panel asks the extension's service worker, which passes the request over its
link to the daemon (`browser.daemonRequest`, answered with `daemon.reply`). The daemon keeps those conversations in
memory (`packages/server/src/agents/`), so they end when it stops.

## Direct runs

The message goes on stdin, the folder defaults to the home folder, and each turn is one process, continued with the
session id the CLI printed. Images go with a turn as the CLI takes them: Claude Code gets `--input-format stream-json`
and one user message line with the text and a base64 image block per image; Codex gets `--image=<file>` for each,
written to a `0600` file in a private folder under the state folder and removed when the turn ends. The agent gets
Backseat Browser's tools and no others:

### Claude Code

```sh
claude -p [--input-format stream-json] --output-format stream-json --verbose --restricted --setting-sources "" \
  --strict-mcp-config --mcp-config <Backseat Browser only> --tools "" --allowedTools mcp__backseat-browser \
  --permission-mode dontAsk --disable-slash-commands [--model <m>] [--resume <session>]
```

User, project and local settings and their hooks are not loaded, there are no built-in tools, and anything not allowed
is denied without a prompt. The login is untouched. Organization-managed settings still apply, and a `CLAUDE.md` in
the folder is still read as text.

### Codex

```sh
codex exec [resume] --json --skip-git-repo-check --ignore-user-config --ignore-rules --disable <feature>… \
  -c approval_policy="never" -c sandbox_mode="read-only" -c web_search="disabled" \
  -c mcp_servers.backseat-browser.*=… [--image=<file>…] [-m <m>] [<session>] -
```

`$CODEX_HOME/config.toml` is ignored while the login there still works, which also leaves a project's
`.codex/config.toml` untrusted and unapplied. The disabled features are the shell, image viewing, apps, plugins,
hooks, sub-agents, browser and computer use, image generation, goals, memories and web search; `--disable` stops the
run if Codex no longer knows a name. Codex 0.166.0 keeps `unified_exec` on whatever the flag says, and registers no
shell tool while `shell_tool` is off, so `shell_tool` is the setting that removes the shell. The `backseat-browser`
entry sets its command, arguments, enabled state, tool list, approval and a 330-second tool timeout (Backseat Browser
itself waits up to 310). System-level Codex config (`/etc/codex`) still applies. Nothing else in the owner's
`config.toml` applies to these runs except the active custom provider, its model and that one
`[model_providers.<name>]` table (`codex-provider.ts`), passed as `-c` settings with any bearer token or static header
moved to environment variables of the Codex process only, never onto its command line.

## Stopping a run

Direct runs and `t3` commands run in their own process group. A timeout or daemon shutdown sends SIGTERM to the group
and, 5 seconds later, SIGKILL to whatever is left of it, even if the group's first process has already exited. It then
waits for the process to close. The conversation shows as failed with the reason. Once shutdown starts, no new `t3`
command or direct turn is started.

## Claim codes: the owner's tabs

Start shares the current tab, or every tab of its group when the owner made that group (not a session's). The
extension issues a random claim code for those tabs (`claims.ts`, kept in `chrome.storage.session`) and the daemon
only passes it on. A code works once: redeeming it reserves it for one session in a serialized step with the expiry
check, shares all its tabs in one storage write, then deletes it. If that fails, the shares are taken back and the
code can be tried again until it expires; a reservation whose worker stopped lapses after 30 seconds. A code works
only by the route it was issued for, so a direct run's code is refused through the `tabs` tool, and a T3 thread's
code goes only to a session that runs in that thread ([a T3 thread's code](#a-t3-threads-code)).

### A direct run's code

A direct run's code lasts up to an hour. Each turn gets a new one, for the tabs still shared with that conversation: a
tab the owner unshared is left out. The daemon writes it to a `0600` file in a private folder under its state folder
and passes only the path (`backseat-browser mcp --claim-file <path>`). The MCP server reads and deletes the file, and
the daemon removes the folder when the turn ends. The code is never in a command line, an environment variable or the
agent's context. If a claim fails, the conversation shows a warning and the tool call still runs without the tabs. If
the MCP server cannot use the file (missing, readable by others, another owner, not a regular file, or no valid code),
it reports that to the daemon, the conversation shows a warning, and the agent's first browser tool reply says it has
no shared tabs.

### On Windows

Windows has no file modes (Node reports every file as readable by all) and no `O_NOFOLLOW`. There, before it writes
the code, the daemon gives each turn's folder an exact access list: protected from inheritance, with one entry, full
control for the owner's SID from `whoami /user` (`D:P(A;OICI;FA;;;<SID>)`, applied with
`icacls <claims> /restore <file>`). `icacls /inheritance:r` alone is not enough: on the Windows CI runner a new folder
carries SYSTEM, Administrators and the user as entries of its own, not marked inherited. If that fails, the turn does
not start. The MCP server takes the file only when `lstat` shows a regular file (not a link), its real path is `claim`
in a `run-` folder of `claims` under the state folder (`%USERPROFILE%\.local\state\backseat-browser` unless
`XDG_STATE_HOME` is set), and the file it opened has the device and file index `lstat` saw; it skips the mode check.
Elsewhere the checks are unchanged.

### A T3 thread's code

A T3 thread's agent starts its MCP servers from its own config, so the code has to be in its first message, in a line
asking it to call `tabs` with `{"claim": "<code>"}`. That message stays in T3's stored transcript, where another agent
that can read T3's data may find the code before the thread uses it. So a code also names the thread it was sent to
(`claimTabs` and `ClaimStore.reserve` in `claims.ts`):

- **What ties a code to its thread.** The panel ties it right after T3 takes the message (`panel.t3ClaimBind`, kept as
  the grant's conversation `t3:<thread>`); if that fails, the panel withdraws the code. A thread started through the
  daemon's older CLI route is tied to the thread id `t3 thread start` printed. The code still works only once, only
  through the `tabs` tool, and only for 10 minutes.
- **Where threads can be proven (Linux and macOS).** Only a session the daemon proved runs in that same thread can
  redeem the code (how a thread is proven is in [Full access](./09_t3-code.md#full-access)). If the panel has not tied
  the code yet, the redemption waits up to 10 seconds for it. A session proven to run in another thread is refused
  ("This claim code was sent to another T3 thread…"), and a session with no proven thread is refused before the code is
  looked at ("…could not confirm that this session runs in that thread…"). A refused attempt leaves the code valid for
  the thread.
- **Where no thread can be proven (Windows, and any platform other than Linux and macOS, as
  `chrome.runtime.getPlatformInfo` reports it).** A session with no proven thread may redeem the code, and gets its
  tabs with none of their origins approved, so its first read or action on each asks the owner, and the prompt names
  the session's MCP client, not the thread. It never gets the thread's Full access, which needs a proven thread. A
  session proven to run in another thread is still refused. When the browser cannot say which platform it is on, the
  Linux and macOS rule applies.

Not covered: on Windows, a session that reads the code before the thread redeems it gets the tabs instead, and the
thread then gets "Unknown claim code". The owner sees that session's own name on its prompts, and can take the tab
back from the thread's view with Remove. A site the owner set to `read` or `allow` is not asked about for that
session, as for any session that holds a tab of that site. On Linux and macOS, a program running as the owner that
starts a process under T3's server with the thread's `T3CODE_THREAD_ID` passes as that thread, which is outside the
[trust model](./06_secrets-and-redaction.md#trust-model).

If the provider restarts, the new session has no tabs until the owner shares one from the Threads screen.

### In the panel

The panel hides the claim line and replaces any code of the conversation in replies, titles and errors.

Each conversation's view lists the tabs it holds, each with a Remove button, and says which tabs the next message will
share. Remove works between direct turns, when no session is connected: the tab leaves the conversation's later codes
and any of its sessions still connected.

### What the claiming session gets

The session that claims gets the tabs shared as the panel's "Share current tab" does: a tab still on the origin it
showed at start is shared with that origin approved, and a tab that moved is shared unapproved. A session with no
proven thread that redeems a T3 thread's code (only possible where no thread can be proven) gets every tab unapproved. Every prompt, site
setting and check in [sessions and permissions](./07_sessions-and-permissions.md) still applies, and the owner can
unshare from the Threads screen or the conversation's view. A code the extension did not issue is refused.
