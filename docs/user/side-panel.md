# The side panel

The side panel starts agent threads with your current tab, shows their work, and asks you the questions agents need
answered. It belongs to the tab you open it on: other tabs show no panel until you open one there.

Open it from the extension's toolbar button. Opened on a tab a thread is using, it shows that thread; on any other tab
it shows a new thread. Cards for prompts on other tabs show there too, with a **Go to tab** button.

## Who runs the thread

Backseat Browser never runs a model. The panel hands your message to an agent in one of two ways:

- **Through T3 Code**, when [T3 Code](https://t3.codes) runs on the same machine. The panel connects to it by itself
  (or press **Connect** on the "T3 Code is running" row) and becomes a T3 Code client: threads run in T3 Code, show
  up in its sidebar, and use its projects, models and permission modes. Connecting to T3 Code works on Linux, macOS and Windows.
  **Settings → General → Connections → Disconnect from T3 Code** ends it until you open the panel again.
- **Directly**, when the panel is not connected to T3 Code. The helper runs Claude Code or Codex itself, one process
  per turn, started in your home folder or the folder you pick under the heading, with Backseat Browser's tools and no
  others: no shell, no file editing. The conversation lives in the helper's memory and ends when the helper stops.

The model chip in the message box picks the agent and model. With T3 Code, the model picker's footer also sets the
thread's permission mode, including [Full access](./permissions.md#t3-codes-full-access).

## Starting a thread

Type a task and send it. The first message shares the tab shown on the chip above the box (or the whole tab group, if
you made that group). In a T3 Code thread, **Share this tab** adds the panel's tab to the next message; a direct run
keeps the tabs it started with. A thread's view lists the tabs it holds, and each one's × button takes it back from
the thread.

While a turn runs, the header counts the time ("Working for 7s") and each browser step shows as a line, such as
`Clicking “Add to cart”` while it runs or waits for your answer, and `Clicked “Add to cart”` once done. A step you
declined reads `Not allowed to click “Add to cart”`. Text typed into a field and options chosen are not shown. **Stop**
ends the turn. A T3 Code thread queues the messages you send meanwhile; a direct run asks you to wait.

## Questions and approvals

Browser prompts, password cards, T3 Code's own approvals and, on Windows, the question whether an agent is a T3
thread show as cards above the message box. See [permissions](./permissions.md#prompts) for what each answer allows,
[T3 Code's Full access](./permissions.md#t3-codes-full-access) for the question, and [privacy](./privacy.md) for the
password card.

## Attachments

The paperclip, paste and drag-and-drop add files. Drop anywhere over the new-thread screen or a thread.

| Thread | What it takes |
| --- | --- |
| T3 Code | PNG, JPEG, GIF and WebP up to 10 MB as images; other files up to 50 MB |
| Direct (Claude Code or Codex) | PNG, JPEG, GIF and WebP only, up to 5 MB each and 6 MB per message |

A file the agent cannot take is marked, and the message waits until you remove it.

## Pick element

The button after the paperclip lets you point at an element on the panel's tab, as T3 Code's built-in browser does.
Hover to see the highlight and click to pick; Escape or the button again stops. The page does not receive the click.
Each pick shows as a chip above your text, and you can pick several. The next message sends each element's text as
`read` sees it, a CSS selector, its HTML with field values taken out, and a picture of it. Picking works on any normal
web page and needs no site approval; nothing leaves the panel until you send.

## Dictation

With T3 Code connected and voice input set up in T3 Code (its **Settings → Voice**), the mic button records your
message and T3 Code turns it into text on your machine. The first time, a tab opens where the browser asks for
microphone access, because a side panel cannot show that question itself. Without T3 Code there is no mic button.

## Threads screen

The button at the top left opens the thread list: a search row, then the threads, as in T3 Code's sidebar. Below them,
**Using the browser** lists every agent session connected to the browser, including agents you started yourself, with
how many of your tabs are shared with it and a button to share the current tab with it. On the thread-list button, a
dot in the theme's warning colour (amber in the default theme) means a thread waits for your answer; a green dot means
at least one session is connected.

## Settings

The gear opens Settings.

- **General**: the project a new tab's thread starts in (no project, the last used one, or a fixed one, with T3 Code
  connected); **Notify me when an agent is waiting**, a system notification when an agent asks and no panel is in
  view (on by default); whether the agent's own chat can answer permission prompts (see
  [permissions](./permissions.md#prompts)); **Connections**, for the helper, adding Backseat Browser to your own agents,
  and T3 Code; and
  **Appearance**. "Your own agents" lists only the supported agents found on this machine (Claude Code, Codex, Claude
  Desktop, Cursor, Windsurf, VS Code, OpenCode, Gemini CLI, Antigravity and T3 Code), each with an Add button. Below them are a
  copyable "Use with any MCP client" configuration and an optional `AGENTS.md` tip.
- **Sites**: site settings, and the last requests T3 Code's Full access let through. See
  [permissions](./permissions.md#site-settings).

## Themes

**Settings → General → Appearance** has the color scheme (System, Light or Dark) and the theme. The panel starts on
T3 Code's built-in theme and does not follow T3 Code's own choice. The theme menu also has **Create theme** and
**Add theme** (import a T3 Code theme file); the menu beside it edits, duplicates, exports or removes the current
theme. While you edit a theme, the whole panel previews it.
