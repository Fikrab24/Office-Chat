const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { io } = require('socket.io-client');
const DIR = require('./lib/sandbox').sandbox('server');

const PORT = 3999;
let proc;
const start = () => new Promise(res => {
  proc = spawn('node', ['server.js'], { cwd: DIR, env: { ...process.env, PORT, HTTP_PORT: 3998, ADMIN_CODE: 'testadmin123' } });
  let out = ''; proc.stdout.on('data', d => { out += d; if (/running on/.test(out)) res(); }); proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
});
const stop = () => new Promise(res => { proc.on('exit', res); proc.kill('SIGTERM'); });
const wait = ms => new Promise(r => setTimeout(r, ms));
const conn = () => new Promise(res => { const s = io('http://localhost:' + PORT, { transports: ['websocket'], reconnection: false }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 3000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout ' + ev)), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  await start();
  // admin creates user
  let a = await conn();
  a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  a.emit('admin add user', { name: 'Test User', department: 'Finance', password: 'password123', publisher: true });
  await once(a, 'info');
  a.emit('admin add user', { name: 'Second User', department: 'Marketing', password: 'password456' }); await once(a, 'info');
  // login
  let u = await conn();
  u.emit('register', { name: 'Test User', password: 'password123' });
  const auth = await once(u, 'auth success'); ok(!!auth.token, 'login returns token');
  const token = auth.token;
  u.emit('chat message', { channel: 'general', text: 'hello world' });
  const m = await once(u, 'message'); ok(m.text === 'hello world', 'message echoed');
  u.emit('create ticket', { title: 'Printer broken', category: 'Printer' }); await once(u, 'ticket update');
  u.emit('create ticket', { title: 'Second ticket', category: 'Other' }); await once(u, 'ticket update');
  // wrong password message
  let w = await conn(); w.emit('register', { name: 'Test User', password: 'nope' });
  ok((await once(w, 'auth error')) === 'Wrong name or password.', 'wrong password message'); w.close();
  // bad token message
  let b = await conn(); b.emit('register', { token: 'deadbeef' });
  ok(/session has ended/.test(await once(b, 'auth error')), 'bad token gives session-ended message'); b.close();
  // session file stores hashes only
  await wait(1500);
  const sf = fs.readFileSync(DIR + '/sessions.json', 'utf8');
  ok(!sf.includes(token) && Object.keys(JSON.parse(sf)).length >= 1, 'sessions.json holds hash, not raw token');
  u.close(); a.close();
  // restart: session must survive
  await stop(); await start();
  let u2 = await conn(); u2.emit('register', { token });
  const hist = u2.once('history', () => {}); 
  const r = await Promise.race([once(u2, 'auth success'), once(u2, 'auth error').then(x => { throw new Error('auth error ' + x); })]);
  ok(r.name === 'Test User', 'session survives server restart');
  const h = await once(u2, 'history'); ok(h.some(x => x.text === 'hello world'), 'message persisted across restart');
  const tk = await once(u2, 'tickets'); ok(tk.map(t => t.id).join() === 'IT-0001,IT-0002', 'ticket ids ok: ' + tk.map(t => t.id));
  // logout revokes
  const res = await fetch(`http://localhost:${PORT}/session/logout`, { method: 'POST', headers: { 'x-token': token } }); ok(res.ok, 'logout endpoint');
  ok(/expired or you signed out/.test(await once(u2, 'auth error')), 'logout ends live socket');
  let u3 = await conn(); u3.emit('register', { token }); ok(/session has ended/.test(await once(u3, 'auth error')), 'token dead after logout');
  u2.close(); u3.close();
  await stop();
  // corrupt file quarantine
  fs.mkdirSync(DIR + '/data/messages', { recursive: true }); fs.writeFileSync(DIR + '/data/messages/messages-2026-01-01.json', '{"broken":');
  await start(); await wait(300);
  ok(fs.readdirSync(DIR + '/data/messages').some(f => f.startsWith('messages-2026-01-01.json.corrupt-')), 'corrupt day file quarantined, not overwritten');
  let u4 = await conn(); u4.emit('register', { name: 'Test User', password: 'password123' }); await once(u4, 'auth success');
  u4.emit('chat message', { channel: 'general', text: 'after corrupt' }); await once(u4, 'message');
  await wait(900); const dayFiles = () => fs.readdirSync(DIR + '/data/messages').filter(f => /^messages-\d{4}-\d{2}-\d{2}\.json$/.test(f)); const readAll = () => dayFiles().flatMap(f => JSON.parse(fs.readFileSync(DIR + '/data/messages/' + f, 'utf8'))); ok(readAll().some(x => x.text === 'after corrupt'), 'new message written to its daily file');
  u4.close();
  // graceful shutdown flush
  let u5 = await conn(); u5.emit('register', { name: 'Test User', password: 'password123' }); await once(u5, 'auth success');
  u5.emit('chat message', { channel: 'general', text: 'flush me' }); await once(u5, 'message');
  await stop();
  ok(readAll().some(x => x.text === 'flush me'), 'SIGTERM flushes pending save');
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('ERR', e); try { proc.kill(); } catch (_) {} process.exit(1); });
