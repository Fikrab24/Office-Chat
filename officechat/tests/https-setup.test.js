// With HTTPS enabled the plain-http setup page offers the Android app (and the certificate) before a phone trusts the server.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const { sandbox, startServer, stopServer, reporter } = require('./lib/sandbox');
const { ok, done } = reporter();
(async () => {
  const DIR = sandbox('https'); const certs = path.join(DIR, 'certs'); fs.mkdirSync(certs);
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(certs, 'key.pem'), '-out', path.join(certs, 'cert.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' }); }
  catch (e) { console.log('PASS (skipped) openssl is not available'); process.exit(0); }
  fs.copyFileSync(path.join(certs, 'cert.pem'), path.join(certs, 'rootCA.crt'));
  fs.mkdirSync(path.join(DIR, 'download')); fs.writeFileSync(path.join(DIR, 'download', 'OfficeConnect.exe'), 'MZ-fake');
  const PORT = 3961, SETUP = PORT + 1000; const { proc } = await startServer(DIR, PORT);
  const page = await (await fetch(`http://localhost:${SETUP}/`)).text();
  ok(/Download Office Connect for Android/.test(page) && /\/OfficeConnect\.apk/.test(page), 'the setup page offers the Android app');
  ok(/Download Office Connect for Windows/.test(page), 'the setup page offers the Windows app when it exists');
  const apk = await fetch(`http://localhost:${SETUP}/OfficeConnect.apk`); const b = Buffer.from(await apk.arrayBuffer());
  ok(apk.status === 200 && /android.package-archive/.test(apk.headers.get('content-type')) && b.slice(0, 2).toString() === 'PK' && b.length > 20000, 'the APK downloads over plain http (' + b.length + ' bytes)');
  const ca = await fetch(`http://localhost:${SETUP}/ca.crt`); ok(ca.status === 200, 'the office certificate downloads');
  const exe = await fetch(`http://localhost:${SETUP}/OfficeConnect.exe`); ok(exe.status === 200, 'the Windows app downloads');
  await stopServer(proc); process.exit(done() ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
