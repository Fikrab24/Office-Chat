'use strict';
// Office Connect - builds the Windows app (OfficeConnect.exe) that you share with your users.
// Run it on the SERVER PC by double-clicking build-client.bat (needs only Node.js, which the server already has).
//   node make-client.js [server-address] [--no-compile] [--force] [--out <folder>]
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net'), tls = require('tls'), zlib = require('zlib');
const readline = require('readline');
const { X509Certificate } = require('crypto');
const { spawnSync } = require('child_process');

const HERE = __dirname, SERVER = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const has = n => argv.includes(n);
const val = n => { const i = argv.indexOf(n); return i > -1 ? argv[i + 1] : null; };
const NO_COMPILE = has('--no-compile'), FORCE = has('--force');
const OUT = path.resolve(val('--out') || path.join(SERVER, 'download'));
const positional = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out')[0];

const say = (...a) => console.log(...a);
const good = m => say('  [ok]      ' + m), warn = m => say('  [warning] ' + m), bad = m => say('  [PROBLEM] ' + m);
const exists = (...p) => fs.existsSync(path.join(SERVER, ...p));

// ---------- address ----------
const serverIsHttps = () => (exists('certs', 'key.pem') && exists('certs', 'cert.pem')) || exists('certs', 'server.pfx');
const localIps = () => {
  const rank = ip => (/^192\.168\.137\./.test(ip) ? 9 : /^192\.168\./.test(ip) ? 1 : /^10\./.test(ip) ? 2 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 5 : 7); // virtual/hotspot adapters last
  const all = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) all.push(i.address);
  return all.sort((a, b) => rank(a) - rank(b));
};
// The address people should use. With a name (domain.txt) that is the name; otherwise the one of this PC's addresses
// that the server's certificate really covers (this PC may have several: Wi-Fi, Hyper-V, hotspot ...).
async function smartDefault() {
  const proto = serverIsHttps() ? 'https' : 'http';
  let domain = '';
  try { domain = fs.readFileSync(path.join(SERVER, 'domain.txt'), 'utf8').trim(); } catch (_) {}
  if (domain) return proto + '://' + domain;                 // the service listens on 443 / 80 when a name is set
  const port = Number(process.env.PORT) || 3000, ips = localIps();
  if (!ips.length) return proto + '://localhost:' + port;
  say('This PC\'s network addresses: ' + ips.join(', '));
  if (proto === 'https') {
    let answered = null;
    for (const ip of ips) {
      const r = await probe(ip, port);
      if (!r.raw) continue;
      answered = answered || ip;
      try { if (new X509Certificate(r.raw).checkIP(ip)) return `https://${ip}:${port}`; } catch (_) {}
    }
    return `https://${answered || ips[0]}:${port}`;
  }
  return `http://${ips[0]}:${port}`;
}
function normalize(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('No address given.');
  if (!/^[a-z]+:\/\//i.test(s)) s = (serverIsHttps() ? 'https://' : 'http://') + s;
  const u = new URL(s);
  if (!/^https?:$/.test(u.protocol)) throw new Error('The address must start with http:// or https://');
  if (!/^[\w.\-]+$/.test(u.hostname.replace(/^\[|\]$/g, '').replace(/:/g, ''))) throw new Error('The address contains characters that are not allowed.');
  return u.origin;
}
function ask(question, def) {
  if (!process.stdin.isTTY) return Promise.resolve(def);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(`${question} [${def}]: `, a => { rl.close(); res(a.trim() || def); }));
}

// ---------- certificate checks ----------
function readCa() {
  const f = path.join(SERVER, 'certs', 'rootCA.crt');
  if (!fs.existsSync(f)) return null;
  const x = new X509Certificate(fs.readFileSync(f));       // accepts the Windows (DER) or PEM format
  return { x, der: x.raw };
}
function probe(host, port) {
  return new Promise(resolve => {
    const ip = net.isIP(host) > 0;
    const sock = tls.connect({ host, port, servername: ip ? undefined : host, rejectUnauthorized: false, timeout: 4000 }, () => {
      const c = sock.getPeerCertificate(); sock.end();
      resolve(c && c.raw ? { raw: c.raw } : { error: 'the server sent no certificate' });
    });
    sock.on('error', e => resolve({ error: e.message }));
    sock.on('timeout', () => { sock.destroy(); resolve({ error: 'no answer (timed out)' }); });
  });
}
async function checkServer(address, ca) {
  const u = new URL(address), host = u.hostname, port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  let problems = 0;
  const r = await probe(host, port);
  if (r.error) { warn(`Could not reach ${address} just now (${r.error}). Is the server running? The app is still built, but cannot be checked.`); return 0; }
  good(`The server answers at ${address}`);
  const leaf = new X509Certificate(r.raw);
  if (!leaf.verify(ca.x.publicKey)) { bad('The server\'s certificate was NOT issued by certs\\rootCA.crt, so users would STILL see the warning.\n            Run setup-https.ps1 again, restart Office Chat, then run this builder again.'); problems++; }
  else good('The server\'s certificate was issued by your office certificate (certs\\rootCA.crt)');
  const nameOk = net.isIP(host) ? leaf.checkIP(host) : leaf.checkHost(host);
  if (!nameOk) { bad(`The server's certificate does not include the address "${host}" (it covers: ${leaf.subjectAltName || leaf.subject}).\n            Use one of those addresses, or run setup-https.ps1 again (it adds the server's current IP address).`); problems++; }
  else good(`The certificate covers "${host}"`);
  const days = Math.floor((new Date(leaf.validTo) - Date.now()) / 864e5);
  if (days < 0) { bad(`The server's certificate expired on ${leaf.validTo}. Run setup-https.ps1 again.`); problems++; }
  else if (days < 30) warn(`The server's certificate expires in ${days} days (${leaf.validTo}). Plan to run setup-https.ps1 again and rebuild the app.`);
  else good(`The certificate is valid for another ${days} days`);
  return problems;
}

// ---------- icon (drawn here, no extra files needed) ----------
const inRR = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const dx = Math.max(x0 + r - x, 0, x - (x1 - r)), dy = Math.max(y0 + r - y, 0, y - (y1 - r));
  return dx * dx + dy * dy <= r * r;
};
const inTri = (px, py, a, b, c) => {
  const s = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const p = [px, py], d1 = s(p, a, b), d2 = s(p, b, c), d3 = s(p, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
function shade(x, y) { // a point of the 256x256 design -> [r,g,b,a]
  if (!inRR(x, y, 10, 10, 246, 246, 58)) return [0, 0, 0, 0];
  for (const cx of [92, 128, 164]) if ((x - cx) ** 2 + (y - 116) ** 2 <= 13 * 13) return [79, 70, 229, 255];
  if (inRR(x, y, 50, 62, 206, 168, 32) || inTri(x, y, [80, 160], [80, 210], [128, 160])) return [255, 255, 255, 255];
  const t = y / 256;
  return [Math.round(99 + (37 - 99) * t), Math.round(102 + (99 - 102) * t), Math.round(241 + (235 - 241) * t), 255];
}
function drawIcon(S) {
  const out = Buffer.alloc(S * S * 4), SS = 4, k = 256 / S;
  for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const c = shade((px + (sx + 0.5) / SS) * k, (py + (sy + 0.5) / SS) * k);
      r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
    }
    const o = (py * S + px) * 4, n = SS * SS;
    out[o] = a ? Math.round(r / a) : 0; out[o + 1] = a ? Math.round(g / a) : 0; out[o + 2] = a ? Math.round(b / a) : 0; out[o + 3] = Math.round(a / n);
  }
  return out;
}
function makeIco(sizes) { // Windows .ico with 32-bit bitmap images
  const imgs = sizes.map(S => {
    const rgba = drawIcon(S), maskRow = ((S + 31) >> 5) << 2, head = Buffer.alloc(40);
    head.writeUInt32LE(40, 0); head.writeInt32LE(S, 4); head.writeInt32LE(S * 2, 8); head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14);
    head.writeUInt32LE(S * S * 4 + maskRow * S, 20);
    const px = Buffer.alloc(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const s = ((S - 1 - y) * S + x) * 4, d = (y * S + x) * 4; px[d] = rgba[s + 2]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s]; px[d + 3] = rgba[s + 3]; }
    return { S, data: Buffer.concat([head, px, Buffer.alloc(maskRow * S)]) };
  });
  const dir = Buffer.alloc(6 + 16 * imgs.length); dir.writeUInt16LE(1, 2); dir.writeUInt16LE(imgs.length, 4);
  let off = dir.length;
  imgs.forEach((im, i) => { const o = 6 + i * 16; dir[o] = im.S >= 256 ? 0 : im.S; dir[o + 1] = im.S >= 256 ? 0 : im.S; dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6); dir.writeUInt32LE(im.data.length, o + 8); dir.writeUInt32LE(off, o + 12); off += im.data.length; });
  return Buffer.concat([dir, ...imgs.map(i => i.data)]);
}

// ---------- the no-install fallback (a .bat that does the same job) ----------
function fallbackBat(address, caDer) {
  const b64 = caDer ? caDer.toString('base64').match(/.{1,64}/g) : [];
  const L = [
    '@echo off', 'rem Office Connect - simple launcher (use this only if OfficeConnect.exe does not work)', 'setlocal',
    `set "URL=${address}"`
  ];
  if (b64.length) {
    L.push('set "TMPB=%TEMP%\\office-connect-ca.b64"', 'set "TMPC=%TEMP%\\office-connect-ca.cer"', '> "%TMPB%" echo -----BEGIN CERTIFICATE-----');
    b64.forEach(l => L.push('>> "%TMPB%" echo ' + l));
    L.push('>> "%TMPB%" echo -----END CERTIFICATE-----', 'certutil -decode "%TMPB%" "%TMPC%" >nul 2>&1',
      'echo Windows will ask you to trust the office certificate. Please click Yes.', 'certutil -user -addstore Root "%TMPC%" >nul 2>&1', 'del "%TMPB%" "%TMPC%" >nul 2>&1');
  }
  L.push('set "B=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%B%" set "B=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%B%" set "B=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not exist "%B%" set "B=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not exist "%B%" echo Please install Microsoft Edge or Google Chrome first. & pause & exit /b 1',
    `start "" "%B%" --app="%URL%" --user-data-dir="%LOCALAPPDATA%\\OfficeConnect\\profile" --no-first-run --no-default-browser-check${address.startsWith('http:') ? ' --unsafely-treat-insecure-origin-as-secure="%URL%"' : ''}`);
  return L.join('\r\n') + '\r\n';
}

// ---------- compile ----------
function findCsc() {
  if (process.platform !== 'win32') return null;
  const w = process.env.WINDIR || 'C:\\Windows';
  for (const d of ['Framework64', 'Framework']) { const p = path.join(w, 'Microsoft.NET', d, 'v4.0.30319', 'csc.exe'); if (fs.existsSync(p)) return p; }
  return null;
}

async function main() {
  say('\n=== Office Connect: build the Windows app ===\n');
  let address;
  try { address = normalize(positional || await ask('Address people use to open Office Chat', await smartDefault())); }
  catch (e) { bad(e.message); process.exit(1); }
  say('Address: ' + address + '\n');

  let ca = null;
  if (address.startsWith('https:')) {
    ca = readCa();
    if (!ca) { bad('certs\\rootCA.crt was not found. Run setup-https.ps1 first (it creates the office certificate), then run this again.'); process.exit(1); }
    good(`Office certificate found: ${ca.x.subject.replace(/\n/g, ', ')}`);
    if (new Date(ca.x.validTo) < Date.now()) { bad('The office certificate (rootCA.crt) has expired. Run setup-https.ps1 again.'); process.exit(1); }
    const problems = await checkServer(address, ca);
    if (problems && !FORCE) { say('\nNothing was built, because users would still see the warning. Fix the problem above (or add --force to build anyway).'); process.exit(2); }
  } else {
    warn('This server uses plain http (no certificate), so there is no warning to fix. The app still gives users a simple icon + window.');
    warn('For safer sign-in and desktop pop-ups on other PCs, run setup-https.ps1 and build the app again.');
  }

  fs.mkdirSync(OUT, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'officeconnect-'));
  const src = path.join(work, 'OfficeConnect.cs'), ico = path.join(work, 'OfficeConnect.ico');
  fs.writeFileSync(ico, makeIco([16, 32, 48, 256]));
  fs.writeFileSync(src, fs.readFileSync(path.join(HERE, 'OfficeConnect.cs.template'), 'utf8')
    .replace('@@ADDRESS@@', address).replace('@@CA@@', ca ? ca.der.toString('base64') : '').replace('@@INSECURE@@', address.startsWith('http:') ? 'true' : 'false'), 'utf8');
  fs.writeFileSync(path.join(OUT, 'OfficeConnect.bat'), fallbackBat(address, ca && ca.der));
  fs.copyFileSync(ico, path.join(OUT, 'OfficeConnect.ico'));
  good('Wrote download\\OfficeConnect.bat (simple launcher, works without compiling)');

  const csc = NO_COMPILE ? null : findCsc();
  const exe = path.join(OUT, 'OfficeConnect.exe');
  if (!csc) {
    if (!NO_COMPILE) warn('The Windows compiler (csc.exe) was not found, so only the simple launcher OfficeConnect.bat was made.');
    fs.copyFileSync(src, path.join(OUT, 'OfficeConnect.cs'));
    return say('\nDone (without .exe).');
  }
  try { fs.unlinkSync(exe); } catch (_) {}
  const r = spawnSync(csc, ['/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', '/out:' + exe, '/win32icon:' + ico,
    '/reference:System.dll', '/reference:System.Windows.Forms.dll', src], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(exe)) {
    bad('Windows could not compile the app:\n' + (r.stdout || '') + (r.stderr || ''));
    say('\nYou can still use download\\OfficeConnect.bat. Please send the text above to whoever supports this.');
    fs.copyFileSync(src, path.join(OUT, 'OfficeConnect.cs'));
    process.exit(3);
  }
  good(`Built ${exe} (${Math.round(fs.statSync(exe).size / 1024)} KB)`);
  say('\n=== DONE ===');
  say('The app is here:  ' + exe);
  say('Share it by: (1) copying that one file to your users, or (2) restart Office Chat once, then tell people to open the server\'s');
  say('setup page (http://SERVER-ADDRESS:' + (process.env.HTTP_PORT || '3080') + ', or just http://officechat.local if you use a name) and click "Download Office Connect".');
  say('The first time a user opens the app, Windows asks once "trust the office certificate?" - they click Yes. That is all.\n');
}
if (require.main === module) main().catch(e => { console.error('Unexpected problem:', e); process.exit(1); });
module.exports = { makeIco, drawIcon, fallbackBat, normalize, smartDefault };
