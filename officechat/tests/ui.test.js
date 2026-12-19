const { spawn, execSync } = require('child_process');
const { JSDOM } = require('jsdom');
const { io } = require('socket.io-client');
const DIR = require('./lib/sandbox').sandbox('ui'), PORT = 3993, B = 'http://localhost:' + PORT;

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 5000, what = '') => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await wait(40); } throw new Error('timeout waiting for ' + what); };
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const conn = () => new Promise(res => { const s = io(B, { transports: ['websocket'], reconnection: false }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 4000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout ' + ev)), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });
const errors = [];
async function openApp(name, pw) {
  const dom = await JSDOM.fromURL(B + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(w) {
      w.fetch = (u, opt) => fetch(new URL(u, B).href, opt); w.Element.prototype.scrollIntoView = function () {};
      w.addEventListener('error', e => errors.push(name + ': ' + e.message)); w.console.error = (...x) => errors.push(name + ': ' + x.join(' '));
      w.HTMLAnchorElement.prototype.click = function () { (w.__clicked = w.__clicked || []).push(this.href + '|' + this.download); };
    } });
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  await until(() => w.io && $('conn').textContent === 'Connected', 6000, 'connect ' + name);
  $('name-in').value = name; $('pw-in').value = pw; $('join-btn').click();
  await until(() => !d.body.classList.contains('noauth'), 4000, 'login ' + name);
  return { w, d, $, dom };
}
(async () => {
  const proc = spawn('node', ['server.js'], { cwd: DIR, env: { ...process.env, PORT, HTTP_PORT: 3992, ADMIN_CODE: 'testadmin123' } });
  proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  await new Promise(res => proc.stdout.on('data', d => /running on/.test(d) && res()));
  const a = await conn(); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  for (const [n, dep, pub] of [['Test User', 'Finance', false], ['Tech Person', 'Marketing', true], ['Other Person', 'Marketing', false]]) { a.emit('admin add user', { name: n, department: dep, password: 'password123', publisher: pub }); await once(a, 'info'); }

  // ===== requester =====
  const U = await openApp('Test User', 'password123');
  ok(U.d.body.getAttribute('data-view') === 'chats' && !!U.$('rail'), 'app shell with navigation rail loads');
  ok(/Good (morning|afternoon|evening), Test/.test(U.$('dc-greet').textContent), 'date card greets the user: ' + U.$('dc-greet').textContent);
  ok(/ዓ\.ም/.test(U.$('dc-eth').textContent) && /\d{4}/.test(U.$('dc-greg').textContent), 'date card shows Ethiopian + Gregorian: ' + U.$('dc-eth').textContent + ' | ' + U.$('dc-greg').textContent);
  ok(/ኢት \d+:\d\d/.test(U.$('dc-time').textContent), 'Ethiopian clock shown: ' + U.$('dc-time').textContent);
  U.$('datecard').click(); await until(() => U.$('cal-modal') && U.$('cal-modal').style.display === 'flex', 2000, 'calendar');
  ok(U.d.querySelectorAll('#cal-body .cal-cell[data-j]').length >= 28, 'calendar opens with the month grid');
  const ethTitle = U.d.querySelector('#cal-body .cal-title h3').textContent; ok(/ዓ\.ም/.test(ethTitle), 'calendar title is Ethiopian month: ' + ethTitle);
  U.d.querySelector('#cal-modal [data-mode=greg]').click(); ok(/\d{4}$/.test(U.d.querySelector('#cal-body .cal-title h3').textContent) && !/ዓ\.ም/.test(U.d.querySelector('#cal-body .cal-title h3').textContent), 'switch to Gregorian month');
  U.d.querySelector('#cal-modal [data-act=next]').click(); U.d.querySelector('#cal-modal [data-act=close]').click(); ok(U.$('cal-modal').style.display === 'none', 'calendar closes');

  // grouping of consecutive messages
  const o = await conn(); o.emit('register', { name: 'Other Person', password: 'password123' }); await once(o, 'auth success');
  o.emit('chat message', { channel: 'general', text: 'first' }); o.emit('chat message', { channel: 'general', text: 'second' });
  [...U.d.querySelectorAll('#chat-list .chat')].find(x => /general/.test(x.textContent)).click();
  await until(() => /second/.test(U.$('messages').textContent), 4000, 'messages');
  const rows = [...U.d.querySelectorAll('#messages .row')]; ok(rows.length >= 2 && rows[rows.length - 1].classList.contains('cont') && !rows[rows.length - 2].classList.contains('cont'), 'consecutive messages from one person are grouped');
  ok(/·\s*[\u1200-\u137f]+ \d+/.test(U.d.querySelector('#messages .sep').textContent), 'day separator includes Ethiopian date: ' + U.d.querySelector('#messages .sep').textContent);

  // ===== help desk: new request =====
  U.d.querySelector('.rail-btn[data-view=desk]').click();
  ok(U.$('desk').style.display === 'flex' && U.d.body.getAttribute('data-view') === 'desk', 'Help Desk opens from the navigation');
  ok(U.d.querySelectorAll('#dk-hero .dk-quick button').length === 8, 'quick category tiles shown for people');
  U.d.querySelector('#dk-hero [data-cat="Printer"]').click(); await until(() => U.$('dk-sheet').style.display === 'flex', 2000, 'sheet');
  ok(U.d.querySelector('#dk-sheet .cat.on') && /Printer/.test(U.d.querySelector('#dk-sheet .cat.on').textContent), 'tile pre-selects the category');
  ok(U.$('dk-send').disabled === true, 'send is disabled until a title is typed');
  U.$('dk-title').value = 'Printer is down, nobody can work'; U.$('dk-title').dispatchEvent(new U.w.Event('input', { bubbles: true }));
  ok(U.$('dk-send').disabled === false && /High/.test(U.$('dk-tips').textContent), 'title enables send; urgency words raise priority to High');
  ok(/Check paper/.test(U.$('dk-tips').textContent), 'category tip shown');
  U.$('dk-send').click();
  await until(() => U.d.querySelector('#dk-list .tk') && U.$('td-top'), 4000, 'ticket opened');
  ok(/Printer is down/.test(U.$('td-top').textContent) && /IT-0001/.test(U.$('td-top').textContent), 'new request opens in the detail pane');
  ok(U.d.querySelectorAll('#dk-main .stepper li').length === 3, 'status tracker shown');
  ok(!!U.$('td-in'), 'reply box available to the requester');

  // ===== IT person works the ticket =====
  const T = await openApp('Tech Person', 'password123');
  await until(() => T.$('desk-badge').textContent === '1', 3000, 'IT badge'); ok(true, 'IT sees a badge for the unassigned request');
  T.d.querySelector('.rail-btn[data-view=desk]').click();
  await until(() => T.d.querySelector('#dk-list .tk'), 3000, 'IT list');
  ok(T.d.querySelectorAll('#dk-hero .dk-stat').length === 4, 'IT sees the stats strip');
  T.d.querySelector('#dk-list .tk').click(); await until(() => T.d.querySelector('#td-ctl [data-act=take]'), 3000, 'take btn');
  T.d.querySelector('#td-ctl [data-act=take]').click();
  await until(() => /In progress/.test(T.$('td-top').textContent) && /Tech Person/.test(T.$('td-top').textContent), 3000, 'taken'); ok(true, 'Take it assigns and starts the work');
  T.$('td-in').value = 'On my way'; T.d.querySelector('[data-act=send]').click();
  await until(() => /On my way/.test(U.$('td-tl').textContent), 3000, 'reply reaches requester'); ok(true, 'IT reply reaches the requester live');
  const sel = T.d.querySelector('#td-ctl select[data-set=status]'); sel.value = 'Resolved'; sel.dispatchEvent(new T.w.Event('change', { bubbles: true }));
  await until(() => U.d.querySelector('#td-ctl .td-rate'), 3000, 'rating card'); ok(true, 'resolved request asks the requester for a rating');
  U.d.querySelector('#td-ctl [data-star="5"]').click(); await until(() => !U.d.querySelector('#td-ctl [data-act=rate]').disabled, 1000, 'enabled');
  U.d.querySelector('#td-ctl [data-act=rate]').click(); await until(() => /Thanks for your feedback/.test(U.$('td-ctl').textContent), 3000, 'rated'); ok(true, 'rating is saved');
  ok(U.$('desk-badge').style.display === 'none', 'requester badge clears after rating');

  // ===== library: upload (parallel parts) + download =====
  T.d.querySelector('.rail-btn[data-view=lib]').click(); ok(T.$('lib').style.display === 'flex', 'Library page opens');
  ok(T.$('lib-add').style.display !== 'none', 'publisher sees Add item');
  T.$('lib-add').click();
  const big = new T.w.File([new Uint8Array(20 * 1024 * 1024).fill(7)], 'Setup Guide ሪፖርት.pdf', { type: 'application/pdf' });
  Object.defineProperty(T.$('lf-file'), 'files', { value: [big] }); T.$('lf-file').dispatchEvent(new T.w.Event('change'));
  ok(/Setup Guide/.test(T.$('lf-name').textContent) && T.$('lf-title').value === 'Setup Guide ሪፖርት', 'file picked, title suggested');
  T.$('lf-send').click();
  await until(() => T.d.querySelector('#lib-grid .lib-card'), 15000, 'library card'); ok(true, 'upload finished and the item appears (20 MB in 2 parallel parts)');
  const card = T.d.querySelector('#lib-grid .lib-card'); ok(/Setup Guide ሪፖርት/.test(card.textContent), 'card shows title');
  const dl = card.querySelector('[data-dl]'); ok(dl.getAttribute('data-name') === 'Setup Guide ሪፖርት.pdf', 'download button carries the original name');
  dl.dispatchEvent(new T.w.MouseEvent('click', { bubbles: true, cancelable: true })); await wait(100); ok((T.w.__clicked || []).some(x => /dl=1\|Setup Guide ሪፖርት\.pdf/.test(decodeURIComponent(x))), 'download falls back to a named link when the browser has no Save-As dialog');
  ok(!T.d.querySelector('#transfers .tx.err'), 'no failed transfers');

  // ===== sign-out dialog =====
  U.$('me-out').click(); ok(U.$('logout-modal').style.display === 'flex', 'sign-out asks first');
  U.$('logout-no').click(); ok(!U.d.body.classList.contains('noauth'), 'staying signed in works');
  ok(!U.d.querySelector('#drawer .di') || ![...U.d.querySelectorAll('#drawer .di')].some(x => /Sign out/.test(x.textContent)), 'menu has no duplicate Sign out');
  U.$('menu-btn').click(); ok(U.$('drawer').classList.contains('open') && [...U.d.querySelectorAll('#drawer .di')].length >= 6, 'More menu opens');
  const real = errors.filter(e => !/Not implemented|navigation/i.test(e)); ok(real.length === 0, 'no page errors' + (real.length ? ': ' + real.slice(0, 4).join(' | ') : ''));
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); proc.kill(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e.message); try { process.kill(0); } catch (_) {} process.exit(1); });
