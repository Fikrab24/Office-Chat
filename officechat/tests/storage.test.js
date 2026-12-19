// D: drive storage, the 30-day message archive and the one-time import of an old messages.json.
const fs = require('fs'), path = require('path'), os = require('os');
const { sandbox, startServer, stopServer, connect, once, wait, reporter } = require('./lib/sandbox');
const { ok, done } = reporter();
const PORT = 3971;
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const mkMsg = (id, daysAgo, text, extra) => Object.assign({ id, channel: 'general', sender: 'Old Timer', department: 'Finance', text, file: null, ts: Date.now() - daysAgo * 864e5, seenBy: [], delivered: true }, extra || {});
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
(async () => {
  const DIR = sandbox('storage');
  const BIG = path.join(os.tmpdir(), 'office-connect-test-bigdrive'); fs.rmSync(BIG, { recursive: true, force: true });
  const LIB = path.join(BIG, 'library'), UPL = path.join(BIG, 'uploads'); fs.mkdirSync(LIB, { recursive: true }); fs.mkdirSync(UPL, { recursive: true });
  // 1) storage.json is honoured by the server itself (not only by the launcher script)
  fs.writeFileSync(path.join(DIR, 'storage.json'), '\uFEFF' + JSON.stringify({ libraryDir: LIB, uploadsDir: UPL, backupsDir: path.join(BIG, 'backups') }));
  // seed history: one message 45 days ago (must be archived), one yesterday, and an old single-file messages.json
  const md = path.join(DIR, 'data', 'messages'); fs.mkdirSync(md, { recursive: true });
  fs.writeFileSync(path.join(md, `messages-${day(45)}.json`), JSON.stringify([mkMsg('old-1', 45, 'archived hello')]));
  fs.writeFileSync(path.join(md, `messages-${day(1)}.json`), JSON.stringify([mkMsg('recent-1', 1, 'yesterday hello')]));
  fs.writeFileSync(path.join(DIR, 'messages.json'), JSON.stringify([mkMsg('legacy-1', 3, 'from the old single file'), mkMsg('legacy-2', 2, 'also from the old file')]));
  let { proc, log } = await startServer(DIR, PORT);
  ok(log().includes(LIB) && log().includes(UPL), 'server uses the folders from storage.json: ' + log().split('\n').filter(l => /folder:/.test(l)).join(' | '));
  ok(!fs.existsSync(path.join(DIR, 'library', 'x')) && !fs.existsSync(path.join(DIR, 'uploads')) || fs.readdirSync(path.join(DIR, 'uploads')).length === 0, 'nothing was created in the application folder for uploads');
  // 2) archive: the 45-day-old file moved into archive/YYYY-MM, the recent one stayed
  const arch = path.join(md, 'archive', day(45).slice(0, 7), `messages-${day(45)}.json`);
  ok(fs.existsSync(arch) && !fs.existsSync(path.join(md, `messages-${day(45)}.json`)), 'old day-file moved to data/messages/archive/' + day(45).slice(0, 7));
  ok(fs.existsSync(path.join(md, `messages-${day(1)}.json`)), 'recent day-file stays active');
  // 3) legacy import: files written, original set aside (not read again)
  ok(!fs.existsSync(path.join(DIR, 'messages.json')) && fs.readdirSync(DIR).some(f => /^messages\.json\.imported-.*\.bak$/.test(f)), 'old messages.json imported once and set aside');
  ok(fs.existsSync(path.join(md, `messages-${day(3)}.json`)) && fs.existsSync(path.join(md, `messages-${day(2)}.json`)), 'imported messages are stored as daily files');
  // accounts
  const a = await connect(PORT); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  a.emit('admin add user', { name: 'Reader One', department: 'Finance', password: 'password123' }); await once(a, 'info');
  const u = await connect(PORT); u.emit('register', { name: 'Reader One', password: 'password123' });
  const token = (await once(u, 'auth success')).token; const hist = await once(u, 'history');
  ok(['archived hello', 'yesterday hello', 'from the old single file', 'also from the old file'].every(t => hist.some(m => m.text === t)), 'history contains archived, recent and imported messages (' + hist.length + ')');
  // 4) a reaction on an archived message is saved in the archive file (no stray copy in the active folder)
  const target = hist.find(m => m.id === 'old-1'); u.emit('react', { id: target.id, emoji: '👍' }); await wait(1200);
  ok(readJson(arch)[0].reactions && Object.keys(readJson(arch)[0].reactions).length === 1, 'reaction on an archived message is written to the archive file');
  ok(!fs.existsSync(path.join(md, `messages-${day(45)}.json`)), 'no duplicate of the archived day in the active folder');
  // 5) uploads and library files go to the configured (D:) folders
  const fd = new FormData(); fd.append('file', new Blob(['hello']), 'note.txt');
  const up = await (await fetch(`http://localhost:${PORT}/upload`, { method: 'POST', headers: { 'x-token': token }, body: fd })).json();
  ok(fs.readdirSync(UPL).some(f => f.endsWith('note.txt')) && !fs.existsSync(path.join(DIR, 'uploads', path.basename(up.url))), 'chat upload is stored in the configured uploads folder');
  a.emit('admin add user', { name: 'Publisher', department: 'Marketing', password: 'password123', publisher: true }); await once(a, 'info').catch(() => {});
  const p = await connect(PORT); p.emit('register', { name: 'Publisher', password: 'password123' }); const ptok = (await once(p, 'auth success')).token;
  const H = { 'x-token': ptok, 'content-type': 'application/json' };
  const init = await (await fetch(`http://localhost:${PORT}/library/upload/init`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'tool.exe', size: 1000, key: 'k' }) })).json();
  await fetch(`http://localhost:${PORT}/library/upload/${init.uploadId}/0`, { method: 'PUT', headers: { 'x-token': ptok }, body: Buffer.alloc(1000, 1) });
  await fetch(`http://localhost:${PORT}/library/upload/${init.uploadId}/complete`, { method: 'POST', headers: { 'x-token': ptok } });
  ok(fs.readdirSync(LIB).some(f => f.endsWith('tool.exe')), 'library file is stored in the configured library folder');
  // 6) cleared messages stay cleared after a restart (an old messages.json must not bring them back)
  a.emit('admin clear', { scope: 'channel', channel: 'general' }); await wait(1500);
  u.close(); a.close(); p.close(); await stopServer(proc);
  ({ proc } = await startServer(DIR, PORT));
  const u2 = await connect(PORT); u2.emit('register', { token }); await once(u2, 'auth success'); const h2 = await once(u2, 'history');
  ok(h2.length === 0, 'after "clear messages" and a restart, nothing comes back (' + h2.length + ' messages)');
  u2.close(); await stopServer(proc);
  const left = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/^messages-/.test(e.name)) left.push(f); } }; walk(md);
  ok(left.length === 0, 'cleared day files are removed from disk (' + left.length + ' left)');
  process.exit(done() ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
