// Pasted text stays exactly as pasted; every message offers Reply, Share, Copy, Pin, Edit, Delete.
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const { sandbox, startServer, stopServer, connect, once, wait, until, reporter } = require('./lib/sandbox');
const { ok, done } = reporter();
const PORT = 3941, B = 'http://localhost:' + PORT;
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const TABLE = 'Item\tQty\tPrice\nPens\t10\t2.50\nPaper\t5\t12.00';
(async () => {
  const DIR = sandbox('formatting'); const md = path.join(DIR, 'data', 'messages'); fs.mkdirSync(md, { recursive: true });
  fs.writeFileSync(path.join(md, `messages-${day(0)}.json`), JSON.stringify([{ id: 'old-own', channel: 'general', sender: 'Eve E', department: 'Finance', text: 'written three days ago', file: null, ts: Date.now() - 5 * 60 * 1000, seenBy: [], delivered: true }]));
  const { proc } = await startServer(DIR, PORT);
  const a = await connect(PORT); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  for (const [n, dep] of [['Eve E', 'Finance'], ['Fred F', 'Marketing']]) { a.emit('admin add user', { name: n, department: dep, password: 'password123' }); await once(a, 'info'); }
  const login = async n => { const s = await connect(PORT); s.emit('register', { name: n, password: 'password123' }); await once(s, 'auth success'); return s; };
  const eve = await login('Eve E'), fred = await login('Fred F');
  // ---- server: text is kept exactly ----
  const raw = '\n\n    first line indented\nsecond\n\tTabbed\tcolumn\n\n   last   \n\n';
  const p1 = once(eve, 'message'); eve.emit('chat message', { channel: 'general', text: raw }); const m1 = await p1;
  ok(m1.text === '    first line indented\nsecond\n\tTabbed\tcolumn\n\n   last', 'line breaks, tabs and indentation are kept (only leading blank lines and trailing spaces are dropped)');
  const p2 = once(eve, 'message'); eve.emit('chat message', { channel: 'general', text: 'x'.repeat(10050) }); const m2 = await p2;
  ok(m2.text.length === 10000, 'a long pasted document (10,000 characters) is accepted');
  // ---- server: editing within 30 minutes, by the owner only ----
  const u1 = once(eve, 'message update'); eve.emit('edit message', { id: 'old-own', text: 'corrected\n  with indentation' }); const e1 = await u1;
  ok(e1.text === 'corrected\n  with indentation' && e1.edited === true, 'the owner can edit a message sent within the 30-minute edit window, with line breaks kept');
  const err = once(fred, 'action error'); fred.emit('edit message', { id: 'old-own', text: 'hijack' }); await err; ok(true, 'nobody else can edit it');
  // ---- page ----
  let copied = null;
  const dom = await JSDOM.fromURL(B + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) {
    w.fetch = (u, o) => fetch(new URL(u, B).href, o); w.Element.prototype.scrollIntoView = function () {};
    w.isSecureContext = true; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: t => { copied = t; return Promise.resolve(); } } });
  } });
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  await until(() => w.io && $('conn').textContent === 'Connected', 6000, 'connect');
  $('name-in').value = 'Eve E'; $('pw-in').value = 'password123'; $('join-btn').click(); await until(() => !d.body.classList.contains('noauth'), 4000, 'login');
  await until(() => [...d.querySelectorAll('#chat-list .chat')].some(x => /general/.test(x.textContent)), 4000, 'list'); [...d.querySelectorAll('#chat-list .chat')].find(x => /general/.test(x.textContent)).click();
  ok($('msg-in').tagName === 'TEXTAREA', 'the message box is multi-line');
  const send = () => $('send-btn').click();
  const row = t => [...d.querySelectorAll('#messages .row')].find(r => r.textContent.includes(t));
  const names = r => [...r.querySelectorAll('.foot button')].map(b => b.textContent.trim());
  // pasted multi-line text with indentation
  $('msg-in').value = 'Report:\n  - step one\n  - step two\n\nDone'; send();
  await until(() => row('step two'), 3000, 'pasted text shown');
  const body = row('step two').querySelector('.body'); ok(body.textContent === 'Report:\n  - step one\n  - step two\n\nDone', 'pasted lines and indentation are displayed exactly as pasted');
  // table pasted from Excel -> monospaced block, columns survive
  $('msg-in').value = TABLE; send(); await until(() => row('Pens'), 3000, 'table shown');
  const tb = row('Pens').querySelector('.body'); ok(tb.classList.contains('mono') && tb.textContent === TABLE, 'a pasted table keeps its columns and is shown in a monospaced block');
  ok(row('step two').querySelector('.body').classList.contains('mono'), 'an indented list is also shown with its alignment kept');
  $('msg-in').value = 'Just a normal sentence.\nAnd a second line.'; send(); await until(() => row('second line'), 3000, 'plain shown'); ok(!row('second line').querySelector('.body').classList.contains('mono'), 'ordinary multi-line text stays in the normal font');
  // Enter / Shift+Enter / Amharic composition
  const key = (init) => { const ev = new w.KeyboardEvent('keydown', Object.assign({ key: 'Enter', bubbles: true, cancelable: true }, init)); $('msg-in').dispatchEvent(ev); return ev; };
  $('msg-in').value = 'sent with Enter'; const e1k = key({}); await until(() => row('sent with Enter'), 3000, 'enter sends'); ok(e1k.defaultPrevented, 'Enter sends the message');
  $('msg-in').value = 'line one'; const e2k = key({ shiftKey: true }); await wait(300); ok(!e2k.defaultPrevented && !row('line one'), 'Shift+Enter adds a new line instead of sending');
  $('msg-in').value = 'ሰላም'; const e3k = key({ isComposing: true }); await wait(300); ok(!e3k.defaultPrevented && !row('ሰላም'), 'Enter during Amharic/IME composition does not send');
  $('msg-in').value = ''; 
  // the six options
  ok(JSON.stringify(['Reply', 'Share', 'Copy', 'Pin', 'Edit', 'Delete'].filter(n => !names(row('step two')).includes(n))) === '[]', 'own message offers Reply, Share, Copy, Pin, Edit and Delete: ' + names(row('step two')).join(' | '));
  const oldRow = row('corrected'); ok(oldRow && names(oldRow).includes('Edit') && names(oldRow).includes('Delete'), 'a message sent within the edit window can be edited and deleted');
  // Copy gives the exact text
  row('step two').querySelector('[data-copy]').click(); await wait(100); ok(copied === 'Report:\n  - step one\n  - step two\n\nDone', 'Copy puts the exact text (with line breaks) on the clipboard');
  ok(/Copied/.test($('toasts').textContent), 'Copy confirms with "Copied."');
  // someone else's message: Reply, Share, Copy, Pin but no Edit/Delete
  fred.emit('chat message', { channel: 'general', text: 'from Fred' }); await until(() => row('from Fred'), 3000, 'fred');
  const fn = names(row('from Fred')); ok(['Reply', 'Share', 'Copy', 'Pin'].every(n => fn.includes(n)) && !fn.includes('Edit') && !fn.includes('Delete'), 'another person\'s message: Reply, Share, Copy, Pin (no Edit/Delete for an ordinary person)');
  // edit an old message in the page, with a new line
  oldRow.querySelector('[data-edit]').click(); await wait(150);
  const ta = $('edit-in'); ok(ta && ta.tagName === 'TEXTAREA' && /corrected/.test(ta.value), 'Edit opens the text in a box');
  ta.value = 'edited again\n   keeps the indent'; d.querySelector('#messages [data-save]').click();
  await until(() => /keeps the indent/.test($('messages').textContent), 3000, 'edit saved'); ok(row('edited again').querySelector('.body').textContent === 'edited again\n   keeps the indent', 'the edited text keeps its line break and indentation');
  // paste events: text wins over the picture Excel adds; a pure picture still uploads
  const paste = (text) => { const ev = new w.Event('paste', { bubbles: true, cancelable: true }); ev.clipboardData = { items: [{ type: 'image/png', getAsFile: () => new w.File(['x'], 'shot.png', { type: 'image/png' }) }], getData: t => (t === 'text/plain' ? text : '') }; d.dispatchEvent(ev); return ev; };
  ok(paste('a\tb\n1\t2').defaultPrevented === false, 'copying cells from Excel/Word/web pages pastes the TEXT (not a picture of it)');
  ok(paste('').defaultPrevented === true, 'a screenshot with no text is still uploaded as a picture');
  await stopServer(proc); process.exit(done() ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
