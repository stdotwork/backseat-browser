# Glossary

The words the other pages use, each with the page that says more.

## Parts

| Term | Meaning |
| --- | --- |
| Owner | The person whose browser it is. They answer prompts and share tabs in the side panel. |
| Extension | The Manifest V3 Chromium extension: its service worker and the side panel. See [architecture](./01_architecture.md). |
| Service worker, worker | The extension's background script. It holds the link to the daemon, site settings, approvals and claims. |
| Side panel, panel | The extension's panel, one per tab it was opened on. See [side panel](./08_side-panel.md). |
| Helper | The `backseat-browser` program the owner installs with `setup`: daemon, native host and MCP server in one bundled file. See [installing the helper](./02_installing-the-helper.md). |
| Native host | `backseat-browser native-host`, which the browser starts through native messaging. It passes the extension its token, and the browser starts the daemon through it. |
| Daemon | `backseat-browser daemon`, on `127.0.0.1:8765` by default. It holds sessions, builds the text of reads and runs direct runs and `t3` commands. |
| MCP server | `backseat-browser mcp`, the stdio server an agent starts. It serves the tools and keeps diff baselines for its process. |
| Build ID | `BUILD_ID`, set per build, so the panel can tell an old service worker from a new one. See [architecture](./01_architecture.md#panel-and-worker-builds). |

## Tabs and permissions

| Term | Meaning |
| --- | --- |
| Session | One MCP server's registration with the daemon, bound to the control connection that registered it. It ends when that connection closes. See [sessions and permissions](./07_sessions-and-permissions.md). |
| Session tab group | The Chromium tab group a session's tabs go into. Created collapsed unless the session was started from the panel. |
| Shared tab | A tab the owner gave a session from the side panel, or through a claim code. |
| Current tab | The tab a call that names no tab uses, marked `[current]`. See [tabs and loads](./04_tabs-and-loads.md#the-current-tab). |
| Site setting | Per HTTP(S) origin: `ask` (default), `read` or `allow`. |
| Approval | An origin a session may use on one tab, recorded when the owner allows a prompt for it or shares the tab. A commit to another origin clears it. |
| Prompt | A card in the side panel (and, where the client supports it, a question in the agent's thread) asking the owner to allow one request. |
| Owner's mark | "I'm using this tab": while it is on, agents can read the tab but not act on it or move it. |
| Restricted page | A page every tool refuses: `chrome:` and the other browser pages, the Chrome Web Store, anything not HTTP(S). |

## Reading and acting

| Term | Meaning |
| --- | --- |
| Ref | An element's id in a read, such as `e12`, stable until the tab's document is replaced. See [reading pages](./03_reading-pages.md). |
| View | The lines a read prints. The default view holds elements, headings and the page's text. |
| Text budget | The 4,000 characters of page text a default view may hold (`TEXT_BUDGET`). |
| Folded group | A long list of links or buttons printed as one line with its count and first names. |
| Outline | What a read sends instead of the view of a long page. |
| Baseline, diff | The last view an MCP server process got for a tab, and the changed lines a later read sends against it. |
| Load | `tabs open`, `goto`, `back`, `forward` or `reload`, whose reply carries the page. See [tabs and loads](./04_tabs-and-loads.md). |
| Batch | The steps of one `act` call. See [actions](./05_actions.md). |
| Settle | Waiting until network, DOM and layout activity stays quiet for 150 ms. |
| Secret | A value the extension redacts: a password or masked field's value, or one marked secret by `autocomplete`. See [secrets and redaction](./06_secrets-and-redaction.md). |
| Owner-entered value | A `fill` step with `secret`: the owner types the value in the panel and the agent never sees it. |

## Agents and T3 Code

| Term | Meaning |
| --- | --- |
| T3 thread | A T3 Code conversation. With T3 connected, the panel is a T3 client. See [T3 Code](./09_t3-code.md). |
| Direct run | Claude Code or Codex run by the daemon without T3, one process a turn. See [direct runs and claims](./10_direct-runs-and-claims.md). |
| Claim code | A one-use random code the extension issues for the tabs a panel-started agent gets. A T3 thread's code goes only to a session proven to run in that thread, where threads can be proven, and elsewhere (Windows) to a session the owner confirmed in the side panel is that thread. See [direct runs and claims](./10_direct-runs-and-claims.md#a-t3-threads-code). |
| Full access | T3's runtime mode. While T3 confirms it for the session's threads, a request that would prompt goes through. See [T3 Code](./09_t3-code.md#full-access). |
| Proven thread | The T3 thread the daemon checked an MCP server runs for, through its process chain (Linux and macOS; on Windows no session has one). |
