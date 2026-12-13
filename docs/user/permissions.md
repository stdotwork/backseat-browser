# Permissions and tab sharing

An agent can use only the tabs it opened itself or the tabs you share with it, and on each site it asks you before it
reads, opens, acts or runs a script, unless you have allowed that site.

## Which tabs an agent can use

- **Tabs it opens.** Each agent session gets its own tab group, and the tabs it opens go into that group, behind the
  tab you are on. A tab that one of its pages opens (a link with `target="_blank"` or a popup, say) joins the same
  group, but with no approval: the agent asks before it reads it.
- **Tabs you share.** An agent cannot see your other tabs until you share one:
  - On the new-thread screen, the chip above the message box shows the tab the next message shares: the panel's own
    tab, or the whole tab group if you made that group.
  - In a T3 Code thread, **Share this tab** adds the panel's tab to the next message. A direct run keeps the tabs it
    started with. A tab the thread already holds is shown filled, and its × button takes it back from the thread;
    one waiting for the next message is outlined.
  - On the Threads screen, **Using the browser** lists every connected agent session, with how many of your tabs are
    shared with it and a button that shares or stops sharing the current tab with it. A green dot on the Threads
    button means at least one session is connected.

A group you see collapsed in your tab strip belongs to an agent you started outside the panel (from your own terminal,
say). Threads started from the panel get an expanded group. Agents work in their tabs in the background either way.

Every tool refuses browser pages and other extensions' pages: `chrome:`, `brave:`, `edge:`, `devtools:`,
`chrome-extension:` and `view-source:` addresses, the Chrome Web Store, and anything that is not `http` or `https`.
The panel does not offer to share such a tab either.

## Site settings

Each site (an origin, such as `https://shop.example`) has one of three settings:

| Setting | In Settings → Sites | What agents may do without asking |
| --- | --- | --- |
| `ask` (default) | Ask | Nothing. They ask before reading, opening, acting and running JavaScript. |
| `read` | Reading | Read the site and take screenshots. Opening, acting and JavaScript still ask. |
| `allow` | Everything | Read, open, act and run JavaScript. |

**Settings → Sites** lists the site of the panel's tab and every site you gave a setting, and lets you change each
one. A site on `ask` is not listed unless it is the panel's tab, since it is the same as a site never seen.

## Prompts

When an agent needs your answer, a card shows in the side panel. It says which agent asks, what it wants to do (for
example `click “Add to cart”`), on which site and in which tab. A card for another tab has a **Go to tab** button.
If no side panel is in view (the panel is closed, or you are in another window or app), the browser also shows a
system notification, with the site in its title; clicking it takes you to the tab and opens the panel. If that tab has
been closed, it takes you to the last-used normal (non-popup) window instead; if that window is incognito, or no window
can be brought forward, nothing comes forward and the notification stays. **Settings → General → Notify me when an agent is waiting** turns these off.

| Answer | What it allows |
| --- | --- |
| **Allow once** (Enter) | This one request. |
| **Decline** (Escape) | Nothing; the agent's call fails. |
| **More → Always allow reading on this site** | Sets the site to `read` (on a read prompt). |
| **More → Always allow everything on this site** | Sets the site to `allow` (on an open, act or JavaScript prompt). |
| **More → Manage sites** | Opens Settings → Sites. |

Enter and Escape answer only the card that shows their keys, and only when you are not typing in a text box. A card's
buttons do nothing for half a second after it appears or moves, so a click meant for something else does not answer
it. A prompt you leave unanswered for 60 seconds is declined. If the agent stops waiting first (its app cancelled the
call), the card goes away and nothing more is sent to the page for that call (see
[troubleshooting](./troubleshooting.md#a-call-waits-then-fails)). One session can have at most three prompts waiting.

Some agents also show the question in their own thread (clients that support MCP form questions). The first answer
counts. An answer there allows only that one request; site-wide settings are made only in the side panel.

An Allow given in the agent's app counts as yours. Backseat Browser cannot tell who pressed it, and it trusts the app, which
is your own program, to show the question to you. If you would rather answer only in the side panel, turn off **Settings →
General → Answer prompts in the agent's chat**. Then the agent's app is not asked, and an answer from it, an Allow or a
Decline, does nothing. A question the app already showed stays there until the prompt ends, and answering it does
nothing either. The setting does not change T3 Code's Full access (below).

## What an approval covers

Once a session may use a tab on a site (it opened the tab, you shared it, or you allowed a request there), it can
read that tab and take screenshots without asking again while the tab stays on that site. Clicking, typing and
JavaScript ask every time, unless the site is set to `allow`: **Allow once** covers one call, which can be a batch of
several steps.

When the tab moves to another site, the agent asks again before it reads the new site. Tabs that a session's tab
opens start with no approval either. Until then it sees only the
site's origin and `[needs approval]` in its tab list, not the title or address.

An approval belongs to one session. When an agent's session ends (the helper restarted, for example), its tab group,
approvals and shared tabs are forgotten. The agent is told so on its next call, and opens tabs or asks you to share one
again.

## "I'm using this tab"

When an agent holds the panel's tab, the chips end in **I'm using this tab**. Press it while you work in that tab
yourself. Until you press **Hand back**, agents cannot click, type, run scripts, move the tab to another address or
close it; a batch of steps that is already running stops at its next step. They can still read the tab and take
screenshots.

## T3 Code's Full access

In a T3 Code thread whose permission mode is **Full access**, Backseat Browser does not ask: the request goes through
as if you had allowed it once. It checks with T3 Code that the thread is still in Full access for each request, so
changing the mode takes effect within about two seconds. Full access sets no site setting and leaves no approval
behind. Settings → Sites lists the last requests it let through.

On Linux and macOS this works for any agent that Backseat Browser can trace to a T3 Code thread. An agent started in a
T3 Code terminal counts as that thread. On Windows it works only for threads started from the side panel: when such a
thread's agent first asks for the tab you shared, the side panel asks "Is “<agent>” (session <id>) the T3 thread
“<title>”?". The agent is named as it named itself, always in quotes, so a program calling itself `claude-code` reads
“claude-code”, and the session id (eight letters and digits) tells two agents of the same name apart. Answer Yes only
if you started that agent from that thread; Yes holds until the agent disconnects. No refuses it, and the thread can
still take the tab. While you are asked, any other agent that presents the same code is refused. If you shared tabs
in two messages to the thread before either was taken, each message's code can bring its own question, so check the
session id on each. A T3 thread started outside the panel gets the normal prompts. Threads that the panel runs directly, and every other agent, get the
normal prompts.

How these checks work is in [sessions and permissions](../internals/07_sessions-and-permissions.md) and
[T3 Code](../internals/09_t3-code.md#full-access).
