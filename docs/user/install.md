# Install Backseat Browser

Backseat Browser has two parts: a browser extension, and a small helper program that connects the browser to your
agents. The browser starts the helper by itself when it is needed. Everything installs for your user only; no
administrator rights are needed.

## Requirements

- A Chromium-based browser: Chrome, Chromium, Brave, Edge, Vivaldi, Arc or Opera.
- Node.js 20 or newer to run the helper. Building from a clone needs the exact versions pinned in `package.json`
  (Node.js 26.13.1 and pnpm 12.21.0).
- At least one agent: [Claude Code](https://claude.com/product/claude-code),
  [Codex](https://developers.openai.com/codex/cli), [T3 Code](https://t3.codes), or any other MCP client (a program
  that can use tools over MCP, the Model Context Protocol).

Linux, Windows and macOS have been run. On macOS that was macOS 15 on Apple Silicon, in Chromium, from the install
script to the uninstall; it was not run in Chrome, Brave, Edge, Vivaldi, Arc or Opera on macOS, or on an Intel Mac, so
expect some problems there and please [report them](https://github.com/stdotwork/backseat-browser/issues). What was
and was not checked is in [Platforms](../internals/02_installing-the-helper.md#platforms).

The side panel connects to T3 Code on Linux, macOS and Windows. T3 Code's Full access works for every T3 thread on
Linux and macOS. On Windows it works for threads started from the side panel, once you confirm in the side panel that
the agent asking is that thread ([permissions](./permissions.md#t3-codes-full-access)); a T3 thread started outside the
panel gets the normal prompts.

## 1. Add the extension

The extension is not in a browser store yet, so you build it from this repository, with Node.js 26.13.1 and pnpm
12.21.0 (the versions in the root `package.json`). The build also makes the helper.

```sh
git clone https://github.com/stdotwork/backseat-browser
cd backseat-browser
pnpm install --frozen-lockfile
pnpm build
```

Open the browser's extensions page (`chrome://extensions`, or the same page in your browser), turn on Developer mode,
choose **Load unpacked** and pick `packages/extension/.output/chrome-mv3`.

A welcome tab opens. Its button copies the helper command and opens the side panel. Later you open the panel from the
extension's toolbar button; the browser keeps it under the puzzle piece until you pin it.

## 2. Install the helper

From the same folder, after `pnpm build`:

```sh
node packages/helper/dist/cli.js setup
```

This runs the built helper's `setup`, which copies it into a folder of your own (below), so it keeps working wherever
the clone is. The side panel finds it a few seconds after `setup` finishes, with no reload or browser restart.

The side panel's setup card shows a different command, the test build's install script. On macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/stdotwork/backseat-browser/main/scripts/install-test-build.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/stdotwork/backseat-browser/main/scripts/install-test-build.ps1 | iex
```

Both download a packed helper from this repository's `helper-test-build` prerelease and run the same `setup`. The
macOS and Linux script needs `curl`, `tar` and a POSIX shell; the Windows script needs `tar.exe`, which current
Windows includes. Either way, the helper it downloads may be older than your clone. Use the command above when you built from a clone. Once the package is on npm, both are replaced by:

```sh
npx backseat-browser@latest setup
```

`setup` copies the helper into a folder of your own and registers it with every supported browser it finds:

| System | Helper folder | How the browser finds it |
| --- | --- | --- |
| Linux | `~/.local/share/backseat-browser` (`$XDG_DATA_HOME/backseat-browser` if set) | A manifest in `NativeMessagingHosts/` in each browser's profile folder |
| macOS | `~/Library/Application Support/Backseat Browser` | The same, under `~/Library/Application Support/<browser>` |
| Windows | `%LOCALAPPDATA%\Backseat Browser` | A key under `HKCU\Software\<browser>\NativeMessagingHosts` |

Options for `setup` (to the macOS and Linux test command, pass them as `| sh -s -- <options>`):

| Option | What it does |
| --- | --- |
| `--browser <chromium\|chrome\|brave\|edge\|vivaldi\|arc\|opera>` | Register only this browser. Repeat for more. Use it when none is found. |
| `--user-data-dir <folder>` | Also register the browser that uses this profile folder. Repeat for more. |
| `--no-agents` | Do not add Backseat Browser to the supported MCP clients found on this machine (by default it does). |
| `--print` | Say what would be done and change nothing. |

`setup` exits with status 1 when it registered no browser, and says which option to use.

### A browser with its own profile folder

A browser started with `--user-data-dir` reads the registration from that folder only. `setup` finds such browsers
while they are running. For one that is not running, name its folder:

```sh
node packages/helper/dist/cli.js setup --user-data-dir ~/my-browser-profile
```

Browsers running headless, and profiles in a temporary folder, are treated as test browsers and skipped unless you
name their folder this way.

## 3. Connect your agents

### Supported MCP clients

`setup` adds Backseat Browser to every supported client it finds on this machine, unless you pass `--no-agents`. For a
client installed later, open **Settings → General → Connections** in the side panel and press **Add** next to it, or
run `setup` again. Backseat Browser supports:

- **Claude Code** (`$CLAUDE_CONFIG_DIR/.claude.json` or `~/.claude.json`)
- **Codex** (`$CODEX_HOME/config.toml` or `~/.codex/config.toml`, with `tool_timeout_sec = 330`)
- **Claude Desktop** (`claude_desktop_config.json`)
- **Cursor** (`~/.cursor/mcp.json`)
- **Windsurf** (`~/.codeium/windsurf/mcp_config.json`)
- **VS Code** (`Code/User/mcp.json`, under `servers`)
- **OpenCode** (`$XDG_CONFIG_HOME/opencode/opencode.json` or `~/.config/opencode/opencode.json`, under `mcp`)
- **Gemini CLI** (`~/.gemini/settings.json`)
- **Antigravity** (`~/.gemini/antigravity/mcp_config.json`)
- **T3 Code** (`$T3CODE_HOME/userdata/settings.json` or `~/.t3/userdata/settings.json`, under `mcpServers`)

This adds a user-level MCP server named `backseat-browser` to that client's config, so every session you start yourself
gets the tools. A session that was already running does not: restart the agent, or start a new session. Connections
then shows when a session from each agent last connected (see [troubleshooting](./troubleshooting.md#an-agent-does-not-have-the-browser-tools)). You do not need this for threads you start from the side panel: those get the tools by themselves.

### T3 Code

When T3 Code is running on the same machine, the side panel connects to it and starts its threads in T3 Code (see
[the side panel](./side-panel.md)). For threads you start in T3 Code itself, `setup` adds Backseat Browser to T3 Code's
own list of MCP servers (Settings → Tools), which T3 Code gives every agent it runs. That needs T3 Code 0.1.14 or later.
It matters for agents T3 Code runs with a config folder of their own, such as Antigravity, which never read the
configs above; Claude Code and Codex threads also get the tools from their own configs. Start a new thread afterwards: a
running thread keeps the tools it started with.

### Any other MCP client

Add a server that the client starts as a local program (MCP calls this a "stdio" server, since it talks over standard
input and output), running the helper's launcher with the argument `mcp`. On Linux:

```json
{
  "mcpServers": {
    "backseat-browser": {
      "command": "/home/you/.local/share/backseat-browser/backseat-browser",
      "args": ["mcp"]
    }
  }
}
```

On macOS the launcher is `backseat-browser` in the helper folder in the table above. On Windows the launcher is
`backseat-browser.cmd`, but agent entries run Node directly: the command is the path of `node.exe` and the arguments
are the installed `cli.js` (`%LOCALAPPDATA%\Backseat Browser\cli.js`, written out in full), `mcp`, `--agent` and the agent's id.

Settings → General → Connections also has a "Use with any MCP client" row that copies this configuration for you,
and an optional `AGENTS.md` tip you can paste into your agent's instructions; `setup` prints the same line when it
finishes. Agents with it in their global instructions (`AGENTS.md`, `CLAUDE.md`) reach for your browser when a task needs
it, without being told each time. Backseat Browser never writes it there itself.

If your client has a tool timeout, set it above 310 seconds: that is how long Backseat Browser itself waits, including
for your answer to a prompt. [Tools](./tools.md) lists what the agent gets.

## Update

Pull and rebuild the clone, reload the extension on the extensions page, and run `setup` again. If a helper of another
version is running, `setup` stops it and the browser starts the new one. When the extension and the helper are out of
step, the side panel says which one is behind: run the command for the helper, or reload or update the extension on
the extensions page.

To see which helper you have, run the launcher with `--version`, for example
`~/.local/share/backseat-browser/backseat-browser --version` on Linux (`backseat-browser.cmd` on Windows), or look at
`install.json` in the helper folder.

## Uninstall

Run the installed helper's launcher with `uninstall`, for example:

```sh
~/.local/share/backseat-browser/backseat-browser uninstall
```

On macOS the launcher is in `~/Library/Application Support/Backseat Browser`; on Windows it is
`backseat-browser.cmd` in `%LOCALAPPDATA%\Backseat Browser`. Once the package is on npm,
`npx backseat-browser@latest uninstall` does the same.

This removes everything `setup` added: the browser registrations, every supported agent entry, the helper folder
and its saved state, and stops the background program. To remove only one client's entry and keep the rest, pass its
flag (such as `--claude`, `--codex`, `--cursor`, `--vscode`, `--opencode`, `--windsurf`, `--claude-desktop`, `--gemini`,
`--antigravity` or `--t3`), or run `claude mcp remove -s user backseat-browser` or `codex mcp remove backseat-browser`.

Then remove the extension on the browser's extensions page.

## What the extension asks for

| Permission | What it is for |
| --- | --- |
| `debugger` | Reads the page's accessibility tree and sends clicks, keys and scrolls through the browser's debugging protocol. Every tool works on a page this way. |
| `nativeMessaging` | Starts and talks to the helper. |
| `sidePanel` | The side panel. |
| `alarms` | Wakes the browser's background worker to reconnect to the helper after the browser has stopped it. |
| `tabs` and `tabGroups` | Lists and opens tabs, and keeps each agent's tabs in its own tab group. |
| `webNavigation` | Sees when a page loads, changes site or opens another tab, so approvals follow the site a tab is really on. |
| `storage` | Keeps your site settings, theme and drafts. |
| `notifications` | Tells you when an agent is waiting for your answer and no side panel is in view. Chrome lists it as "Display notifications". |
| `scripting` and access to all sites | Only to clear another extension's frame (a password manager's autofill menu, say) from a page, because the browser drops the debugger from a tab that has one. It runs only while a tool call you approved is on that site. |

Access to all sites does not let an agent read or act on a site. That still needs your approval, site by site; see
[permissions](./permissions.md).
