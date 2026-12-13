# T3 Code

When T3 Code runs on the machine, the side panel connects to it as a T3 client and T3 starts and runs every thread.
This page covers how the panel connects, which requests to T3 are checked and which are not, how `t3` is found, the
older CLI route, and how T3's Full access answers browser prompts.

## The panel's T3 session

While T3 runs on this machine and the panel holds no session, the new-thread screen shows one row, "T3 Code is
running", with Connect (Settings → Connections has the same button).

Every Connect goes through `connectT3` in `lib/t3-connect.ts`. The panel also connects by itself, with no click
(`CONNECT_T3_BY_ITSELF`, on, owner's decision): once per panel page, when the helper reports T3 running and the panel
holds no session and is not connecting. A failed pairing is not tried again in that page, and the panel's own attempt
shows no error: the row stays the plain Connect row (`failureNote`), no banner, no loop; the error text shows only
when the owner clicks Connect and that fails. A Disconnect holds until the panel is opened again. It is the same
`t3.pair` as the click, so the daemon's process check applies to it unchanged, and with T3 stopped, missing or not
checked it does nothing. Where Connect is unavailable (platforms other than Linux, macOS and Windows) the one attempt
fails quietly and the row stays as it is.

Connect signs a DPoP proof and calls the daemon's `t3.pair`. The daemon checks that the recorded T3 process owns the
listener, mints a five-minute pairing credential with `t3 auth pairing create`, and spends it at T3's `/oauth/token`
itself, so the credential never reaches the extension. The result is a DPoP-bound session with T3's default client
scopes, the same access T3's own apps get. The signing key is non-extractable and stays in the extension's IndexedDB;
the token is in `chrome.storage.local`, renewed by T3 for up to 30 days. Renewal and WebSocket tickets go through the
daemon's `t3.session`, which sends them with `confirmedFetch` and sends nothing when T3 now runs at another address
than the stored one; the panel then asks the owner to connect again. Those requests are checked on Linux, macOS and
Windows, as `confirmedFetch` is, and Connect is unavailable on other platforms.

## What is not checked: the WebSocket

The browser opens the panel's one socket to T3's `/ws` (`entrypoints/sidepanel/lib/t3-rpc.ts`, `t3-client.ts`), so no
process check covers it. A process that took T3's port between the ticket request and the socket could receive that
ticket and its one-use proof, and whatever the panel sends on the socket. The same holds for the two other connections
the browser opens to T3: an attachment upload and the voice socket ([dictation](./08_side-panel.md#dictation)).
Disconnect drops the session and revokes it through `t3.unpair`. The `t3 thread` polling below remains in the daemon,
but the panel no longer uses it.

## Every request to T3 is checked

The address comes from `<T3 home>/userdata/server-runtime.json` (only `origin`, `pid` and `startedAt`; its server must
be alive, and the address a loopback `http` one). Every request opens its own connection and is sent on it only after
the OS confirms that the recorded pid accepted that connection and that the process did not start after T3's
`startedAt` (`t3-connection.ts`):

- **Linux**: `/proc/net/tcp{,6}` and `/proc/<pid>/fd` confirm the recorded pid holds the accepted socket; `/proc/stat`
  and `/proc/<pid>/stat` give the process start time rounded down by at most 1.01 s and never after the real start.
- **macOS**: `/usr/sbin/lsof -nP -a -p <pid> -iTCP -sTCP:ESTABLISHED -Fn` confirms the recorded pid holds the
  established connection; `/bin/ps -o lstart= -p <pid>` (run with `LC_ALL=C` and `TZ=UTC`) gives the process start time
  rounded down to whole seconds (at most 1.0 s early and never after the real start).
- **Windows**: `%SystemRoot%\System32\netstat.exe -ano -p TCP` (or `-p TCPv6` for IPv6) confirms the recorded pid owns
  the connection regardless of Windows display language; PowerShell `(Get-Process -Id <pid>).StartTime` gives the UTC
  start time with sub-millisecond precision.

The start-time comparison has no extra tolerance: on Linux and macOS the reported start time is rounded down (by at most
1.01 s on Linux and 1.0 s on macOS), so a process started less than that after the record can still pass, and a forward
wall-clock step after T3 started can refuse T3 until it restarts. A backward wall-clock step makes processes look as if
they started earlier, so a process that reused T3's recorded pid could pass the start-time check; it still has to hold
the accepted connection, and programs running as the owner are outside Backseat Browser's trust model anyway. On any
other platform, or whenever a lookup fails, Backseat Browser fails closed and sends nothing.

## Finding `t3`

`BACKSEAT_BROWSER_T3` when set (and then only it), else `t3` on PATH or in the usual install folders, else the
launchers listed in `<T3 home>/runtime/launchers`, else `<T3 home>/runtime/bin/t3`, else the desktop app's launcher
`<T3 home>/bin/t3`, else the newest fully installed `<T3 home>/runtime/versions/<version>/t3`; the T3 home is
`T3CODE_HOME` or `~/.t3`. Whether T3 is running comes from `t3 thread list --json --project /`: a running server
answers that no project matches, a stopped one that it is not running. The panel shows "not found" or "not running"
and then offers the direct runs.

## T3 Code threads through the CLI (older route)

The panel no longer uses this route; the daemon still has it.

The daemon runs `t3 thread start --json [--provider <instance> --model <slug>] <project> -`,
`t3 thread send --json <thread> -` and `t3 thread show --json --messages 20 <thread>`, with the message on stdin, and
polls `show` every 3 seconds until the run it started reaches a terminal status. A run waiting on an answer stays
followed, polled less often up to every 30 seconds. `idle` and `completed` show as done; `failed`, `interrupted`,
`cancelled` and `rolled_back` show as failed with a fixed sentence for that status, because `t3 thread show --json`
prints no failure reason (the reason stays in T3 Code); a status Backseat Browser does not know stays followed. After
6 hours Backseat Browser stops following and shows that as a failure, though the thread may still be running in T3.
Each `t3 thread` command signs in to T3 for a moment, so the panel checks T3's state at most once a minute unless the
owner reopens the panel. The project is a T3 project id or a folder inside one; provider and model are optional (both
or neither). The `t3` CLI has no command that lists projects, providers or models, so on this route they are given as
text.

## The older T3 sign-in is gone

Backseat Browser used to sign in to T3's `/mcp` for its project and model lists and keep a read-only token in
`t3-credential.json`. When the daemon starts it deletes that file and any temporary copy of it
(`agents/stale-t3-credential.ts`). T3 offers a client no way to revoke itself, so such a grant stays listed in T3's
Settings → Sharing & access until it expires, at most 30 days after it was made.

## Full access

T3's Full access counts as yes for a browser request only while T3 itself confirms it (`t3-full-access.ts`), for any
T3 thread, started from the panel or not. T3 sets `T3CODE_THREAD_ID` for the provider processes of a thread, and the
MCP servers they start inherit it. When an MCP server registers it sends its pid, and the daemon accepts its thread
(`agents/t3-thread-identity.ts`) only if that process holds the connection's socket, carries exactly one valid id, and
its parent chain reaches the T3 server recorded in `server-runtime.json` (not started after its record) without
passing through the daemon and without any process naming a different thread. A process with no id does not break the
chain, because Codex's shared app-server has none. So a command an agent starts with another thread's id is refused,
since its own shell names the real one, and a direct run from the panel never counts.

- **Linux**: reads `/proc/<pid>/environ`, `/proc/<pid>/stat`, `/proc/<pid>/fd` and `/proc/net/tcp{,6}`.
- **macOS**: uses `/usr/sbin/lsof` for the peer socket, `/bin/ps -o ppid=` for parents, `/bin/ps -o lstart=` for T3's
  start time, and `/bin/ps eww -o command=` (stripping the command line from `ps ww -o command=`) for each process's
  environment; fails closed if any process's environment cannot be read.
- **Windows**: Windows does not expose another process's environment block without native memory reading
  (`ReadProcessMemory` on the target's PEB), so `t3ThreadOfPeer` fails closed and returns no proven thread. Instead,
  when a session presents a T3 thread's claim code, the owner confirms once in the side panel whether it is that
  thread; a Yes binds the session to the thread for its life, and the thread then counts for it as a proven one does
  (`sessionThread`; [a T3 thread's code](./10_direct-runs-and-claims.md#a-t3-threads-code)). So on Windows Full access
  answers prompts for a thread the panel started, once the owner confirmed its session, and a T3 thread started outside
  the panel, which has no claim code, gets the normal prompts.

Anything else, and any platform other than Linux and macOS, means no proven thread and normal prompts, unless the owner
confirmed the session as above.

This widens what Full access reaches. A process in a T3 terminal also carries that thread's id, so an agent the owner
starts there counts as that thread. The check stops a mislabelled command, not a program running as the owner that
rewrites its own environment, which is outside Backseat Browser's trust model as before. It names the thread only; the
mode is still T3's answer per request.

### How the mode is confirmed

When a request needs a prompt, the extension asks the daemon, which runs
`t3 thread show --json --messages 0 <threadId>` for the session's proven thread and every thread its claims are bound
to; that works with the side panel closed. If each of them reports `full-access`, the request goes through with no
card, writes no site setting and is listed in `autoAllowed`.

A session with no proven thread never counts, whatever claims it holds: a claim names the thread its code was sent
to, not the session that presented it. Where no thread can be proven, a thread the owner confirmed for the session in
the side panel takes the proven thread's place, and only one session at a time is confirmed per thread. A session holding a direct run's grant never counts either, and a claim not
bound yet adds no thread. A claim of a thread started through the daemon's older CLI route adds the thread its code was
sent to: its grant's conversation is the daemon's own id, and the thread is stored beside it (`threadOf` in
`claims.ts`).

A yes counts for two seconds on a monotonic clock from when its read started, and a request is allowed only at a
moment when every thread the session holds has such a yes; a thread that lapsed while another answered is read again.
So after any of its threads leaves Full access, a session's request can pass for at most two seconds, and a late
answer never allows the request waiting on it. A request waits at most five seconds for all of them to be live
together, then prompts.

Requests share one read per thread until that read is five seconds old; after that the next request starts a fresh
`t3` command, and an abandoned read that answers later cannot overwrite a newer answer. The daemon ends a stuck
command after 30 seconds, so a hung T3 can hold about seven of them per thread while requests keep arriving.

### What a pass leaves behind

A pass from Full access records no origin approval, so reads, screenshots and the title in `tabs` follow the live mode
too, and the tab shows `[needs approval]` again once the thread leaves it. An Allow once still records its approval
for the tab. No proven or confirmed thread, a direct run's claim, another mode, a stopped T3 or no answer within five
seconds all mean a normal prompt. Every other check still runs. Withdrawing a claim no thread was bound to also takes
back the tabs an agent got through it (only a direct run's session can hold such a claim: a T3 thread's code is
redeemed only once it is tied to its thread).
