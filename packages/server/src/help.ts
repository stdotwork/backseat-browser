// What `backseat-browser --help` prints. This file imports nothing, so asking for help loads no other part of the program.

const BROWSERS = 'chromium|chrome|brave|edge|vivaldi|arc|opera';
const AGENT_FLAGS = '--claude, --codex, --claude-desktop, --cursor, --windsurf, --vscode, --opencode, --gemini, --antigravity, --t3';

const TOP = `backseat-browser: gives your coding agents your own browser as MCP tools.

Usage: backseat-browser <command> [options]

Commands:
  setup         Install the helper for this user and link it to your browser (what \`npx backseat-browser@latest setup\` runs)
  status        Say what is installed and what is connected: the helper, the background program, browsers and agents
  uninstall     Remove the helper, its browser link and its state
  daemon        Run the background program in the foreground (the browser starts it by itself)
  native-host   The browser link; the browser starts it
  mcp           The MCP server an agent runs, on stdio
  version       Print the version

Developers working from a checkout also have \`install\`.
Run \`backseat-browser <command> --help\` for a command's options.
`;

const COMMANDS: Record<string, string> = {
  setup: `Usage: backseat-browser setup [options]

Installs Backseat Browser in your own folder and registers its browser link in every Chromium-family browser it finds
(${BROWSERS.replaceAll('|', ', ')}). A browser that is already open finds it without a reload.

Options:
  --browser <${BROWSERS}>
                      Link only this browser; repeat for more. Use it when none is found.
  --user-data-dir <folder>
                      Also link the browser that uses this profile folder; repeat for more. Browsers running headless or
                      from a temporary folder are skipped unless you name their folder here.
  --no-agents         Do not add Backseat Browser to the MCP agents found on this machine (setup adds it to every
                      supported one it finds, so their sessions, T3 Code threads included, get the tools).
  --print             Say what would be done and change nothing.
  -h, --help          Show this help.

Exits 1 when no browser link was written.
`,
  status: `Usage: backseat-browser status [--json]

Says what is installed and what is connected, one fact per line: the helper and its version, whether the background
program is running and is the helper's version, how many browsers are connected, and for each agent found or added
whether Backseat Browser is added and when a session from it last connected. Use it when an agent has no browser tools.
It reads files and asks the running background program; it changes nothing, starts nothing and runs no agent.

Options:
  --json        Print the same as one JSON object, for bug reports and scripts.
  -h, --help    Show this help.

Exits 1 when the helper is not installed.
`,
  uninstall: `Usage: backseat-browser uninstall [--<agent>]...

With no option, removes everything setup added: agent entries, browser links, the helper and its state, and stops the
background program. With one or more agent flags, removes only those agents' entries and keeps all the rest.

Options:
  ${AGENT_FLAGS}
                Remove only the named agent's entry.
  -h, --help    Show this help.
`,
  install: `Usage: backseat-browser install [options]

For developers working from a checkout: registers this checkout's \`backseat-browser mcp\` with supported MCP agents, and the native
host with the browsers found. Users run \`backseat-browser setup\` instead.

Options:
  ${AGENT_FLAGS}
                      Register only these agents (default: every supported agent found).
  --browser <${BROWSERS}>
                      Register only this browser (default: every browser found).
  --print             Say what would be done and change nothing.
  -h, --help          Show this help.
`,
  daemon: `Usage: backseat-browser daemon [--port <1-65535>]

Runs the background program in the foreground, on 127.0.0.1 (default port 8765, or BACKSEAT_BROWSER_PORT). The browser starts it by
itself, so you rarely need this.

Options:
  --port <number>   The port to listen on.
  -h, --help        Show this help.
`,
  'native-host': `Usage: backseat-browser native-host [install [--browser <${BROWSERS}>]]

With no argument, runs the browser link on stdin and stdout; the browser starts it, not you.
\`native-host install\` registers it for the browsers found, or the one named (developers working from a checkout).

Options:
  -h, --help   Show this help.
`,
  mcp: `Usage: backseat-browser mcp [--claim-file <path>] [--agent <id>]

The MCP server an agent runs over stdio. It starts the background program when needed. Agents are set up to run this for
you (\`backseat-browser setup\`).

Options:
  --claim-file <path>   A file holding a one-use claim code for tabs shared from the side panel (the panel passes it).
  --agent <id>          The agent whose entry runs this (setup writes it), so the side panel can show when it last connected.
                        An id setup does not know is ignored.
  -h, --help            Show this help.
`,
  version: `Usage: backseat-browser version

Prints the version.
`,
};

/** The help text for these arguments, or undefined when they do not ask for help. */
export function helpFor(args: readonly string[]): string | undefined {
  const [command, ...rest] = args;
  if (command === undefined) return undefined;
  if (command === '--help' || command === '-h') return TOP;
  if (command === 'help') {
    if (rest[0] === undefined) return TOP;
    return Object.hasOwn(COMMANDS, rest[0]) ? COMMANDS[rest[0]] : undefined;
  }
  const own = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (own !== undefined && rest.some((argument) => argument === '--help' || argument === '-h')) return own;
  return undefined;
}
