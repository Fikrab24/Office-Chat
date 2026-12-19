// Simulates the Android app shell: window.OfficeApp exists (as the native wrapper provides it).
const { spawn, execSync } = require('child_process');
const { JSDOM } = require('jsdom');
const { io } = require('socket.io-client');
const DIR = require('./lib/sandbox').sandbox('android-bridge'), PORT = 3981, B = 'http://localhost:' + PORT;

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 5000, what = '') => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await wait(40); } throw new Error('timeout waiting for ' + what); };
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const conn = () => new Promise(res => { const s = io(B, { transports: ['websocket'], reconnection: false }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 4000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout ' + ev)), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });
(async () => {
  const proc = spawn('node', ['server.js'], { cwd: DIR, env: { ...process.env, PORT, HTTP_PORT: 3980, ADMIN_CODE: 'testadmin123' } });
  await new Promise(res => proc.stdout.on('data', d => /running on/.test(d) && res()));
  const a = await conn(); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  for (const [n, dep] of [['Phone User', 'Finance'], ['Other Person', 'Marketing']]) { a.emit('admin add user', { name: n, department: dep, password: 'password123' }); await once(a, 'info'); }
  const calls = { notify: [], signed: [], server: 0 }; const errs = [];
  const dom = await JSDOM.fromURL(B + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) {
    w.fetch = (u, o) => fetch(new URL(u, B).href, o); w.Element.prototype.scrollIntoView = function () {};
    w.OfficeApp = { notify: (t, b, u, g) => calls.notify.push([t, b, u, g]), setSignedIn: on => calls.signed.push(on), changeServer: () => calls.server++, version: () => '1.0' };
    w.addEventListener('error', e => errs.push(e.message)); w.console.error = (...x) => errs.push(x.join(' '));
  } });
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  await until(() => w.io && $('conn').textContent === 'Connected', 6000, 'connect');
  ok($('apk-link').style.display === 'none', 'APK link hidden inside the app');
  $('name-in').value = 'Phone User'; $('pw-in').value = 'password123'; $('join-btn').click();
  await until(() => !d.body.classList.contains('noauth'), 4000, 'login');
  ok(calls.signed[0] === true, 'app is told the person signed in (starts the background connection)');
  ok(!!w.localStorage.getItem('oc_token') && !w.sessionStorage.getItem('oc_token'), 'sign-in is remembered by the app (not lost on restart)');
  ok($('notify-btn').style.display === 'none', 'browser alert button hidden in the app');
  $('menu-btn').click(); const items = [...d.querySelectorAll('#drawer .di')].map(x => x.textContent.trim());
  ok(items.includes('Change server address') && !items.includes('Install app') && !items.includes('Desktop alerts'), 'menu: ' + items.join(' | '));
  d.querySelector('#drawer .di:last-child, #drawer .di:nth-last-child(1)'); [...d.querySelectorAll('#drawer .di')].find(x => /Change server/.test(x.textContent)).click(); ok(calls.server === 1, 'Change server address calls the app');
  // urgent message from someone else -> native notification
  const o = await conn(); o.emit('register', { name: 'Other Person', password: 'password123' }); await once(o, 'auth success');
  o.emit('chat message', { channel: 'general', text: 'Please call me NOW', urgent: true });
  await until(() => calls.notify.length > 0, 3000, 'native notification'); ok(calls.notify[0][2] === true && /Please call me NOW/.test(calls.notify[0][1]), 'urgent message raises a native notification: ' + JSON.stringify(calls.notify[0]).slice(0, 90));
  // image viewer
  const link = d.createElement('a'); link.href = '/uploads/x.png'; link.target = '_blank'; link.innerHTML = '<img class="img" src="/uploads/x.png">'; const wrap = d.createElement('div'); wrap.appendChild(link); wrap.insertAdjacentHTML('beforeend', '<a data-dl="/uploads/x.png" data-name="photo one.png">Save</a>'); $('messages').appendChild(wrap);
  link.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  ok(!!d.querySelector('.lightbox img') && d.querySelector('.lightbox [data-dl]').getAttribute('data-name') === 'photo one.png', 'pictures open in the in-app viewer with a Save button');
  d.querySelector('.lightbox [data-lb-close]').click(); ok(!d.querySelector('.lightbox'), 'viewer closes');
  // sign out tells the app
  $('me-out').click(); w.location.reload = () => {}; $('logout-yes').click(); await until(() => calls.signed.includes(false), 2000, 'signed out'); ok(true, 'sign-out stops the background connection');
  // APK is served
  const r = await fetch(B + '/app/OfficeConnect.apk'); const buf = Buffer.from(await r.arrayBuffer());
  ok(r.status === 200 && /android.package-archive/.test(r.headers.get('content-type')) && /attachment/.test(r.headers.get('content-disposition')) && buf.slice(0, 2).toString() === 'PK', 'server hands out the APK (' + buf.length + ' bytes)');
  const real = errs.filter(e => !/Not implemented|navigation/i.test(e)); ok(real.length === 0, 'no page errors' + (real.length ? ': ' + real.join(' | ') : ''));
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); proc.kill(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
