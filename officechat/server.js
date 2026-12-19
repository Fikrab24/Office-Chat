process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '8'; // more helper threads for password checks and file I/O (must be set before first use)
const express = require('express'), http = require('http'), https = require('https');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const fsp = fs.promises;
const { Server } = require('socket.io'), multer = require('multer');

const PORT = process.env.PORT || 3000;
// Where the big folders live (D: on the office server). storage.json is read here so the same folders are used however the server is started.
try {
  const st = JSON.parse(fs.readFileSync(path.join(__dirname, 'storage.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (!process.env.LIBRARY_DIR && (st.libraryDir || st.library)) process.env.LIBRARY_DIR = String(st.libraryDir || st.library);
  if (!process.env.UPLOADS_DIR && (st.uploadsDir || st.uploads)) process.env.UPLOADS_DIR = String(st.uploadsDir || st.uploads);
} catch (e) { if (e.code !== 'ENOENT') console.error('storage.json could not be read (' + e.message + '). Using the default folders.'); }
const LEGACY_DB = path.join(__dirname, 'messages.json');
// Message history is kept separately from application code. Older installations are imported safely.
const MSG_DIR = path.join(__dirname, 'data', 'messages');
const ARCHIVE_DIR = path.join(MSG_DIR, 'archive');
fs.mkdirSync(MSG_DIR, { recursive: true });
fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
// One-time safe migration of existing root-level daily message files into data/messages.
for (const name of fs.readdirSync(__dirname)) {
  if (!/^messages-\d{4}-\d{2}-\d{2}\.json$/.test(name)) continue;
  const from = path.join(__dirname, name), to = path.join(MSG_DIR, name);
  try {
    if (!fs.existsSync(to)) fs.renameSync(from, to);
    else {
      const readRows = file => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
      const merged = readRows(to), seen = new Set(merged.map(x => x && x.id));
      for (const row of readRows(from)) if (row && row.id && !seen.has(row.id)) merged.push(row);
      fs.writeFileSync(to + '.tmp', JSON.stringify(merged)); fs.renameSync(to + '.tmp', to);
      fs.renameSync(from, from + '.migrated.bak');
    }
  } catch (e) { console.error('Could not migrate ' + name + ' into data/messages; original file was retained: ' + e.message); }
}
// Big folders live on D: in the standard Windows deployment; env vars remain overridable.
const UP = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(__dirname, 'uploads');
const CERTS = path.join(__dirname, 'certs');
// Accounts (name + private password) are created by the administrator from the Admin panel
const NAG_MS = 30 * 1000, ESCALATE_MS = 5 * 60 * 1000;
const ADMIN_CODE = process.env.ADMIN_CODE || '';
if ((ADMIN_CODE.length < 8 || ADMIN_CODE === 'admin2026') && !process.env.ALLOW_WEAK_ADMIN) {
  console.error('The administrator code is missing, shorter than 8 characters, or the old default. Start the server with start-office-chat.ps1 (it asks for the code).');
  process.exit(1);
}
const adminLock = { n: 0, until: 0 };
const adminLog = line => fs.appendFile(path.join(__dirname, 'admin-log.txt'), new Date().toISOString() + '  ' + line + '\n', () => {});
const CH_DB = path.join(__dirname, 'channels.json');
// Message text keeps its line breaks, tabs and indentation exactly as typed or pasted (only leading blank lines and trailing spaces are dropped).
const MAX_TEXT = 10000;
const cleanText = (t, max = MAX_TEXT) => String(t == null ? '' : t).replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '').slice(0, max);

// ---------- safe JSON storage ----------
// loadJson never loses data: an unreadable file is renamed to *.corrupt-<time> (so it is not overwritten) and we start from the fallback.
const loadJson = (file, fallback) => {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) {
    const bad = file + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-');
    try { fs.renameSync(file, bad); } catch (_) {}
    console.error(path.basename(file) + ' was unreadable (' + e.message + '). It was kept as ' + path.basename(bad) + '; starting with an empty one.');
    return fallback;
  }
};
const asArray = (v, d) => Array.isArray(v) ? v : d;
const asObject = (v, d) => v && typeof v === 'object' && !Array.isArray(v) ? v : d;

// Debounced atomic saver: writes a temp file then renames it. If the rename fails (antivirus/indexer lock on Windows) it retries.
const savers = [];
const makeDebouncedSaver = (filePath, getData, delayMs = 400, pretty = false) => {
  let timer = null, writing = false, dirty = false;
  const name = path.basename(filePath), tmp = filePath + '.tmp';
  const serialize = () => JSON.stringify(getData(), null, pretty ? 1 : 0);
  const schedule = ms => { if (!timer) timer = setTimeout(flush, ms); };
  function done(err) {
    writing = false;
    if (err) { dirty = true; console.error('Save failed for ' + name + ' (will retry): ' + err.message); }
    if (dirty) schedule(err ? 3000 : delayMs);
  }
  function flush() {
    timer = null;
    if (writing) return;
    let payload;
    try { payload = serialize(); } catch (e) { return console.error('Could not serialize ' + name + ': ' + e.message); }
    dirty = false; writing = true;
    fs.writeFile(tmp, payload, err => err ? done(err) : fs.rename(tmp, filePath, done));
  }
  const run = () => { dirty = true; schedule(delayMs); };
  run.flushSync = () => {
    if (!dirty && !writing && !timer) return;
    fs.writeFileSync(tmp, serialize()); fs.renameSync(tmp, filePath);
    dirty = false;
  };
  savers.push(run);
  return run;
};
const nextId = (list, prefix) => prefix + String(list.reduce((n, x) => Math.max(n, parseInt(String(x && x.id).slice(prefix.length), 10) || 0), 0) + 1).padStart(4, '0');

let channels = [
  { id: 'general', desc: 'Company-wide announcements', scope: 'all' },
  { id: 'marketing-finance', desc: 'Shared Marketing and Finance workspace', scope: 'multi', depts: ['Finance', 'Marketing'], migrated: true },
  { id: 'marketing', desc: 'Marketing team only', scope: 'Marketing' },
  { id: 'finance', desc: 'Finance team only', scope: 'Finance' }
];
channels = asArray(loadJson(CH_DB, channels), channels);
const saveChannels = makeDebouncedSaver(CH_DB, () => channels, 400);
// Every department gets its own channel (#it, #finance, ...). Created when the department is added, and on startup for any that are missing.
const ensureDeptChannels = () => {
  let changed = false;
  for (const dep of DEPTS) {
    const id = String(dep).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!id || channels.some(c => c.id === id || (c.scope === dep && c.scope !== 'all' && c.scope !== 'multi' && c.scope !== 'group'))) continue;
    channels.push({ id, scope: dep, desc: dep + ' team only', createdBy: 'system' }); changed = true;
  }
  if (changed) saveChannels();
  return changed;
};
// One-time upgrade: #marketing-finance is for Marketing and Finance only (it used to be open to everyone)
const mfc = channels.find(c => c.id === 'marketing-finance');
if (mfc && !mfc.migrated && mfc.scope === 'all' && !mfc.depts) { mfc.scope = 'multi'; mfc.depts = ['Finance', 'Marketing']; mfc.migrated = true; saveChannels(); }
const chanOf = id => channels.find(c => c.id === id);

const USERS_DB = path.join(__dirname, 'users.json');
let directory = asObject(loadJson(USERS_DB, {}), {});

const scheduleSaveUsers = makeDebouncedSaver(USERS_DB, () => directory, 1500);
let dirTimer = null, usersTimer = null;
const scheduleDirectorySync = () => {
  if (dirTimer) return;
  dirTimer = setTimeout(() => {
    dirTimer = null;
    const list = Object.values(directory);
    const it = itNames();
    for (const s of io.sockets.sockets.values()) {
      if (s.data.user) {
        s.emit('directory', list);
        s.emit('it staff', it);
      }
    }
  }, 400);
};
const scheduleBroadcastUsers = () => {
  if (usersTimer) return;
  usersTimer = setTimeout(() => {
    usersTimer = null;
    const map = {};
    for (const s of io.sockets.sockets.values()) {
      if (s.data.user) map[lc(s.data.user.name)] = s.data.user;
    }
    io.emit('online users', Object.values(map));
    for (const s of io.sockets.sockets.values()) {
      if (s.data.admin) sendAdminUsers(s);
    }
  }, 400);
};

const lc = s => String(s || '').trim().toLowerCase();
const visible = (c, u) => {
  if (!c || !u) return false;
  if (Array.isArray(c.members)) return c.members.some(m => lc(m) === lc(u.name));
  if (Array.isArray(c.depts)) return c.depts.some(d => lc(d) === lc(u.department));
  return !c.scope || c.scope === 'all' || lc(c.scope) === lc(u.department);
};

// Accounts: passwords are never stored, only a salted scrypt hash
const ACC_DB = path.join(__dirname, 'accounts.json');
const DEPT_DB = path.join(__dirname, 'departments.json');
let DEPTS = ['Finance', 'Marketing'];
DEPTS = asArray(loadJson(DEPT_DB, DEPTS), DEPTS);
const saveDepts = makeDebouncedSaver(DEPT_DB, () => DEPTS, 400);
const pushDepts = () => io.emit('departments', DEPTS);
ensureDeptChannels(); // older installations: give every existing department its channel
let accounts = asObject(loadJson(ACC_DB, {}), {});

const saveAccounts = makeDebouncedSaver(ACC_DB, () => accounts, 500, true);

const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const checkPw = (pw, a) => { const x = Buffer.from(hashPw(pw || '', a.salt), 'hex'), y = Buffer.from(a.hash, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// Sign-ins use the asynchronous version so that 50 people logging in at 8:30 do not freeze the server for each other.
const checkPwAsync = (pw, a) => new Promise(res => crypto.scrypt(String(pw || ''), a.salt, 64, (err, key) => {
  if (err) return res(false);
  const y = Buffer.from(a.hash, 'hex'); res(key.length === y.length && crypto.timingSafeEqual(key, y));
}));
const setPw = (a, pw) => { a.salt = crypto.randomBytes(16).toString('hex'); a.hash = hashPw(pw, a.salt); };
const fails = new Map();
const rebuildDirectory = () => {
  const prev = directory || {};
  const next = {};
  for (const [k, a] of Object.entries(accounts)) {
    next[k] = { name: a.name, department: a.department, lastSeen: (prev[k] && prev[k].lastSeen) || 0 };
  }
  directory = next;
};
rebuildDirectory();
const onlineNames = () => new Set([...io.sockets.sockets.values()].filter(x => x.data.user).map(x => lc(x.data.user.name)));
const sendAdminUsers = s => { const on = onlineNames(); s.emit('admin users', Object.values(accounts).map(a => ({ name: a.name, department: a.department, publisher: !!a.publisher, manager: !!a.manager, disabled: !!a.disabled, noCreate: !!a.noCreate, online: on.has(lc(a.name)), lastLoginAt: a.lastLoginAt || 0 }))); };
const sendAdminSessions = s => { const rows = []; for (const [token, u] of sessions) { const expiry = sessionExpiry.get(token) || 0; if (expiry <= Date.now()) continue; const sockets = [...io.sockets.sockets.values()].filter(x => x.data.token === token); rows.push({ name: u.name, department: u.department, createdAt: u.createdAt || 0, expiresAt: expiry, connected: sockets.length > 0, socketCount: sockets.length, tokenHint: token.slice(-6) }); } s.emit('admin sessions', rows); };
const pushAdminSessions = () => { for (const s of io.sockets.sockets.values()) if (s.data.admin) sendAdminSessions(s); };
const sendAdminChannels = s => s.emit('admin channels', channels.map(c => c.members ? { ...c, memberNames: c.members.map(n => (directory[n] && directory[n].name) || n) } : c));
const pushAdminChannels = () => { for (const s of io.sockets.sockets.values()) if (s.data.admin) sendAdminChannels(s); };
const refreshAllSocketRooms = () => {
  for (const s of io.sockets.sockets.values()) {
    if (s.data.user) syncSocketRooms(s, s.data.user);
  }
};
const broadcastChannels = () => {
  refreshAllSocketRooms();
  for (const s of io.sockets.sockets.values()) if (s.data.user) sendChannels(s);
  pushAdminChannels();
};
const pushAdminUsers = () => { for (const s of io.sockets.sockets.values()) if (s.data.admin) sendAdminUsers(s); };
const kick = key => {
  for (const [t, u] of sessions) if (lc(u.name) === key) revokeSession(t);
  for (const s of io.sockets.sockets.values()) if (s.data.user && lc(s.data.user.name) === key) { s.data.user = null; syncSocketRooms(s, null); s.emit('auth error', 'Your session was ended by an administrator. Please sign in again.'); }
};

// IT Library: apps, documents, videos and tools published by IT staff for all employees
const LIB = process.env.LIBRARY_DIR ? path.resolve(process.env.LIBRARY_DIR) : path.join(__dirname, 'library'), LIB_DB = path.join(__dirname, 'library.json');
const LIB_MAX_MB = Math.min(10240, Math.max(1, Number.parseInt(process.env.LIB_MAX_MB || '10240', 10) || 10240));
const LIB_MAX = LIB_MAX_MB * 1024 * 1024;
const LIB_CATS = ['Apps & Software', 'Documents', 'Videos', 'Other'];
for (const dir of [UP, LIB]) {
  try { fs.mkdirSync(dir, { recursive: true }); }
  catch (e) { console.error('Cannot use the storage folder ' + dir + ' (' + e.message + '). Is the drive connected? Check storage.json or run setup-storage.ps1.'); process.exit(1); }
}
console.log('Library folder: ' + LIB + '\nUploads folder: ' + UP);
let library = asArray(loadJson(LIB_DB, []), []);

const saveLib = makeDebouncedSaver(LIB_DB, () => library, 1000);

function storageInfo(dir) { try { const st = fs.statfsSync(dir); const total = Number(st.blocks) * Number(st.bsize), free = Number(st.bavail) * Number(st.bsize); return { total, free, used: Math.max(0, total - free), percent: total ? Math.round((total - free) / total * 100) : 0, warning: free < 10 * 1024 ** 3 || (total > 0 && free / total < 0.10) }; } catch (e) { return { total: 0, free: 0, used: 0, percent: 0, warning: true, error: 'Volume capacity is unavailable on this platform' }; } }
const acctOf = u => u && accounts[lc(u.name)];
const isPublisher = u => !!(acctOf(u) && acctOf(u).publisher);
const isManager = u => !!(acctOf(u) && acctOf(u).manager);
const isDisabled = u => !!(acctOf(u) && acctOf(u).disabled);
const pushLib = () => { for (const s of io.sockets.sockets.values()) if (s.data.user) s.emit('library', library); };

// IT Help Desk (ticketing)
const TK_DB = path.join(__dirname, 'tickets.json');
const TK_STATUS = ['Open', 'In progress', 'Waiting on user', 'Resolved', 'Closed'];
const TK_CATS = ['Laptop / Computer', 'Network / Wi-Fi', 'Printer', 'Software / Apps', 'Email / Password', 'ODOO / ERP', 'CCTV', 'Other'];
const TK_PRIO = ['Normal', 'High', 'Urgent'];
let tickets = asArray(loadJson(TK_DB, []), []);
const saveTickets = makeDebouncedSaver(TK_DB, () => tickets, 400);
const itNames = () => Object.values(accounts).filter(a => a.publisher).map(a => a.name);
const canSeeTicket = (u, t) => !!u && !!t && (isPublisher(u) || isManager(u) || lc(u.name) === lc(t.createdBy) || (t.assignedTo && lc(u.name) === lc(t.assignedTo)));
const deskStats = () => {
  const fr = tickets.filter(t => t.firstResponseAt).slice(-50).map(t => (t.firstResponseAt - t.ts) / 60000).sort((a, b) => a - b);
  const rated = tickets.filter(t => t.rating);
  return {
    medianResponseMin: fr.length ? Math.max(1, Math.round(fr[Math.floor(fr.length / 2)])) : null,
    avgRating: rated.length ? +(rated.reduce((a, t) => a + t.rating, 0) / rated.length).toFixed(1) : null,
    resolvedWeek: tickets.filter(t => t.resolvedAt && Date.now() - t.resolvedAt < 7 * 864e5).length
  };
};
const emitTicket = t => {
  for (const s of io.sockets.sockets.values()) if (canSeeTicket(s.data.user, t)) s.emit('ticket update', t);
  const st = deskStats();
  for (const s of io.sockets.sockets.values()) if (s.data.user) s.emit('desk stats', st);
};
const alertUsers = (pred, payload) => { for (const s of io.sockets.sockets.values()) if (s.data.user && pred(s.data.user)) s.emit('ticket alert', payload); };
const CASES_DB = path.join(__dirname, 'cases.json');
const STATUSES = ['Requested', 'In progress', 'Confirmed', 'Receipt attached', 'Closed', 'Rejected'];
const KINDS = ['Payment confirmation', 'Invoice / receipt request', 'Status update'];
let cases = asArray(loadJson(CASES_DB, []), []);
const saveCases = makeDebouncedSaver(CASES_DB, () => cases, 400);

const app = express();
const hasPem = fs.existsSync(CERTS + '/key.pem') && fs.existsSync(CERTS + '/cert.pem');
const hasPfx = fs.existsSync(CERTS + '/server.pfx') && fs.existsSync(CERTS + '/server.pfx.pass');
const secure = hasPem || hasPfx;
const tlsOptions = () => hasPem
  ? { key: fs.readFileSync(CERTS + '/key.pem'), cert: fs.readFileSync(CERTS + '/cert.pem') }
  : { pfx: fs.readFileSync(CERTS + '/server.pfx'), passphrase: fs.readFileSync(CERTS + '/server.pfx.pass', 'utf8').trim() };
const server = secure ? https.createServer(tlsOptions(), app) : http.createServer(app);
server.requestTimeout = 30 * 60 * 1000;
server.headersTimeout = 60 * 1000;
server.keepAliveTimeout = 65 * 1000;
const io = new Server(server, { maxHttpBufferSize: 1e6, pingInterval: 10000, pingTimeout: 20000, perMessageDeflate: { threshold: 2048 } });

app.disable('x-powered-by');
app.get('/health', (req, res) => { const info = storageInfo(LIB); res.json({ ok: true, uptime: Math.round(process.uptime()), libraryFreeGb: info.error ? null : Math.round(info.free / 1073741824 * 10) / 10 }); });
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' }); next(); });
app.get('/sw.js', (req, res, next) => { res.set('Cache-Control', 'no-cache'); next(); });
app.get('/manifest.webmanifest', (req, res, next) => { res.type('application/manifest+json'); next(); });
// Text assets are sent gzip-compressed (about 4x smaller: matters on phones). Compressed copies are cached in memory.
const PUB = path.join(__dirname, 'public'), zcache = new Map();
app.use((req, res, next) => {
  if (req.method !== 'GET' || !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
  const rel = req.path === '/' ? '/index.html' : req.path;
  if (!/\.(js|css|html|svg|webmanifest|json)$/.test(rel)) return next();
  const file = path.join(PUB, path.normalize(rel));
  if (!file.startsWith(PUB + path.sep)) return next();
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return next();
    const tag = st.mtimeMs + ':' + st.size, hit = zcache.get(file);
    const send = gz => {
      res.set({ 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding', 'ETag': 'W/"' + tag + '"', 'Cache-Control': 'no-cache' });
      if (req.headers['if-none-match'] === 'W/"' + tag + '"') return res.status(304).end();
      res.type(path.extname(file)).send(gz);
    };
    if (hit && hit.tag === tag) return send(hit.gz);
    fs.readFile(file, (e2, buf) => e2 ? next() : require('zlib').gzip(buf, { level: 6 }, (e3, gz) => { if (e3) return next(); zcache.set(file, { tag, gz }); send(gz); }));
  });
});
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => { if (file.endsWith('.apk')) res.set({ 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="OfficeConnect.apk"', 'Cache-Control': 'no-cache' }); }
}));

// ---------- storage ----------
// Messages are kept in one file per day (messages-YYYY-MM-DD.json). Saving a new message only rewrites today's small file,
// so the server stays fast however many months of chat there are. The old single messages.json is migrated automatically.
const shardKey = ts => new Date(ts || 0).toISOString().slice(0, 10);
const SHARD_RE = /^messages-(\d{4}-\d{2}-\d{2})\.json$/;
const shardPaths = new Map();
const activeShardFile = key => path.join(MSG_DIR, 'messages-' + key + '.json');
const archiveShardFile = key => path.join(ARCHIVE_DIR, key.slice(0, 7), 'messages-' + key + '.json');
const shardFile = key => shardPaths.get(key) || activeShardFile(key);
const listShardFiles = () => {
  const out = [];
  const walk = dir => { if (!fs.existsSync(dir)) return; for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, ent.name); if (ent.isDirectory()) walk(full); else { const m = SHARD_RE.exec(ent.name); if (m) out.push({ key: m[1], file: full }); } } };
  walk(MSG_DIR); return out.sort((a,b) => a.key.localeCompare(b.key) || Number(a.file.includes(path.sep + 'archive' + path.sep)) - Number(b.file.includes(path.sep + 'archive' + path.sep)));
};
let messages = [];
{
  const seen = new Set();
  const add = list => { for (const m of asArray(list, [])) if (m && m.id && !seen.has(m.id)) { seen.add(m.id); messages.push(m); } };
  for (const item of listShardFiles()) {
    // Prefer active copies if a previous interrupted archive left both copies behind.
    const current = shardPaths.get(item.key);
    if (!current || (current.includes(path.sep + 'archive' + path.sep) && !item.file.includes(path.sep + 'archive' + path.sep))) shardPaths.set(item.key, item.file);
    add(loadJson(item.file, []));
  }
  if (fs.existsSync(LEGACY_DB)) add(loadJson(LEGACY_DB, [])); // old single-file history remains untouched as a recovery copy
  messages.sort((a, b) => (a.ts || 0) - (b.ts || 0));
}
const messagesById = new Map(), byChannel = new Map(), byShard = new Map(), byFile = new Map();
const indexMessage = m => {
  messagesById.set(m.id, m);
  (byChannel.get(m.channel) || byChannel.set(m.channel, []).get(m.channel)).push(m);
  const k = shardKey(m.ts); (byShard.get(k) || byShard.set(k, []).get(k)).push(m);
  if (m.file && m.file.url) { const b = path.basename(m.file.url); (byFile.get(b) || byFile.set(b, []).get(b)).push(m); }
};
const rebuildMessageIndex = () => {
  messagesById.clear(); byChannel.clear(); byShard.clear(); byFile.clear();
  for (const m of messages) if (m && m.id) indexMessage(m);
};
rebuildMessageIndex();
const findMsg = id => id ? messagesById.get(String(id)) : null;

// save(m) / save([m, ...]) = these messages changed; save('all') = rewrite every day (after deleting messages).
const dirtyDays = new Set(); let writingDays = false, dayTimer = null; const inflightDays = new Set();
const writeDayAsync = async key => {
  const arr = byShard.get(key) || [], file = shardFile(key);
  if (!arr.length) { await fsp.rm(file, { force: true }); return; }
  await fsp.writeFile(file + '.tmp', JSON.stringify(arr)); await fsp.rename(file + '.tmp', file);
};
const flushDays = async () => {
  dayTimer = null;
  if (writingDays) return;
  writingDays = true;
  const keys = [...dirtyDays]; dirtyDays.clear();
  for (const key of keys) {
    inflightDays.add(key);
    try { await writeDayAsync(key); }
    catch (e) { dirtyDays.add(key); console.error('Save failed for messages ' + key + ' (will retry): ' + e.message); }
    inflightDays.delete(key);
  }
  writingDays = false;
  if (dirtyDays.size) scheduleDays(keys.some(k => dirtyDays.has(k)) ? 3000 : 400);
};
const scheduleDays = ms => { if (!dayTimer) dayTimer = setTimeout(flushDays, ms); };
const save = arg => {
  if (arg === 'all') {
    for (const k of byShard.keys()) dirtyDays.add(k);
    for (const item of listShardFiles()) dirtyDays.add(item.key); // include active and archived days
  } else for (const m of [].concat(arg || [])) if (m && m.ts != null) dirtyDays.add(shardKey(m.ts));
  scheduleDays(400);
};
save.flushSync = () => {
  const keys = new Set([...dirtyDays, ...inflightDays]); dirtyDays.clear();
  for (const key of keys) {
    const arr = byShard.get(key) || [], file = shardFile(key);
    if (!arr.length) { try { fs.rmSync(file, { force: true }); } catch (_) {} continue; }
    fs.writeFileSync(file + '.tmp', JSON.stringify(arr)); fs.renameSync(file + '.tmp', file);
  }
};
savers.push(save);
if (fs.existsSync(LEGACY_DB)) { // migrate old single-file history into the new folder; retain the original file as a rollback copy
  save('all'); save.flushSync();
  const aside = LEGACY_DB + '.imported-' + new Date().toISOString().slice(0, 10) + '.bak';
  try { fs.renameSync(LEGACY_DB, aside); console.log('messages.json was imported into data\\messages. The old file was kept as ' + path.basename(aside) + ' (it is not read again).'); }
  catch (e) { console.error('Imported messages.json but could not set it aside (' + e.message + '). Rename or move it so cleared messages do not return after a restart.'); }
}

// Move daily shards older than 30 days into month-based archive folders. This is a move, not deletion.
const archiveOldMessages = () => {
  const cutoff = new Date(); cutoff.setHours(0,0,0,0); cutoff.setDate(cutoff.getDate() - 30);
  let moved = 0;
  for (const item of listShardFiles()) {
    const day = new Date(item.key + 'T00:00:00.000Z');
    if (day >= cutoff || item.file.includes(path.sep + 'archive' + path.sep)) continue;
    const dest = archiveShardFile(item.key); fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) {
      const oldRows = asArray(loadJson(dest, []), []), newRows = asArray(loadJson(item.file, []), []), seen = new Set(oldRows.map(x => x && x.id));
      for (const row of newRows) if (row && row.id && !seen.has(row.id)) oldRows.push(row);
      fs.writeFileSync(dest + '.tmp', JSON.stringify(oldRows)); fs.renameSync(dest + '.tmp', dest); fs.unlinkSync(item.file);
    } else fs.renameSync(item.file, dest);
    shardPaths.set(item.key, dest); moved++;
  }
  if (moved) console.log('Archived ' + moved + ' message day-file(s) older than 30 days. History remains searchable.');
};
archiveOldMessages();
setInterval(archiveOldMessages, 24 * 60 * 60 * 1000).unref();
const historyFor = user => { // the latest 500 messages the person may see, without scanning every message ever sent
  const out = [];
  for (const [ch, arr] of byChannel) if (canAccess(user, ch)) for (let i = Math.max(0, arr.length - 500); i < arr.length; i++) out.push(arr[i]);
  out.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return out.slice(-500);
};

// ---------- uploads & per-item file authorization ----------
// Browsers send UTF-8 file names; busboy may hand them over as latin1 ("áˆªáŠ•..."). Repair that, and remove path characters.
const fixName = n => {
  let v = String(n || 'file');
  if (/[\u0080-\u00ff]/.test(v) && !/[\u0100-\uffff]/.test(v)) { const d = Buffer.from(v, 'latin1').toString('utf8'); if (!d.includes('\ufffd')) v = d; }
  return v.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 200) || 'file';
};
const BLOCKED = /\.(exe|bat|cmd|com|msi|scr|vbs|ps1|js|jar|html?|svg|dll)$/i;
const upload = multer({
  storage: multer.diskStorage({
    destination: UP,
    filename: (q, f, cb) => { f.originalname = fixName(f.originalname); cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '-' + f.originalname.replace(/[^\w.-]/g, '_')); }
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (q, f, cb) => BLOCKED.test(fixName(f.originalname)) ? cb(new Error('This file type is not allowed')) : cb(null, true)
});
// Sessions survive a server restart. Only a SHA-256 hash of each token is kept (map key and sessions.json), never the token itself.
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESS_DB = path.join(__dirname, 'sessions.json');
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const sessions = new Map();       // sha256(token) -> { name, department, createdAt, status }
const sessionExpiry = new Map();  // sha256(token) -> expiry timestamp
const saveSessions = makeDebouncedSaver(SESS_DB, () => {
  const o = {};
  for (const [k, u] of sessions) o[k] = { name: u.name, department: u.department, createdAt: u.createdAt || 0, expiry: sessionExpiry.get(k) || 0 };
  return o;
}, 1000);
for (const [k, s0] of Object.entries(asObject(loadJson(SESS_DB, {}), {}))) {
  const a = s0 && accounts[lc(s0.name)];
  if (a && !a.disabled && s0.expiry > Date.now()) { sessions.set(k, { name: a.name, department: a.department, createdAt: s0.createdAt || 0 }); sessionExpiry.set(k, s0.expiry); }
}
const tokenFromRequest = req => {
  const header = req.get('x-token'); if (header) return header;
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)oc_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
};
const revokeSession = key => {
  if (!key) return;
  sessions.delete(key); sessionExpiry.delete(key); saveSessions();
  for (const s of io.sockets.sockets.values()) if (s.data.token === key) { s.data.user = null; s.data.token = null; syncSocketRooms(s, null); s.emit('auth error', 'Your session has expired or you signed out. Please sign in again.'); }
};
const getSession = token => {
  const key = token ? sha(token) : '';
  if (!key || !sessions.has(key)) return null;
  if ((sessionExpiry.get(key) || 0) <= Date.now()) { revokeSession(key); return null; }
  const u = sessions.get(key);
  if (!u || isDisabled(u)) { revokeSession(key); return null; }
  return u;
};
const setSessionCookie = (res, token) => res.cookie('oc_session', token, { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge: SESSION_TTL_MS });
const clearSessionCookie = res => res.clearCookie('oc_session', { httpOnly: true, sameSite: 'strict', secure, path: '/' });

function matchesFilename(fileObj, filename) {
  if (!fileObj || !fileObj.url || !filename) return false;
  return fileObj.url === filename ||
    fileObj.url.endsWith('/' + filename) ||
    fileObj.url.endsWith('\\' + filename);
}

function canUserAccessRoom(user, channelId) {
  if (!user || !channelId) return false;
  const uname = lc(user.name);
  const sCh = String(channelId);
  if (sCh.startsWith('dm:')) {
    return sCh.slice(3).split('__').includes(uname);
  }
  const ch = chanOf(sCh);
  return !!ch && visible(ch, user);
}

const matchFile = (rec, filename) => { // the file object of a record (message, ticket, case, library item) that has this stored name
  if (!rec) return null;
  if (matchesFilename(rec.file, filename)) return rec.file;
  const h = Array.isArray(rec.history) ? rec.history.find(x => x && matchesFilename(x.file, filename)) : null;
  return h ? h.file : null;
};

// Returns { name } (the original file name) when the user may download this file, otherwise null.
function findDownloadable(user, filename, kind, isPrivileged) {
  if (!user || !filename) return null;
  const uname = lc(user.name), udept = lc(user.department);
  if (kind === 'library') {
    const item = library.find(it => it && matchesFilename(it.file, filename));
    return item ? { name: item.file.originalName } : null;
  }
  // chat messages: the user must be able to open the channel, DM or group
  const m = (byFile.get(filename) || []).find(x => !x.deleted && matchesFilename(x.file, filename) && canUserAccessRoom(user, x.channel));
  if (m) return { name: m.file.originalName };
  // help desk tickets and their replies: IT/manager, the requester or the assignee
  for (const t of tickets) {
    const f = t && matchFile(t, filename);
    if (f && (isPrivileged || lc(t.createdBy) === uname || (t.assignedTo && lc(t.assignedTo) === uname))) return { name: f.originalName };
  }
  // client cases: IT/manager, the creator or an involved department
  for (const c of cases) {
    const f = c && matchFile(c, filename);
    if (f && (isPrivileged || lc(c.createdBy) === uname || [c.createdDept, c.targetDept].filter(Boolean).map(lc).includes(udept))) return { name: f.originalName };
  }
  return null;
}

const servePrivateFile = async (folder, req, res, kind) => {
  const session = getSession(tokenFromRequest(req));
  if (!session) return res.status(401).send('Please sign in to access this file.');

  const key = lc(session.name);
  const acct = accounts[key];
  if (!acct || acct.disabled) {
    return res.status(403).send('Account disabled or invalid.');
  }

  const liveUser = { name: acct.name, department: acct.department };
  const isPrivileged = !!(acct.publisher || acct.manager);

  const name = String(req.params.filename || '');
  if (!name || path.basename(name) !== name || name.includes('\\') || name.includes('/')) return res.sendStatus(404);

  const full = path.join(folder, name);
  let st;
  try {
    st = await fsp.stat(full);
  } catch (e) {
    return res.sendStatus(404);
  }
  if (!st.isFile()) return res.sendStatus(404);

  const found = findDownloadable(liveUser, name, kind, isPrivileged);
  if (!found) return res.status(403).send('You do not have permission to access this file.');
  // The file keeps the name it had when it was uploaded (the stored name has a time stamp in front of it).
  const original = fixName(found.name || name.replace(/^\d{10,}-[0-9a-f]{12,16}-/, ''));

  const inline = kind === 'upload'
    ? /\.(jpe?g|png|gif|webp|mp3|wav|m4a|ogg|mp4|webm|ogv|m4v|mov|pdf)$/i.test(name)
    : /\.(mp4|webm|ogv|m4v|mov|pdf|jpe?g|png|gif|webp)$/i.test(name);
  const ascii = original.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_'), utf8 = encodeURIComponent(original).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  res.set({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': (inline && req.query.dl !== '1' ? 'inline' : 'attachment') + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + utf8
  });
  res.sendFile(full, { acceptRanges: true, cacheControl: false }, err => {
    if (err && !res.headersSent) res.sendStatus(err.statusCode || 500);
  });
};
app.get('/uploads/:filename', (req, res) => { void servePrivateFile(UP, req, res, 'upload'); });
app.get('/library/:filename', (req, res) => { void servePrivateFile(LIB, req, res, 'library'); });
app.post('/session/cookie', (req, res) => {
  const token = req.get('x-token'); if (!getSession(token)) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  sessionExpiry.set(sha(token), Date.now() + SESSION_TTL_MS); saveSessions(); setSessionCookie(res, token); res.json({ ok: true });
});
app.post('/session/logout', (req, res) => {
  const token = tokenFromRequest(req); if (token) revokeSession(sha(token));
  clearSessionCookie(res); res.json({ ok: true });
});
setInterval(() => { for (const [t, expiry] of sessionExpiry) if (expiry <= Date.now()) revokeSession(t); }, 60000).unref();
app.post('/upload', (req, res) => {
  if (!getSession(req.get('x-token'))) return res.status(401).json({ error: 'Not signed in' });
  upload.single('file')(req, res, err => {
    if (err || !req.file) return res.status(400).json({ error: err ? err.message : 'No file uploaded' });
    res.json({ url: '/uploads/' + req.file.filename, originalName: fixName(req.file.originalname), size: (req.file.size / 1024).toFixed(1) + ' KB' });
  });
});

// ---------- IT library files ----------
// Large files are uploaded as parallel parts that are written straight into their final position in one pre-allocated file:
// no temporary copies, no re-assembly step at the end, and an interrupted upload can resume.
const CHUNK_DIR = path.join(LIB, '.officeconnect-chunks');
fs.mkdirSync(CHUNK_DIR, { recursive: true });
const CHUNK_BYTES = 16 * 1024 * 1024;
const chunkSessions = new Map();         // id -> { id, user, key, size, chunk, total, name, title, desc, category, received:Set, part, createdAt }
const completedChunkUploads = new Map(); // id -> result (so a repeated "complete" is harmless)
const safeStoredName = name => String(name || 'file').replace(/[^\w.-]/g, '_').slice(0, 180) || 'file';
const metaPath = id => path.join(CHUNK_DIR, id + '.json');
const persistChunk = s0 => fsp.writeFile(metaPath(s0.id), JSON.stringify({ ...s0, user: { name: s0.user.name }, received: [...s0.received] })).catch(() => {});
const dropChunkSession = async id => {
  chunkSessions.delete(id);
  await fsp.rm(path.join(CHUNK_DIR, id + '.part'), { force: true }).catch(() => {});
  await fsp.rm(metaPath(id), { force: true }).catch(() => {});
};
for (const f of fs.readdirSync(CHUNK_DIR)) { // restore unfinished uploads after a restart; remove anything old or orphaned
  const full = path.join(CHUNK_DIR, f), id = f.replace(/\.(json|part)$/, '');
  try {
    if (f.endsWith('.json')) {
      const m = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (Date.now() - m.createdAt < 24 * 3600e3 && fs.existsSync(path.join(CHUNK_DIR, id + '.part'))) { m.received = new Set(m.received); chunkSessions.set(m.id, m); continue; }
    } else if (f.endsWith('.part') && fs.existsSync(metaPath(id))) continue;
    fs.rmSync(full, { recursive: true, force: true });
  } catch (e) { try { fs.rmSync(full, { recursive: true, force: true }); } catch (_) {} }
}
const libGuess = ext => /^(exe|msi|zip|7z|rar|apk|dmg|iso|bat|ps1|cab|msix|appx)$/i.test(ext) ? 'Apps & Software'
  : /^(mp4|webm|mov|m4v|avi|mkv|ogv)$/i.test(ext) ? 'Videos'
  : /^(pdf|docx?|xlsx?|pptx?|txt|csv|md|rtf)$/i.test(ext) ? 'Documents' : 'Other';
const publisherOrFail = (req, res) => {
  const u = getSession(req.get('x-token') || tokenFromRequest(req));
  if (!isPublisher(u)) { res.status(403).json({ error: 'Only IT publishers can add items.' }); return null; }
  return u;
};
const mySession = (req, res, u) => {
  const s0 = chunkSessions.get(String(req.params.id));
  if (!s0 || lc(s0.user.name) !== lc(u.name)) { res.status(404).json({ error: 'This upload is no longer available. Please start it again.', restart: true }); return null; }
  return s0;
};

app.post('/library/upload/init', express.json({ limit: '20kb' }), async (req, res) => {
  const u = publisherOrFail(req, res); if (!u) return;
  try {
    const b = req.body || {}, size = Number(b.size), name = fixName(b.name), key = String(b.key || '').slice(0, 200);
    if (!Number.isSafeInteger(size) || size < 1) return res.status(400).json({ error: 'The file is empty or its size is unknown.' });
    if (size > LIB_MAX) return res.status(413).json({ error: 'File exceeds the ' + LIB_MAX_MB + ' MB IT Library maximum.' });
    const old = key && [...chunkSessions.values()].find(x => x.key === key && x.size === size && lc(x.user.name) === lc(u.name));
    if (old) return res.json({ uploadId: old.id, chunk: old.chunk, total: old.total, received: [...old.received] }); // resume
    const info = storageInfo(LIB);
    if (!info.error && info.free < size + 256 * 1024 * 1024) return res.status(507).json({ error: 'Not enough free space on the library drive for this file.' });
    const id = crypto.randomUUID(), part = path.join(CHUNK_DIR, id + '.part');
    const fh = await fsp.open(part, 'w'); await fh.truncate(size); await fh.close();
    const s0 = { id, user: { name: u.name }, key, size, chunk: CHUNK_BYTES, total: Math.ceil(size / CHUNK_BYTES), name, title: String(b.title || '').trim().slice(0, 100), desc: String(b.desc || '').trim().slice(0, 400), category: String(b.category || ''), received: new Set(), part, createdAt: Date.now() };
    chunkSessions.set(id, s0); persistChunk(s0);
    res.json({ uploadId: id, chunk: s0.chunk, total: s0.total, received: [] });
  } catch (e) { res.status(500).json({ error: 'Could not start the upload: ' + e.message }); }
});

app.put('/library/upload/:id/:index', (req, res) => {
  const u = publisherOrFail(req, res); if (!u) return;
  const s0 = mySession(req, res, u); if (!s0) return;
  const i = Number(req.params.index);
  if (!Number.isInteger(i) || i < 0 || i >= s0.total) return res.status(400).json({ error: 'Invalid part number.' });
  const expected = i === s0.total - 1 ? s0.size - s0.chunk * (s0.total - 1) : s0.chunk;
  if (Number(req.get('content-length')) !== expected) { req.resume(); return res.status(400).json({ error: 'Unexpected part size.' }); }
  let got = 0, done = false;
  const ws = fs.createWriteStream(s0.part, { flags: 'r+', start: i * s0.chunk });
  const fail = (code, msg) => { if (done) return; done = true; ws.destroy(); if (!res.headersSent) res.status(code).json({ error: msg }); };
  req.on('data', c => { got += c.length; });
  req.on('close', () => { if (!req.complete) { done = true; ws.destroy(); } }); // browser cancelled
  ws.on('error', e => fail(500, 'Could not write the part: ' + e.message));
  ws.on('finish', () => {
    if (done) return; done = true;
    if (got !== expected) return res.status(400).json({ error: 'Part was incomplete.' });
    s0.received.add(i); persistChunk(s0);
    res.json({ ok: true, received: s0.received.size, total: s0.total });
  });
  req.pipe(ws);
});

app.post('/library/upload/:id/complete', async (req, res) => {
  const u = publisherOrFail(req, res); if (!u) return;
  if (completedChunkUploads.has(req.params.id)) return res.json(completedChunkUploads.get(req.params.id));
  const s0 = mySession(req, res, u); if (!s0) return;
  try {
    if (s0.received.size !== s0.total) return res.status(409).json({ error: 'Some parts are missing. Please retry.', missing: Array.from({ length: s0.total }, (_, k) => k).filter(k => !s0.received.has(k)) });
    const st0 = await fsp.stat(s0.part);
    if (st0.size !== s0.size) return res.status(409).json({ error: 'Size check failed. Please retry.' });
    const finalName = Date.now() + '-' + crypto.randomBytes(8).toString('hex') + '-' + safeStoredName(s0.name);
    await fsp.rename(s0.part, path.join(LIB, finalName));
    const ext = (s0.name.match(/\.(\w+)$/) || [])[1] || '';
    library.push({
      id: crypto.randomUUID(), title: s0.title || s0.name, desc: s0.desc || '', category: LIB_CATS.includes(s0.category) ? s0.category : libGuess(ext),
      file: { url: '/library/' + finalName, originalName: s0.name, size: s0.size }, by: u.name, ts: Date.now(), downloads: 0
    });
    saveLib(); pushLib(); adminLog(u.name + ' published "' + s0.name + '" to the IT Library');
    const result = { ok: true, size: s0.size };
    completedChunkUploads.set(s0.id, result); setTimeout(() => completedChunkUploads.delete(s0.id), 3600e3).unref();
    chunkSessions.delete(s0.id); fsp.rm(metaPath(s0.id), { force: true }).catch(() => {});
    res.json(result);
  } catch (e) { res.status(500).json({ error: 'Could not finish the upload: ' + e.message }); }
});

app.delete('/library/upload/:id', async (req, res) => { // cancel
  const u = publisherOrFail(req, res); if (!u) return;
  const s0 = chunkSessions.get(String(req.params.id));
  if (s0 && lc(s0.user.name) === lc(u.name)) await dropChunkSession(s0.id);
  res.json({ ok: true });
});
setInterval(async () => {
  const cutoff = Date.now() - 24 * 3600e3;
  for (const [id, s0] of chunkSessions) if (s0.createdAt < cutoff) await dropChunkSession(id);
}, 3600e3).unref();

// ---------- access rules & Socket.IO rooms ----------
function canAccess(u, ch) {
  if (!u || isDisabled(u)) return false;
  if (String(ch).startsWith('dm:')) return String(ch).slice(3).split('__').includes(lc(u.name));
  const c = chanOf(ch);
  return !!c && visible(c, u);
}
function targetFor(u, ch) {
  if (ch.startsWith('dm:')) { const p = ch.slice(3).split('__'); return { user: p.find(x => x !== lc(u.name)) || p[0] }; }
  const c = chanOf(ch);
  if (c && c.members) return { users: c.members.filter(n => n !== lc(u.name)) };
  if (c && c.depts) return { not: u.department };
  if (c && c.scope !== 'all') return { dept: u.department };
  return { not: u.department };
}
const isTarget = (u, m) => m.target && (m.target.users ? m.target.users.includes(lc(u.name)) : m.target.user ? lc(u.name) === m.target.user : m.target.not ? (u.department !== m.target.not && lc(u.name) !== lc(m.sender)) : u.department === m.target.dept && lc(u.name) !== lc(m.sender));

function syncSocketRooms(socket, user) {
  for (const room of socket.rooms) {
    if (room.startsWith('ch:') || room.startsWith('user:')) socket.leave(room);
  }
  if (!user) return;
  socket.join('user:' + lc(user.name));
  for (const c of channels) {
    if (visible(c, user)) socket.join('ch:' + c.id);
  }
}

function emitTo(ch, event, payload) {
  const sCh = String(ch || '');
  if (sCh.startsWith('dm:')) {
    const parts = sCh.slice(3).split('__').filter(Boolean);
    for (const s of io.sockets.sockets.values()) {
      if (s.data.user && parts.includes(lc(s.data.user.name))) s.emit(event, payload);
    }
    return;
  }
  io.to('ch:' + sCh).emit(event, payload);
}

function post(u, d, trustedForward) {
  const ch = String(d.channel || '');
  if (!canAccess(u, ch)) return;
  const text = cleanText(d.text);
  let file = null;
  const f = d.file;
  if (f && /^\/uploads\/[\w.-]+$/.test(f.url || '') && fs.existsSync(path.join(UP, path.basename(f.url))))
    file = { url: f.url, originalName: String(f.originalName || 'file').slice(0, 200), size: String(f.size || '').slice(0, 20) };
  if (!text && !file) return;
  const m = { id: crypto.randomUUID(), channel: ch, sender: u.name, department: u.department, text, file, ts: Date.now() };
  if (trustedForward && d.forwardedFrom && typeof d.forwardedFrom.sender === 'string') m.forwardedFrom = { sender: d.forwardedFrom.sender.slice(0, 80), ts: Number(d.forwardedFrom.ts) || 0 };
  const ref = d.replyTo && findMsg(d.replyTo);
  if (ref && ref.channel === ch && !ref.deleted) m.replyTo = { id: ref.id, sender: ref.sender, text: (ref.text || (ref.file && ref.file.originalName) || '').slice(0, 120) };
  if (d.urgent) Object.assign(m, { urgent: true, target: targetFor(u, ch), ack: null, escalated: false });
  messages.push(m);
  indexMessage(m);
  save(m);
  m.delivered = [...io.sockets.sockets.values()].some(s => s.data.user && lc(s.data.user.name) !== lc(u.name) && canAccess(s.data.user, ch));
  emitTo(ch, 'message', m);
  return m;
}
const emitCase = c => { for (const s of io.sockets.sockets.values()) if (s.data.user) s.emit('case update', c); };

const sendChannels = s => s.emit('channels', channels.filter(c => visible(c, s.data.user)));

// ---------- realtime ----------
io.on('connection', socket => {
  socket.emit('departments', DEPTS);
  let count = 0, lastTypingAt = 0;
  const limiter = setInterval(() => { count = 0; }, 10000);
  const rateLimited = (max = 45) => {
    if (++count > max) {
      socket.emit('action error', 'You are sending requests too quickly. Please wait a moment.');
      return true;
    }
    return false;
  };

  socket.on('register', async d => {
    d = d || {};
    let user, token = d.token, freshLogin = false;
    if (token && getSession(token)) user = getSession(token);
    else if (token && !d.name) return socket.emit('auth error', 'Your session has ended. Please sign in again.');
    else {
      const key = lc(String(d.name || '').trim()), acct = accounts[key], f = fails.get(key) || { n: 0, until: 0 };
      if (f.until > Date.now()) return socket.emit('auth error', 'Too many failed attempts. Try again in a few minutes.');
      if (acct && acct.disabled) return socket.emit('auth error', 'This account is disabled. Please contact your administrator.');
      if (!acct || !(await checkPwAsync(d.password, acct))) {
        if (++f.n >= 5) { f.n = 0; f.until = Date.now() + 5 * 60 * 1000; }
        fails.set(key, f);
        return socket.emit('auth error', 'Wrong name or password.');
      }
      if (!socket.connected) return;
      fails.delete(key);
      user = { name: acct.name, department: acct.department };
      token = crypto.randomBytes(24).toString('hex');
      user.createdAt = Date.now(); sessions.set(sha(token), user); sessionExpiry.set(sha(token), Date.now() + SESSION_TTL_MS); saveSessions();
      acct.lastLoginAt = Date.now();
      freshLogin = true;
      adminLog('employee login: ' + acct.name);
    }
    socket.data.user = user; socket.data.token = sha(token);
    syncSocketRooms(socket, user);
    user.status = user.status || 'Available';
    if (directory[lc(user.name)]) { directory[lc(user.name)].lastSeen = Date.now(); scheduleSaveUsers(); }
    socket.emit('auth success', { ...user, token, publisher: isPublisher(user), manager: isManager(user) });
    sendChannels(socket);
    socket.emit('server version', 6);
    if (freshLogin) saveAccounts();
    scheduleDirectorySync();
    scheduleBroadcastUsers();
    pushAdminSessions();
    socket.emit('history', historyFor(user));
    socket.emit('cases', cases);
    socket.emit('library', library);
    socket.emit('tickets', tickets.filter(t => canSeeTicket(user, t)));
    socket.emit('desk stats', deskStats());
    const dl = [], dlm = [];
    for (const m of messages.slice(-1000)) if (!m.delivered && !m.deleted && lc(m.sender) !== lc(user.name) && canAccess(user, m.channel)) { m.delivered = true; dl.push(m.id); dlm.push(m); }
    if (dl.length) { save(dlm); for (const s of io.sockets.sockets.values()) if (s.data.user) s.emit('delivered', { ids: dl }); }
  });

  socket.on('search messages', d => {
    const u = socket.data.user;
    if (!u || rateLimited(60)) return;
    const channel = String(d && d.channel || '');
    const raw = String(d && d.query || '').trim().slice(0, 160).toLowerCase();
    if (!channel || !canAccess(u, channel)) return socket.emit('search results', { channel, query: raw, results: [] });
    if (!raw) return socket.emit('search results', { channel, query: '', results: [] });
    const tokens = raw.split(/\s+/).filter(Boolean);
    const matches = (byChannel.get(channel) || []).filter(m => {
      if (m.deleted) return false;
      const dt = m.ts ? new Date(m.ts) : null;
      const iso = dt ? [dt.getFullYear(), String(dt.getMonth()+1).padStart(2,'0'), String(dt.getDate()).padStart(2,'0')].join('-') : '';
      const hay = [m.text || '', m.sender || '', m.department || '', m.file && m.file.originalName || ''].join(' ').toLowerCase();
      return tokens.every(t => {
        if (t.startsWith('from:')) { const v=t.slice(5); return String(m.sender || '').toLowerCase().includes(v) || String(m.department || '').toLowerCase().includes(v); }
        if (t.startsWith('date:')) { const v=t.slice(5); const today=new Date(); const todayKey=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('-'); const y=new Date(Date.now()-86400000); const yKey=[y.getFullYear(),String(y.getMonth()+1).padStart(2,'0'),String(y.getDate()).padStart(2,'0')].join('-'); return v==='today' ? iso===todayKey : v==='yesterday' ? iso===yKey : iso.startsWith(v); }
        return hay.includes(t);
      });
    }).slice(-100).reverse();
    socket.emit('search results', { channel, query: raw, results: matches });
  });

  socket.on('forward message', (d, ack) => {
    const u = socket.data.user;
    if (!u || rateLimited(30)) return typeof ack === 'function' && ack({ ok: false, error: 'Please slow down and try again.' });
    const source = findMsg(d && d.messageId);
    const target = String(d && d.channel || '');
    if (!source || source.deleted || !canAccess(u, source.channel) || !canAccess(u, target)) return typeof ack === 'function' && ack({ ok: false, error: 'You cannot forward this message to that conversation.' });
    const forwarded = post(u, { channel: target, text: source.text || '', file: source.file || null, forwardedFrom: { sender: source.sender, ts: source.ts } }, true);
    if (!forwarded) return typeof ack === 'function' && ack({ ok: false, error: 'The message could not be forwarded.' });
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('chat message', d => {
    if (!socket.data.user || !d || rateLimited(30)) return;
    const pc = chanOf(String(d.channel || ''));
    if (pc && pc.archived) return socket.emit('action error', 'This channel is archived and read-only.');
    if (pc && pc.locked && !socket.data.admin && !isManager(socket.data.user)) return socket.emit('action error', 'Only administrators and managers can post in this channel.');
    post(socket.data.user, d);
  });

  socket.on('ack', d => {
    const u = socket.data.user;
    if (!u || rateLimited(40)) return;
    const m = d && findMsg(d.id);
    if (!m || !m.urgent || m.ack || !isTarget(u, m)) return;
    m.ack = { by: u.name, dept: u.department, ts: Date.now() };
    save(m);
    emitTo(m.channel, 'ack update', { id: m.id, ack: m.ack });
    const reply = String(d.reply || '').trim();
    if (reply) post(u, { channel: m.channel, text: '↩ ' + reply });
  });

  socket.on('create channel', d => {
    const u = socket.data.user;
    if (!u || !d || rateLimited(20)) return;
    if (accounts[lc(u.name)] && accounts[lc(u.name)].noCreate) return socket.emit('action error', 'Your account is not allowed to create channels.');
    const id = String(d.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    const scope = d.scope === 'all' ? 'all' : 'multi';
    const depts = [...new Set([...(Array.isArray(d.depts) ? d.depts : []).filter(x => DEPTS.includes(x)), u.department])];
    if (id.length < 2) return socket.emit('channel error', 'Please enter a longer name.');
    if (chanOf(id)) return socket.emit('channel error', 'That channel already exists.');
    channels.push(Object.assign({ id, scope, desc: String(d.desc || '').trim().slice(0, 100) || 'Created by ' + u.name, createdBy: u.name }, scope === 'multi' ? { depts } : {}));
    saveChannels();
    refreshAllSocketRooms();
    for (const s of io.sockets.sockets.values()) if (s.data.user) sendChannels(s);
    socket.emit('channel created', id);
  });

  const ownMsg = d => {
    const u = socket.data.user, m = u && d && findMsg(d.id);
    return m && lc(m.sender) === lc(u.name) && !m.deleted ? m : null;   // ownership check; edit handler enforces its time window
  };
  socket.on('edit message', d => {
    if (!socket.data.user || rateLimited(40)) return;
    const m = ownMsg(d), t = cleanText(d && d.text);
    if (!m || !t || !m.text) return socket.emit('action error', 'You can only edit your own text messages.');

    // Editing is allowed for 30 minutes from the original send time.
    const EDIT_WINDOW_MS = 30 * 60 * 1000;
    const sentAt = Number(m.ts);
    const now = Date.now();
    if (!Number.isFinite(sentAt) || sentAt <= 0 || now < sentAt || now - sentAt > EDIT_WINDOW_MS) {
      return socket.emit('action error', 'Editing is only allowed within 30 minutes of sending.');
    }

    m.text = t;
    m.edited = true;
    m.editedAt = now;
    save(m);
    emitTo(m.channel, 'message update', m);
  });
  // Who may delete a message: its sender at any time, and managers any message in a chat they can open (written to the activity log).
  const removeFileIfUnused = url => { // an attachment is removed from disk when no other message, ticket or case still uses it
    if (!/^\/uploads\//.test(String(url || ''))) return;
    const b = path.basename(url);
    if ((byFile.get(b) || []).some(x => !x.deleted)) return;
    const uses = rec => rec && (matchesFilename(rec.file, b) || (Array.isArray(rec.history) && rec.history.some(h => h && matchesFilename(h.file, b))));
    if (tickets.some(uses) || cases.some(uses)) return;
    fs.unlink(path.join(UP, b), () => {});
  };
  socket.on('delete message', d => {
    const u = socket.data.user;
    if (!u || rateLimited(40)) return;
    const m = findMsg(d && d.id), own = !!m && lc(m.sender) === lc(u.name);
    if (!m || m.deleted || !canAccess(u, m.channel) || !(own || isManager(u))) return socket.emit('action error', 'You can delete your own messages. Managers can delete any message.');
    const fileUrl = m.file && m.file.url;
    Object.assign(m, { deleted: true, text: '', file: null, urgent: false, pinned: false, deletedBy: u.name });
    save(m); emitTo(m.channel, 'message update', m);
    if (!own) adminLog(u.name + ' (manager) deleted a message from ' + m.sender + ' in ' + (String(m.channel).startsWith('dm:') ? 'a private chat' : '#' + m.channel));
    removeFileIfUnused(fileUrl);
  });
  const findVisible = d => {
    const u = socket.data.user, m = u && d && findMsg(d.id);
    return m && canAccess(u, m.channel) && !m.deleted ? m : null;
  };
  socket.on('react', d => {
    if (!socket.data.user || rateLimited(60)) return;
    const m = findVisible(d), e = d && d.emoji;
    if (!m || !['👍', '✅', '👀', '❗'].includes(e)) return;
    const name = socket.data.user.name;
    m.reactions = m.reactions || {};
    const arr = m.reactions[e] || [], i = arr.indexOf(name);
    if (i > -1) arr.splice(i, 1); else arr.push(name);
    if (arr.length) m.reactions[e] = arr; else delete m.reactions[e];
    save(m); emitTo(m.channel, 'message update', m);
  });
  socket.on('pin message', d => {
    if (!socket.data.user || rateLimited(40)) return;
    const m = findVisible(d);
    if (!m) return;
    m.pinned = !m.pinned; save(m); emitTo(m.channel, 'message update', m);
  });
  socket.on('create case', d => {
    const u = socket.data.user;
    if (!u || !d || rateLimited(25)) return;
    const client = String(d.client || '').trim().slice(0, 80);
    if (!client) return socket.emit('action error', 'Client name is required.');
    const c = {
      id: nextId(cases, 'CS-'), client,
      kind: KINDS.includes(d.kind) ? d.kind : 'Status update',
      amount: String(d.amount || '').trim().slice(0, 30), status: 'Requested',
      createdBy: u.name, createdDept: u.department, ts: Date.now(), history: []
    };
    const note = String(d.note || '').trim().slice(0, 1000);
    c.history.push({ by: u.name, dept: u.department, status: 'Requested', note, ts: c.ts });
    cases.push(c); saveCases(); emitCase(c);
    post(u, { channel: 'marketing-finance', urgent: !!d.urgent, text: '📋 ' + c.id + ' · ' + client + ' · ' + c.kind + (c.amount ? ' · ' + c.amount : '') + ' – requested' + (note ? ': ' + note : '') });
  });
  socket.on('update case', d => {
    const u = socket.data.user;
    if (!u || !d || rateLimited(30)) return;
    const c = cases.find(x => x.id === d.id);
    if (!c || !STATUSES.includes(d.status)) return;
    const note = String(d.note || '').trim().slice(0, 1000);
    const msg = post(u, { channel: 'marketing-finance', file: d.file, text: '📋 ' + c.id + ' · ' + c.client + ' → ' + d.status + ' (by ' + u.name + ')' + (note ? ': ' + note : '') });
    const h = { by: u.name, dept: u.department, status: d.status, note, ts: Date.now() };
    if (msg && msg.file) h.file = msg.file;
    c.status = d.status; c.history.push(h); saveCases(); emitCase(c);
  });
  socket.on('seen', ch => {
    const u = socket.data.user;
    if (!u || !canAccess(u, String(ch))) return;
    // Only the latest 500 messages (what the app actually loads) are marked, and the receipt goes only to the people who need it:
    // the senders (for their tick marks) and the reader's own devices. Sending it to the whole room costs users x users messages.
    const ids = [], touched = [], who = new Set([lc(u.name)]), arr = byChannel.get(String(ch)) || [];
    for (let i = arr.length - 1, n = 0; i >= 0 && n < 500; i--, n++) {
      const m = arr[i];
      if (m.deleted || lc(m.sender) === lc(u.name)) continue;
      m.seenBy = m.seenBy || [];
      if (m.seenBy.includes(u.name)) break;
      m.seenBy.push(u.name); ids.push(m.id); touched.push(m); who.add(lc(m.sender));
    }
    if (!ids.length) return;
    save(touched);
    const payload = { channel: ch, name: u.name, ids };
    for (const s of io.sockets.sockets.values()) if (s.data.user && who.has(lc(s.data.user.name))) s.emit('seen', payload);
  });
  socket.on('set status', s => {
    const u = socket.data.user;
    if (!u || !['Available', 'Busy', 'Away'].includes(s)) return;
    u.status = s; scheduleBroadcastUsers();
  });
  socket.on('typing', ch => {
    const u = socket.data.user;
    if (!u || !canAccess(u, ch)) return;
    const now = Date.now();
    if (now - lastTypingAt < 1200) return;
    lastTypingAt = now;
    socket.to('ch:' + ch).emit('typing', { channel: ch, name: u.name });
  });

  // ---- administrator ----
  socket.on('admin login', code => {
    const who = (socket.data.user && socket.data.user.name) || 'login screen';
    if (adminLock.until > Date.now()) return socket.emit('action error', 'Too many failed attempts. Try again in a few minutes.');
    const h = x => crypto.createHash('sha256').update(String(x)).digest();
    if (crypto.timingSafeEqual(h(code), h(ADMIN_CODE))) { adminLock.n = 0; socket.data.admin = true; socket.emit('admin ok'); sendAdminUsers(socket); sendAdminChannels(socket); sendAdminSessions(socket); adminLog(who + ' signed in as administrator'); }
    else {
      if (++adminLock.n >= 5) { adminLock.n = 0; adminLock.until = Date.now() + 5 * 60 * 1000; }
      socket.emit('action error', 'Wrong administrator code.'); adminLog('FAILED admin sign-in from ' + who);
    }
  });
  socket.on('admin clear', d => {
    const u = socket.data.user;
    const who = (u && u.name) || 'administrator';
    if (!socket.data.admin || !d) return socket.emit('action error', 'Administrator sign-in required.');
    const all = d.scope === 'all', ch = String(d.channel || '');
    const gone = messages.filter(m => all || m.channel === ch);
    messages = messages.filter(m => !(all || m.channel === ch));
    rebuildMessageIndex();
    const keep = new Set(cases.flatMap(c => c.history.filter(h => h.file).map(h => path.basename(h.file.url))));
    gone.forEach(m => { if (m.file && !keep.has(path.basename(m.file.url))) fs.unlink(path.join(UP, path.basename(m.file.url)), () => {}); });
    save('all');
    adminLog(who + ' cleared ' + (all ? 'ALL messages' : 'conversation ' + ch) + ' (' + gone.length + ' messages)');
    for (const s of io.sockets.sockets.values()) if (s.data.user) s.emit('cleared', { scope: all ? 'all' : 'channel', channel: ch });
    socket.emit('info', 'Done. ' + gone.length + ' message' + (gone.length === 1 ? '' : 's') + ' cleared.');
  });

  const needAdmin = () => socket.data.admin || (socket.emit('action error', 'Administrator sign-in required.'), false);
  socket.on('admin add user', d => {
    if (!needAdmin() || !d) return;
    const name = String(d.name || '').trim().replace(/\s+/g, ' ').slice(0, 40), key = lc(name), pw = String(d.password || '');
    if (name.length < 2 || !DEPTS.includes(d.department)) return socket.emit('action error', 'Enter a full name and choose a department.');
    if (pw.length < 8) return socket.emit('action error', 'The password must be at least 8 characters.');
    if (accounts[key]) return socket.emit('action error', 'That user already exists.');
    accounts[key] = { name, department: d.department, created: Date.now(), publisher: !!d.publisher, manager: !!d.manager };
    setPw(accounts[key], pw);
    saveAccounts(); rebuildDirectory(); scheduleDirectorySync(); pushAdminUsers();
    adminLog('added user ' + name + ' (' + d.department + ')'); socket.emit('info', 'User ' + name + ' added.');
  });
  socket.on('admin reset password', d => {
    if (!needAdmin() || !d) return;
    const key = lc(d.name || ''), a = accounts[key], pw = String(d.password || '');
    if (!a) return;
    if (pw.length < 8) return socket.emit('action error', 'Type the new password (8+ characters) in the password box first.');
    setPw(a, pw); saveAccounts(); kick(key); scheduleBroadcastUsers();
    adminLog('reset password for ' + a.name); socket.emit('info', 'Password reset for ' + a.name + '. Give it to them privately.');
  });
  socket.on('admin remove user', d => {
    if (!needAdmin() || !d) return;
    const key = lc(d.name || ''), a = accounts[key];
    if (!a) return;
    delete accounts[key]; saveAccounts(); kick(key); rebuildDirectory(); scheduleDirectorySync(); pushAdminUsers(); scheduleBroadcastUsers();
    adminLog('removed user ' + a.name); socket.emit('info', a.name + ' was removed. Their old messages are kept.');
  });
  socket.on('change password', d => {
    const u = socket.data.user, a = u && accounts[lc(u.name)], pw = String((d && d.password) || '');
    if (!a || !checkPw(d && d.old, a)) return socket.emit('action error', 'Your current password is wrong.');
    if (pw.length < 8) return socket.emit('action error', 'The new password must be at least 8 characters.');
    setPw(a, pw); saveAccounts(); socket.emit('info', 'Password changed.');
  });

  socket.on('admin add dept', d => {
    if (!needAdmin() || !d) return;
    const name = String(d.name || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_-]{1,19}$/.test(name)) return socket.emit('action error', 'Department name: 2-20 letters or numbers, no spaces (use - or _).');
    if (DEPTS.some(x => lc(x) === lc(name))) return socket.emit('action error', 'That department already exists.');
    DEPTS.push(name); saveDepts(); pushDepts(); if (ensureDeptChannels()) broadcastChannels(); adminLog('added department ' + name); socket.emit('info', 'Department ' + name + ' added.');
  });
  socket.on('admin remove dept', d => {
    if (!needAdmin() || !d) return;
    const name = DEPTS.find(x => x === d.name);
    if (!name) return;
    if (Object.values(accounts).some(a => a.department === name) || channels.some(c => c.scope === name || (c.depts || []).includes(name))) return socket.emit('action error', 'Move or remove its users and channels first.');
    DEPTS = DEPTS.filter(x => x !== name); saveDepts(); pushDepts(); adminLog('removed department ' + name);
  });
  socket.on('admin set manager', d => {
    if (!needAdmin() || !d) return;
    const a = accounts[lc(d.name || '')];
    if (!a) return;
    a.manager = !!d.value; saveAccounts(); pushAdminUsers();
    for (const s of io.sockets.sockets.values()) if (s.data.user && lc(s.data.user.name) === lc(a.name)) s.emit('manager', a.manager);
    adminLog((a.manager ? 'made ' : 'removed manager role from ') + a.name);
    socket.emit('info', a.name + (a.manager ? ' is now a manager (can post in locked channels).' : ' is no longer a manager.'));
  });
  socket.on('admin edit channel', d => {
    if (!needAdmin() || !d) return;
    const c = chanOf(String(d.id || ''));
    if (!c) return;
    if (c.members) {
      if (Array.isArray(d.members)) {
        const m = [...new Set(d.members.map(x => lc(String(x).trim())).filter(n => directory[n]))];
        if (m.length < 2) return socket.emit('action error', 'A group needs at least 2 valid members.');
        c.members = m;
      }
      const label = String(d.label || '').trim().slice(0, 40);
      if (label) c.label = label;
    } else if (d.scope === 'all') { c.scope = 'all'; delete c.depts; }
    else if (d.scope === 'multi' || DEPTS.includes(d.scope)) {
      const ds = (Array.isArray(d.depts) ? d.depts : [d.scope]).filter(x => DEPTS.includes(x));
      if (!ds.length) return socket.emit('action error', 'Pick at least one department, or choose Everyone.');
      c.scope = 'multi'; c.depts = [...new Set(ds)];
    }
    c.desc = String(d.desc || '').trim().slice(0, 100);
    c.locked = !!d.locked; c.archived = !!d.archived;
    saveChannels(); broadcastChannels(); adminLog('edited ' + (c.members ? 'group ' + c.label : 'channel ' + c.id));
    socket.emit('info', 'Saved.');
  });
  socket.on('admin delete channel', d => {
    if (!needAdmin() || !d) return;
    const c = chanOf(String(d.id || ''));
    if (!c || c.id === 'general') return socket.emit('action error', 'This channel cannot be deleted.');
    const gone = messages.filter(m => m.channel === c.id);
    channels = channels.filter(x => x !== c); messages = messages.filter(m => m.channel !== c.id);
    rebuildMessageIndex();
    const keep = new Set(cases.flatMap(x => x.history.filter(h => h.file).map(h => path.basename(h.file.url))));
    gone.forEach(m => { if (m.file && !keep.has(path.basename(m.file.url))) fs.unlink(path.join(UP, path.basename(m.file.url)), () => {}); });
    saveChannels(); save('all'); broadcastChannels();
    for (const s of io.sockets.sockets.values()) if (s.data.user) s.emit('channel removed', { id: c.id });
    adminLog('deleted ' + (c.members ? 'group ' + c.label : 'channel ' + c.id) + ' with ' + gone.length + ' messages');
  });
  socket.on('admin logout', () => { if (socket.data.admin) { socket.data.admin = false; adminLog('administrator signed out'); } });
  socket.on('admin edit user', d => {
    if (!needAdmin() || !d) return;
    const key = lc(d.name || ''), a = accounts[key];
    if (!a || !DEPTS.includes(d.department) || a.department === d.department) return;
    adminLog('moved ' + a.name + ' from ' + a.department + ' to ' + d.department);
    a.department = d.department; saveAccounts(); rebuildDirectory(); scheduleDirectorySync(); kick(key); pushAdminUsers(); scheduleBroadcastUsers();
    socket.emit('info', a.name + ' moved to ' + d.department + '. They must sign in again.');
  });
  socket.on('admin set disabled', d => {
    if (!needAdmin() || !d) return;
    const key = lc(d.name || ''), a = accounts[key];
    if (!a) return;
    a.disabled = !!d.value; saveAccounts(); if (a.disabled) kick(key); pushAdminUsers(); scheduleBroadcastUsers();
    adminLog((a.disabled ? 'disabled ' : 'enabled ') + a.name); socket.emit('info', a.name + (a.disabled ? ' was disabled.' : ' can sign in again.'));
  });
  socket.on('admin set nocreate', d => {
    if (!needAdmin() || !d) return;
    const a = accounts[lc(d.name || '')];
    if (!a) return;
    a.noCreate = !!d.value; saveAccounts(); pushAdminUsers();
    adminLog((a.noCreate ? 'blocked channel/group creation for ' : 'allowed channel/group creation for ') + a.name);
  });
  socket.on('admin create channel', d => {
    if (!needAdmin() || !d) return;
    const id = String(d.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    if (id.length < 2) return socket.emit('action error', 'Please enter a longer channel name.');
    if (chanOf(id)) return socket.emit('action error', 'That channel already exists.');
    const ds = (Array.isArray(d.depts) ? d.depts : []).filter(x => DEPTS.includes(x));
    if (d.scope !== 'all' && !ds.length) return socket.emit('action error', 'Pick at least one department, or choose Everyone.');
    channels.push(Object.assign({ id, scope: d.scope === 'all' ? 'all' : 'multi', desc: String(d.desc || '').trim().slice(0, 100) || 'Created by the administrator', locked: !!d.locked, createdBy: 'Administrator' }, d.scope === 'all' ? {} : { depts: [...new Set(ds)] }));
    saveChannels(); broadcastChannels(); adminLog('created channel ' + id); socket.emit('info', 'Channel #' + id + ' created.');
  });
  socket.on('admin create group', d => {
    if (!needAdmin() || !d) return;
    const name = String(d.name || '').trim().slice(0, 40);
    const members = [...new Set((Array.isArray(d.members) ? d.members : []).map(lc).filter(n => directory[n]))];
    if (!name || members.length < 2) return socket.emit('action error', 'Name the group and pick at least 2 people.');
    channels.push({ id: 'grp-' + crypto.randomBytes(4).toString('hex'), label: name, scope: 'group', members, desc: members.map(n => directory[n].name).join(', ').slice(0, 100), createdBy: 'Administrator' });
    saveChannels(); broadcastChannels(); adminLog('created group ' + name); socket.emit('info', 'Group ' + name + ' created.');
  });
  socket.on('admin sessions', () => { if (!needAdmin()) return; sendAdminSessions(socket); });
  socket.on('admin revoke sessions', d => { if (!needAdmin() || !d || !d.name) return; const key = lc(String(d.name)); let n = 0; for (const [t, u] of sessions) if (lc(u.name) === key) { revokeSession(t); n++; } adminLog('administrator revoked ' + n + ' session(s) for ' + key); socket.emit('info', 'Ended ' + n + ' active session(s) for ' + key + '.'); sendAdminSessions(socket); sendAdminUsers(socket); });
  socket.on('admin stats', () => {
    if (!needAdmin()) return;
    const dirSize = dir => { let n = 0; try { for (const f of fs.readdirSync(dir)) { try { n += fs.statSync(path.join(dir, f)).size; } catch (e) {} } } catch (e) {} return n; };
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    socket.emit('admin stats', {
      users: Object.keys(accounts).length,
      online: new Set([...io.sockets.sockets.values()].filter(s => s.data.user).map(s => lc(s.data.user.name))).size,
      messages: messages.length, today: messages.filter(m => m.ts >= day0.getTime()).length,
      channels: channels.filter(c => !c.members).length, groups: channels.filter(c => c.members).length,
      ticketsOpen: tickets.filter(t => !['Resolved', 'Closed'].includes(t.status)).length,
      casesOpen: cases.filter(c => !['Closed', 'Rejected'].includes(c.status)).length,
      library: library.length, uploadsBytes: dirSize(UP), libraryBytes: dirSize(LIB), storage: storageInfo(UP), libraryStorage: storageInfo(LIB)
    });
  });
  socket.on('admin log', () => {
    if (!needAdmin()) return;
    fs.readFile(path.join(__dirname, 'admin-log.txt'), 'utf8', (e, t) => socket.emit('admin log', e ? [] : t.trim().split('\n').slice(-200).reverse()));
  });
  socket.on('admin set publisher', d => {
    if (!needAdmin() || !d) return;
    const a = accounts[lc(d.name || '')];
    if (!a) return;
    a.publisher = !!d.value; saveAccounts(); pushAdminUsers(); scheduleDirectorySync();
    for (const s of io.sockets.sockets.values()) if (s.data.user && lc(s.data.user.name) === lc(a.name)) { s.emit('publisher', a.publisher); s.emit('tickets', tickets.filter(t => canSeeTicket(s.data.user, t))); }
    adminLog((a.publisher ? 'made ' : 'removed IT publisher role from ') + a.name + (a.publisher ? ' an IT publisher' : ''));
    socket.emit('info', a.name + (a.publisher ? ' can now publish to the IT Library.' : ' can no longer publish.'));
  });
  socket.on('library delete', d => {
    const it = library.find(x => x.id === (d && d.id));
    if (!it) return;
    if (!isPublisher(socket.data.user) && !socket.data.admin) return socket.emit('action error', 'Only IT publishers can remove items.');
    library = library.filter(x => x !== it);
    fs.unlink(path.join(LIB, path.basename(it.file.url)), () => {});
    saveLib(); pushLib();
  });
  socket.on('library hit', d => {
    const it = socket.data.user && library.find(x => x.id === (d && d.id));
    if (!it) return;
    it.downloads = (it.downloads || 0) + 1;
    saveLib();
    io.emit('library downloads', { id: it.id, downloads: it.downloads });
  });

  // ---- IT help desk ----
  socket.on('create ticket', d => {
    const u = socket.data.user;
    if (!u || !d || rateLimited(20)) return;
    const title = String(d.title || '').trim().slice(0, 120), desc = cleanText(d.desc, 4000);
    if (title.length < 3) return socket.emit('action error', 'Please describe the problem in a few words.');
    let file = null;
    const f = d.file;
    if (f && /^\/uploads\/[\w.-]+$/.test(f.url || '') && fs.existsSync(path.join(UP, path.basename(f.url))))
      file = { url: f.url, originalName: String(f.originalName || 'file').slice(0, 200), size: String(f.size || '').slice(0, 20) };
    const t = {
      id: nextId(tickets, 'IT-'), title, desc, file,
      category: TK_CATS.includes(d.category) ? d.category : 'Other', priority: TK_PRIO.includes(d.priority) ? d.priority : 'Normal',
      status: 'Open', createdBy: u.name, dept: u.department, ts: Date.now(), assignedTo: null, history: [], rating: null
    };
    tickets.push(t); saveTickets(); emitTicket(t);
    alertUsers(x => isPublisher(x), { id: t.id, urgent: t.priority === 'Urgent', head: (t.priority === 'Urgent' ? '🚨 URGENT – ' : '🛠️ ') + 'New IT request ' + t.id, body: u.name + ': ' + title });
    socket.emit('info', 'Request ' + t.id + ' sent. IT has been notified 🚀');
  });
  socket.on('ticket comment', d => {
    const u = socket.data.user;
    if (!u || rateLimited(40)) return;
    const t = d && tickets.find(x => x.id === d.id), text = cleanText(d && d.text, 4000);
    if (!t || !text || !canSeeTicket(u, t)) return;
    const it = isPublisher(u);
    t.history.push({ by: u.name, role: it ? 'it' : 'user', text, ts: Date.now() });
    if (it) {
      if (!t.firstResponseAt) t.firstResponseAt = Date.now();
      if (!t.assignedTo) t.assignedTo = u.name;
      if (t.status === 'Open') t.status = 'In progress';
    } else if (t.status === 'Waiting on user' || t.status === 'Resolved') { t.status = 'In progress'; t.resolvedAt = null; }
    saveTickets(); emitTicket(t);
    if (it) alertUsers(x => lc(x.name) === lc(t.createdBy), { id: t.id, head: '💬 ' + u.name + ' replied on ' + t.id, body: text.slice(0, 120) });
    else alertUsers(x => isPublisher(x) && (!t.assignedTo || lc(t.assignedTo) === lc(x.name)), { id: t.id, head: '💬 ' + u.name + ' replied on ' + t.id, body: text.slice(0, 120) });
  });
  socket.on('ticket set', d => {
    const u = socket.data.user, t = u && isPublisher(u) && d && tickets.find(x => x.id === d.id);
    if (!t) return;
    const log = txt => t.history.push({ by: u.name, role: 'sys', text: txt, ts: Date.now() });
    let note = null;
    if (d.assign !== undefined) {
      const nm = d.assign ? itNames().find(n => lc(n) === lc(d.assign)) : null;
      if (d.assign && !nm) return;
      if ((nm || null) !== t.assignedTo) { t.assignedTo = nm || null; log(nm ? 'Assigned to ' + nm : 'Unassigned'); if (nm) note = '🚀 ' + nm + ' is on it (' + t.id + ')'; }
    }
    if (TK_PRIO.includes(d.priority) && d.priority !== t.priority) { t.priority = d.priority; log('Priority set to ' + d.priority); }
    if (TK_STATUS.includes(d.status) && d.status !== t.status) {
      t.status = d.status; log('Status → ' + d.status);
      if (d.status === 'Resolved') { t.resolvedAt = Date.now(); note = '✅ ' + t.id + ' is resolved. Please tell us how it went!'; }
      else if (d.status === 'Waiting on user') note = '⏳ IT needs a reply from you on ' + t.id;
      if (!t.assignedTo && d.status !== 'Open') t.assignedTo = u.name;
    }
    if (!t.firstResponseAt && (t.assignedTo || d.status)) t.firstResponseAt = Date.now();
    saveTickets(); emitTicket(t);
    if (note) alertUsers(x => lc(x.name) === lc(t.createdBy), { id: t.id, head: note, body: t.title });
  });
  socket.on('ticket rate', d => {
    const u = socket.data.user, t = u && d && tickets.find(x => x.id === d.id), stars = Math.round(Number(d && d.stars));
    if (!t || lc(u.name) !== lc(t.createdBy) || !['Resolved', 'Closed'].includes(t.status) || !(stars >= 1 && stars <= 5)) return;
    t.rating = stars; t.feedback = String(d.feedback || '').trim().slice(0, 500);
    t.history.push({ by: u.name, role: 'sys', text: 'Rated ' + stars + '/5' + (t.feedback ? ': ' + t.feedback : ''), ts: Date.now() });
    saveTickets(); emitTicket(t);
    alertUsers(x => isPublisher(x) && (!t.assignedTo || lc(t.assignedTo) === lc(x.name)), { id: t.id, head: '⭐ ' + stars + '/5 from ' + u.name + ' on ' + t.id, body: t.feedback || 'Thank you for helping!' });
  });
  socket.on('ticket reopen', d => {
    const u = socket.data.user, t = u && d && tickets.find(x => x.id === d.id);
    if (!t || lc(u.name) !== lc(t.createdBy) || !['Resolved', 'Closed'].includes(t.status)) return;
    t.status = 'In progress'; t.resolvedAt = null; t.rating = null;
    t.history.push({ by: u.name, role: 'sys', text: 'Reopened: the problem is not fixed yet', ts: Date.now() });
    saveTickets(); emitTicket(t);
    alertUsers(x => isPublisher(x) && (!t.assignedTo || lc(t.assignedTo) === lc(x.name)), { id: t.id, urgent: true, head: '🔁 ' + u.name + ' reopened ' + t.id, body: t.title });
  });

  socket.on('create group', d => {
    const u = socket.data.user;
    if (!u || !d || rateLimited(20)) return;
    if (accounts[lc(u.name)] && accounts[lc(u.name)].noCreate) return socket.emit('action error', 'Your account is not allowed to create groups.');
    const name = String(d.name || '').trim().slice(0, 40);
    const members = [...new Set([lc(u.name), ...(Array.isArray(d.members) ? d.members : []).map(lc).filter(n => directory[n])])];
    if (!name) return socket.emit('action error', 'Please give the group a name.');
    if (members.length < 2) return socket.emit('action error', 'Pick at least one other person.');
    const id = 'grp-' + crypto.randomBytes(4).toString('hex');
    channels.push({ id, label: name, scope: 'group', members, desc: members.map(n => directory[n].name).join(', ').slice(0, 100), createdBy: u.name });
    saveChannels();
    refreshAllSocketRooms();
    for (const s of io.sockets.sockets.values()) if (s.data.user) sendChannels(s);
    socket.emit('channel created', id);
  });

  socket.on('disconnect', () => {
    clearInterval(limiter);
    const u = socket.data.user;
    if (u && directory[lc(u.name)]) { directory[lc(u.name)].lastSeen = Date.now(); scheduleSaveUsers(); }
    scheduleDirectorySync();
    scheduleBroadcastUsers();
    pushAdminSessions();
  });
});

setInterval(() => {
  const now = Date.now();
  const changed = [];
  for (const m of messages.slice(-1000)) {
    if (!m.urgent || m.ack) continue;
    if (!m.escalated && now - m.ts > ESCALATE_MS) { m.escalated = true; changed.push(m); emitTo(m.channel, 'escalated', { id: m.id }); }
    for (const s of io.sockets.sockets.values()) if (s.data.user && isTarget(s.data.user, m)) s.emit('nag', { id: m.id });
  }
  if (changed.length) save(changed);
}, NAG_MS);

process.on('uncaughtException', e => console.error('Unexpected error (server keeps running):', e));
process.on('unhandledRejection', e => console.error('Unhandled promise rejection:', e));
const flushAll = () => { for (const f of savers) { try { f.flushSync(); } catch (e) { console.error('Final save failed:', e.message); } } };
['SIGINT', 'SIGTERM', 'SIGBREAK'].forEach(sig => process.on(sig, () => { flushAll(); process.exit(0); }));
server.on('error', e => { console.error('Server could not start:', e.code === 'EADDRINUSE' ? 'that port is already in use (is another copy running?)' : e.message); process.exit(1); });
const HTTP_PORT = process.env.HTTP_PORT || 3080;
const DOMAIN = (process.env.APP_DOMAIN || '').trim();
const addr = (proto, host, port) => `${proto}://${host}${Number(port) === (proto === 'https' ? 443 : 80) ? '' : ':' + port}`;
if (secure) {
  const caFile = path.join(CERTS, 'rootCA.crt');
  const apkFile = path.join(__dirname, 'public', 'app', 'OfficeConnect.apk'), exeFile = path.join(__dirname, 'download', 'OfficeConnect.exe');
  http.createServer((req, res) => {
    // The apps are offered on this plain-http page so phones and PCs can get them before they trust the office certificate.
    if (req.url === '/OfficeConnect.apk' && fs.existsSync(apkFile)) {
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="OfficeConnect.apk"' });
      return fs.createReadStream(apkFile).pipe(res);
    }
    if (req.url === '/OfficeConnect.exe' && fs.existsSync(exeFile)) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="OfficeConnect.exe"' });
      return fs.createReadStream(exeFile).pipe(res);
    }
    if (req.url === '/ca.crt' && fs.existsSync(caFile)) {
      res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="office-connect-ca.crt"' });
      return fs.createReadStream(caFile).pipe(res);
    }
    let host = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
    if (!/^[\w.\-]+$/.test(host)) host = 'localhost';
    const url = addr('https', DOMAIN || host, PORT);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Office Connect setup</title>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:24px auto;padding:0 16px;line-height:1.5;color:#0f172a">
<h2>Office Connect &ndash; first-time setup</h2>
${fs.existsSync(apkFile) ? '<p><b>Android phone?</b> Install the app (it asks once whether to trust the office server, so the certificate step below is not needed):</p><p><a href="/OfficeConnect.apk" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Download Office Connect for Android</a></p>' : ''}
${fs.existsSync(exeFile) ? '<p><b>Windows PC?</b> The app installs the certificate for you:</p><p><a href="/OfficeConnect.exe" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Download Office Connect for Windows</a></p>' : ''}
<p><b>Step 1.</b> Download and install the office certificate (once per device):</p>
<p><a href="/ca.crt" style="display:inline-block;background:#1d4ed8;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Download certificate</a></p>
<ul>
<li><b>Android:</b> Settings &rarr; Security &rarr; Encryption &amp; credentials &rarr; Install a certificate &rarr; CA certificate &rarr; choose the file.</li>
<li><b>iPhone/iPad:</b> open the file, then Settings &rarr; Profile Downloaded &rarr; Install. Then Settings &rarr; General &rarr; About &rarr; Certificate Trust Settings &rarr; turn it on.</li>
<li><b>Windows PC:</b> double-click the file &rarr; Install Certificate &rarr; Local Machine &rarr; Place in &ldquo;Trusted Root Certification Authorities&rdquo;. Restart the browser.</li>
</ul>
<p><b>Step 2.</b> Open the secure chat:</p>
<p><a href="${url}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">${url}</a></p>
<p style="color:#64748b;font-size:13px">With the certificate installed, desktop pop-ups, voice messages and file sharing work on this device.</p></body>`);
  }).on('error', e => console.error('The first-time setup page could not start on port ' + HTTP_PORT + ' (' + e.code + '). Chat itself is not affected.')).listen(HTTP_PORT, '0.0.0.0');
}
server.listen(PORT, '0.0.0.0', () => {
  const proto = secure ? 'https' : 'http';
  console.log(`Office Connect running on ${addr(proto, 'localhost', PORT)}`);
  if (DOMAIN) console.log(`  Share this address with users: ${addr(proto, DOMAIN, PORT)}` + (secure ? `   (first time on each device: ${addr('http', DOMAIN, HTTP_PORT)})` : ''));
  Object.values(require('os').networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).forEach(i => {
    console.log(`  Phones and other PCs on the same Wi-Fi/network open: ${addr(proto, i.address, PORT)}`);
    if (secure) console.log(`  First-time setup page for each device:                ${addr('http', i.address, HTTP_PORT)}`);
  });
  if (!secure) console.log('  (HTTP only: desktop pop-ups and voice messages are blocked on other devices. Run setup-https.ps1 to fix.)');
});