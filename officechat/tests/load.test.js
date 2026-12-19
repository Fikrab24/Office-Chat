// Simulates an office: 60 people connected (25 actively chatting) on a server that already holds 150,000 messages.
const { spawn, execSync } = require('child_process'); const fs = require('fs'), crypto = require('crypto');
const { io } = require('socket.io-client');
const DIR = require('./lib/sandbox').sandbox('load'), PORT = 3985, B = 'http://localhost:' + PORT;

const wait = ms => new Promise(r => setTimeout(r, ms));
const pct = (a, p) => { a = [...a].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0; };
// ---- seed history: 150,000 messages over 200 days in daily files ----
const N = 150000, DAYS = 200, chans = ['general', 'finance', 'marketing', 'it', 'procurment'], senders = Array.from({ length: 60 }, (_, i) => 'User' + String(i).padStart(2, '0'));
const byDay = {}; const now = Date.now();
for (let i = 0; i < N; i++) { const ts = now - (DAYS * 864e5) + Math.floor(i / N * DAYS * 864e5); const key = new Date(ts).toISOString().slice(0, 10); const sd = senders[i % 60]; (byDay[key] = byDay[key] || []).push({ id: crypto.randomUUID(), channel: chans[i % 5], sender: sd, department: 'Finance', text: 'Seed message number ' + i + ' lorem ipsum dolor sit amet consectetur', file: null, ts, delivered: true, seenBy: [senders[(i + 1) % 60]] }); }
fs.mkdirSync(`${DIR}/data/messages`, { recursive: true }); for (const [k, arr] of Object.entries(byDay)) fs.writeFileSync(`${DIR}/data/messages/messages-${k}.json`, JSON.stringify(arr));
console.log('seeded', N, 'messages in', Object.keys(byDay).length, 'daily files,', (() => { try { return (execSync(`du -sk ${DIR} | cut -f1`) / 1024).toFixed(0); } catch (e) { return '?'; } })(), 'MB');
(async () => {
  const t0 = Date.now(); let proc = spawn('node', ['server.js'], { cwd: DIR, env: { ...process.env, PORT, HTTP_PORT: 3984, ADMIN_CODE: 'testadmin123' } });
  proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  await new Promise(res => proc.stdout.on('data', d => /running on/.test(d) && res())); console.log('server start with 150k messages:', Date.now() - t0, 'ms');
  const rss = () => { try { return Math.round(+execSync(`ps -o rss= -p ${proc.pid}`).toString().trim() / 1024); } catch (e) { return 0; } };
  const a = io(B, { transports: ['websocket'] }); await new Promise(r => a.on('connect', r)); a.emit('admin login', 'testadmin123'); await new Promise(r => a.once('admin ok', r));
  for (const d of ['Finance']) {}
  let tc = Date.now();
  for (const n of senders) { a.emit('admin add user', { name: n, department: 'Finance', password: 'password123' }); await new Promise(r => a.once('info', r)); }
  console.log('60 accounts created in', Date.now() - tc, 'ms | server RSS', rss(), 'MB');
  // ---- 60 people sign in at the same moment ----
  const socks = [], loginMs = [], hist = []; const lag = []; let polling = true;
  (async () => { while (polling) { const s = Date.now(); await fetch(B + '/health').then(r => r.text()).catch(() => {}); lag.push(Date.now() - s); await wait(50); } })();
  const t1 = Date.now();
  await Promise.all(senders.map(n => new Promise(async res => {
    const s = io(B, { transports: ['websocket'], reconnection: false }); await new Promise(r => s.on('connect', r));
    const st = Date.now(); s.once('history', h => { loginMs.push(Date.now() - st); hist.push(h.length); res(); }); s.emit('register', { name: n, password: 'password123' }); socks.push({ s, n });
  })));
  console.log('60 simultaneous sign-ins finished in', Date.now() - t1, 'ms | per person p50', pct(loginMs, .5), 'ms p95', pct(loginMs, .95), 'ms max', Math.max(...loginMs), 'ms | history size', hist[0], '| RSS', rss(), 'MB');
  // ---- 20 seconds of office activity: 25 chatting (1 msg / 2 s, mix of channels and private chats), everyone reading ----
  const echo = []; let sent = 0, got = 0; const ids = new Map();
  socks.forEach(({ s, n }) => { s.on('message', m => { got++; const t = ids.get(m.id); if (t && m.sender === n) { echo.push(Date.now() - t); ids.delete(m.id); } if (m.sender !== n && Math.random() < .5) s.emit('seen', m.channel); }); });
  const talkers = socks.slice(0, 25); const tEnd = Date.now() + 20000;
  await Promise.all(talkers.map(async ({ s, n }, k) => { while (Date.now() < tEnd) { const peer = senders[(k + 1 + Math.floor(Math.random() * 59)) % 60]; const ch = Math.random() < .5 ? chans[Math.floor(Math.random() * 5)] : 'dm:' + [n.toLowerCase(), peer.toLowerCase()].sort().join('__'); const t = Date.now(); s.emit('chat message', { channel: ch, text: 'live ' + sent }, undefined); sent++; await wait(1700 + Math.random() * 600); } }));
  await wait(800);
  polling = false;
  // the echo measure: use a dedicated probe so every sample is exact
  const probe = socks[30].s, probeName = socks[30].n, lat = [];
  for (let i = 0; i < 20; i++) { const t = Date.now(); const p = new Promise(r => { const f = m => { if (m.sender === probeName && m.text === 'probe' + i) { probe.off('message', f); r(Date.now() - t); } }; probe.on('message', f); }); probe.emit('chat message', { channel: 'general', text: 'probe' + i }); lat.push(await p); await wait(120); }
  console.log('activity: sent', sent, 'messages, deliveries received', got, '| probe send->echo p50', pct(lat, .5), 'ms p95', pct(lat, .95), 'ms max', Math.max(...lat), 'ms');
  console.log('server responsiveness during login rush + chat (/health round trip): p50', pct(lag, .5), 'ms p95', pct(lag, .95), 'ms max', Math.max(...lag), 'ms');
  console.log('server RSS after test', rss(), 'MB');
  // static assets
  for (const f of ['/app.js', '/styles.css', '/helpdesk.js', '/']) { const raw = await fetch(B + f, { headers: { 'accept-encoding': 'identity' } }); const gz = await fetch(B + f, { headers: { 'accept-encoding': 'gzip' } }); console.log(f.padEnd(14), 'raw', (await raw.arrayBuffer()).byteLength, 'B | gzip transfer', gz.headers.get('content-length') || '(chunked)', 'B', gz.headers.get('content-encoding')); }
  // restart persistence check
  await wait(1200); proc.kill('SIGTERM'); await new Promise(r => proc.on('exit', r));
  const files = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = d + '/' + e.name; if (e.isDirectory()) walk(f); else if (/^messages-.*\.json$/.test(e.name)) files.push(f); } }; walk(DIR + '/data/messages'); const total = files.reduce((n, f) => n + JSON.parse(fs.readFileSync(f)).length, 0);
  console.log('after shutdown: ', files.length, 'daily files hold', total, 'messages (150000 seeded + 20 probes + the chat messages that were allowed; sends to channels the sender cannot use are rejected on purpose)', total >= N + 20 ? 'OK' : 'MESSAGES MISSING');
  process.exit(0);
})().catch(e => { console.error('ERR', e); process.exit(1); });
