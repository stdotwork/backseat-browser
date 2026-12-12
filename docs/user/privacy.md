# Privacy: what the agent can see

An agent sees what Backseat Browser sends it: the text of the pages it may read, screenshots it asks for, and the
results of its own actions and scripts. This page says what is kept out of that, and where those limits are.

## What stays on your machine

Backseat Browser runs no model and has no server of its own. The extension talks to the helper on your computer, and the
helper talks to your agents. What an agent is sent then goes wherever that agent sends it, usually its model provider.
The helper also keeps, on your computer only, when each agent last connected, so the side panel can show it. For other
MCP clients that connected, it keeps their names (up to 20) and when they last connected.
A [notification for a waiting prompt](./permissions.md#prompts) goes to your operating system, which may keep it in its
notification history: it names the agent, what it asks and the site, never the full address, the tab's title or a value you type.

## What the agent can and cannot reach

- Only tabs it opened or you shared, and only on sites you allowed (see [permissions](./permissions.md)). Your other
  tabs, history and bookmarks are not reachable through the tools.
- A page's text and elements, as `read` prints them, after the redaction below.
- A screenshot shows what the page draws, without any redaction.
- `run_js` runs the agent's own JavaScript in the page and can read anything the page can, including a field while it
  holds a password. It asks you first on every site you have not set to `allow`.

## Passwords and other secret fields

Before a page leaves the browser, the extension removes the value of:

- password inputs;
- fields masked as dots by the page's style (a PIN or a card number in a text field);
- fields whose `autocomplete` marks them as secret: `current-password`, `new-password`, `one-time-code`, `cc-number`
  or `cc-csc`. This also covers a password field after a "show password" button turned it into plain text, when the
  field has that attribute.

Such a field shows as `value=<redacted>`, with no length. The same values are also taken out wherever else they turn
up: in labels and button names built from the field, in the page's own text, in link addresses and in the tab's title
and address (a login form that sends the password in the address, say). This applies to `read`, `find`, the changes
an `act` reply shows and the tab list.

## Typing a password without the agent seeing it

An agent can ask you to fill a field yourself. A card in the side panel says which agent asks, the field and the site.
Type the value into the card's masked box and press **Fill** (or **Decline**). The extension types it into the page.
This step does not send the value to the agent, the helper or the agent's thread, but once it is in the page, a later
`run_js` call or a screenshot can still see it. The agent's reply says only `e8 filled by the
owner.` (with its own reference for the field). After that, reads of that page show the field as `value=<redacted>`,
whatever kind of field it is. Until you close the browser, a value of four characters or more that you entered this
way is also taken out of what any tab shows the agent, including the error of a failed step, and the agent's key presses
that would copy, cut or select it (Control+C, Control+X, Control+A and the like) are refused. If the browser fails to
save or read back these values when the extension's background worker restarts, the values from before the restart are
no longer hidden.

The card waits like a permission prompt, also with the panel closed, and is declined after 60 seconds.

## Working in a tab yourself

Press **I'm using this tab** in the side panel to stop agents from clicking, typing or running scripts in that tab
while you work in it. They can still read it. See [permissions](./permissions.md#im-using-this-tab).

## What is not covered

Redaction is best effort over what pages commonly do. It does not catch:

- a "show password" button on a field that has no `autocomplete` attribute: once the field is plain text, nothing marks
  it as secret;
- a secret that never was in a field's value, such as one a script writes as plain text, or one the page shows in a
  different form (reformatted, or encoded in a way other than the usual address encodings);
- a field masked some other way, such as dots drawn by a script or a font;
- secret fields past the limits of one read (3,000 values, 5,000 fields, 200,000 elements) or inside a part of the page
  that its scripts keep closed to outside code (a closed shadow root) when nothing on the page is named after it;
- a tab's secrets after 30 minutes, or after the extension's background worker restarted: Backseat Browser remembers
  the values it saw in a tab for that long (the last 400 of them), so a later page in that tab that shows them again
  can still hide them. Values you typed into a card in the side panel are kept until you close the browser;
- `run_js` and screenshots, as above.

Removing a value shorter than four characters from the rest of the page would hide ordinary words too, so a short
value is removed only from the field itself and the names tied to it.

The full list, with the reasons, is in [secrets and redaction](../internals/06_secrets-and-redaction.md#not-covered).
Backseat Browser protects your browser from websites and from other users or machines, not from programs running
as you, which can already read your browser profile.

## Picking an element

When you pick an element in the side panel to send with your message, it is read the same way, with secret values
removed, and its HTML is sent with the value of every input and the text of every text area taken out. The picture
of the element shows what the page draws, a filled field included.
