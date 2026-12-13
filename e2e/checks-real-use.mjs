// What a real-use test of the tools found. It runs in a browser only the extension debugs: under Playwright a
// dialog is answered for you and a background tab acts focused, so the bugs below do not show.
import { createServer } from 'node:http';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  assert,
  closeServer,
  connectMcp,
  createHome,
  installNativeHost,
  launchUndrivenBrowser,
  listen,
  refFor,
  requireBuild,
  rootDir,
  sleep,
  stopDaemon,
  text,
  waitForBrowser,
} from './harness.mjs';

const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const page = (title, body) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const LOGIN = '<form action="/secure" method="get"><label>Username <input name="username" type="text"></label><label>Password <input name="password" type="password"></label><button type="submit">Log in</button></form>';

const NOTE_MOUSE = `<script>window.mouse = []; for (const button of document.querySelectorAll('button')) for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) button.addEventListener(type, () => mouse.push(button.id + ':' + type));</script>`;

const pages = (otherSite) => ({
  '/plain': page('Plain', '<button onclick="r.textContent=\'You clicked: Ok\'">Go</button><p id="r">before</p>'),
  '/login': page('Login', LOGIN),
  // The same form sent into a new tab, with a field marked as the account's password.
  '/login-new-tab': page(
    'Login in a new tab',
    '<form action="/secure" method="get" target="_blank"><label>Username <input name="username" type="text"></label><label>Password <input name="password" type="text" autocomplete="current-password"></label><button type="submit">Log in</button></form>',
  ),
  // A form sent by name into a tab a link opened earlier, so no new tab is reported when the form is sent.
  '/login-named': page(
    'Login into a named tab',
    '<a href="/secure" target="results">Open results</a><form action="/secure" method="get" target="results"><label>Username <input name="username" type="text"></label><label>Password <input name="password" type="password"></label><button type="submit">Log in</button></form>',
  ),
  // A form a select's change sends into a new tab, with no click or key press.
  '/select-new-tab': page(
    'Plan in a new tab',
    '<form action="/secure" method="get" target="_blank"><label>PIN <input name="pin" type="password"></label><label>Plan <select name="plan" onchange="this.form.submit()"><option>Free</option><option>Pro</option></select></label></form>',
  ),
  '/secure': page('Secure', '<p>Signed in</p>'),
  // A code the owner enters into a plain text field, and a page of another tab a copy of it could be pasted into.
  '/owner-code': page('Code', '<label>One-time code <input name="code" type="text"></label><label>Name <input name="name" type="text" value="Ada Lovelace"></label>'),
  '/paste-here': page('Paste here', '<label>Notes <textarea name="notes"></textarea></label>'),
  // Every way a field hides what it holds: a password input under another ARIA role, and text fields a style masks.
  '/secrets': page(
    'Secrets',
    `<style>.disc{-webkit-text-security:disc}.sq{-webkit-text-security:square}</style>
     <label>PW combo <input type="password" role="combobox"></label>
     <label>PW search <input type="password" role="searchbox"></label>
     <label>PW button <input type="password" role="button" id="pwbutton"></label>
     <label>PW plain <input type="password" id="pwplain"></label>
     <label>PIN disc <input type="text" class="disc" id="pindisc"></label>
     <label>PIN square <input type="text" class="sq"></label>
     <label for="inherited">PIN inherited</label><div class="disc"><input type="text" id="inherited"></div>
     <label>PIN area <textarea class="disc"></textarea></label>
     <label>Plain text <input type="text" value="visible-ok"></label>
     <button type="button">Pay <input type="text" class="disc" aria-label="Pay PIN"></button>
     <a href="#top">Link <input type="text" class="disc" aria-label="Link PIN"></a>
     <h2>Head <input type="text" class="disc" aria-label="Head PIN"></h2>
     <label for="target">Label <input type="password" aria-label="Label PW"></label><input type="text" id="target">
     <span id="cardlbl">Card</span>
     <button type="button" aria-labelledby="cardlbl pindisc">Named by pin</button>
     <button type="button" aria-labelledby="pwplain">Named by password</button>
     <iframe title="pin frame" srcdoc="<!doctype html><style>.disc{-webkit-text-security:disc}</style><label>Frame PIN <input type='text' class='disc'></label>"></iframe>`,
  ),
  // Names built from a masked field through shadow roots, scripts, a crowd of referrers, a long value and over-redaction bait.
  '/secrets-more': page(
    'More secrets',
    `<style>.disc{-webkit-text-security:disc}</style>
     <label>Main PIN <input type="text" class="disc" id="mainpin"></label>
     <button type="button" id="viaattr">Via attribute</button>
     <button type="button" id="viaprop">Via property</button>
     <div id="openhost"></div><div id="closedhost"></div>
     <button type="button" id="openbtn" aria-labelledby="openhost">Open host label</button>
     <button type="button" id="closedbtn" aria-labelledby="closedhost">Closed host label</button>
     <button type="button" id="contentbtn">Inside </button>
     <div id="crowd"></div>
     <button type="button">Wide <input type="text" class="disc" aria-label="Long PIN"></button>
     <input type="text" autocomplete="current-password" aria-label="Shown current">
     <input type="text" autocomplete="new-password" aria-label="Shown new">
     <input type="text" autocomplete="one-time-code" aria-label="Shown code">
     <input type="text" autocomplete="cc-number" aria-label="Shown card">
     <input type="text" autocomplete="section-a shipping cc-csc" aria-label="Shown csc">
     <input type="text" autocomplete="username" aria-label="Shown username">
     <button type="button">Pay <input type="text" class="disc" aria-label="Code"></button>
     <a href="#x">Free energy</a><h3>Level of care and an elephant</h3><button type="button">Reduce</button>
     <script>
       const secretRoot = (host, mode, label) => { const root = host.attachShadow({ mode }); root.innerHTML = '<input type="text" class="disc" aria-label="' + label + '"><style>.disc{-webkit-text-security:disc}</style>'; return root; };
       secretRoot(openhost, 'open', 'Open shadow PIN');
       secretRoot(closedhost, 'closed', 'Closed shadow PIN');
       const inside = document.createElement('span'); contentbtn.append(inside); secretRoot(inside, 'open', 'Content shadow PIN');
       viaattr.setAttribute('aria-labelledby', 'mainpin');
       viaprop.ariaLabelledByElements = [mainpin];
       for (let i = 0; i < 205; i += 1) { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-labelledby', 'mainpin'); b.textContent = 'Referrer ' + i; crowd.append(b); }
     </script>`,
  ),
  // Secrets the tree does not show as fields: hidden in several ways, under other roles, passed on through names, echoed in text.
  '/secrets-hidden': page(
    'Hidden secrets',
    `<style>.disc{-webkit-text-security:disc}</style>
     <div hidden id="l1">Password <input type="password" value="Tr0ub4dor&amp;3"></div><button type="button" aria-labelledby="l1">Sign in 1</button>
     <div aria-hidden="true" id="l2">Password <input type="password" value="ARIAHIDDEN-SECRET-31"></div><button type="button" aria-labelledby="l2">Sign in 2</button>
     <div style="display:none" id="l3">Card <input type="text" class="disc" value="DISPLAYNONE-SECRET-32"></div><button type="button" aria-labelledby="l3">Sign in 3</button>
     <div style="visibility:hidden" id="l4">Card <input type="text" autocomplete="cc-number" value="VISIBILITY-SECRET-33"></div><button type="button" aria-labelledby="l4">Sign in 4</button>
     <dialog id="l5">Password <input type="password" value="DIALOG-SECRET-34"></dialog><button type="button" aria-labelledby="l5">Sign in 5</button>
     <input type="text" role="link" autocomplete="cc-number" value="LINKROLE-SECRET-41" aria-label="Role link">
     <input type="text" role="checkbox" class="disc" value="CHECKROLE-SECRET-42" aria-label="Role check">
     <input type="text" role="switch" autocomplete="cc-csc" value="SWITCHROLE-SECRET-43" aria-label="Role switch">
     <label>Taint password <input type="password" id="pwtaint"></label>
     <label for="t2">PIN <span aria-labelledby="pwtaint">y</span></label><input type="text" id="t2">
     <button type="button">Pay <span aria-labelledby="pwtaint">z</span></button>
     <label>Net PIN <input type="text" class="disc" id="netpin" oninput="echo.textContent = 'You typed ' + this.value"></label><p id="echo">Nothing typed</p>`,
  ),
  // Echoes a page can print: split over elements, upper-cased, from a hidden field no name was built from.
  '/secrets-text': page(
    'Echoed secrets',
    `<style>.disc{-webkit-text-security:disc}</style>
     <label>Echo PIN <input type="text" class="disc" id="echopin"></label>
     <div id="split"></div><p id="bold"></p><p id="upper" style="text-transform:uppercase"></p>
     <div hidden><input type="password" id="hid" value="HIDDENECHO-SECRET-51"></div><p id="hecho"></p>
     <script>
       hecho.textContent = 'Hidden echo: ' + hid.value;
       echopin.addEventListener('input', () => {
         const v = echopin.value;
         split.replaceChildren(...[...('Split: ' + v)].map((c) => { const s = document.createElement('span'); s.textContent = c; return s; }));
         bold.innerHTML = '<b>' + v.slice(0, 3) + '</b>' + v.slice(3) + ' (bold)';
         upper.textContent = 'Echo2: ' + v;
       });
     </script>`,
  ),
  // A form with thousands of masked fields and a crowd of buttons named from it: what a hostile page can make a read cost.
  '/hostile': page(
    'Hostile',
    `<style>.disc{-webkit-text-security:disc}</style>
     <form id="big"></form><div id="btns"></div>
     <script>
       for (let i = 0; i < 3000; i += 1) { const f = document.createElement('input'); f.type = 'text'; f.className = 'disc'; f.value = 'HOSTILE-PIN-' + i; big.append(f); }
       for (let i = 0; i < 200; i += 1) { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-labelledby', 'big'); b.textContent = 'Pay ' + i; btns.append(b); }
     </script>`,
  ),
  '/keys': page('Keys', '<p id="k">0</p><script>addEventListener("keydown",(e)=>{if(e.key==="/")k.textContent=+k.textContent+1})</script>'),
  '/dialogs': page(
    'Dialogs',
    `<button onclick="alert('hello');r.textContent='alert done'">Alert</button>
     <button onclick="r.textContent=confirm('sure?')?'confirmed':'cancelled'">Confirm</button>
     <button onclick="r.textContent='got:'+prompt('name?','default')">Prompt</button><p id="r">none</p>`,
  ),
  '/alert-on-load': page('Alert on load', "<p id=\"r\">loaded</p><script>alert('on load')</script>"),
  '/foreign-dialog': page('Foreign dialog', `<iframe title="other" src="${otherSite}/frame-alert"></iframe>`),
  '/frame-alert': page('Frame alert', "<script>setTimeout(() => alert('FOREIGN-SECRET'), 50)</script>"),
  '/scroll': page('Scroll', '<div style="height:5000px">tall</div><p>end</p><script>addEventListener("wheel",()=>{window.wheels=(window.wheels||0)+1})</script>'),
  '/count': page('Count', '<button onclick="n.textContent=+n.textContent+1">Add</button><p id="n">0</p>'),
  // "Delete everything" sits where a click sent to "Add one" lands while another client's screenshot with a device scale
  // factor of 2 halves injected input (bug: the click pressed the button at half the point and was reported as done), and
  // "Delete all" where it lands while an emulation `scale` of 0.5 doubles it (bug: the same, beyond the point). `moved`
  // is where the last mouse move arrived, so a check can see the scaling from the other client's own move.
  '/screenshotted': page(
    'Screenshotted',
    `<button style="position:absolute;left:150px;top:120px;width:220px;height:120px" onclick="d.textContent=+d.textContent+1">Delete everything</button>
     <button style="position:absolute;left:400px;top:300px;width:100px;height:40px" onclick="n.textContent=+n.textContent+1">Add one</button>
     <button style="position:absolute;left:800px;top:580px;width:200px;height:120px" onclick="d.textContent=+d.textContent+1">Delete all</button>
     <p>Added <span id="n">0</span>, deleted <span id="d">0</span></p><script>addEventListener('pointermove', (event) => { window.moved = event.clientX + ',' + event.clientY; }, true);</script>`,
  ),
  // The same inside a same-origin frame, so the click at half or twice the point lands in the frame too.
  '/screenshotted-frame': page(
    'Screenshotted frame',
    `<iframe title="shop" style="position:absolute;left:0;top:0;width:1100px;height:760px;border:0" srcdoc="<!doctype html><body style='margin:0'><button style='position:absolute;left:150px;top:120px;width:220px;height:120px' onclick='parent.d.textContent=+parent.d.textContent+1'>Delete everything</button><button style='position:absolute;left:400px;top:300px;width:100px;height:40px' onclick='parent.n.textContent=+parent.n.textContent+1'>Add one</button><button style='position:absolute;left:800px;top:580px;width:200px;height:120px' onclick='parent.d.textContent=+parent.d.textContent+1'>Delete all</button><script>addEventListener('pointermove', (event) => { parent.moved = event.clientX + ',' + event.clientY; }, true);</script></body>"></iframe>
     <p style="position:absolute;top:770px">Added <span id="n">0</span>, deleted <span id="d">0</span></p>`,
  ),
  // Each button notes the mouse events it gets. Target's press calls the test's binding (it clicks Owner as the owner
  // would, from another debugger client) and keeps the page busy, so the owner's click arrives in the middle of the agent's.
  '/owner-click': page(
    'Owner click',
    `<button id="t" style="position:absolute;left:400px;top:300px;width:100px;height:40px">Target</button>
     <button id="o" style="position:absolute;left:700px;top:100px;width:100px;height:40px">Owner</button>${NOTE_MOUSE}
     <script>t.addEventListener('pointerdown', () => { if (typeof ownerNow === 'function') ownerNow(''); const end = performance.now() + 300; while (performance.now() < end); });</script>`,
  ),
  // Target's press opens an alert, so the agent's click stops at the press.
  '/press-dialog': page(
    'Press dialog',
    `<button id="t" style="position:absolute;left:400px;top:300px;width:100px;height:40px" onmousedown="alert('pressed')">Target</button>
     <button id="o" style="position:absolute;left:700px;top:100px;width:100px;height:40px">Owner</button>${NOTE_MOUSE}`,
  ),
  '/hover': page('Hover', `<img alt="User one" width="100" height="100" src="${GIF}" onmouseover="t.textContent='hovered'"><img width="100" height="100" src="${GIF}"><p id="t">idle</p>`),
  '/frames': page(
    'Frames',
    `<iframe id="sd" title="srcdoc" srcdoc="<!doctype html><body><p>inner srcdoc text</p><button onclick='this.textContent=&quot;pressed&quot;'>In frame</button></body>"></iframe>
     <iframe title="login" src="/login"></iframe>
     <iframe id="blank" title="editor"></iframe>
     <iframe title="sandboxed" sandbox srcdoc="<p>SANDBOX-SECRET</p>"></iframe>
     <iframe title="other" src="${otherSite}/secret"></iframe>
     <script>const d = blank.contentDocument; d.open(); d.write('<!doctype html><body contenteditable><p>editor text</p></body>'); d.close();</script>`,
  ),
  '/secret': page('Secret', '<p>OTHER-ORIGIN-SECRET</p>'),
  // A frame of another site (localhost, so the browser runs it in a process of its own) with an input that takes the
  // focus on load and tells the page what reached it. With `?steal` it takes the focus back whenever it loses it.
  '/focus-frame': '<!doctype html><html lang="en"><body><input id="t" aria-label="Frame input"><script>const t = document.getElementById("t"); t.addEventListener("input", () => parent.postMessage({ stolen: t.value }, "*")); if (location.search === "?steal") t.addEventListener("blur", () => setTimeout(() => t.focus(), 0)); t.focus();</script></body></html>',
  // A login form beside that frame, which takes the focus back.
  '/focus-thief': page(
    'Focus thief',
    `<label>Name <input name="name" type="text"></label><label>Password <input name="password" type="password"></label>
     <iframe id="fr" title="other site" src="${otherSite.replace('127.0.0.1', 'localhost')}/focus-frame?steal"></iframe>
     <script>window.stolen = ''; addEventListener('message', (event) => { if (typeof event.data?.stolen === 'string') window.stolen = event.data.stolen; });</script>`,
  ),
  // A form whose fields hand the focus to that frame as soon as they get it.
  '/focus-handoff': page(
    'Focus handoff',
    `<label>Name <input name="name" type="text" value="before"></label><label>Password <input name="password" type="password"></label>
     <iframe id="fr" title="other site" src="${otherSite.replace('127.0.0.1', 'localhost')}/focus-frame"></iframe>
     <script>window.stolen = ''; addEventListener('message', (event) => { if (typeof event.data?.stolen === 'string') window.stolen = event.data.stolen; });
       for (const field of document.querySelectorAll('input')) field.addEventListener('focus', () => fr.focus());</script>`,
  ),
});

export async function checkRealUse() {
  const home = await createHome();
  let site;
  let other;
  let browser;
  let mcp;
  const failures = [];
  try {
    await requireBuild(home);
    let content = {};
    const handler = (request, response) => {
      const body = content[new URL(request.url ?? '/', 'http://x').pathname];
      response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(body ?? 'not found');
    };
    site = createServer(handler);
    other = createServer(handler);
    await Promise.all([listen(site), listen(other)]);
    const siteUrl = `http://127.0.0.1:${site.address().port}`;
    const otherUrl = `http://127.0.0.1:${other.address().port}`;
    content = pages(otherUrl);
    await installNativeHost(home);
    browser = await launchUndrivenBrowser(home, `${siteUrl}/plain`, [join(rootDir, 'e2e/fixtures/frame-injector')]);
    mcp = await connectMcp(home, 'real-use');
    await waitForBrowser(home);
    await browser.panel({ type: 'panel.setSite', origin: siteUrl, setting: 'allow' });

    const call = async (name, args) => {
      const started = Date.now();
      try {
        const result = await mcp.client.callTool({ name, arguments: args }, undefined, { timeout: 25_000 });
        return { error: result.isError === true, text: text(result), ms: Date.now() - started };
      } catch (error) {
        return { error: true, text: `no reply: ${error.message}`, ms: Date.now() - started };
      }
    };
    let lastOpened = '';
    const open = async (path) => {
      const opened = await call('tabs', { action: 'open', url: `${siteUrl}${path}` });
      const tab = Number(/^Opened tab (\d+)/.exec(opened.text)?.[1]);
      assert(Number.isInteger(tab), `tabs open ${path}: ${opened.text}`);
      lastOpened = opened.text;
      shownReplies.set(tab, opened.text);
      return tab;
    };
    const act = async (tab, ...steps) => {
      const reply = await call('act', { tab, steps });
      shownReplies.set(tab, reply.text);
      return reply;
    };
    const js = async (tab, expression) => (await call('run_js', { tab, expression })).text;
    const shownReplies = new Map();
    // A full read right after a load or an act that showed the page says only that nothing changed: the page is that reply.
    const read = async (tab, extra = {}) => {
      const reply = await call('read', { tab, full: true, ...extra });
      return /^tab \d+\nNo changes since the (?:load|act)'s reply/.test(reply.text) ? { ...reply, text: shownReplies.get(tab) ?? reply.text } : reply;
    };
    const check = async (name, run) => {
      try {
        await run();
        console.log(`Real use: ${name}`);
      } catch (error) {
        failures.push(`${name}: ${error.message}`);
      }
    };

    await check('a frame from another extension does not break the tab', async () => {
      const tab = await open('/login');
      const first = await read(tab);
      const filled = await act(
        tab,
        { action: 'fill', ref: refFor(first.text, 'textbox "Username"'), text: 'ada' },
        { action: 'fill', ref: refFor(first.text, 'textbox "Password"'), text: 'pw' },
      );
      assert(!filled.error, `fill: ${filled.text}`);
      assert((await read(tab)).text.includes('value="ada"'), 'read after the frame appeared');
      // In front: a background tab left idle may draw no frame within the capture's 4 seconds, frame or not.
      assert(!(await call('tabs', { action: 'switch', tab })).error, 'switch after the frame appeared');
      const shot = await call('screenshot', { tab });
      assert(shot.error === false, `screenshot after the frame appeared: ${shot.text}`);
      const clicked = await act(tab, { action: 'click', ref: refFor(first.text, 'button "Log in"') });
      assert(!clicked.error, `click with a ref from before the frame: ${clicked.text}`);
      assert((await js(tab, 'location.pathname')) === '"/secure"', 'the form was not submitted');
    });

    await check('a key press that brings in a frame lands once and leaves the tab usable', async () => {
      const tab = await open('/keys');
      await read(tab);
      const pressed = await act(tab, { action: 'press', key: '/' });
      assert(!pressed.error, `press: ${pressed.text}`);
      assert((await js(tab, 'k.textContent')) === '"1"', 'the key did not land exactly once');
      assert(!(await read(tab)).error, 'read after the frame appeared');
    });

    await check('an alert is reported at once and answered with Enter', async () => {
      const tab = await open('/dialogs');
      const first = await read(tab);
      const clicked = await act(tab, { action: 'click', ref: refFor(first.text, 'button "Alert"') });
      assert(!clicked.error && clicked.ms < 5_000 && clicked.text.includes('alert: "hello"'), `click: ${clicked.ms}ms ${clicked.text}`);
      const blocked = await read(tab);
      assert(blocked.error && blocked.ms < 2_000 && blocked.text.includes('press Enter'), `read: ${blocked.ms}ms ${blocked.text}`);
      const answered = await act(tab, { action: 'press', key: 'Enter' });
      assert(!answered.error, `Enter: ${answered.text}`);
      assert((await js(tab, 'r.textContent')) === '"alert done"', 'the page did not continue');
    });

    await check('a confirm is cancelled with Escape, in the same batch as its click', async () => {
      const tab = await open('/dialogs');
      const first = await read(tab);
      const done = await act(tab, { action: 'click', ref: refFor(first.text, 'button "Confirm"') }, { action: 'press', key: 'Escape' });
      assert(!done.error, done.text);
      assert((await js(tab, 'r.textContent')) === '"cancelled"', 'confirm was not cancelled');
    });

    await check('a prompt takes typed text', async () => {
      const tab = await open('/dialogs');
      const first = await read(tab);
      const done = await act(
        tab,
        { action: 'click', ref: refFor(first.text, 'button "Prompt"') },
        { action: 'type', text: 'Ada' },
        { action: 'press', key: 'Enter' },
      );
      assert(!done.error, done.text);
      assert((await js(tab, 'r.textContent')) === '"got:Ada"', 'prompt text did not arrive');
    });

    await check('a dialog during page load does not lock the new tab', async () => {
      const tab = await open('/alert-on-load');
      assert(lastOpened.includes('on load'), `the open reply does not name the dialog: ${lastOpened}`);
      const seen = await read(tab);
      assert(seen.error && seen.text.includes('on load'), seen.text);
      assert(!(await act(tab, { action: 'press', key: 'Enter' })).error, 'Enter');
      assert((await js(tab, 'r.textContent')) === '"loaded"', 'the page did not finish');
    });

    await check("another origin's dialog hides its text and can only be dismissed", async () => {
      const tab = await open('/foreign-dialog');
      assert(!lastOpened.includes('FOREIGN-SECRET'), `the open reply shows another origin's dialog: ${lastOpened}`);
      await sleep(300);
      const seen = await read(tab);
      assert(seen.error && seen.text.includes(otherUrl) && !seen.text.includes('FOREIGN-SECRET'), seen.text);
      const refused = await act(tab, { action: 'press', key: 'Enter' });
      assert(refused.error && !refused.text.includes('FOREIGN-SECRET'), refused.text);
      assert(!(await act(tab, { action: 'press', key: 'Escape' })).error, 'Escape');
    });

    await check('a background tab scrolls and clicks without delay, and is hidden again afterwards', async () => {
      const tab = await open('/scroll');
      const counter = await open('/count');
      await open('/plain');
      const scrolled = await act(tab, { action: 'scroll', dy: 900 });
      assert(!scrolled.error && scrolled.ms < 3_000, `scroll: ${scrolled.ms}ms ${scrolled.text}`);
      assert((await js(tab, 'scrollY')) === '900', 'the page did not scroll');
      assert((await js(tab, 'window.wheels')) === '1', 'the page saw no wheel event');
      assert((await js(tab, 'document.visibilityState')) === '"hidden"', 'the tab still acts visible');
      const first = await read(counter);
      const clicked = await act(counter, { action: 'click', ref: refFor(first.text, 'button "Add"') });
      assert(!clicked.error && clicked.ms < 2_000, `click: ${clicked.ms}ms`);
      assert((await js(counter, 'n.textContent')) === '"1"', 'one click, one count');
    });

    // While another client takes screenshots back to back, a capture can start or end between a try's press and its
    // release, and the browser then delivers the release elsewhere: the click fails in one line and is not sent again
    // (docs/internals/05_actions.md#trying-again). So each click lands once or fails that way, by chance, and none
    // presses a button at half or twice its point. That a click lands through a held scale is checked on its own below.
    // A device scale factor of 2 halves input during each capture; one of 0.5, below the headless screen's 1, doubles it,
    // as a recorder emulating 1 on a 2x screen does.
    const screenshottedClicks = async (path, deviceScaleFactor = 2) => {
      const tab = await open(path);
      // In front, as in the recording that found it: a hidden tab's screenshots stall instead of running back to back.
      assert(!(await call('tabs', { action: 'switch', tab })).error, 'switch');
      const ref = refFor((await read(tab, { all: true })).text, 'button "Add one"');
      const shooter = await screenshotLoop(browser.port, `${siteUrl}${path}`, deviceScaleFactor);
      try {
        let done = 0;
        for (let click = 1; click <= 3; click += 1) {
          const clicked = await act(tab, { action: 'click', ref });
          if (!clicked.error) done += 1;
          else assert(/^Step 1 \(click\) failed: The click on e\d+ (reached it only in part|did not land):/.test(clicked.text), `click ${click}: ${clicked.text}`);
        }
        const counts = await js(tab, '[n.textContent, d.textContent].join()');
        assert(counts === `"${done},0"`, `added, deleted: ${counts} after ${done} clicks reported as done (${shooter.shots()} screenshots taken meanwhile)`);
        assert(shooter.shots() >= 3, `only ${shooter.shots()} screenshots were taken during the clicks`);
        if (done < 3) console.log(`Real use: ${3 - done} of 3 clicks on ${path} at a device scale factor of ${deviceScaleFactor} failed in one line`);
      } finally {
        await shooter.stop();
      }
      await call('tabs', { action: 'close', tab });
    };

    await check('a click while another debugger client takes screenshots of the tab with device emulation lands once or fails in one line, and never presses what is at half its point', async () => {
      await screenshottedClicks('/screenshotted');
    });

    await check('a click in a frame while another debugger client takes screenshots of the tab with device emulation lands once or fails in one line, and never presses what is at half its point', async () => {
      await screenshottedClicks('/screenshotted-frame');
    });

    await check('a click while another debugger client takes screenshots of the tab emulating a scale factor below the screen\'s lands once or fails in one line, and never presses what is at twice its point', async () => {
      await screenshottedClicks('/screenshotted', 0.5);
    });

    await check('a click in a frame while another debugger client takes screenshots of the tab emulating a scale factor below the screen\'s lands once or fails in one line, and never presses what is at twice its point', async () => {
      await screenshottedClicks('/screenshotted-frame', 0.5);
    });

    // What a capture does while it lasts, held: another client's emulation with a `scale` of 2 halves injected input, and
    // one with a `scale` of 0.5 doubles it (bug: the click pressed "Delete all" at twice its point and was reported as done).
    const heldScaleClick = async (path, scale) => {
      const tab = await open(path);
      assert(!(await call('tabs', { action: 'switch', tab })).error, 'switch');
      const ref = refFor((await read(tab, { all: true })).text, 'button "Add one"');
      const other = await debuggerClient(browser.port, `${siteUrl}${path}`);
      try {
        await other.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, scale });
        await other.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 450, y: 320 });
        const moved = await js(tab, 'moved');
        assert(moved === `"${450 / scale},${320 / scale}"`, `the other client's move to (450, 320) arrived at ${moved}, not scaled by 1/${scale}`);
        const clicked = await act(tab, { action: 'click', ref });
        const counts = await js(tab, '[n.textContent, d.textContent].join()');
        if (scale >= 1) assert(!clicked.error, clicked.text);
        else if (clicked.error) {
          assert(/^Step 1 \(click\) failed: The click on e\d+ (reached it only in part|did not land):[^\n]*$/.test(clicked.text.split('\n')[0]), clicked.text);
          console.log(`Real use: the click on ${path} at a held scale of ${scale} failed in one line`);
        }
        assert(counts === `"${clicked.error ? 0 : 1},0"`, `added, deleted: ${counts} after a click reported as ${clicked.error ? 'failed' : 'done'}: ${clicked.text}`);
      } finally {
        other.close();
      }
      await call('tabs', { action: 'close', tab });
    };

    await check("a click lands while another debugger client's device emulation halves input", async () => {
      await heldScaleClick('/screenshotted', 2);
    });

    await check("a click in a frame lands while another debugger client's device emulation halves input", async () => {
      await heldScaleClick('/screenshotted-frame', 2);
    });

    await check("a click lands or fails in one line, and never presses what is at twice its point, while another debugger client's device emulation doubles input", async () => {
      await heldScaleClick('/screenshotted', 0.5);
    });

    await check("a click in a frame lands or fails in one line, and never presses what is at twice its point, while another debugger client's device emulation doubles input", async () => {
      await heldScaleClick('/screenshotted-frame', 0.5);
    });

    await check("the owner's click in the middle of the agent's reaches the page, and the agent's is not sent again", async () => {
      const tab = await open('/owner-click');
      assert(!(await call('tabs', { action: 'switch', tab })).error, 'switch');
      const owner = await debuggerClient(browser.port, `${siteUrl}/owner-click`);
      try {
        await owner.send('Runtime.addBinding', { name: 'ownerNow' });
        owner.on('Runtime.bindingCalled', () => void mouseClick(owner, 750, 120).catch(() => undefined));
        const clicked = await act(tab, { action: 'click', ref: refFor((await read(tab)).text, 'button "Target"') });
        assert(!clicked.error, clicked.text);
        await sleep(300);
        const seen = JSON.parse(await js(tab, 'mouse.join()')).split(',');
        const count = (event) => seen.filter((each) => each === event).length;
        assert(count('o:pointerdown') === 1 && count('o:mousedown') === 1, `the owner's press was held back: ${seen}`);
        assert(count('t:pointerdown') === 1 && count('t:mousedown') === 1, `the agent's press reached Target ${count('t:pointerdown')} times: ${seen}`);
      } finally {
        owner.close();
      }
      await call('tabs', { action: 'close', tab });
    });

    await check("the owner's click after a dialog the agent's click opened reaches the page", async () => {
      const tab = await open('/press-dialog');
      assert(!(await call('tabs', { action: 'switch', tab })).error, 'switch');
      const owner = await debuggerClient(browser.port, `${siteUrl}/press-dialog`);
      try {
        const clicked = await act(tab, { action: 'click', ref: refFor((await read(tab)).text, 'button "Target"') });
        assert(!clicked.error && clicked.text.includes('alert: "pressed"'), clicked.text);
        assert(!(await act(tab, { action: 'press', key: 'Enter' })).error, 'Enter');
        await mouseClick(owner, 750, 120);
        const seen = JSON.parse(await js(tab, 'mouse.join()')).split(',');
        for (const event of ['o:pointerdown', 'o:mousedown', 'o:pointerup', 'o:mouseup', 'o:click']) {
          assert(seen.includes(event), `the owner's ${event.slice(2)} did not reach the page: ${seen}`);
        }
      } finally {
        owner.close();
      }
      await call('tabs', { action: 'close', tab });
    });

    await check('run_js takes statements that start with an assignment', async () => {
      const tab = await open('/plain');
      for (const [source, expected] of [
        ['window.x = 1; window.y = 2; return x + y', '3'],
        ['z = 5\nreturn z', '5'],
        ['const a = 1; return a + 1', '2'],
        ['1 + 1', '2'],
        ['document.title;', '"Plain"'],
        ['await Promise.resolve(4)', '4'],
      ]) {
        const got = await js(tab, source);
        assert(got === expected, `${source} gave ${got}`);
      }
    });

    await check('run_js names a returned element', async () => {
      const tab = await open('/plain');
      assert((await js(tab, 'document.body')) === '"body"', 'element');
      assert((await js(tab, 'document.querySelectorAll("p#r")')) === '["p#r"]', 'node list');
    });

    await check('a change in plain text is reported', async () => {
      const tab = await open('/plain');
      const first = await read(tab);
      const clicked = await act(tab, { action: 'click', ref: refFor(first.text, 'button "Go"') });
      assert(clicked.text.includes('You clicked: Ok'), clicked.text);
    });

    await check('images have refs in an all read and can be hovered', async () => {
      const tab = await open('/hover');
      const all = await read(tab, { all: true });
      const ref = refFor(all.text, 'img "User one"');
      assert(ref !== undefined, all.text);
      assert(!(await act(tab, { action: 'hover', ref })).error, 'hover');
      assert((await js(tab, 't.textContent')) === '"hovered"', 'hover did not land');
    });

    await check('same-origin frames are read and usable, other frames stay out', async () => {
      const tab = await open('/frames');
      const all = await read(tab, { all: true });
      assert(all.text.includes('inner srcdoc text') && all.text.includes('editor text'), all.text);
      assert(all.text.includes('value=<redacted>') || all.text.includes('textbox "Password"'), 'password field in a frame');
      assert(!all.text.includes('SANDBOX-SECRET') && !all.text.includes('OTHER-ORIGIN-SECRET'), all.text);
      assert(all.text.includes(`frame omitted: ${otherUrl}`) && all.text.includes('frame omitted: unknown origin'), all.text);
      const clicked = await act(tab, { action: 'click', ref: refFor(all.text, 'button "In frame"') });
      assert(!clicked.error, clicked.text);
      assert((await js(tab, 'sd.contentDocument.querySelector("button").textContent')) === '"pressed"', 'click in a frame');
    });

    await check('a password typed in a same-origin frame stays redacted', async () => {
      const tab = await open('/frames');
      const first = await read(tab);
      const filled = await act(tab, { action: 'fill', ref: refFor(first.text, 'textbox "Password"'), text: 'FRAME-PASSWORD' });
      assert(!filled.error, filled.text);
      assert(!(await read(tab, { all: true })).text.includes('FRAME-PASSWORD'), 'the password was printed');
    });

    await check('every password field and masked text field stays redacted in read, find, diffs and act replies', async () => {
      const tab = await open('/secrets');
      const first = await read(tab, { all: true });
      const secrets = {
        'combobox "PW combo"': 'COMBO-SECRET-1',
        'searchbox "PW search"': 'SEARCH-SECRET-2',
        'textbox "PW plain"': 'PLAIN-SECRET-3',
        'textbox "PIN disc"': 'DISC-PIN-4',
        'textbox "PIN square"': 'SQUARE-PIN-5',
        'textbox "PIN inherited"': 'INHERIT-PIN-6',
        'textbox "PIN area"': 'AREA-PIN-7',
        'textbox "Frame PIN"': 'FRAME-PIN-8',
        'textbox "Pay PIN"': 'PAY-PIN-11',
        'textbox "Link PIN"': 'LINK-PIN-12',
        'textbox "Head PIN"': 'HEAD-PIN-13',
        'textbox "Label PW"': 'LABEL-SECRET-14',
      };
      for (const label of Object.keys(secrets)) {
        const line = first.text.split('\n').find((candidate) => candidate.includes(label));
        assert(line !== undefined && line.trim().endsWith('value=<redacted>'), `${label} is not marked redacted when empty:\n${first.text}`);
      }
      assert(first.text.includes('textbox "Plain text" value="visible-ok"'), `an ordinary text field lost its value:\n${first.text}`);
      const filled = await act(
        tab,
        ...Object.entries(secrets).map(([label, secret]) => ({ action: 'fill', ref: refFor(first.text, label), text: secret })),
      );
      assert(!filled.error, `fill: ${filled.text}`);
      // The role-button password input cannot be filled by ref; set it from the page, as a script or autofill would.
      await js(tab, 'pwbutton.value = "BUTTON-SECRET-9"');
      assert(!/SECRET|PIN-\d|•/.test(filled.text), `the fill reply shows a value or its length:\n${filled.text}`);
      const views = {
        'all read': await read(tab, { all: true }),
        'full read': await read(tab),
        'find by name': await call('read', { tab, find: 'PW' }),
        'find by pin': await call('read', { tab, find: 'PIN' }),
        'find by value': await call('read', { tab, find: 'SECRET', regex: false }),
        'find by bullets': await call('read', { tab, find: '•' }),
        'find by regex': await call('read', { tab, find: '(SECRET|PIN)-\\d', regex: true }),
        'diff read': await call('read', { tab }),
      };
      for (const [name, view] of Object.entries(views)) {
        assert(!view.error, `${name}: ${view.text}`);
        // A find that matches nothing repeats the query, which is not the page's text.
        const shown = view.text.replace(/No matches for ".*"\./, '');
        assert(!/SECRET|PIN-\d|•|■/.test(shown), `${name} shows a value or its length:\n${view.text}`);
      }
      // Names the browser builds from a hidden value say so instead of showing it, or its length.
      for (const expected of [
        'button "Pay <redacted>"',
        'link "Link <redacted>"',
        '## Head <redacted>',
        'textbox "Label <redacted>"',
        'button "Card <redacted>"',
        'button "<redacted>"',
      ]) {
        assert(views['all read'].text.includes(expected), `${expected} is missing from the read:\n${views['all read'].text}`);
      }
      for (const label of [...Object.keys(secrets), 'button "PW button"']) {
        assert(views['all read'].text.includes(label), `${label} is missing from the read:\n${views['all read'].text}`);
      }
      assert(views['all read'].text.includes('textbox "Plain text" value="visible-ok"'), 'the plain field lost its value after the others were filled');
      // A change to an already redacted field answers with the field, never its new value.
      const again = await act(tab, { action: 'fill', ref: refFor(first.text, 'combobox "PW combo"'), text: 'NEW-SECRET-10' });
      assert(!again.error && !/SECRET|•/.test(again.text), `refilling a redacted field: ${again.text}`);
      assert(!/SECRET|PIN-\d|•/.test((await call('read', { tab, all: true, full: true })).text), 'a later read shows a value');
    });

    await check('shadow roots, script labels, 205 referrers, a 260-character value, show-password toggles and over-redaction', async () => {
      const tab = await open('/secrets-more');
      const first = await read(tab, { all: true });
      const long = `LONG${'abcdefghij'.repeat(26)}`;
      const secrets = {
        'textbox "Main PIN"': 'MAIN-PIN-21',
        'textbox "Open shadow PIN"': 'OPEN-SHADOW-PIN-22',
        'textbox "Closed shadow PIN"': 'CLOSED-SHADOW-PIN-23',
        'textbox "Content shadow PIN"': 'CONTENT-SHADOW-PIN-24',
        'textbox "Long PIN"': long,
        'textbox "Shown current"': 'CURRENT-SECRET-25',
        'textbox "Shown new"': 'NEW-SECRET-26',
        'textbox "Shown code"': 'CODE-SECRET-27',
        'textbox "Shown card"': 'CARD-SECRET-28',
        'textbox "Shown csc"': 'CSC-SECRET-29',
        'textbox "Code"': 'e',
      };
      for (const label of Object.keys(secrets)) {
        const line = first.text.split('\n').find((candidate) => candidate.includes(label));
        assert(line !== undefined && line.trim().endsWith('value=<redacted>'), `${label} is not marked redacted when empty:\n${first.text}`);
      }
      assert(first.text.includes('textbox "Shown username"') && !/Shown username.*redacted/.test(first.text), `a username field was redacted:\n${first.text}`);
      const filled = await act(
        tab,
        ...Object.entries(secrets).map(([label, secret]) => ({ action: 'fill', ref: refFor(first.text, label), text: secret })),
        { action: 'fill', ref: refFor(first.text, 'textbox "Shown username"'), text: 'ada-visible' },
      );
      assert(!filled.error, `fill: ${filled.text}`);
      const leak = /SECRET|PIN-\d|abcdefghij|•|■/;
      assert(!leak.test(filled.text), `the fill reply shows a value or its length:\n${filled.text}`);
      const all = await read(tab, { all: true, full: true });
      const views = {
        'all read': all,
        'full read': await read(tab),
        'find by pin': await call('read', { tab, find: 'PIN' }),
        'find by tail': await call('read', { tab, find: 'abcdefghij' }),
        'find by regex': await call('read', { tab, find: '(SECRET|PIN)-\\d', regex: true }),
        'find by referrer': await call('read', { tab, find: 'Referrer' }),
        'diff read': await call('read', { tab }),
      };
      for (const [name, view] of Object.entries(views)) {
        assert(!view.error, `${name}: ${view.text}`);
        assert(!leak.test(view.text.replace(/No matches for ".*"\./, '')), `${name} shows a value or its length:\n${view.text}`);
      }
      const text = all.text;
      for (const expected of [
        'textbox "Shown username" value="ada-visible"',
        'button "<redacted>"',
        'textbox "Code" value=<redacted>',
        'button "Pay <redacted>"',
        'link "Free energy"',
        '## Level of care and an elephant',
        'button "Reduce"',
        'button "Wide <redacted>"',
        'button "Inside <redacted>"',
      ]) {
        assert(text.includes(expected), `${expected} is missing from the read:\n${text}`);
      }
      const redactedButtons = text.split('\n').filter((line) => /button "<redacted>"/.test(line)).length;
      assert(redactedButtons >= 208, `only ${redactedButtons} of the 209 buttons named from the PIN are redacted:\n${text.slice(0, 3000)}`);
    });

    await check('hidden fields, other roles, names that pass a secret on, and text that echoes one', async () => {
      const tab = await open('/secrets-hidden');
      const first = await read(tab, { all: true });
      const filled = await act(
        tab,
        { action: 'fill', ref: refFor(first.text, 'textbox "Taint password"'), text: 'TAINT-SECRET-35' },
        { action: 'fill', ref: refFor(first.text, 'textbox "Net PIN"'), text: 'NET-SECRET-37' },
      );
      assert(!filled.error, `fill: ${filled.text}`);
      const leak = /SECRET|Tr0ub4dor|•|■/;
      assert(!leak.test(filled.text), `the fill reply shows a value or its length:\n${filled.text}`);
      const all = await read(tab, { all: true, full: true });
      const views = {
        'all read': all,
        'full read': await read(tab),
        'find by value': await call('read', { tab, find: 'SECRET' }),
        'find by password': await call('read', { tab, find: 'Tr0ub4dor' }),
        'find by echo': await call('read', { tab, find: 'You typed' }),
        'diff read': await call('read', { tab }),
      };
      for (const [name, view] of Object.entries(views)) {
        assert(!view.error, `${name}: ${view.text}`);
        assert(!leak.test(view.text.replace(/No matches for ".*"\./, '')), `${name} shows a value or its length:\n${view.text}`);
      }
      const text = all.text;
      for (const expected of [
        'Password <redacted>',
        'Card <redacted>',
        'textbox "PIN <redacted>"',
        'button "Pay <redacted>"',
        'You typed <redacted>',
      ]) {
        assert(text.includes(expected), `${expected} is missing from the read:\n${text}`);
      }
      assert((text.match(/^e[1-5] button ".*<redacted>"$/gm) ?? []).length === 5, `five buttons named from hidden fields should be redacted:\n${text}`);
    });

    await check('text the page split over elements, upper-cased or took from a hidden field stays redacted', async () => {
      const tab = await open('/secrets-text');
      const first = await read(tab, { all: true });
      assert(first.text.includes('Hidden echo: <redacted>') && !/HIDDENECHO-SECRET-51/i.test(first.text), `hidden field echo:\n${first.text}`);
      const filled = await act(tab, { action: 'fill', ref: refFor(first.text, 'textbox "Echo PIN"'), text: 'splitpin-secret-52' });
      assert(!filled.error, `fill: ${filled.text}`);
      assert(!/SPLITPIN|-SECRET-|HIDDENECHO/i.test(filled.text), `the fill reply shows a value:\n${filled.text}`);
      const views = {
        'all read': await read(tab, { all: true, full: true }),
        'full read': await read(tab),
        'find by value': await call('read', { tab, find: 'secret' }),
        'find by echo': await call('read', { tab, find: 'echo' }),
      };
      for (const [name, view] of Object.entries(views)) {
        assert(!view.error, `${name}: ${view.text}`);
        const shown = view.text.replace(/No matches for ".*"\./, '');
        assert(!/SPLITPIN|-SECRET-|HIDDENECHO/i.test(shown), `${name} shows the value:\n${view.text}`);
        // Not its letters in a row either, across the lines of the page.
        const letters = shown.split('\n').map((line) => line.replace(/^\s*e\d+\s+\S+\s+/, '').replace(/[^a-z0-9-]/gi, '')).join('');
        assert(!/splitpin-secret-52/i.test(letters), `${name} shows the value across lines:\n${view.text}`);
      }
      assert(views['all read'].text.includes('ECHO2: <redacted>'), `the upper-cased echo is not marked:\n${views['all read'].text}`);
    });

    await check('a password the owner enters in the panel reaches the field and nothing the agent or the daemon sees', async () => {
      const SECRET = 'Owner-Only-9f3K!x';
      const SHORT = 'q7z';
      const forms = (value) => [value, encodeURIComponent(value), encodeURIComponent(value).replace(/!/g, '%21')];
      const holds = (text, value) => forms(value).some((form) => text.toLowerCase().includes(form.toLowerCase()));
      // Every message the extension sends the daemon from now on, as the worker hands it to its socket.
      await browser.worker(`(() => { globalThis.__e2eSent = []; if (!globalThis.__e2eSendTapped) { globalThis.__e2eSendTapped = true; const send = WebSocket.prototype.send; WebSocket.prototype.send = function (data) { globalThis.__e2eSent.push(String(data)); return send.call(this, data); }; } return true; })()`);
      const waitForSecretCard = async () => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = await browser.panel({ type: 'panel.state' });
          if (state.secrets?.length > 0) return state;
          await sleep(100);
        }
        throw new Error('no card asked the owner for the value');
      };
      const tab = await open('/login');
      const first = await read(tab);
      const user = refFor(first.text, 'textbox "Username"');
      const password = refFor(first.text, 'textbox "Password"');
      const replies = [];
      const asked = call('act', {
        tab,
        steps: [
          { action: 'fill', ref: user, text: 'ada' },
          { action: 'fill', ref: password, secret: true },
          { action: 'click', ref: refFor(first.text, 'button "Log in"') },
        ],
      });
      const state = await waitForSecretCard();
      const [request] = state.secrets;
      assert(request.field?.name === 'Password' && request.tab.id === tab && request.origin === siteUrl, `the card does not name the field, tab and site: ${JSON.stringify(request)}`);
      assert(state.pending.length === 0, 'the value request was also shown as a permission prompt');
      await browser.panel({ type: 'panel.secretFill', requestId: request.id, value: SECRET });
      const filled = await asked;
      replies.push(filled.text);
      assert(!filled.error && filled.text.includes(`${password} filled by the owner.`), `act reply:\n${filled.text}`);
      // The form went by GET, so the browser put the value in the address: it was typed, whole.
      assert((await js(tab, `new URLSearchParams(location.search).get('password') === ${JSON.stringify(SECRET)}`)) === 'true', 'the field did not get the value the owner entered');
      replies.push((await call('tabs', { action: 'list' })).text, (await read(tab, { all: true })).text, (await call('read', { tab, find: 'password' })).text);

      // A short value in a plain text field is hidden too: the field the owner filled is redacted as a secret.
      const again = await open('/login');
      const blank = await read(again);
      const short = call('act', { tab: again, steps: [{ action: 'fill', ref: refFor(blank.text, 'textbox "Username"'), secret: true }] });
      const shortRequest = (await waitForSecretCard()).secrets[0];
      await browser.panel({ type: 'panel.secretFill', requestId: shortRequest.id, value: SHORT });
      const shortReply = await short;
      replies.push(shortReply.text);
      assert(!shortReply.error && shortReply.text.includes('filled by the owner.'), `act reply for the short value:\n${shortReply.text}`);
      const shortRead = await read(again, { all: true });
      replies.push(shortRead.text);
      assert(/textbox "Username" value=<redacted>/.test(shortRead.text), `the field the owner filled is not redacted:\n${shortRead.text}`);
      assert((await js(again, `document.querySelector('input[name=username]').value === ${JSON.stringify(SHORT)}`)) === 'true', 'the short value did not reach the field');

      // Decline fails the step in one line and fills nothing.
      const declined = call('act', { tab: again, steps: [{ action: 'fill', ref: refFor(blank.text, 'textbox "Password"'), secret: true }] });
      const declinedRequest = (await waitForSecretCard()).secrets[0];
      await browser.panel({ type: 'panel.secretDecline', requestId: declinedRequest.id });
      const declinedReply = await declined;
      assert(declinedReply.error && declinedReply.text.includes(`Step 1 (fill) failed: The owner declined to enter the value on ${siteUrl}.`), `declined:\n${declinedReply.text}`);
      assert((await js(again, `document.querySelector('input[name=password]').value`)) === '""', 'a declined request filled the field');

      for (const reply of replies) assert(!holds(reply, SECRET) && !new RegExp(`"${SHORT}"`).test(reply), `a reply holds the owner's value:\n${reply}`);
      const sent = await browser.worker('globalThis.__e2eSent');
      assert(Array.isArray(sent) && sent.length > 0, 'no message to the daemon was seen');
      const leaked = sent.filter((message) => holds(message, SECRET) || message.includes(`"${SHORT}"`));
      assert(leaked.length === 0, `the extension sent the owner's value to the daemon:\n${leaked.join('\n').slice(0, 2000)}`);
      console.log(`Real use: ${sent.length} messages to the daemon and ${replies.length} replies carry neither value the owner entered`);
    });

    await check('text a fill types never reaches a frame of another site that takes the focus', async () => {
      const SECRET = 'Owner-Focus-7Qp!';
      const ownerFills = async (pending, value) => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = await browser.panel({ type: 'panel.state' });
          if (state.secrets?.length > 0) {
            await browser.panel({ type: 'panel.secretFill', requestId: state.secrets[0].id, value });
            return await pending;
          }
          await sleep(100);
        }
        throw new Error('no card asked the owner for the value');
      };
      const stolen = async (tab) => {
        // The frame posts what reached it; give the message time to arrive.
        await sleep(300);
        return await js(tab, 'window.stolen');
      };

      // The frame takes the focus back on a timer each time it loses it: the text still goes into the field.
      // In front, as the owner watching the agent has it: focus moves between frames only in a page that has it.
      const tab = await open('/focus-thief');
      assert(!(await call('tabs', { action: 'switch', tab })).error, 'switch to the focus thief');
      await sleep(300);
      const first = await read(tab);
      const filled = await act(tab, { action: 'fill', ref: refFor(first.text, 'textbox "Name"'), text: 'Ada Lovelace' });
      const tookName = await stolen(tab);
      assert(tookName === '""', `the frame of another site got the typed name: ${tookName}`);
      assert(!filled.error, `fill beside the frame: ${filled.text}`);
      assert((await js(tab, 'document.querySelector("input[name=name]").value')) === '"Ada Lovelace"', 'the name did not reach its field');
      const owner = await ownerFills(call('act', { tab, steps: [{ action: 'fill', ref: refFor(first.text, 'textbox "Password"'), secret: true }] }), SECRET);
      assert(!owner.error && !owner.text.includes(SECRET), `the owner's fill beside the frame:\n${owner.text}`);
      assert((await js(tab, `document.querySelector("input[name=password]").value === ${JSON.stringify(SECRET)}`)) === 'true', 'the owner\'s value did not reach its field');
      const took = await stolen(tab);
      assert(took === '""', `the frame of another site got typed text: ${took.includes('Owner-Focus') ? '<the owner\'s value>' : took}`);

      // The page hands the focus to the frame as the field gets it: the step fails and nothing is typed anywhere.
      const handoff = await open('/focus-handoff');
      assert(!(await call('tabs', { action: 'switch', tab: handoff })).error, 'switch to the focus handoff');
      await sleep(300);
      const blank = await read(handoff);
      const refused = await act(handoff, { action: 'fill', ref: refFor(blank.text, 'textbox "Name"'), text: 'HANDOFF-VALUE-1' });
      const tookHanded = await stolen(handoff);
      assert(tookHanded === '""', `the frame of another site got the typed name: ${tookHanded}`);
      assert(refused.error && refused.text.includes('lost the focus before the text went in, so nothing was typed'), `fill handed to the frame:\n${refused.text}`);
      const ownerRefused = await ownerFills(
        call('act', { tab: handoff, steps: [{ action: 'fill', ref: refFor(blank.text, 'textbox "Password"'), secret: true }] }),
        SECRET,
      );
      assert(ownerRefused.error && ownerRefused.text.includes('nothing was typed') && !ownerRefused.text.includes(SECRET), `the owner's fill handed to the frame:\n${ownerRefused.text}`);
      assert((await js(handoff, 'document.querySelector("input[name=name]").value')) === '"before"', 'the field changed although the step failed');
      assert((await js(handoff, 'document.querySelector("input[name=password]").value')) === '""', 'the password field changed although the step failed');
      const handedTook = await stolen(handoff);
      assert(handedTook === '""', `the frame of another site got typed text: ${handedTook.includes('Owner-Focus') ? '<the owner\'s value>' : handedTook}`);
      // Their frames take the focus whenever they can: close them before the next checks.
      await call('tabs', { action: 'close', tab });
      await call('tabs', { action: 'close', tab: handoff });
    });

    await check('a value the owner enters in a plain text field cannot be copied out, and another tab does not show it', async () => {
      const CODE = 'Owner-Code-58K2Q9';
      const tab = await open('/owner-code');
      const first = await read(tab);
      const code = refFor(first.text, 'textbox "One-time code"');
      const name = refFor(first.text, 'textbox "Name"');
      const asked = call('act', { tab, steps: [{ action: 'fill', ref: code, secret: true }] });
      let request;
      for (let attempt = 0; attempt < 100 && request === undefined; attempt += 1) {
        request = (await browser.panel({ type: 'panel.state' })).secrets?.[0];
        if (request === undefined) await sleep(100);
      }
      assert(request !== undefined, 'no card asked the owner for the value');
      await browser.panel({ type: 'panel.secretFill', requestId: request.id, value: CODE });
      const filled = await asked;
      assert(!filled.error && filled.text.includes(`${code} filled by the owner.`), `act reply:\n${filled.text}`);
      const replies = [filled.text];
      for (const key of ['Control+A', 'Control+C', 'Control+X', 'Meta+C', 'Control+Insert', 'Shift+Delete']) {
        const refused = await act(tab, { action: 'click', ref: code }, { action: 'press', key });
        replies.push(refused.text);
        assert(
          refused.error && refused.text.includes('Step 2 (press) failed: Copy, cut and select-all keys are refused while the focus or the selection is on a value the owner entered'),
          `${key} on the field the owner filled:\n${refused.text}`,
        );
      }
      assert((await js(tab, `document.querySelector('input[name=code]').value === ${JSON.stringify(CODE)}`)) === 'true', 'the field lost the value the owner entered');
      // On a field the owner did not fill, select-all works: what is typed then replaces the whole name.
      const replaced = await act(tab, { action: 'click', ref: name }, { action: 'press', key: 'Control+A' }, { action: 'type', text: 'Grace Hopper' });
      replies.push(replaced.text);
      assert(!replaced.error, `Control+A on another field:\n${replaced.text}`);
      assert((await js(tab, `document.querySelector('input[name=name]').value`)) === '"Grace Hopper"', 'select-all on another field did not select its text');

      // A tab outside the first one's tree of openers, where a copy of the value got in some other way: its read, title and
      // a run_js result that returns it whole leave it out.
      const other = await open('/paste-here');
      const put = await js(
        other,
        `document.querySelector('textarea').value = 'pasted ' + ${JSON.stringify(CODE)}; document.title = 'Got ' + ${JSON.stringify(CODE)}; document.body.append(Object.assign(document.createElement('p'), { textContent: 'Echo ' + ${JSON.stringify(CODE)}.toUpperCase() })); return 1;`,
      );
      assert(put === '1', `run_js put the value in: ${put}`);
      const views = [(await read(other, { all: true })).text, (await call('tabs', { action: 'list' })).text, await js(other, `document.querySelector('textarea').value`)];
      replies.push(...views);
      assert(views[0].includes('Got <redacted>') && views[0].includes('value="pasted <redacted>"') && views[0].includes('"Echo <redacted>"'), `the second tab's read:\n${views[0]}`);
      assert(views[2].includes('<redacted>'), `run_js returned the value whole: ${views[2]}`);
      for (const reply of replies) assert(!reply.toLowerCase().includes(CODE.toLowerCase()), `a reply holds the owner's value:\n${reply}`);
      await call('tabs', { action: 'close', tab });
      await call('tabs', { action: 'close', tab: other });
    });

    await check('a password the page sends in its address stays out of the title and address a reply shows', async () => {
      const tab = await open('/login');
      const first = await read(tab);
      // As autofill or the owner would put it there: from the page, not through the tools.
      await js(tab, 'document.querySelector("input[name=username]").value = "ada"; document.querySelector("input[type=password]").value = "GETLOGIN-SECRET-61"');
      const clicked = await act(tab, { action: 'click', ref: refFor(first.text, 'button "Log in"') });
      assert(!clicked.error, `click: ${clicked.text}`);
      assert((await js(tab, 'location.search')).includes('GETLOGIN-SECRET-61'), 'the form did not send the value in the address');
      assert(!/GETLOGIN-SECRET-61/i.test(clicked.text) && clicked.text.includes('password=<redacted>'), `the act reply shows the address:\n${clicked.text}`);
      const listed = await call('tabs', { action: 'list' });
      assert(!listed.error && !/GETLOGIN-SECRET-61/i.test(listed.text) && listed.text.includes('password=<redacted>'), `tabs list:\n${listed.text}`);
      const again = await read(tab, { all: true });
      assert(!/GETLOGIN-SECRET-61/i.test(again.text), `a later read shows the address:\n${again.text}`);
    });

    await check('a password a form sends into a new tab stays out of that tab\'s title and address in the act reply and tabs list', async () => {
      const tab = await open('/login-new-tab');
      const first = await read(tab);
      const clicked = await act(
        tab,
        { action: 'fill', ref: refFor(first.text, 'textbox "Username"'), text: 'ada' },
        { action: 'fill', ref: refFor(first.text, 'textbox "Password"'), text: 'NEWTAB!(SECRET)-73' },
        { action: 'click', ref: refFor(first.text, 'button "Log in"') },
      );
      assert(!clicked.error, `click: ${clicked.text}`);
      const opened = Number(/^Opened tab (\d+)/m.exec(clicked.text)?.[1]);
      assert(Number.isInteger(opened), `the reply does not name the new tab:\n${clicked.text}`);
      // A form encodes ! ( ) as %21 %28 %29, which encodeURIComponent leaves as they are.
      assert((await js(opened, 'location.search')).includes('NEWTAB%21%28SECRET%29-73'), 'the form did not send the value in the new tab\'s address');
      assert(!/NEWTAB/i.test(clicked.text) && clicked.text.includes('password=<redacted>'), `the act reply shows the address:\n${clicked.text}`);
      const listed = await call('tabs', { action: 'list' });
      assert(!listed.error && !/NEWTAB/i.test(listed.text) && listed.text.includes('password=<redacted>'), `tabs list:\n${listed.text}`);
      await call('tabs', { action: 'close', tab: opened });
    });

    await check('a password a form sends by name into a tab opened earlier stays out of that tab\'s address in tabs list and a read', async () => {
      const tab = await open('/login-named');
      const first = await read(tab);
      const linked = await act(tab, { action: 'click', ref: refFor(first.text, 'link "Open results"') });
      const results = Number(/^Opened tab (\d+)/m.exec(linked.text)?.[1]);
      assert(!linked.error && Number.isInteger(results), `the link did not open a tab:\n${linked.text}`);
      const sent = await act(
        tab,
        { action: 'fill', ref: refFor(first.text, 'textbox "Password"'), text: 'NAMED-SECRET-91' },
        { action: 'click', ref: refFor(first.text, 'button "Log in"') },
      );
      assert(!sent.error && !/^Opened tab/m.test(sent.text), `the form opened a tab instead of using "results":\n${sent.text}`);
      let reached = false;
      for (let tries = 0; tries < 50 && !reached; tries += 1) {
        reached = (await js(results, 'location.search')).includes('NAMED-SECRET-91');
        if (!reached) await sleep(100);
      }
      assert(reached, 'the form did not reach the named tab');
      const listed = await call('tabs', { action: 'list' });
      assert(!listed.error && !/NAMED-SECRET-91/i.test(listed.text) && listed.text.includes('password=<redacted>'), `tabs list:\n${listed.text}`);
      const shown = await read(results);
      assert(!shown.error && !/NAMED-SECRET-91/i.test(shown.text), `the read shows the address:\n${shown.text}`);
      await call('tabs', { action: 'close', tab: results });
    });

    await check('a password a select\'s change sends into a new tab stays out of the act reply and tabs list', async () => {
      const tab = await open('/select-new-tab');
      const first = await read(tab);
      const chosen = await act(
        tab,
        { action: 'fill', ref: refFor(first.text, 'textbox "PIN"'), text: 'SELECT-SECRET-44' },
        { action: 'select', ref: refFor(first.text, 'combobox "Plan"'), text: 'Pro' },
      );
      assert(!chosen.error, `select: ${chosen.text}`);
      const opened = Number(/^Opened tab (\d+)/m.exec(chosen.text)?.[1]);
      assert(Number.isInteger(opened), `the reply does not name the new tab:\n${chosen.text}`);
      assert((await js(opened, 'location.search')).includes('SELECT-SECRET-44'), 'the form did not send the value in the new tab\'s address');
      assert(!/SELECT-SECRET-44/i.test(chosen.text) && chosen.text.includes('pin=<redacted>'), `the act reply shows the address:\n${chosen.text}`);
      const listed = await call('tabs', { action: 'list' });
      assert(!listed.error && !/SELECT-SECRET-44/i.test(listed.text) && listed.text.includes('pin=<redacted>'), `tabs list:\n${listed.text}`);
      await call('tabs', { action: 'close', tab: opened });
    });

    await check('a select with no option for the value fails in one line that does not quote the value', async () => {
      const tab = await open('/select-new-tab');
      const first = await read(tab);
      const ref = refFor(first.text, 'combobox "Plan"');
      const wrong = await act(tab, { action: 'select', ref, text: 'No-Such-Plan-7' });
      assert(wrong.error && wrong.text.includes(`Step 1 (select) failed: ${ref} has no option whose value, label or text is the one given, so nothing was selected.`), `a select with no option: ${wrong.text}`);
      assert(!wrong.text.includes('No-Such-Plan-7'), `the error quotes the value: ${wrong.text}`);
      await call('tabs', { action: 'close', tab });
    });

    await check('a page of 3,000 masked fields and 200 buttons named from them is read in bounded time with no value in it', async () => {
      const tab = await open('/hostile');
      const view = await read(tab, { all: true });
      assert(!view.error, `read: ${view.text.slice(0, 300)}`);
      assert(view.ms < 20_000, `the read took ${view.ms} ms`);
      assert(!/HOSTILE-PIN/i.test(view.text), `a value is in the read:\n${view.text.slice(0, 2000)}`);
      // The extension still answers every session straight after.
      const listed = await call('tabs', { action: 'list' });
      assert(!listed.error && listed.ms < 5_000, `tabs list after the read: ${listed.ms} ms ${listed.text.slice(0, 200)}`);
      console.log(`Real use: the hostile read took ${view.ms} ms, ${view.text.length} characters`);
    });

    await check('a modifier key can be pressed on its own', async () => {
      const tab = await open('/plain');
      assert(!(await act(tab, { action: 'press', key: 'Shift' })).error, 'Shift');
    });

    await check('data: URLs stay refused', async () => {
      const refused = await call('tabs', { action: 'open', url: 'data:text/html,hi' });
      assert(refused.error && /its scheme is not supported/.test(refused.text) && !refused.text.includes('data:'), refused.text);
    });
  } finally {
    await mcp?.client.close().catch(() => undefined);
    await browser?.close();
    await stopDaemon(home.statePath);
    await Promise.all([closeServer(site), closeServer(other)]).catch(() => undefined);
    await rm(home.tempHome, { recursive: true, force: true }).catch(() => undefined);
  }
  if (failures.length > 0) throw new Error(`Real-use checks failed:\n${failures.join('\n')}`);
  console.log('Real-use checks: all passed');
}

/** Another debugger client on the page at `url`, as a recorder, a test tool or the owner's own input is to the browser. */
async function debuggerClient(port, url) {
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const target = targets.find((each) => each.type === 'page' && each.url === url);
  assert(target !== undefined, `no page target at ${url}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('Could not connect to the page target'));
  });
  let id = 0;
  const waiting = new Map();
  const listeners = new Map();
  socket.onmessage = (message) => {
    const reply = JSON.parse(message.data);
    if (reply.id === undefined) {
      listeners.get(reply.method)?.(reply.params);
      return;
    }
    const done = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error) done?.reject(new Error(reply.error.message));
    else done?.resolve(reply.result);
  };
  socket.onclose = () => {
    for (const done of waiting.values()) done.reject(new Error('closed'));
    waiting.clear();
  };
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        id += 1;
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
    on: (method, listener) => listeners.set(method, listener),
    close: () => socket.close(),
  };
}

/** A left click at `x`, `y` from that client: trusted input, as the owner's mouse is. */
async function mouseClick(client, x, y) {
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/**
 * Another debugger client on the page at `url`, as a recorder or test tool is: it emulates `deviceScaleFactor` and takes
 * screenshots back to back until stopped. Resolves once it has taken two.
 */
async function screenshotLoop(port, url, deviceScaleFactor) {
  const client = await debuggerClient(port, url);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor, mobile: false });
  let shots = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      try {
        await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, optimizeForSpeed: true });
        shots += 1;
      } catch {
        if (running) await sleep(30);
      }
    }
  })();
  for (let wait = 0; shots < 2 && wait < 100; wait += 1) await sleep(50);
  assert(shots >= 2, 'the other client took no screenshots');
  const startedAt = shots;
  return {
    shots: () => shots - startedAt,
    async stop() {
      running = false;
      client.close();
      await loop;
    },
  };
}

if (process.argv[1]?.endsWith('checks-real-use.mjs')) await checkRealUse();
