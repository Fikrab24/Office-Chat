// Tests of the Windows deployment scripts, run with PowerShell 7 ("pwsh"). Skipped when pwsh is not installed.
const { spawnSync } = require('child_process'); const path = require('path');
const { sandbox, startServer, stopServer } = require('./lib/sandbox');
const pwsh = [process.env.PWSH, 'pwsh', '/opt/pwsh/pwsh'].filter(Boolean).find(p => spawnSync(p, ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0);
if (!pwsh) { console.log('PASS (skipped) PowerShell 7 (pwsh) is not installed; the Windows script tests were not run'); process.exit(0); }
const repo = path.join(__dirname, '..'); let bad = 0;
const run = (file, args) => { const r = spawnSync(pwsh, ['-NoProfile', '-File', path.join(__dirname, 'powershell', file), '-RepoRoot', repo, ...args], { encoding: 'utf8', timeout: 180000 }); const lines = (r.stdout || '').split('\n').filter(l => /^(PASS|FAIL)/.test(l)); lines.forEach(l => console.log(l)); if (r.status !== 0) { bad++; if (!lines.some(l => /^FAIL/.test(l))) console.log('FAIL ' + file + ' stopped early: ' + (r.stderr || r.stdout).slice(-600)); } };
(async () => {
  run('windows-scripts.tests.ps1', ['-NodeExe', 'node']);
  const dir = sandbox('check');
  const { proc } = await startServer(dir, 3000);          // the check script looks at the default port 3000
  run('check.tests.ps1', ['-Expect', 'up']);
  await stopServer(proc);
  run('check.tests.ps1', ['-Expect', 'down']);
  console.log(bad ? 'FAILED' : 'ALL PASSED'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
