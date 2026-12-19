// Shared helpers: every test runs the real server in a throw-away copy, so nothing in your installation is touched.
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const ROOT = path.join(__dirname, '..', '..');

exports.ROOT = ROOT;
exports.wait = ms => new Promise(r => setTimeout(r, ms));

exports.sandbox = (name, opts = {}) => {
  const dir = path.join(os.tmpdir(), 'office-connect-test-' + name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(dir, 'server.js'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.cpSync(path.join(ROOT, 'public'), path.join(dir, 'public'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  return dir;
};

exports.startServer = (dir, port, extraEnv = {}) => new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT: String(port), HTTP_PORT: String(port + 1000), ADMIN_CODE: 'testadmin123', ...extraEnv } });
  let out = '';
  proc.stdout.on('data', d => { out += d; if (/running on/.test(out)) resolve({ proc, log: () => out }); });
  proc.stderr.on('data', d => process.stderr.write('[server] ' + d));
  proc.on('exit', c => { if (!/running on/.test(out)) reject(new Error('server exited early (' + c + '): ' + out)); });
});
exports.stopServer = proc => new Promise(res => { if (proc.exitCode !== null) return res(); proc.on('exit', res); proc.kill('SIGTERM'); setTimeout(res, 5000); });

exports.connect = port => new Promise(res => { const s = io('http://localhost:' + port, { transports: ['websocket'], reconnection: false }); s.on('connect', () => res(s)); });
exports.once = (s, ev, ms = 4000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout waiting for ' + ev)), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });
exports.until = async (fn, ms = 5000, what = '') => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) { /* keep waiting */ } await exports.wait(40); } throw new Error('timeout waiting for ' + what); };

exports.reporter = () => {
  let fails = 0;
  return { ok: (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; }, done: () => { console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); return fails; } };
};
