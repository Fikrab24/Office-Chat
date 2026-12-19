const { spawn, execSync } = require('child_process');
const { JSDOM } = require('jsdom');
const { io } = require('socket.io-client');
const DIR = require('./lib/sandbox').sandbox('browser-regression'), PORT = 3997;

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000, what = '') => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await wait(40); } throw new Error('timeout waiting for ' + what); };
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const conn = () => new Promise(res => { const s = io('http://localhost:' + PORT, { transports: ['websocket'], reconnection: false }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 3000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout ' + ev)), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });
(async () => {
  const proc = spawn('node', ['server.js'], { cwd: DIR, env: { ...process.env, PORT, HTTP_PORT: 3996, ADMIN_CODE: 'testadmin123' } });
  proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  await new Promise(res => proc.stdout.on('data', d => /running on/.test(d) && res()));
  const a = await conn(); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  a.emit('admin add user', { name: 'Test User', department: 'Finance', password: 'password123' }); await once(a, 'info');
  a.emit('admin add user', { name: 'Other Person', department: 'Marketing', password: 'password456' }); await once(a, 'info');
  const o = await conn(); o.emit('register', { name: 'Other Person', password: 'password456' }); await once(o, 'auth success');
  // seed 200 messages in #general so the window/"earlier" logic is exercised
  const seeders = []; for (let k = 0; k < 8; k++) { const x = await conn(); x.emit('register', { name: 'Other Person', password: 'password456' }); await once(x, 'auth success'); seeders.push(x); }
  for (let i = 1; i <= 200; i++) seeders[i % 8].emit('chat message', { channel: 'general', text: 'seed ' + i });
  await wait(2000); seeders.forEach(x => x.close());
  const errors = [];
  const dom = await JSDOM.fromURL('http://localhost:' + PORT + '/', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(w) {
      w.fetch = (u, opt) => fetch(new URL(u, 'http://localhost:' + PORT).href, opt);
      w.Element.prototype.scrollIntoView = function () {};
      class N { constructor() { throw new TypeError('Illegal constructor'); } } N.permission = 'granted'; N.requestPermission = () => Promise.resolve('granted'); w.Notification = N; // Android Chrome behaviour
      w.addEventListener('error', e => errors.push(e.message));
      w.console.error = (...x) => errors.push(x.join(' '));
    }
  });
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  await until(() => w.io && $('conn').textContent === 'Connected', 6000, 'connect');
  // wrong login first
  $('name-in').value = 'Test User'; $('pw-in').value = 'bad'; $('join-btn').click();
  await until(() => /Wrong name/.test($('login-err').textContent), 3000, 'wrong pw msg'); ok(true, 'login shows wrong-password error');
  $('pw-in').value = 'password123'; $('join-btn').click();
  await until(() => !d.body.classList.contains('noauth'), 4000, 'login'); ok(true, 'login works in the page');
  await until(() => d.querySelectorAll('#chat-list .chat').length >= 1, 3000, 'chat list');
  const chatTitles = [...d.querySelectorAll('#chat-list .ctitle')].map(x => x.textContent);
  ok(chatTitles.includes('# general'), 'chat list shows #general: ' + chatTitles.join(','));
  const gen = [...d.querySelectorAll('#chat-list .chat')].find(x => /general/.test(x.textContent)); gen.click();
  await until(() => d.querySelectorAll('#messages .row').length > 0, 3000, 'messages');
  const rows = d.querySelectorAll('#messages .row').length; ok(rows === 150, 'window shows latest 150 of 200 messages (got ' + rows + ')');
  ok(!!d.querySelector('#messages [data-more]'), '"Show earlier messages" button present');
  d.querySelector('#messages [data-more]').click(); await wait(100);
  ok(d.querySelectorAll('#messages .row').length === 200 && !d.querySelector('#messages [data-more]'), 'show earlier loads all 200');
  // row reuse
  const first = d.querySelector('#messages .row'); const firstHtml = first.innerHTML;
  o.emit('chat message', { channel: 'general', text: 'new one' }); await until(() => /new one/.test($('messages').textContent), 3000, 'live msg');
  ok(d.querySelector('#messages .row') === first, 'existing rows keep the same DOM element after new message (no rebuild)');
  // send from the page
  $('msg-in').value = 'from the page'; $('send-btn').click();
  await until(() => /from the page/.test($('messages').textContent), 3000, 'own msg'); ok(true, 'sending from the page works');
  // urgent while Notification constructor throws
  o.emit('chat message', { channel: 'general', text: 'URGENT please reply', urgent: true });
  await until(() => $('urgent').style.display === 'flex', 3000, 'urgent overlay'); ok(true, 'urgent pop-up shows even when new Notification() throws (Android)');
  $('urgent-ack').click(); await until(() => $('urgent').style.display === 'none', 2000, 'ack closes'); ok(true, 'urgent acknowledged');
  // logout confirmation
  ok($('logout-modal').style.display === 'none', 'logout dialog hidden initially');
  $('me-out').click(); ok($('logout-modal').style.display === 'flex', 'sign-out button asks for confirmation');
  $('logout-no').click(); ok($('logout-modal').style.display === 'none' && !d.body.classList.contains('noauth'), '"Stay signed in" keeps the session');
  $('logout-btn').click(); ok($('logout-modal').style.display === 'flex', 'menu sign-out also asks');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' })); ok($('logout-modal').style.display === 'none', 'Escape closes the dialog');
  const token = w.sessionStorage.getItem('oc_token'); ok(!!token, 'token stored while signed in');
  $('logout-btn').click(); w.location.reload = () => {}; $('logout-yes').click();
  await until(() => !w.sessionStorage.getItem('oc_token'), 2000, 'token cleared'); ok(true, 'confirming signs out and clears the token');
  await wait(300);
  const s2 = await conn(); s2.emit('register', { token }); ok(/session has ended/.test(await once(s2, 'auth error')), 'server session is revoked after sign-out');
  const real = errors.filter(e => !/Not implemented|navigation/i.test(e)); ok(real.length === 0, 'no page errors' + (real.length ? ': ' + real.slice(0, 3).join(' | ') : ''));
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); proc.kill(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
