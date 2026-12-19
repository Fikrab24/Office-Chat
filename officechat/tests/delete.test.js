// Deleting messages: the Delete button next to Reply/Share, your own messages at any age, managers on any message, attachments cleaned up.
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const { sandbox, startServer, stopServer, connect, once, wait, until, reporter } = require('./lib/sandbox');
const { ok, done } = reporter();
const PORT = 3951, B = 'http://localhost:' + PORT;
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
(async () => {
  const DIR = sandbox('delete');
  // history: Alice wrote a message THREE DAYS ago (far outside the 10-minute edit window), Bob wrote one yesterday
  const md = path.join(DIR, 'data', 'messages'); fs.mkdirSync(md, { recursive: true });
  const mk = (id, sender, dept, text, d) => ({ id, channel: 'general', sender, department: dept, text, file: null, ts: Date.now() - d * 864e5, seenBy: [], delivered: true });
  fs.writeFileSync(path.join(md, `messages-${day(3)}.json`), JSON.stringify([mk('a-old', 'Alice A', 'Finance', 'Alice wrote this three days ago', 3)]));
  fs.writeFileSync(path.join(md, `messages-${day(1)}.json`), JSON.stringify([mk('b-old', 'Bob B', 'Marketing', 'Bob wrote this yesterday', 1)]));
  const { proc } = await startServer(DIR, PORT);
  const a = await connect(PORT); a.emit('admin login', 'testadmin123'); await once(a, 'admin ok');
  for (const [n, dep, mgr] of [['Alice A', 'Finance', false], ['Bob B', 'Marketing', false], ['Mona M', 'Finance', true]]) { a.emit('admin add user', { name: n, department: dep, password: 'password123', manager: mgr }); await once(a, 'info'); }
  const login = async n => { const s = await connect(PORT); s.emit('register', { name: n, password: 'password123' }); await once(s, 'auth success'); return s; };
  const alice = await login('Alice A'), bob = await login('Bob B'), mona = await login('Mona M');
  // 1) server rules
  const err = s => new Promise(res => s.once('action error', res));
  let e = err(bob); bob.emit('delete message', { id: 'a-old' }); ok(/your own messages/.test(await e), 'an ordinary person cannot delete someone else\'s message');
  const upd = once(bob, 'message update'); alice.emit('delete message', { id: 'a-old' }); const m1 = await upd;
  ok(m1.deleted && m1.text === '' && m1.deletedBy === 'Alice A', 'the sender can delete her own message even though it is days old');
  const upd2 = once(alice, 'message update'); mona.emit('delete message', { id: 'b-old' }); const m2 = await upd2;
  ok(m2.deleted && m2.deletedBy === 'Mona M' && m2.sender === 'Bob B', 'a manager can delete another person\'s message');
  await wait(300); ok(/Mona M \(manager\) deleted a message from Bob B in #general/.test(fs.readFileSync(path.join(DIR, 'admin-log.txt'), 'utf8')), 'a manager deletion is written to the activity log');
  e = err(alice); alice.emit('delete message', { id: 'b-old' }); await wait(300); // already deleted: refused
  ok(await Promise.race([e.then(() => true), wait(800).then(() => false)]), 'deleting an already deleted message is refused');
  // 2) attachments are removed from disk when the message is deleted
  const post = async (s, token, name) => { const fd = new FormData(); fd.append('file', new Blob(['secret ' + name]), name); return (await fetch(B + '/upload', { method: 'POST', headers: { 'x-token': token }, body: fd })).json(); };
  const tk = await new Promise(res => { const s = connect(PORT).then(x => { x.emit('register', { name: 'Alice A', password: 'password123' }); x.once('auth success', d => res(d.token)); }); });
  const up = await post(alice, tk, 'payslip.txt'); const stored = path.join(DIR, 'uploads', path.basename(up.url));
  ok(fs.existsSync(stored), 'uploaded attachment is on disk');
  const sent = new Promise(res => alice.on('message', m => { if (m.file) res(m); })); alice.emit('chat message', { channel: 'general', text: 'see file', file: up }); const fm = await sent;
  alice.emit('delete message', { id: fm.id }); await until(() => !fs.existsSync(stored), 3000, 'file removed');
  ok(!fs.existsSync(stored), 'deleting the message also removes its attachment from the disk');
  // 3) the page: Delete button beside Reply/Share, with a confirmation
  const dom = await JSDOM.fromURL(B + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, B).href, o); w.Element.prototype.scrollIntoView = function () {}; } });
  const d = dom.window.document, $ = id => d.getElementById(id);
  await until(() => dom.window.io && $('conn').textContent === 'Connected', 6000, 'connect');
  // sign in as Bob (ordinary person), then post two fresh messages
  $('name-in').value = 'Bob B'; $('pw-in').value = 'password123'; $('join-btn').click(); await until(() => !d.body.classList.contains('noauth'), 4000, 'login');
  await until(() => [...d.querySelectorAll('#chat-list .chat')].some(x => /general/.test(x.textContent)), 4000, 'chat list'); [...d.querySelectorAll('#chat-list .chat')].find(x => /general/.test(x.textContent)).click();
  alice.emit('chat message', { channel: 'general', text: 'Alice fresh message' }); bob.emit('chat message', { channel: 'general', text: 'Bob fresh message' });
  await until(() => /Bob fresh message/.test($('messages').textContent) && /Alice fresh message/.test($('messages').textContent), 4000, 'messages');
  const rowOf = t => [...d.querySelectorAll('#messages .row')].find(r => r.textContent.includes(t));
  const names = r => [...r.querySelectorAll('.foot button')].map(b => b.textContent.trim());
  ok(names(rowOf('Bob fresh message')).includes('Delete') && names(rowOf('Bob fresh message')).includes('Reply') && names(rowOf('Bob fresh message')).includes('Share'), 'own message toolbar: ' + names(rowOf('Bob fresh message')).join(' | '));
  ok(!names(rowOf('Alice fresh message')).includes('Delete'), 'someone else\'s message has no Delete for an ordinary person');
  rowOf('Bob fresh message').querySelector('[data-del]').click(); await wait(150);
  ok(!!rowOf('Bob fresh message').querySelector('[data-del2]'), 'Delete asks "Delete this message?" first');
  rowOf('Bob fresh message').querySelector('[data-cancel]').click(); await wait(150);
  ok(!!rowOf('Bob fresh message').querySelector('[data-del]'), 'Cancel keeps the message');
  rowOf('Bob fresh message').querySelector('[data-del]').click(); await wait(150); rowOf('Bob fresh message').querySelector('[data-del2]').click();
  await until(() => /This message was deleted/.test($('messages').textContent) && !/Bob fresh message/.test($('messages').textContent), 4000, 'deleted');
  ok(true, 'confirming replaces the message with "This message was deleted"');
  // a manager sees Delete on everybody's messages and the tombstone names who removed it
  const dom2 = await JSDOM.fromURL(B + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, B).href, o); w.Element.prototype.scrollIntoView = function () {}; } });
  const d2 = dom2.window.document; await until(() => dom2.window.io && d2.getElementById('conn').textContent === 'Connected', 6000, 'connect2');
  d2.getElementById('name-in').value = 'Mona M'; d2.getElementById('pw-in').value = 'password123'; d2.getElementById('join-btn').click(); await until(() => !d2.body.classList.contains('noauth'), 4000, 'login2');
  await until(() => [...d2.querySelectorAll('#chat-list .chat')].some(x => /general/.test(x.textContent)), 4000, 'chat list2'); [...d2.querySelectorAll('#chat-list .chat')].find(x => /general/.test(x.textContent)).click(); await until(() => /Alice fresh message/.test(d2.getElementById('messages').textContent), 4000, 'msgs2');
  const arow = [...d2.querySelectorAll('#messages .row')].find(r => r.textContent.includes('Alice fresh message'));
  ok([...arow.querySelectorAll('.foot button')].some(b => b.textContent.trim() === 'Delete'), 'a manager sees Delete on other people\'s messages');
  arow.querySelector('[data-del]').click(); await wait(150); [...d2.querySelectorAll('#messages .row')].find(r => r.textContent.includes('Alice fresh message')).querySelector('[data-del2]').click();
  await until(() => /deleted by Mona M/.test(d2.getElementById('messages').textContent), 4000, 'tombstone'); ok(true, 'the deleted message says who removed it: "This message was deleted by Mona M"');
  await stopServer(proc); process.exit(done() ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
