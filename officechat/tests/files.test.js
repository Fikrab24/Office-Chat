const { spawn, execSync } = require('child_process');
const fs = require('fs'), crypto = require('crypto');
const { io } = require('socket.io-client');
const DIR = require('./lib/sandbox').sandbox('files'), PORT = 3995, B = 'http://localhost:' + PORT;

const wait = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const conn = () => new Promise(res => { const s = io(B, { transports: ['websocket'], reconnection: false }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 4000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout ' + ev)), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });
let proc;
const start = () => new Promise(res => { proc = spawn('node', ['server.js'], { cwd: DIR, env: { ...process.env, PORT, HTTP_PORT: 3994, ADMIN_CODE: 'testadmin123' } }); proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d)); let o = ''; proc.stdout.on('data', d => { o += d; if (/running on/.test(o)) res(); }); });
const stop = () => new Promise(res => { proc.on('exit', res); proc.kill('SIGTERM'); });
(async () => {
  await start();
  const a = await conn(); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  a.emit('admin add user', { name: 'Pub User', department: 'Marketing', password: 'password123', publisher: true }); await once(a, 'info');
  a.emit('admin add user', { name: 'Plain User', department: 'Finance', password: 'password123' }); await once(a, 'info');
  const login = async (n) => { const s = await conn(); s.emit('register', { name: n, password: 'password123' }); const r = await once(s, 'auth success'); return { s, token: r.token }; };
  const pub = await login('Pub User'), plain = await login('Plain User');
  // ---- chat upload with a UTF-8 name ----
  const fd = new FormData(); fd.append('file', new Blob(['hello amharic']), 'ሪፖርት ወርሃዊ 1.txt');
  const up = await (await fetch(B + '/upload', { method: 'POST', headers: { 'x-token': plain.token }, body: fd })).json();
  ok(up.originalName === 'ሪፖርት ወርሃዊ 1.txt', 'chat upload keeps original UTF-8 name: ' + up.originalName);
  plain.s.emit('chat message', { channel: 'general', text: 'file', file: up }); await once(plain.s, 'message');
  const dl = await fetch(B + up.url + '?dl=1', { headers: { 'x-token': plain.token } });
  const cd = dl.headers.get('content-disposition'); ok(dl.status === 200 && /^attachment/.test(cd), 'download is attachment: ' + cd);
  ok(decodeURIComponent((cd.match(/filename\*=UTF-8''(.+)$/) || [])[1] || '') === 'ሪፖርት ወርሃዊ 1.txt', 'download filename is the original name (no timestamp prefix)');
  // ---- library chunked upload: 40 MB = 3 parts, uploaded in parallel, out of order ----
  const buf = crypto.randomBytes(40 * 1024 * 1024); const sum = crypto.createHash('sha256').update(buf).digest('hex');
  const H = { 'x-token': pub.token, 'content-type': 'application/json' };
  let init = await (await fetch(B + '/library/upload/init', { method: 'POST', headers: H, body: JSON.stringify({ name: 'Big Setup File v2.zip', size: buf.length, key: 'k1', title: 'Big setup', category: 'Apps & Software' }) })).json();
  ok(init.total === 3 && init.chunk === 16 * 1024 * 1024, 'init: 3 parts of 16 MB');
  const put = (i) => { const part = buf.subarray(i * init.chunk, Math.min(buf.length, (i + 1) * init.chunk)); return fetch(`${B}/library/upload/${init.uploadId}/${i}`, { method: 'PUT', headers: { 'x-token': pub.token }, body: part }).then(r => r.json()); };
  const t0 = Date.now(); const r2 = await put(2); ok(r2.ok, 'part 2 first (out of order)');
  // simulate interruption: restart server, then resume
  await stop(); await start();
  const pub2 = await login('Pub User');
  const again = await (await fetch(B + '/library/upload/init', { method: 'POST', headers: { 'x-token': pub2.token, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Big Setup File v2.zip', size: buf.length, key: 'k1' }) })).json();
  ok(again.uploadId === init.uploadId && again.received.join() === '2', 'resume after server restart knows part 2 is done');
  init.uploadId = again.uploadId; pub.token = pub2.token;
  const rest = await Promise.all([put(0), put(1)]); ok(rest.every(x => x.ok), 'parts 0 and 1 in parallel');
  const bad = await fetch(`${B}/library/upload/${init.uploadId}/1`, { method: 'PUT', headers: { 'x-token': pub.token }, body: Buffer.alloc(10) }); ok(bad.status === 400, 'wrong part size rejected');
  const nope = await fetch(`${B}/library/upload/${init.uploadId}/complete`, { method: 'POST', headers: { 'x-token': plain.token } }); ok(nope.status === 403, 'non-publisher cannot complete');
  const done = await (await fetch(`${B}/library/upload/${init.uploadId}/complete`, { method: 'POST', headers: { 'x-token': pub.token } })).json(); ok(done.ok && done.size === buf.length, 'complete (' + (Date.now() - t0) + ' ms total)');
  const dup = await (await fetch(`${B}/library/upload/${init.uploadId}/complete`, { method: 'POST', headers: { 'x-token': pub.token } })).json(); ok(dup.ok, 'repeated complete is harmless');
  // list library via socket and download
  const ps = await conn(); ps.emit('register', { token: pub.token }); const lib = await new Promise(res => { ps.on('library', res); });
  const item = lib[lib.length - 1]; ok(item.file.originalName === 'Big Setup File v2.zip' && item.category === 'Apps & Software', 'library item has original name');
  const g = await fetch(B + item.file.url, { headers: { 'x-token': plain.token } }); const got = Buffer.from(await g.arrayBuffer());
  ok(crypto.createHash('sha256').update(got).digest('hex') === sum, 'downloaded 40 MB file is byte-identical');
  ok(/filename="Big Setup File v2.zip"/.test(g.headers.get('content-disposition')), 'library download name: ' + g.headers.get('content-disposition'));
  const rg = await fetch(B + item.file.url, { headers: { 'x-token': plain.token, range: 'bytes=100-199' } }); ok(rg.status === 206 && (await rg.arrayBuffer()).byteLength === 100, 'Range requests work (resume/seek)');
  ok(!fs.readdirSync(DIR + '/library/.officeconnect-chunks').length, 'no temporary files left behind');
  const noauth = await fetch(B + item.file.url); ok(noauth.status === 401, 'download needs sign-in');
  await stop(); console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('ERR', e); try { proc.kill(); } catch (_) {} process.exit(1); });
