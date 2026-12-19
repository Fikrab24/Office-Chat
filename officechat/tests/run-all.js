// npm test : runs every integration test one after the other and prints a summary.
const { spawnSync } = require('child_process'); const path = require('path');
const files = ['scripts.test.js', 'server.test.js', 'delete.test.js', 'formatting.test.js', 'storage.test.js', 'https-setup.test.js', 'files.test.js', 'browser-regression.test.js', 'ui.test.js', 'android-bridge.test.js'];
let failed = 0; const rows = [];
for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', timeout: 240000 });
  const out = (r.stdout || '') + (r.stderr || ''), pass = (out.match(/^PASS/gm) || []).length, fail = (out.match(/^FAIL/gm) || []).length;
  if (r.status !== 0 || fail) { failed++; console.log('\n===== ' + f + ' =====\n' + out); }
  rows.push([f, r.status === 0 && !fail ? 'ok' : 'FAILED', pass + ' checks']);
}
console.log('\nOffice Connect tests'); for (const r of rows) console.log('  ' + r[0].padEnd(30) + r[1].padEnd(8) + r[2]);
console.log(failed ? '\n' + failed + ' test file(s) failed.' : '\nAll tests passed.'); process.exit(failed ? 1 : 0);
