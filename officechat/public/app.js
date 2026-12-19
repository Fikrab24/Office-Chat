(function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var lc = function (s) { return String(s).toLowerCase(); };
  var DESC = { general: 'Company-wide announcements', 'marketing-finance': 'Shared Marketing and Finance workspace', marketing: 'Marketing team only', finance: 'Finance team only' };
  var me = null, active = 'general', query = '', searchResults = null, searchTimer = null, msgs = [], online = [], unread = {}, title = document.title, unreadTotal = 0, alarm = null, current = null;
  var socket = io();
  try { localStorage.removeItem('oc_token'); } catch (e) {} // forget old always-on logins: sign in again after closing the page

  function dmRoom(a, b) { var s = [lc(a.trim()), lc(b.trim())].sort(); return 'dm:' + s[0] + '__' + s[1]; }
  function isTarget(m) {
    if (!me || !m.urgent || !m.target) return false;
    if (m.target.users) return m.target.users.indexOf(lc(me.name)) > -1;
    if (m.target.user) return lc(me.name) === m.target.user;
    if (m.target.not) return me.department !== m.target.not && lc(me.name) !== lc(m.sender); // shared channels: every other department
    return me.department === m.target.dept && lc(me.name) !== lc(m.sender);
  }
  function fmtTime(m) { return m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : (m.timestamp || ''); }
  // Text that was pasted as a table, code or indented block (tabs, columns of spaces) is shown in a monospaced block so the alignment survives.
  function looksAligned(t) {
    if (!t || t.indexOf('\n') < 0) return false;
    var lines = t.split('\n'), cols = 0, ind = 0, i, l;
    for (i = 0; i < lines.length; i++) { l = lines[i]; if (l.indexOf('\t') > -1 || /\S {2,}\S/.test(l)) cols++; if (/^( {2,}|\t)\S/.test(l)) ind++; }
    return cols >= 2 || ind >= 2 || /^\s*[|+][-=+|]{3,}/m.test(t);
  }
  function hl(text) {
    if (!query) return esc(text);
    var t = String(text), l = t.toLowerCase(), out = '', i = 0, j;
    while ((j = l.indexOf(query, i)) !== -1) { out += esc(t.slice(i, j)) + '<mark>' + esc(t.slice(j, j + query.length)) + '</mark>'; i = j + query.length; }
    return out + esc(t.slice(i));
  }
  var audioCtx = null; // one shared AudioContext: browsers (especially phones) limit how many can exist
  function getAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {}
    return audioCtx;
  }
  ['click', 'touchstart', 'keydown'].forEach(function (ev) { document.addEventListener(ev, function () { getAudio(); }, { once: true, passive: true }); });
  function ping(urgent) {
    try {
      if (urgent && navigator.vibrate) navigator.vibrate([200, 100, 200]);
      if (!urgent && localStorage.getItem('oc_sound') === 'off') return;
      var c = getAudio(); if (!c) return;
      var o = c.createOscillator();
      o.frequency.value = urgent ? 1040 : 880; o.type = urgent ? 'square' : 'sine';
      o.connect(c.destination); o.start(); o.stop(c.currentTime + (urgent ? 0.4 : 0.15));
    } catch (e) {}
  }

  // ---------- desktop notifications ----------
  var inApp = !!window.OfficeApp; // running inside the Android app
  var tokStore = function () { try { return inApp ? localStorage : sessionStorage; } catch (e) { return sessionStorage; } };
  var canNotify = 'Notification' in window;
  function setupNotifyUi() {
    var b = $('notify-btn'), bn = $('banner');
    if (inApp) { b.style.display = 'none'; bn.style.display = 'none'; return; } // the Android app shows its own notifications
    if (!canNotify) {
      b.style.display = 'none';
      if (window.isSecureContext) { // phone browsers without pop-up support (iPhone needs the home-screen app)
        if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !isStandalone()) { bn.style.display = 'block'; bn.textContent = 'To get alerts on iPhone: tap Share, choose \u201cAdd to Home Screen\u201d, then open Office Chat from your home screen.'; }
        return;
      }
      bn.style.display = 'block';
      bn.textContent = 'Desktop pop-ups are blocked on http://' + location.host + ' (browsers only allow them on localhost or HTTPS). Fix: in Chrome open chrome://flags/#unsafely-treat-insecure-origin-as-secure, add http://' + location.host + ', set Enabled, then relaunch.';
      return;
    }
    if (Notification.permission === 'granted') { b.querySelector('span').textContent = 'Desktop alerts on'; b.classList.add('on'); }
    else if (Notification.permission === 'denied') { bn.style.display = 'block'; bn.textContent = 'Desktop alerts are blocked in your browser. Allow notifications for this site in browser settings.'; }
  }
  $('notify-btn').onclick = function () {
    if (!canNotify) return notice('Desktop alerts are blocked on this address. See the yellow message at the top.');
    Notification.requestPermission().then(function () {
      setupNotifyUi();
      if (Notification.permission === 'granted') desktopNotify('Office Connect', 'Alerts are working on this device.', false, 'oc-test', null);
    });
  };
  document.addEventListener('click', function ask() { // browsers need a click before they will ask permission
    document.removeEventListener('click', ask);
    if (canNotify && Notification.permission === 'default') Notification.requestPermission().then(setupNotifyUi);
  });
  function desktopNotify(head, body, urgent, tag, onclick) {
    if (inApp) { try { OfficeApp.notify(String(head || ''), String(body || ''), !!urgent, String(tag || '')); } catch (e) { /* ignore */ } return; }
    if (!canNotify || Notification.permission !== 'granted') return;
    try {
      var n = new Notification(head, { body: body, tag: tag, requireInteraction: !!urgent, renotify: true });
      n.onclick = function () { window.focus(); if (onclick) onclick(); n.close(); };
    } catch (e) { // Android Chrome does not allow "new Notification": go through the service worker instead
      try {
        if (navigator.serviceWorker) navigator.serviceWorker.ready.then(function (reg) {
          return reg.showNotification(head, { body: body, tag: tag, requireInteraction: !!urgent, renotify: true, icon: '/icon-192.png' });
        }).catch(function () {});
      } catch (e2) {}
    }
  }

  // ---------- auth ----------
  function login() {
    if (!socket.connected) { $('login-err').textContent = 'Not connected to the server yet. Please wait a moment and try again.'; return; }
    $('login-err').textContent = '';
    socket.emit('register', {
      name: $('name-in').value, password: $('pw-in').value
    });
  }
  $('join-btn').onclick = login;
  $('pw-in').onkeydown = function (e) { if (e.key === 'Enter') login(); };
  $('name-in').onkeydown = function (e) { if (e.key === 'Enter') $('pw-in').focus(); };
  function doLogout() { var t = tokStore().getItem('oc_token') || ''; fetch('/session/logout', { method: 'POST', headers: { 'x-token': t } }).catch(function () {}).finally(function () { tokStore().removeItem('oc_token'); try { if (inApp) OfficeApp.setSignedIn(false); } catch (e) { /* ignore */ } location.reload(); }); }
  function logoutDialog(open) { $('logout-modal').style.display = open ? 'flex' : 'none'; if (open) $('logout-no').focus(); }
  $('logout-btn').onclick = function () { logoutDialog(true); }; // always ask first
  $('logout-no').onclick = function () { logoutDialog(false); };
  $('logout-yes').onclick = function () { logoutDialog(false); doLogout(); };
  $('me-out').onclick = function () { logoutDialog(true); };
  $('logout-modal').onclick = function (e) { if (e.target === this) logoutDialog(false); };

  socket.on('connect', function () {
    $('conn').textContent = 'Connected'; $('conn').className = 'ok';
    var t = tokStore().getItem('oc_token');
    if (t) socket.emit('register', { token: t });
  });
  socket.on('disconnect', function () { $('conn').textContent = 'Reconnecting\u2026'; $('conn').className = ''; });
  socket.on('auth error', function (m) {
    tokStore().removeItem('oc_token'); logoutDialog(false);
    try { if (inApp) OfficeApp.setSignedIn(false); } catch (e) { /* ignore */ }
    document.body.classList.add('noauth');
    $('login').style.display = 'flex'; $('login-err').textContent = m; if (window.OCDesk) OCDesk.reset();
  });
  socket.on('auth success', function (u) {
    me = { name: u.name, department: u.department }; canPub = !!u.publisher; isMgr = !!u.manager; if (window.OCCal) OCCal.update(); if (window.OCDesk) OCDesk.refresh();
    tokStore().setItem('oc_token', u.token);
    try { if (inApp) OfficeApp.setSignedIn(true); } catch (e) { /* ignore */ }
    fetch('/session/cookie', { method: 'POST', headers: { 'x-token': u.token } }).then(function (r) { if (!r.ok) throw new Error('Session cookie setup failed'); render(); if ($('lib').style.display === 'flex') renderLib(); }).catch(function () { notice('Secure file access could not be initialized. Please sign in again.'); });
    $('login').style.display = 'none'; $('pw-in').value = ''; document.body.classList.remove('noauth');
    $('me-name').textContent = u.name; $('me-av').textContent = u.name.charAt(0).toUpperCase(); $('me-dept').textContent = u.department + ' Department';
    document.querySelectorAll('.item[data-dept]').forEach(function (el) { el.style.display = el.getAttribute('data-dept') === u.department ? '' : 'none'; });
    setupNotifyUi(); renderUsers(); buildDrawer();
    serverOk = false;
    setTimeout(function () { if (!serverOk) { $('banner').style.display = 'block'; $('banner').textContent = 'The server is running an old version, so new features will not work. Stop it (Ctrl+C) and run npm start again.'; } }, 3000);
  });

  // ---------- rooms ----------
  function switchRoom(id, head, sub) {
    active = id; unread[id] = 0; badges(); setReply(null); editingId = delPending = null; searchResults = null; if (query) socket.emit('search messages', { channel: active, query: query });
    document.querySelectorAll('.item').forEach(function (el) { el.classList.toggle('active', el.getAttribute('data-ch') === id); });
    $('ch-title').textContent = head; $('ch-sub').textContent = sub; render();
    if (window.innerWidth <= 820) { // phone: open the chat full screen
      document.body.classList.add('chat-open');
      if (!history.state || !history.state.chat) history.pushState({ chat: 1 }, '');
    }
  }
  $('back-btn').onclick = function () { if (history.state && history.state.chat) history.back(); else document.body.classList.remove('chat-open'); };
  window.addEventListener('popstate', function () { document.body.classList.remove('chat-open'); });
  var chans = [];
  function renderChans() { renderList(); }
  $('new-ch').onclick = function () {
    $('chan-depts').innerHTML = depts.map(function (d) { var mine = d === me.department; return '<label class="chk"><input type="checkbox" class="cdp" value="' + esc(d) + '" style="width:auto;margin:0"' + (mine ? ' checked disabled' : '') + '> ' + esc(d) + (mine ? ' (your department, always included)' : '') + '</label>'; }).join('');
    $('chan-all').checked = false; $('chan-depts').style.opacity = 1;
    $('chan-err').textContent = ''; $('chan-modal').style.display = 'flex'; $('chan-name').focus();
  };
  $('chan-cancel').onclick = function () { $('chan-modal').style.display = 'none'; };
  $('chan-create').onclick = function () {
    socket.emit('create channel', { name: $('chan-name').value, desc: $('chan-desc').value, scope: $('chan-all').checked ? 'all' : 'multi', depts: Array.prototype.map.call(document.querySelectorAll('.cdp:checked'), function (x) { return x.value; }) });
  };
  function renderUsers() { renderList(); }
  function badges() { renderList(); }

  // ---------- messages ----------
  var rowCache = {}, sepCache = {}, shownCount = {}, PAGE = 150, repMap = null, renderTimer = null;
  var moreBtn = Object.assign(document.createElement('div'), { className: 'sep' }); moreBtn.setAttribute('data-more', '1'); moreBtn.style.cursor = 'pointer';
  function queueRender() { if (renderTimer) return; renderTimer = setTimeout(function () { renderTimer = null; render(); }, 30); } // many events in a row = one redraw
  function reconcile(box, nodes) { // make box hold exactly `nodes`, moving/adding/removing only what changed
    var cur = box.firstChild, i, next;
    for (i = 0; i < nodes.length; i++) { if (cur === nodes[i]) cur = cur.nextSibling; else box.insertBefore(nodes[i], cur); }
    while (cur) { next = cur.nextSibling; box.removeChild(cur); cur = next; }
  }
  function render() {
    renderList(); updatePin(); updateMute();
    var box = $('messages'), prevTop = box.scrollTop, atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140, newRoom = renderedRoom !== active;
    renderedRoom = active; updateComposer();
    var list = query ? (searchResults || []) : msgs.filter(function (m) { return m.channel === active; });
    if (!list.length) { box.innerHTML = '<div class="empty">' + (query ? (searchResults === null ? 'Searching complete message history…' : 'No results for "' + esc(query) + '"') : 'No messages yet. Start the conversation below.') + '</div>'; return; }
    var limit = query ? 1e9 : (shownCount[active] || PAGE), hidden = Math.max(0, list.length - limit), nodes = [], lastDay = '';
    if (hidden) { list = list.slice(-limit); moreBtn.textContent = '\u2191 Show earlier messages (' + hidden + ')'; nodes.push(moreBtn); }
    repMap = null;
    var prevM = null;
    list.forEach(function (m) {
      var day = m.ts ? new Date(m.ts).toDateString() : '';
      var newDay = false;
      if (day && day !== lastDay) { newDay = true; lastDay = day; var label = (day === new Date().toDateString() ? 'Today' : day) + (window.OCCal ? ' \u00b7 ' + OCCal.fmtEthShort(OCCal.toEth(new Date(m.ts))) : ''), sp = sepCache[label] || (sepCache[label] = Object.assign(document.createElement('div'), { className: 'sep', textContent: label })); nodes.push(sp); }
      // unchanged messages keep their existing element (no rebuild, no image reload, audio keeps playing)
      var cont = !!(prevM && !newDay && prevM.sender === m.sender && !m.urgent && !prevM.urgent && m.ts && prevM.ts && m.ts - prevM.ts < 300000 && !m.replyTo); prevM = m; // consecutive messages from one person are grouped
      var sig = [JSON.stringify(m), cont ? 1 : 0, query, editingId === m.id ? 1 : 0, delPending === m.id ? 1 : 0, nRep(m.id), isTarget(m) ? 1 : 0, isMgr ? 1 : 0].join('|'), cached = rowCache[m.id];
      if (cached && cached.sig === sig) { nodes.push(cached.el); return; }
      var mine = me && lc(m.sender) === lc(me.name), row = document.createElement('div');
      var editAllowed = Number.isFinite(Number(m.ts)) && Number(m.ts) > 0 && Date.now() >= Number(m.ts) && Date.now() - Number(m.ts) <= 30 * 60 * 1000;
      row.className = 'row' + (mine ? ' mine' : '') + (cont ? ' cont' : '') + (editingId === m.id ? ' editing' : '');
      row.setAttribute('data-mid', m.id);
      var file = '';
      if (m.file && /^\/uploads\//.test(m.file.url)) {
        file = /\.(webm|ogg|mp3|wav|m4a)$/i.test(m.file.originalName) ? '<audio controls preload="none" src="' + esc(m.file.url) + '" style="margin-top:8px;max-width:270px"></audio>' : /\.(jpe?g|png|gif|webp)$/i.test(m.file.originalName)
          ? '<a href="' + esc(m.file.url) + '" target="_blank" rel="noopener"><img class="img" loading="lazy" src="' + esc(m.file.url) + '" alt=""></a><div style="font-size:11px;color:#64748b;margin-top:3px">\ud83d\uddbc\ufe0f ' + esc(m.file.originalName) + ' \u2022 ' + esc(m.file.size) + ' \u2022 <a href="' + esc(m.file.url) + '" data-dl="' + esc(m.file.url) + '" data-name="' + esc(m.file.originalName) + '">Save</a></div>'
          : fileCard(m.file);
      }
      var status = '', id = esc(m.id), acts = '';
      // The toolbar always offers Reply, Share, Copy, Pin, and for your own messages Edit and Delete (managers can also delete others' messages).
      if (mine && !m.deleted && m.text && editAllowed && editingId !== m.id) acts = '<span class="acts"><button data-edit="' + id + '">Edit</button></span>';
      if (!m.deleted && (mine || isMgr) && editingId !== m.id)
        acts += delPending === m.id
          ? '<span class="confirm">Delete this message? <button data-del2="' + id + '">Yes, delete</button><button data-cancel="1">Cancel</button></span>'
          : '<button class="del" data-del="' + id + '">Delete</button>';
      if (m.urgent) {
        if (m.ack) status = '<div class="status done">&#10003; Acknowledged by ' + esc(m.ack.by) + ' at ' + new Date(m.ack.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</div>';
        else status = '<div class="status wait">&#9203; ' + (m.escalated ? 'OVERDUE \u2013 ' : '') + 'Awaiting response from ' + esc(m.target.dept ? m.target.dept + ' team' : (m.target.users ? 'the group' : 'recipient')) + (isTarget(m) ? ' <button class="ackbtn" data-ack="' + esc(m.id) + '">Acknowledge</button>' : '') + '</div>';
      }
      var rx = '', em;
      for (em in (m.reactions || {})) rx += '<button class="chip' + (me && m.reactions[em].indexOf(me.name) > -1 ? ' on' : '') + '" data-react="' + id + '" data-emoji="' + esc(em) + '" title="' + esc(m.reactions[em].join(', ')) + '">' + esc(em) + ' ' + m.reactions[em].length + '</button>';
      var quote = m.replyTo ? '<div class="quote" data-jump="' + esc(m.replyTo.id) + '"><b>' + esc(m.replyTo.sender) + '</b> ' + esc(m.replyTo.text) + '</div>' : '';
      if (m.forwardedFrom) quote = '<div class="quote">↪ Forwarded from <b>' + esc(m.forwardedFrom.sender) + '</b></div>' + quote;
      var body = m.text ? '<div class="body' + (looksAligned(m.text) ? ' mono' : '') + '">' + hl(m.text).replace(/@(\w+)/g, '<span class="mention">@$1</span>') + '</div>' : '';
      if (editingId === m.id) body = '<textarea id="edit-in" rows="2" class="edit">' + esc(m.text) + '</textarea><div class="edit-actions"><button data-save="' + id + '">Save</button><button data-cancel="1">Cancel</button></div>';
      var rxHtml = m.deleted ? '' : (rx || nRep(m.id) ? '<div class="rx">' + rx + (nRep(m.id) ? '<button class="chip" data-thread="' + id + '">\ud83d\udcac ' + nRep(m.id) + (nRep(m.id) > 1 ? ' replies' : ' reply') + '</button>' : '') + '</div>' : '');
      var foot = m.deleted ? '' : '<div class="foot' + (delPending === m.id ? ' show' : '') + '"><button data-reply="' + id + '">Reply</button><button data-share="' + id + '">Share</button>' + (m.text ? '<button data-copy="' + id + '">Copy</button>' : '') + ['👍', '✅', '👀', '❗'].map(function (x) { return '<button data-react="' + id + '" data-emoji="' + x + '">' + x + '</button>'; }).join('') + '<button data-pin="' + id + '">' + (m.pinned ? 'Unpin' : 'Pin') + '</button>' + acts + '</div>';
      row.innerHTML = '<div class="av av-' + esc(m.department) + '">' + esc(m.sender.charAt(0).toUpperCase()) + '</div><div class="bubble' + (m.urgent ? ' urgent' : '') + '"><div class="mh"><b>' + hl(m.sender) + '</b><span class="tag tag-' + esc(m.department) + '">' + esc(m.department) + '</span>' + (isItName(m.sender) ? '<span class="tag tag-IT">IT</span>' : '') + (m.urgent ? '<span class="tag" style="background:#fee2e2;color:#b91c1c">URGENT</span>' : '') + (m.pinned ? '<span class="tag" style="background:#e0e7ff;color:#3730a3">PINNED</span>' : '') + '<span class="time">' + esc(fmtTime(m)) + (m.edited ? ' (edited)' : '') + (mine ? ' ' + tickHtml(m) : '') + '</span></div>' + (m.deleted ? '<div class="body" style="font-style:italic;color:#94a3b8">This message was deleted' + (m.deletedBy && m.deletedBy.toLowerCase() !== String(m.sender).toLowerCase() ? ' by ' + esc(m.deletedBy) : '') + '</div>' : quote + body + file + status) + rxHtml + foot + '</div>';
      rowCache[m.id] = { sig: sig, el: row }; nodes.push(row);
    });
    reconcile(box, nodes);
    if (Object.keys(rowCache).length > 3000) rowCache = {};
    box.scrollTop = (atBottom || newRoom) ? box.scrollHeight : prevTop; // do not yank the view while reading history
    markSeen();
  }
  $('messages').addEventListener('keydown', function (e) {
    if (!e.target || e.target.id !== 'edit-in') return;
    if (e.key === 'Escape') { editingId = delPending = null; render(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.shiftKey) && !e.isComposing) {
      // Ctrl+Enter / Cmd+Enter / Shift+Enter insert a line break while editing.
      e.preventDefault();
      e.stopPropagation();
      var el = e.target, start = el.selectionStart, end = el.selectionEnd;
      el.setRangeText('\n', start, end, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing && !coarse) {
      e.preventDefault();
      var b = $('messages').querySelector('[data-save]');
      if (b) b.click();
    }
  });
  $('messages').addEventListener('input', function (e) {
    if (!e.target || e.target.id !== 'edit-in') return;
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(Math.max(e.target.scrollHeight, 130), 350) + 'px';
  });
  $('messages').onclick = function (e) {
    var t = e.target, a = function (n) { return t.getAttribute && t.getAttribute(n); }, id, m;
    var jq = t.closest && t.closest('[data-jump]'); if (jq) return jumpTo(jq.getAttribute('data-jump'));
    if (a('data-more')) { var bx = $('messages'), h0 = bx.scrollHeight; shownCount[active] = (shownCount[active] || PAGE) + PAGE; render(); bx.scrollTop += bx.scrollHeight - h0; return; }
    if ((id = a('data-ack'))) return socket.emit('ack', { id: id });
    if ((id = a('data-react'))) return socket.emit('react', { id: id, emoji: a('data-emoji') });
    if ((id = a('data-pin'))) return socket.emit('pin message', { id: id });
    if ((id = a('data-reply'))) { m = byId(id); if (m) setReply(m); return; }
    if ((id = a('data-thread'))) { openThread(id); return; }
    if ((id = a('data-share'))) { m = byId(id); if (m) openShare(m); return; }
    if ((id = a('data-copy'))) { m = byId(id); if (m && m.text) copyText(m.text); return; }
    if ((id = a('data-edit'))) {
      m = byId(id);
      if (!m || !me || lc(m.sender) !== lc(me.name) || !m.text || !Number.isFinite(Number(m.ts)) || Date.now() < Number(m.ts) || Date.now() - Number(m.ts) > 30 * 60 * 1000) {
        notice('Editing is only allowed within 30 minutes of sending your message.');
        return;
      }
      editingId = id; delPending = null; render();
      var editBox = $('edit-in');
      if (editBox) { editBox.style.height = 'auto'; editBox.style.height = Math.min(Math.max(editBox.scrollHeight, 130), 350) + 'px'; editBox.focus(); editBox.setSelectionRange(editBox.value.length, editBox.value.length); }
      return;
    }
    if (a('data-cancel')) { editingId = delPending = null; return render(); }
    if ((id = a('data-save'))) { var v = $('edit-in').value.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, ''); editingId = null; if (v) socket.emit('edit message', { id: id, text: v }); return render(); }
    if ((id = a('data-del'))) { delPending = id; return render(); }
    if ((id = a('data-del2'))) { delPending = null; socket.emit('delete message', { id: id }); }
  };
  $('search-toggle').onclick = function () { // phones: the search box opens over the header
    var h = document.querySelector('.head'), on = !h.classList.contains('searching'); h.classList.toggle('searching', on); this.innerHTML = ic(on ? 'x' : 'search');
    if (on) $('search').focus(); else { $('search').value = ''; $('search').dispatchEvent(new Event('input')); }
  };
  $('search').oninput = function (e) { query = e.target.value.trim().toLowerCase(); searchResults = query ? null : null; render(); if (searchTimer) clearTimeout(searchTimer); if (query) { var q = query, ch = active; searchTimer = setTimeout(function () { socket.emit('search messages', { channel: ch, query: q }); }, 250); } };

  function send(extra) {
    var o = { channel: active, text: '', urgent: $('urgent-chk').checked };
    for (var k in extra) o[k] = extra[k];
    o.replyTo = replyTo ? replyTo.id : null;
    socket.emit('chat message', o);
    setReply(null);
  }
  var coarse = !!(window.matchMedia && matchMedia('(pointer:coarse)').matches);   // phones: Enter = new line, the Send button sends
  function autoGrow(el) { if (!el) return; el.style.height = 'auto'; if (el.scrollHeight) { el.style.height = Math.min(el.scrollHeight + 2, 168) + 'px'; el.style.overflowY = el.scrollHeight > 168 ? 'auto' : 'hidden'; } }
  function sendText() {
    var el = $('msg-in'), t = el.value.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, ''); if (!t || !me) return;   // keep indentation and line breaks exactly as pasted
    send({ text: t }); el.value = ''; autoGrow(el); $('urgent-chk').checked = false;
  }
  $('send-btn').onclick = sendText;
  $('msg-in').addEventListener('input', function () { autoGrow(this); });
  $('msg-in').onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); sendText(); } };   // never interrupts Amharic / IME typing
  if (coarse) $('msg-in').setAttribute('enterkeyhint', 'enter');

  async function sendFile(file) {
    if (!file || !me) return;
    try { var d = await OCFiles.postFile('/upload', file); if (d.url) send({ file: d }); }
    catch (e) { if (e && e.message !== 'Cancelled') notice('Upload failed: ' + e.message); }
  }
  $('attach-btn').onclick = function () { $('file-in').click(); };
  $('file-in').onchange = function () { sendFile($('file-in').files[0]); $('file-in').value = ''; };
  var main = $('main'), drop = $('drop');
  main.ondragover = function (e) { e.preventDefault(); drop.style.display = 'flex'; };
  main.ondragleave = function (e) { if (e.target === main) drop.style.display = 'none'; };
  main.ondrop = function (e) { e.preventDefault(); drop.style.display = 'none'; if (e.dataTransfer.files.length) sendFile(e.dataTransfer.files[0]); };
  document.addEventListener('paste', function (e) {
    if (!me || !e.clipboardData || !e.clipboardData.items) return;
    var items = Array.prototype.slice.call(e.clipboardData.items), imageItem = items.find(function (it) { return /^image\//i.test(it.type || ''); });
    if (!imageItem) return;
    if (e.clipboardData.getData && e.clipboardData.getData('text/plain')) return;   // text wins: keep the pasted text exactly as it is
    var file = imageItem.getAsFile(); if (!file) return;
    e.preventDefault(); if (!file.name) { try { file = new File([file], 'pasted-image-' + Date.now() + '.png', { type: file.type || 'image/png' }); } catch (err) {} }
    sendFile(file); notice('Pasted image is uploading…');
  });

  // ---------- forced response ----------
  var serverOk = false, editingId = null, delPending = null, replyTo = null;
  function byId(id) { return msgs.find(function (x) { return x.id === id; }); }
  function notice(t) { var d = document.createElement('div'); d.className = 'toast u'; d.textContent = t; $('toasts').appendChild(d); setTimeout(function () { d.remove(); }, 5000); }
  function isMention(t) { if (!t || !me) return false; var l = lc(t); return /@(all|everyone)\b/.test(l) || l.indexOf('@' + lc(me.name.split(' ')[0])) > -1 || new RegExp('@' + lc(me.department) + '\\b').test(l) || (canPub && /@it\b/.test(l)); }
  function setReply(m) {
    replyTo = m; var b = $('reply-bar');
    if (!m) { b.style.display = 'none'; return; }
    b.style.display = 'flex'; $('reply-text').textContent = 'Replying to ' + m.sender + ': ' + (m.text || 'file').slice(0, 80); $('msg-in').focus();
  }
  $('reply-x').onclick = function () { setReply(null); };
  function updatePin() {
    var p = msgs.filter(function (m) { return m.channel === active && m.pinned && !m.deleted; }), bar = $('pinbar');
    if (!p.length) { bar.style.display = 'none'; return; }
    var m = p[p.length - 1]; bar.style.display = 'block'; bar.setAttribute('data-id', m.id);
    bar.innerHTML = '<b>\ud83d\udccc Pinned message' + (p.length > 1 ? ' (' + p.length + ')' : '') + '</b>' + esc(m.sender + ': ' + (m.text || (m.file && m.file.originalName) || ''));
  }
  $('export-btn').onclick = function () {
    var rows = [['Time', 'Sender', 'Department', 'Message', 'Urgent', 'Acknowledged by']];
    msgs.filter(function (m) { return m.channel === active && !m.deleted; }).forEach(function (m) {
      rows.push([m.ts ? new Date(m.ts).toLocaleString() : m.timestamp, m.sender, m.department, m.text || (m.file ? 'File: ' + m.file.originalName : ''), m.urgent ? 'Yes' : '', m.ack ? m.ack.by : '']);
    });
    var csv = rows.map(function (r) { return r.map(function (c) { c = String(c); if (/^[=+\-@]/.test(c)) c = "'" + c; return '"' + c.replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' }));
    a.download = active.replace(/[^\w-]/g, '_') + '.csv'; a.click();
  };
  function pendingForMe() { return msgs.filter(function (m) { return m.urgent && !m.ack && isTarget(m); }); }
  function checkUrgent() {
    var p = pendingForMe(), ov = $('urgent');
    if (!p.length) { ov.style.display = 'none'; current = null; clearInterval(alarm); alarm = null; return; }
    if (current && p.some(function (m) { return m.id === current; })) return;
    var m = p[0]; current = m.id;
    $('urgent-from').textContent = m.sender + ' (' + m.department + ') in ' + (m.channel.indexOf('dm:') === 0 ? 'a direct message' : m.channel.indexOf('grp-') === 0 ? 'a group chat' : '#' + m.channel) + (p.length > 1 ? ' \u2022 ' + (p.length - 1) + ' more waiting' : '');
    $('urgent-text').textContent = m.text || (m.file ? 'Sent file: ' + m.file.originalName : '');
    $('urgent-reply').value = ''; ov.style.display = 'flex';
    if (!alarm) alarm = setInterval(function () { ping(true); }, 8000);
  }
  $('urgent-ack').onclick = function () {
    if (!current) return;
    socket.emit('ack', { id: current, reply: $('urgent-reply').value });
    current = null; $('urgent').style.display = 'none';
  };

  // ---------- socket events ----------
  socket.on('online users', function (u) {
    online = u; renderUsers();
    var self = u.filter(function (x) { return me && lc(x.name) === lc(me.name); })[0];
    myStatus = (self && self.status) || 'Available'; $('status-sel').value = myStatus;
  });
  socket.on('history', function (h) { msgs = h; render(); checkUrgent(); });
  socket.on('search results', function (d) { if (d && d.channel === active && d.query === query) { searchResults = d.results || []; queueRender(); } });
  socket.on('message', function (m) {
    msgs.push(m);
    var theirs = me && lc(m.sender) !== lc(me.name);
    if (m.channel === active) queueRender(); else renderList();
    checkUrgent(); // show the urgent pop-up first, whatever happens with sounds and notifications
    if (!theirs) return;
    var urgent = isTarget(m), preview = m.file ? 'Sent file: ' + m.file.originalName : m.text;
    var head = (urgent ? 'URGENT \u2013 ' : isMention(m.text) ? 'Mentioned you \u2013 ' : '') + m.sender + ' (' + m.department + ')';
    var quiet = !urgent && (myStatus !== 'Available' || (muted[m.channel] && !isMention(m.text)));
    if (quiet) return; // Busy/Away or muted channel: no sound or pop-up (urgent always gets through)
    ping(urgent);
    var t = document.createElement('div'); t.className = 'toast' + (urgent ? ' u' : '');
    t.innerHTML = '<b>' + esc(head) + '</b><br>' + esc(preview);
    t.onclick = function () { window.focus(); t.remove(); };
    $('toasts').appendChild(t); setTimeout(function () { t.remove(); }, urgent ? 15000 : 5000);
    if (document.hidden) { unreadTotal++; document.title = '(' + unreadTotal + ') ' + title; }
    desktopNotify(head, preview, urgent, m.id, null);
    checkUrgent();
  });
  socket.on('ack update', function (d) {
    msgs.forEach(function (m) { if (m.id === d.id) m.ack = d.ack; });
    queueRender(); checkUrgent();
  });
  socket.on('escalated', function (d) { msgs.forEach(function (m) { if (m.id === d.id) m.escalated = true; }); queueRender(); });
  socket.on('nag', function (d) {
    var m = msgs.find(function (x) { return x.id === d.id; });
    if (!m || m.ack || !isTarget(m)) return;
    ping(true);
    desktopNotify('Still waiting: ' + m.sender, m.text || 'Response required', true, m.id, null);
    checkUrgent();
  });
  socket.on('server version', function () { serverOk = true; });
  socket.on('action error', notice);
  socket.on('channels', function (c) { chans = c; renderChans(); updateComposer(); });
  socket.on('channel error', function (m) { $('chan-err').textContent = m; });
  socket.on('channel created', function (id) {
    $('chan-modal').style.display = 'none'; $('chan-name').value = ''; $('chan-desc').value = ''; $('grp-modal').style.display = 'none'; $('grp-name').value = '';
    var c = chans.find(function (x) { return x.id === id; });
    if (c) switchRoom(id, c.members ? c.label : '# ' + id, c.desc);
  });
  socket.on('message update', function (u) {
    msgs = msgs.map(function (m) { return m.id === u.id ? u : m; });
    queueRender(); checkUrgent();
  });
  // Smart helpers: typing indicator, auto-flag urgent wording, hide Edit/Delete after 10 minutes
  var lastTyp = 0, typTimer;
  $('msg-in').addEventListener('input', function () {
    if (/\b(urgent|asap|immediately|emergency)\b/i.test(this.value)) $('urgent-chk').checked = true;
    if (Date.now() - lastTyp > 2000) { lastTyp = Date.now(); socket.emit('typing', active); }
  });
  socket.on('typing', function (d) {
    if (d.channel !== active) return;
    $('typing').textContent = d.name + ' is typing\u2026';
    clearTimeout(typTimer); typTimer = setTimeout(function () { $('typing').textContent = ''; }, 3000);
  });
  // Remove only the Edit action when a message reaches its 30-minute limit.
  // Delete and other message actions remain available according to their own permissions.
  setInterval(function () {
    document.querySelectorAll('#messages [data-edit]').forEach(function (el) {
      var mid = el.getAttribute('data-edit'), msg = byId(mid);
      if (!msg || !Number.isFinite(Number(msg.ts)) || Date.now() < Number(msg.ts) || Date.now() - Number(msg.ts) > 30 * 60 * 1000) {
        var holder = el.closest('.acts');
        if (holder) holder.remove();
      }
    });
  }, 10000);
  // ---------- Telegram-style chat list ----------
  var renderedRoom = null, DOT = { Available: '#10b981', Busy: '#ef4444', Away: '#f59e0b' };
  function shortTime(ts) {
    if (!ts) return '';
    var d = new Date(ts), n = new Date(), diff = new Date(n.toDateString()) - new Date(d.toDateString());
    if (diff <= 0) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (diff <= 864e5) return 'Yesterday';
    if (diff < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  function lastSeenText(ts) {
    if (!ts) return 'last seen recently';
    var today = new Date(ts).toDateString() === new Date().toDateString();
    return 'last seen ' + (today ? 'today at ' : '') + shortTime(ts);
  }
  function roomStats() { // last message, unread count and pending-urgent flag for every chat, in a single pass
    var st = {}, mine = lc(me.name);
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i], s = st[m.channel] || (st[m.channel] = { last: null, unread: 0, urg: false });
      s.last = m;
      if (!m.deleted && lc(m.sender) !== mine && (m.seenBy || []).indexOf(me.name) < 0) s.unread++;
      if (m.urgent && !m.ack && isTarget(m)) s.urg = true;
    }
    return st;
  }
  function roomInfo(id) {
    var on = {}; online.forEach(function (x) { on[lc(x.name)] = x; });
    if (id.indexOf('dm:') === 0) {
      var pr = id.slice(3).split('__'), n = pr[0] === pr[1] ? null : (pr[0] === lc(me.name) ? pr[1] : pr[0]);
      if (!n) return { title: 'Saved Messages', sub: 'Notes and files that only you can see', cls: 'sv', ini: '\ud83d\udd16' };
      var p = directory.filter(function (x) { return lc(x.name) === n; })[0] || { name: n, department: '' }, o = on[n];
      var st = o ? (o.status === 'Busy' ? 'busy' : o.status === 'Away' ? 'away' : 'online') : lastSeenText(p.lastSeen);
      return { title: p.name, sub: st + (p.department ? ' \u2022 ' + p.department : ''), cls: p.department || '', ini: p.name.charAt(0).toUpperCase(), dot: o ? DOT[o.status || 'Available'] : '#64748b' };
    }
    var c = chans.filter(function (x) { return x.id === id; })[0];
    if (!c) return { title: id, sub: '', cls: 'ch', ini: '#' };
    if (c.members) { var k = c.members.filter(function (x) { return on[x]; }).length; return { title: c.label, sub: c.members.length + ' members, ' + k + ' online', cls: 'gr', ini: '\ud83d\udc65' }; }
    return { title: '# ' + c.id, sub: c.desc || '', cls: 'ch', ini: '#' };
  }
  function renderList() {
    var box = $('chat-list'); if (!box || !me) return;
    var q = ($('user-search').value || '').trim().toLowerCase(), items = [], anyDm = false;
    var st = roomStats();
    function add(id) { var l = (st[id] || {}).last || null; items.push({ id: id, r: roomInfo(id), last: l, t: l ? (l.ts || 0) : 0 }); }
    chans.forEach(function (c) { add(c.id); });
    add(dmRoom(me.name, me.name));
    directory.forEach(function (p) { if (lc(p.name) !== lc(me.name)) add(dmRoom(me.name, p.name)); });
    items = items.filter(function (o) {
      if (q) return lc(o.r.title).indexOf(q) > -1;
      if (o.id.indexOf('dm:') !== 0) return true;
      if (o.last || o.id === active) { anyDm = true; return true; }
      return false;
    });
    items.sort(function (a, b) { return b.t - a.t || a.r.title.localeCompare(b.r.title); });
    box.innerHTML = '';
    items.forEach(function (o) {
      var l = o.last, un = (st[o.id] || {}).unread || 0, mineLast = l && lc(l.sender) === lc(me.name), pre = '', tick = '';
      var urg = !!(st[o.id] && st[o.id].urg);
      if (l) {
        var who = mineLast ? 'You: ' : (o.id.indexOf('dm:') === 0 ? '' : l.sender.split(' ')[0] + ': ');
        pre = l.deleted ? '<i>Message deleted</i>' : esc(who + (l.text || (l.file ? '\ud83d\udcce ' + l.file.originalName : '')));
        if (mineLast && !l.deleted && o.id.indexOf('dm:') === 0) { var sn = l.seenBy && l.seenBy.length; tick = '<span class="ct' + (sn ? ' seen' : '') + '">' + (sn ? '\u2713\u2713' : '\u2713') + '</span> '; }
      }
      var d = document.createElement('div'); d.className = 'chat' + (o.id === active ? ' active' : '');
      d.innerHTML = '<div class="cav ' + esc(o.r.cls) + '">' + esc(o.r.ini) + (o.r.dot ? '<i class="sdot" style="background:' + o.r.dot + '"></i>' : '') + '</div><div class="cmid"><div class="ctop"><span class="ctitle">' + esc(o.r.title) + (muted[o.id] ? ' \ud83d\udd15' : '') + '</span><span class="ctime">' + esc(shortTime(l && l.ts)) + '</span></div><div class="cbot"><span class="cprev">' + tick + pre + '</span>' + (urg ? '<span class="cbadge u">!</span>' : '') + (un ? '<span class="cbadge' + (muted[o.id] ? ' m' : '') + '">' + un + '</span>' : '') + '</div></div>';
      d.onclick = function () { $('user-search').value = ''; switchRoom(o.id, o.r.title, o.r.sub); };
      box.appendChild(d);
    });
    if (!items.length) box.innerHTML = '<div style="padding:18px;color:#94a3b8;font-size:13px;text-align:center">No chats found.</div>';
    else if (!q && !anyDm) box.insertAdjacentHTML('beforeend', '<div style="padding:14px 10px;color:#94a3b8;font-size:12px;text-align:center">Type a name in the search box to start a private chat.</div>');
    var r = roomInfo(active), av = $('h-av');
    $('ch-title').textContent = r.title; $('ch-sub').textContent = r.sub;
    av.className = 'cav ' + r.cls; av.innerHTML = esc(r.ini) + (r.dot ? '<i class="sdot" style="background:' + r.dot + '"></i>' : '');
  }
  function jumpTo(id) {
    var sel = '[data-mid="' + String(id).replace(/"/g, '') + '"]', el = $('messages').querySelector(sel);
    if (!el && byId(id)) { shownCount[active] = 1e9; render(); el = $('messages').querySelector(sel); } // older than the visible window: show everything
    if (!el) return notice('That message is not in the loaded history.');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.remove('hl-flash'); void el.offsetWidth; el.classList.add('hl-flash');
    setTimeout(function () { el.classList.remove('hl-flash'); }, 1700);
  }
  $('pinbar').onclick = function () { jumpTo(this.getAttribute('data-id')); };
  setInterval(function () { if (me) renderList(); }, 60000); // keeps "last seen" and times fresh

  // ---------- seen receipts ----------
  var seenTimer;
  function markSeen() {
    if (!me || document.hidden) return;
    var need = msgs.some(function (m) { return m.channel === active && !m.deleted && lc(m.sender) !== lc(me.name) && (m.seenBy || []).indexOf(me.name) < 0; });
    if (!need) return;
    clearTimeout(seenTimer); seenTimer = setTimeout(function () { socket.emit('seen', active); }, 400);
  }
  socket.on('seen', function (d) {
    msgs.forEach(function (m) { if (d.ids.indexOf(m.id) > -1) { m.seenBy = m.seenBy || []; if (m.seenBy.indexOf(d.name) < 0) m.seenBy.push(d.name); } });
    if (d.channel === active) queueRender();
  });

  // ---------- night mode and slide-out menu ----------
  function setTheme(dark) { document.body.classList.toggle('dark', dark); try { localStorage.setItem('oc_theme', dark ? 'dark' : 'light'); } catch (e) {} }
  var savedTheme = null; try { savedTheme = localStorage.getItem('oc_theme'); } catch (e) {}
  setTheme(savedTheme ? savedTheme === 'dark' : !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches));
  function drawer(open) { $('drawer').classList.toggle('open', !!open); $('drawer-bg').style.display = open ? 'block' : 'none'; }
  $('menu-btn').onclick = function () { buildDrawer(); drawer(true); };
  function ic(n) { return '<svg class="ic"><use href="#i-' + n + '"/></svg>'; }
  function setBadge(name, n) { var b = $(name + '-badge'); if (!b) return; b.style.display = n ? 'inline-block' : 'none'; b.textContent = n > 99 ? '99+' : n; }
  // ---------- views: Chats / Help Desk / Library / Cases ----------
  function showView(v) {
    document.body.setAttribute('data-view', v);
    if (v !== 'chats') document.body.classList.remove('chat-open');
    ['desk', 'lib', 'cases'].forEach(function (id) { $(id).style.display = id === v ? 'flex' : 'none'; });
    document.querySelectorAll('.rail-btn[data-view]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-view') === v); });
    drawer(false);
    if (v === 'lib') openLib(); else libBadge();
    if (v === 'cases') renderCases();
    if (v === 'desk' && window.OCDesk) OCDesk.refresh();
    if (v === 'chats') { renderList(); render(); }
  }
  document.querySelectorAll('.rail-btn[data-view]').forEach(function (b) { b.onclick = function () { showView(b.getAttribute('data-view')); }; });
  $('drawer-bg').onclick = function () { drawer(false); };
  // ---------- installable app (PWA) ----------
  var deferredInstall = null;
  function isStandalone() { return inApp || (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredInstall = e; });
  window.addEventListener('appinstalled', function () { deferredInstall = null; notice('Office Chat is installed. Open it from your home screen.'); });
  function installApp() {
    if (isStandalone()) return notice('Office Chat is already installed on this device.');
    if (deferredInstall) { deferredInstall.prompt(); deferredInstall.userChoice.then(function () { deferredInstall = null; }); return; }
    if (!window.isSecureContext) return notice('Installing needs the secure https:// address. Ask IT, or see the setup guide.');
    notice(/iphone|ipad|ipod/i.test(navigator.userAgent) ? 'On iPhone: tap the Share button, then "Add to Home Screen".' : 'In Chrome: tap the \u22ee menu, then "Install app" or "Add to Home screen".');
  }
  $('install-link').onclick = function (e) { e.preventDefault(); installApp(); };
  if (/android/i.test(navigator.userAgent) && !inApp) $('apk-link').style.display = '';
  if (isStandalone()) $('install-link').style.display = 'none';
  if ('serviceWorker' in navigator && window.isSecureContext) window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });

  function buildDrawer() {
    if (!me) return;
    var dark = document.body.classList.contains('dark'), snd = localStorage.getItem('oc_sound') !== 'off', dr = $('drawer');
    dr.innerHTML = '<div class="dr-head"><b>' + esc(me.name) + '</b><span>' + esc(me.department) + ' Department</span></div><div id="dr-items"></div>';
    [
      [ic('help'), 'New IT request', function () { if (window.OCDesk) OCDesk.newRequest(); }],
      [ic('bookmark'), 'Saved messages', function () { showView('chats'); switchRoom(dmRoom(me.name, me.name), 'Saved messages', 'Notes and files that only you can see'); }],
      [ic('calendar'), 'Calendar', function () { if (window.OCCal) OCCal.open(); }],
      [ic('phone'), 'Install app', installApp],
      [ic('bell'), 'Desktop alerts', function () { $('notify-btn').click(); }],
      [ic('sound'), 'Sound', function () { try { localStorage.setItem('oc_sound', snd ? 'off' : 'on'); } catch (e) {} buildDrawer(); }, snd],
      [ic('moon'), 'Night mode', function () { setTheme(!dark); buildDrawer(); }, dark],
      [ic('key'), 'Change password', function () { $('pw-btn').click(); }]
    ].concat(inApp ? [[ic('phone'), 'Change server address', function () { try { OfficeApp.changeServer(); } catch (e) { /* ignore */ } }]] : [])
     .filter(function (it) { return (it[1] !== 'Install app' || !isStandalone()) && (!inApp || it[1] !== 'Desktop alerts'); }).forEach(function (it) {
      var d = document.createElement('div'); d.className = 'di';
      d.innerHTML = it[0] + '<span>' + it[1] + '</span>' + (it.length > 3 ? '<span class="sw' + (it[3] ? ' on' : '') + '"></span>' : '');
      d.onclick = function () { if (it.length <= 3) drawer(false); it[2](); };
      $('dr-items').appendChild(d);
    });
  }

  // ---------- emoji and voice messages ----------
  var EMO = ['\ud83d\udc4d', '\u2705', '\ud83d\ude4f', '\ud83d\ude0a', '\ud83d\ude02', '\ud83d\udd25', '\ud83d\udc4f', '\u2757', '\u2753', '\ud83d\udcce', '\ud83d\udcb0', '\ud83d\udcc4', '\u23f0', '\ud83c\udf89', '\ud83d\udc40', '\u2764\ufe0f'];
  $('emo-btn').onclick = function () {
    var p = $('emo-pop'); if (p) return p.remove();
    p = document.createElement('div'); p.id = 'emo-pop'; p.className = 'emo-pop';
    EMO.forEach(function (e) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = e; b.style.cssText = 'border:none;background:none;font-size:21px;cursor:pointer;padding:3px';
      b.onclick = function () { $('msg-in').value += e; autoGrow($('msg-in')); $('msg-in').focus(); p.remove(); }; p.appendChild(b);
    });
    $('main').appendChild(p);
  };
  var rec = null, chunks = [];
  $('mic-btn').onclick = async function () {
    if (rec) { rec.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) return notice('Voice messages need https:// (or localhost) and a microphone.');
    try {
      var st = await navigator.mediaDevices.getUserMedia({ audio: true });
      rec = new MediaRecorder(st); chunks = [];
      rec.ondataavailable = function (e) { chunks.push(e.data); };
      rec.onstop = function () {
        st.getTracks().forEach(function (t) { t.stop(); });
        var mt = (rec && rec.mimeType) || 'audio/webm', ext = /mp4|aac/.test(mt) ? 'm4a' : /ogg/.test(mt) ? 'ogg' : 'webm', blob = new Blob(chunks, { type: mt.split(';')[0] }); rec = null; $('mic-btn').textContent = '\ud83c\udfa4';
        sendFile(new File([blob], 'voice-' + Date.now() + '.' + ext, { type: mt.split(';')[0] })); // iPhones record m4a, Android/PC record webm
      };
      rec.start(); $('mic-btn').textContent = '\u23f9 Stop';
    } catch (e) { notice('Microphone not available or permission denied.'); }
  };

  // ---------- share a message or file to another app ----------
  var shareMsg = null;
  function shareText(m, link) {
    var t = (m.text || '') + (m.file ? (m.text ? '\n' : '') + '\ud83d\udcce ' + m.file.originalName + (link ? ' ' + location.origin + m.file.url : '') : '');
    return t + '\n\u2014 ' + m.sender + ' (' + m.department + '), ' + new Date(m.ts || Date.now()).toLocaleString();
  }
  function copyText(t) {
    function fallback() {
      var a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(a); a.select();
      try { document.execCommand('copy'); notice('Copied.'); } catch (e) { notice('Could not copy.'); }
      a.remove();
    }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(function () { notice('Copied.'); }, fallback); else fallback();
  }
  function openShare(m) {
    shareMsg = m;
    var txt = shareText(m, true), e = encodeURIComponent, h = '';
    if (navigator.share) h += '<button class="shb p" data-sh="native">Share\u2026 (choose any app on this device)</button>';
    h += '<a class="shb" target="_blank" rel="noopener" href="https://wa.me/?text=' + e(txt) + '">WhatsApp</a>';
    h += '<a class="shb" target="_blank" rel="noopener" href="https://t.me/share/url?url=' + e(txt) + '">Telegram</a>';
    h += '<a class="shb" href="mailto:?subject=' + e('Office Connect message') + '&body=' + e(txt) + '">Email</a>';
    h += '<button class="shb" data-sh="copy">Copy text</button>';
    if (m.file && /^\/uploads\//.test(m.file.url)) h += '<a class="shb" href="' + esc(m.file.url) + '" download="' + esc(m.file.originalName) + '">Download file</a><button class="shb" data-sh="copylink">Copy file link</button>';
    var shareTargets = chans.map(function (c) { return { id: c.id, label: c.label || ('# ' + c.id) }; });
    directory.forEach(function (person) { if (me && lc(person.name) !== lc(me.name)) shareTargets.push({ id: dmRoom(me.name, person.name), label: 'Private — ' + person.name }); });
    if (shareTargets.length) {
      h += '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid #e2e8f0"><select id="share-target" style="flex:1;min-width:150px;padding:8px;border:1px solid #cbd5e1;border-radius:8px">' + shareTargets.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.label) + '</option>'; }).join('') + '</select><button class="shb p" data-sh="forward">Forward in Office Connect</button></div>';
    }
    $('share-body').innerHTML = h;
    $('share-note').textContent = m.file ? 'File links only open inside your office network. To send the file itself to someone outside, download it and attach it in the other app.' : 'Send this message to another app.';
    $('share-modal').style.display = 'flex';
  }
  $('share-close').onclick = function () { $('share-modal').style.display = 'none'; };
  $('share-body').onclick = async function (e) {
    var k = e.target.getAttribute && e.target.getAttribute('data-sh'), m = shareMsg;
    if (!k || !m) return;
    if (k === 'copy') return copyText(shareText(m, true));
    if (k === 'copylink') return copyText(location.origin + m.file.url);
    if (k === 'forward') {
      var target = $('share-target') && $('share-target').value;
      if (!target) return notice('Choose a destination conversation.');
      socket.emit('forward message', { messageId: m.id, channel: target }, function (r) {
        if (r && r.ok) { $('share-modal').style.display = 'none'; notice('Message forwarded inside Office Connect.'); }
        else notice((r && r.error) || 'Forwarding failed.');
      });
      return;
    }
    var data = { title: 'Office Connect' };
    try {
      if (m.file && navigator.canShare) {
        var b = await (await fetch(m.file.url)).blob(), f = new File([b], m.file.originalName, { type: b.type });
        if (navigator.canShare({ files: [f] })) data.files = [f];
      }
      data.text = shareText(m, !data.files);
      await navigator.share(data);
    } catch (err) { if (!err || err.name !== 'AbortError') notice('Could not open the share menu. Use the other options.'); }
  };

  // ---------- celebration ----------
  function celebrate() {
    var em = ['\ud83c\udf89', '\u2728', '\ud83c\udf8a', '\ud83d\udc4f', '\ud83d\udcaa'];
    for (var i = 0; i < 26; i++) {
      var s = document.createElement('span'); s.className = 'cf'; s.textContent = em[i % em.length];
      s.style.left = Math.random() * 96 + 'vw'; s.style.animationDelay = Math.random() * 0.6 + 's';
      document.body.appendChild(s); setTimeout((function (x) { return function () { x.remove(); }; })(s), 3400);
    }
  }

  // names of the IT team (shown as an "IT" tag next to their messages)
  var itStaff = [];
  socket.on('it staff', function (l) { itStaff = l; if (me) queueRender(); });

  // ---------- IT library ----------
  var lib = [], libCat = 'All', canPub = false, libSeen = Number(localStorage.getItem('oc_lib_seen') || 0), libFile = null;
  var LCATS = ['All', 'Apps & Software', 'Documents', 'Videos', 'Other'];
  var LICON = { 'Apps & Software': '\ud83d\udcbb', 'Documents': '\ud83d\udcc4', 'Videos': '\ud83c\udfac', 'Other': '\ud83d\udce6' };
  function fsize(b) { return OCFiles.fmtSize(b); }
  function libBadge() { setBadge('lib', $('lib').style.display === 'flex' ? 0 : lib.filter(function (x) { return x.ts > libSeen; }).length); }
  function renderLib() {
    var q = $('lib-search').value.trim().toLowerCase(), g = $('lib-grid'), tabs = $('lib-tabs'); tabs.innerHTML = ''; g.innerHTML = '';
    LCATS.forEach(function (c) {
      var n = c === 'All' ? lib.length : lib.filter(function (x) { return x.category === c; }).length;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'chip' + (c === libCat ? ' on' : ''); b.innerHTML = esc(c) + (n ? '<em>' + n + '</em>' : '');
      b.onclick = function () { libCat = c; renderLib(); }; tabs.appendChild(b);
    });
    $('lib-stats').textContent = lib.length + ' item' + (lib.length === 1 ? '' : 's') + ' \u2022 ' + fsize(lib.reduce(function (a, x) { return a + x.file.size; }, 0));
    $('lib-add').style.display = canPub ? 'inline-flex' : 'none';
    var list = lib.filter(function (x) { return (libCat === 'All' || x.category === libCat) && (!q || (x.title + ' ' + x.desc + ' ' + x.file.originalName).toLowerCase().indexOf(q) > -1); }).reverse();
    if (!list.length) { g.innerHTML = '<div class="dk-empty" style="grid-column:1/-1"><div class="dk-empty-ic">\ud83d\udcda</div><b>' + (lib.length ? 'No matches' : 'Nothing here yet') + '</b><p>' + (lib.length ? 'Try another word or category.' : (canPub ? 'Click \u201cAdd item\u201d to publish the first tool.' : 'The IT team will add apps, documents and videos here.')) + '</p></div>'; return; }
    list.forEach(function (it) {
      var id = esc(it.id), vid = /\.(mp4|webm|ogv|m4v|mov)$/i.test(it.file.originalName), d = document.createElement('div'); d.className = 'lib-card';
      d.innerHTML = '<div class="lib-top"><div class="lib-ic">' + (LICON[it.category] || LICON.Other) + '</div><div style="min-width:0"><h3>' + esc(it.title) + (it.ts > libSeen ? '<span class="lib-new">NEW</span>' : '') + '</h3><div class="meta">' + esc(it.category) + ' \u2022 ' + fsize(it.file.size) + '</div></div></div>' +
        (it.desc ? '<p>' + esc(it.desc) + '</p>' : '') +
        '<div class="meta">' + esc(it.by) + ' \u2022 ' + new Date(it.ts).toLocaleDateString() + ' \u2022 \u2b07 <span data-lib-dl="' + id + '">' + (it.downloads || 0) + '</span></div>' +
        '<div class="lib-actions">' + (vid ? '<button type="button" class="btn" data-lwatch="' + id + '">\u25b6 Watch</button>' : '') +
        '<a class="btn pri" href="' + esc(it.file.url) + '" data-dl="' + esc(it.file.url) + '" data-name="' + esc(it.file.originalName) + '" data-size="' + it.file.size + '" data-lid="' + id + '">' + ic('download') + 'Download</a>' +
        (canPub ? '<button type="button" class="btn ghost-btn" data-ldel="' + id + '" style="color:var(--red)">Delete</button>' : '') + '</div>';
      g.appendChild(d);
    });
  }
  function openLib() { renderLib(); libSeen = Date.now(); try { localStorage.setItem('oc_lib_seen', String(libSeen)); } catch (e) {} setBadge('lib', 0); }
  $('lib-search').oninput = renderLib;
  function libFormReset() { libFile = null; ['lf-title', 'lf-desc', 'lf-file'].forEach(function (id) { $(id).value = ''; }); $('lf-cat').value = ''; $('lf-name').textContent = 'Click to choose a file, or drop it here'; $('lib-form').style.display = 'none'; }
  function libPick(f) { if (!f) return; libFile = f; $('lf-name').textContent = f.name + ' \u2022 ' + fsize(f.size); if (!$('lf-title').value) $('lf-title').value = f.name.replace(/\.[^.]+$/, ''); }
  $('lib-add').onclick = function () { var f = $('lib-form'); f.style.display = f.style.display === 'none' ? 'block' : 'none'; };
  $('lf-cancel').onclick = libFormReset;
  $('lf-file').onchange = function () { libPick(this.files[0]); };
  ['dragenter', 'dragover'].forEach(function (ev) { $('lf-drop').addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); this.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { $('lf-drop').addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); this.classList.remove('over'); if (ev === 'drop' && e.dataTransfer.files[0]) libPick(e.dataTransfer.files[0]); }); });
  $('vid-close').onclick = function () { $('vid').pause(); $('vid').removeAttribute('src'); $('vid-modal').style.display = 'none'; };
  $('lib-grid').onclick = function (e) {
    var t = e.target.closest('[data-lwatch],[data-ldel]'); if (!t) return;
    var id = t.getAttribute('data-lwatch'), it;
    if (id) { it = lib.filter(function (x) { return x.id === id; })[0]; if (it) { $('vid').src = it.file.url; $('vid-modal').style.display = 'flex'; $('vid').play().catch(function () {}); } return; }
    id = t.getAttribute('data-ldel');
    if (t.getAttribute('data-sure')) { t.removeAttribute('data-sure'); t.textContent = 'Delete'; return socket.emit('library delete', { id: id }); }
    t.setAttribute('data-sure', '1'); t.textContent = 'Click again to delete';
    setTimeout(function () { if (t.getAttribute('data-sure')) { t.removeAttribute('data-sure'); t.textContent = 'Delete'; } }, 4000);
  };
  $('lf-send').onclick = async function () {
    var f = libFile || $('lf-file').files[0]; if (!f) return notice('Choose a file first.');
    if (f.size > 10 * 1024 * 1024 * 1024) return notice('Maximum IT Library file size is 10 GB.');
    var btn = $('lf-send'); btn.disabled = true;
    var meta = { title: $('lf-title').value || f.name, category: $('lf-cat').value, desc: $('lf-desc').value };
    libFormReset(); // the progress is shown in the transfer tray, so the form can close at once
    try { await OCFiles.uploadLibrary(f, meta); notice('Published to the IT Library.'); }
    catch (e) { if (e && e.message !== 'Cancelled') notice('Upload stopped: ' + e.message + '. Choose the same file again to resume.'); }
    finally { btn.disabled = false; }
  };
  socket.on('library', function (l) { lib = l; libBadge(); if ($('lib').style.display === 'flex') renderLib(); });
  socket.on('library downloads', function (d) {
    if (!d || !d.id || typeof d.downloads !== 'number') return;
    var item = lib.find(function (x) { return x.id === d.id; });
    if (!item) return;
    item.downloads = d.downloads;
    var span = $('lib-grid') && $('lib-grid').querySelector('[data-lib-dl="' + String(d.id).replace(/"/g, '') + '"]');
    if (span) span.textContent = String(d.downloads);
    else if ($('lib').style.display === 'flex') renderLib();
  });
  socket.on('publisher', function (v) { canPub = v; renderLib(); notice(v ? 'You can now publish to the IT Library.' : 'Your IT publisher role was removed.'); });

  // ---------- roles, departments, search, files, threads, mentions ----------
  var depts = [], adminOn = false, isMgr = false, adminChans = [], threadId = null;
  var PAL = ['#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899', '#06b6d4', '#ef4444', '#84cc16'];
  function isItName(n) { return itStaff.some(function (x) { return lc(x) === lc(n); }); }
  function tickHtml(m) {
    var sn = m.seenBy && m.seenBy.length, t = sn ? 'Seen by ' + m.seenBy.join(', ') : m.delivered ? 'Delivered' : 'Sent';
    return '<span class="tick' + (sn ? ' seen' : m.delivered ? ' dl' : '') + '" title="' + esc(t) + '">' + (sn || m.delivered ? '\u2713\u2713' : '\u2713') + '</span>';
  }
  socket.on('delivered', function (d) { msgs.forEach(function (m) { if (d.ids.indexOf(m.id) > -1) m.delivered = true; }); queueRender(); });
  function fileKind(n) {
    var e = ((n.match(/\.(\w+)$/) || [])[1] || '').toLowerCase();
    if (e === 'pdf') return ['\ud83d\udcd5', 'PDF document', '#dc2626'];
    if (/^docx?$/.test(e)) return ['\ud83d\udcd8', 'Word document', '#2563eb'];
    if (/^xlsx?$/.test(e)) return ['\ud83d\udcd7', 'Excel sheet', '#16a34a'];
    if (e === 'csv') return ['\ud83d\udcd7', 'CSV data', '#16a34a'];
    if (/^pptx?$/.test(e)) return ['\ud83d\udcd9', 'PowerPoint', '#ea580c'];
    if (/^(zip|rar|7z)$/.test(e)) return ['\ud83d\uddc4\ufe0f', 'Archive', '#7c3aed'];
    if (/^(mp4|webm|mov|avi|mkv)$/.test(e)) return ['\ud83c\udfac', 'Video', '#0891b2'];
    if (/^(mp3|wav|m4a|ogg)$/.test(e)) return ['\ud83c\udfb5', 'Audio', '#0891b2'];
    if (/^(exe|msi)$/.test(e)) return ['\ud83d\udcbb', 'Program', '#475569'];
    return ['\ud83d\udcc4', e ? e.toUpperCase() + ' file' : 'File', '#64748b'];
  }
  function fileCard(f) {
    var k = fileKind(f.originalName);
    return '<div class="fcard"><div class="fi" style="background:' + k[2] + '22">' + k[0] + '</div><div style="min-width:0"><div style="font-weight:600;font-size:13px;word-break:break-all">' + hl(f.originalName) + '</div><div style="font-size:11.5px;color:#64748b">' + esc(k[1]) + ' \u2022 ' + esc(f.size) + '</div></div><a href="' + esc(f.url) + '" data-dl="' + esc(f.url) + '" data-name="' + esc(f.originalName) + '">' + ic('download') + ' Save</a></div>';
  }
  function nRep(id) { // number of replies to a message (counted once per redraw)
    if (!repMap) { repMap = {}; for (var i = 0; i < msgs.length; i++) { var r = msgs[i].replyTo; if (r && !msgs[i].deleted) repMap[r.id] = (repMap[r.id] || 0) + 1; } }
    return repMap[id] || 0;
  }
  function renderThread() {
    var p = byId(threadId); if (!p) return;
    var all = [p].concat(msgs.filter(function (m) { return m.replyTo && m.replyTo.id === threadId && !m.deleted; }));
    $('thread-body').innerHTML = all.map(function (m, i) { return '<div style="margin:6px 0;padding:9px 11px;border-radius:10px;background:' + (i ? 'rgba(148,163,184,.15)' : 'rgba(29,78,216,.1)') + ';font-size:13.5px"><b>' + esc(m.sender) + '</b> <span style="font-size:11px;color:#94a3b8">' + esc(fmtTime(m)) + '</span><br>' + (m.text ? esc(m.text) : (m.file ? '\ud83d\udcce ' + esc(m.file.originalName) : '')) + '</div>'; }).join('');
  }
  function openThread(id) { threadId = id; renderThread(); $('thread-modal').style.display = 'flex'; $('thread-in').focus(); }
  $('thread-close').onclick = function () { $('thread-modal').style.display = 'none'; threadId = null; };
  $('thread-send').onclick = function () {
    var v = $('thread-in').value.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, ''), p = byId(threadId); if (!v || !p) return;
    socket.emit('chat message', { channel: p.channel, text: v, replyTo: p.id }); $('thread-in').value = ''; autoGrow($('thread-in'));
  };
  $('thread-in').addEventListener('input', function () { autoGrow(this); });
  $('thread-in').onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); $('thread-send').click(); } };
  socket.on('message', function () { if (threadId) renderThread(); });
  // @mention suggestions (people, departments, @all)
  var mb = document.createElement('div'), comp = $('msg-in').closest('.composer'); mb.id = 'mention-box'; comp.style.position = 'relative'; comp.appendChild(mb);
  $('msg-in').addEventListener('input', function () {
    var mm = /@(\w*)$/.exec(this.value);
    if (!mm) { mb.style.display = 'none'; return; }
    var q = lc(mm[1]), seen = {}, opts = ['all'].concat(depts, itStaff.length ? ['IT'] : [], directory.map(function (p) { return p.name.split(' ')[0]; }))
      .filter(function (o) { var k = lc(o); if (seen[k] || k.indexOf(q) !== 0) return false; seen[k] = 1; return true; }).slice(0, 8);
    if (!opts.length) { mb.style.display = 'none'; return; }
    mb.innerHTML = opts.map(function (o) { var team = o === 'all' || o === 'IT' || depts.indexOf(o) > -1; return '<div data-m="' + esc(o) + '">@' + esc(o) + (team ? ' <span style="color:#94a3b8;font-size:11px">' + (o === 'all' ? 'everyone' : 'whole team') + '</span>' : '') + '</div>'; }).join('');
    mb.style.display = 'block';
  });
  mb.onclick = function (e) { var o = e.target.getAttribute && e.target.getAttribute('data-m'); if (!o) return; var i = $('msg-in'); i.value = i.value.replace(/@(\w*)$/, '@' + o + ' '); mb.style.display = 'none'; i.focus(); };
  // locked / archived channels: read-only composer unless admin or manager
  function updateComposer() {
    var c = chans.filter(function (x) { return x.id === active; })[0], why = '';
    if (c && c.archived) why = 'This channel is archived (read-only).';
    else if (c && c.locked && !adminOn && !isMgr) why = 'Only administrators and managers can post here.';
    $('msg-in').disabled = !!why; $('send-btn').disabled = !!why; $('msg-in').placeholder = why || 'Type a message\u2026';
  }
  socket.on('manager', function (v) { isMgr = v; updateComposer(); notice(v ? 'You are now a manager.' : 'Your manager role was removed.'); });
  socket.on('channel removed', function (d) {
    msgs = msgs.filter(function (m) { return m.channel !== d.id; });
    if (active === d.id) switchRoom('general', '# general', 'Company-wide announcements');
    renderList(); render();
  });
  // departments (admin can add more) get their own colour automatically
  socket.on('departments', function (l) {
    depts = l;
    var st = $('dept-css') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'dept-css' }));
    st.textContent = l.map(function (d, i) { if (d === 'Marketing' || d === 'Finance') return ''; var c = PAL[i % PAL.length]; return '.cav.' + d + ',.av-' + d + '{background:' + c + '}.tag-' + d + '{background:' + c + '22;color:' + c + '}'; }).join('\n');
    renderList();
    if (pOn()) pRender();
  });
  socket.on('admin channels', function (l) { adminChans = l; if (pOn()) pRender(); });
  // menu: close button and Esc key

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { drawer(false); logoutDialog(false); } });

  // ---------- ADMIN PORTAL ----------
  var pu = [], pst = {}, plog = [], psessions = [], ptab = 'dash';
  var PTABS = [['dash', '\ud83d\udcca', 'Dashboard'], ['users', '\ud83d\udc65', 'Users'], ['sessions', '\ud83d\udd10', 'Sessions'], ['depts', '\ud83c\udfe2', 'Departments'], ['chans', '#', 'Channels'], ['groups', '\ud83d\udcac', 'Groups'], ['clear', '\ud83e\uddf9', 'Clear messages'], ['log', '\ud83d\udcdc', 'Activity log']];
  function bars(rows, max) { return rows.map(function (r) { return '<div style="display:flex;align-items:center;gap:8px;font-size:12px;margin:3px 0"><span style="width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + r[0] + '</span><div style="flex:1;background:rgba(148,163,184,.25);border-radius:6px;height:10px"><div style="width:' + Math.round(r[1] / Math.max(1, max) * 100) + '%;background:' + (r[2] || '#1d4ed8') + ';height:10px;border-radius:6px"></div></div><b>' + r[1] + '</b></div>'; }).join(''); }
  function pOn() { return $('portal').style.display === 'flex'; }
  function opt(v, cur) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>'; }
  function pv(id) { var e = $(id); return e ? e.value : ''; }
  function pNav() { $('p-nav').innerHTML = PTABS.map(function (t) { return '<div class="p-nav' + (t[0] === ptab ? ' on' : '') + '" data-ptab="' + t[0] + '"><span>' + t[1] + '</span>' + t[2] + '</div>'; }).join(''); }
  function pReq() { socket.emit('admin stats'); socket.emit('admin log'); socket.emit('admin sessions'); }
  function pOpen() { $('portal').style.display = 'flex'; pNav(); if (adminOn) { pReq(); pTouch(); } pRender(); }
  $('admin-btn').onclick = pOpen;
  $('admin-link').onclick = function (e) { e.preventDefault(); pOpen(); };
  var pIdle;
  function pTouch() { clearTimeout(pIdle); if (adminOn) pIdle = setTimeout(function () { if (pOn()) notice('Admin session ended after 10 minutes without activity.'); pClose(); }, 600000); }
  function pClose() {
    clearTimeout(pIdle); $('portal').style.display = 'none';
    if (adminOn) { socket.emit('admin logout'); adminOn = false; pu = []; pst = {}; plog = []; adminChans = []; updateComposer(); }
  }
  $('p-exit').onclick = pClose;
  $('portal').addEventListener('click', pTouch, true); $('portal').addEventListener('keydown', pTouch, true);
  $('p-nav').onclick = function (e) { var t = e.target.closest('[data-ptab]'); if (!t) return; ptab = t.getAttribute('data-ptab'); pNav(); if (adminOn) pReq(); pRender(); };
  function pill(kind, name, on, newVal, label) { return '<button class="p-pill' + (on ? ' on' : '') + '" data-pa="pr" data-k="' + kind + '" data-n="' + esc(name) + '" data-v="' + newVal + '">' + (on ? '\u2713 ' : '') + label + '</button>'; }
  function pRender() {
    if (!pOn()) return;
    var b = $('p-body');
    if (!adminOn) { b.innerHTML = '<div class="p-card" style="max-width:420px;margin:70px auto;text-align:center"><div style="font-size:40px">\ud83d\udee1\ufe0f</div><h2>Administrator</h2><p style="color:#64748b;margin-bottom:12px">Enter the administrator code to continue.</p><input id="p-code" type="password" class="p-in" style="width:100%;margin-bottom:12px" autocomplete="off"><button class="p-btn pri" style="width:100%" data-pa="go">Sign in</button></div>'; return; }
    b.innerHTML = ({ dash: pDash, users: pUsers, sessions: pSessions, depts: pDepts, chans: pChans, groups: pGroups, clear: pClear, log: pLog })[ptab]();
  }
  function pDash() {
    var s = pst, n = function (x) { return x || 0; };
    var byD = depts.map(function (d, i) { return [esc(d), pu.filter(function (u) { return u.department === d; }).length, PAL[i % PAL.length]]; });
    var cards = [['\ud83d\udc65', 'Users', n(s.users)], ['\ud83d\udfe2', 'Online now', n(s.online)], ['\ud83d\udcac', 'Messages', n(s.messages) + ' (' + n(s.today) + ' today)'], ['#', 'Channels', n(s.channels)], ['\ud83d\udc6a', 'Groups', n(s.groups)], ['\ud83d\udee0\ufe0f', 'Open IT tickets', n(s.ticketsOpen)], ['\ud83d\udccb', 'Open client cases', n(s.casesOpen)], ['\ud83d\udcda', 'Library items', n(s.library)], ['\ud83d\udcbe', 'Storage used', fsize(n(s.uploadsBytes) + n(s.libraryBytes))], ['⚠️', 'Storage free', s.storage ? fsize(n(s.storage.free)) : 'Unknown']];
    return '<h2>Dashboard</h2>' + ((s.storage && s.storage.warning) || (s.libraryStorage && s.libraryStorage.warning) ? '<div class="p-card" style="border:1px solid #f59e0b;color:#92400e"><b>Storage warning:</b> A storage volume has less than 10 GB or 10% free. Check the server storage drives and backup destination.</div>' : '') + '<div class="p-grid">' + cards.map(function (c) { return '<div class="p-card p-stat"><div class="p-ic">' + c[0] + '</div><div><div class="p-v">' + c[2] + '</div><div class="p-l">' + c[1] + '</div></div></div>'; }).join('') + '</div>' +
      '<div class="p-card"><b>Users by department</b><div style="margin-top:8px">' + (byD.length ? bars(byD, Math.max.apply(null, byD.map(function (r) { return r[1]; }))) : '') + '</div></div>' +
      '<div class="p-card"><b>Recent admin activity</b><div style="margin-top:6px">' + (plog.slice(0, 8).map(function (l) { return '<div class="p-log">' + esc(l) + '</div>'; }).join('') || '<div style="color:#64748b;font-size:13px">Nothing yet.</div>') + '</div></div>';
  }
  function pUsers() {
    var list = pu.slice().sort(function (a, c) { return a.name.localeCompare(c.name); });
    var h = '<h2>Users &amp; permissions</h2><div class="p-card"><b>Add a user</b><div class="p-row"><input id="nu-name" class="p-in" placeholder="Full name" maxlength="40" autocomplete="off"><select id="nu-dept" class="p-in">' + depts.map(function (d) { return opt(d); }).join('') + '</select><input id="nu-pw" class="p-in" placeholder="Private password (8+ characters)" autocomplete="off"></div><div class="p-row"><label class="p-chk"><input type="checkbox" id="nu-it"> IT staff</label><label class="p-chk"><input type="checkbox" id="nu-mgr"> Manager</label><button class="p-btn pri" data-pa="adduser" style="margin-left:auto">Add user</button></div></div>';
    h += '<div class="p-card"><b>Reset a password</b><div class="p-row"><select id="rp-name" class="p-in">' + list.map(function (u) { return opt(u.name); }).join('') + '</select><input id="rp-pw" class="p-in" placeholder="New password (8+ characters)" autocomplete="off"><button class="p-btn" data-pa="resetpw">Reset password</button></div></div>';
    h += '<div class="p-card" style="padding:0;overflow:auto"><table class="p-t"><tr><th>Name</th><th>Department</th><th>Permissions (click to switch)</th><th>Status</th><th></th></tr>' + (list.map(function (u) {
      var q = esc(u.name);
      return '<tr><td><b>' + q + '</b><div style="font-size:11px;color:#64748b">' + (u.online ? '● Online' : '○ Offline') + ' · Last login: ' + (u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'Never') + '</div></td><td><select class="p-in sm" data-dpsel="' + q + '">' + depts.map(function (d) { return opt(d, u.department); }).join('') + '</select></td><td>' + pill('pub', u.name, u.publisher, u.publisher ? '0' : '1', 'IT staff') + pill('mgr', u.name, u.manager, u.manager ? '0' : '1', 'Manager') + pill('cr', u.name, !u.noCreate, u.noCreate ? '0' : '1', 'Can create channels') + '</td><td>' + (u.disabled ? '<span class="p-tag off">Disabled</span>' : '<span class="p-tag on">Active</span>') + '</td><td style="white-space:nowrap"><button class="p-btn sm" data-pa="dis" data-n="' + q + '" data-v="' + (u.disabled ? '0' : '1') + '">' + (u.disabled ? 'Enable' : 'Disable') + '</button> <button class="p-btn sm red" data-pa="rmuser" data-n="' + q + '">Remove</button></td></tr>';
    }).join('') || '<tr><td colspan="5" style="color:#64748b;padding:18px">No users yet. Add the first one above.</td></tr>') + '</table></div>';
    return h;
  }
  function pSessions() { return '<h2>Active sessions</h2><div class="p-card"><p>Review employee sign-ins and end sessions when a device is lost or no longer authorized.</p><div style="overflow:auto"><table class="p-t"><tr><th>Employee</th><th>Department</th><th>State</th><th>Signed in</th><th>Expires</th><th></th></tr>' + (psessions.map(function (x) { return '<tr><td><b>' + esc(x.name) + '</b></td><td>' + esc(x.department) + '</td><td>' + (x.connected ? '<span class="p-tag on">Connected</span>' : '<span class="p-tag off">Disconnected</span>') + '</td><td>' + (x.createdAt ? new Date(x.createdAt).toLocaleString() : '—') + '</td><td>' + (x.expiresAt ? new Date(x.expiresAt).toLocaleString() : '—') + '</td><td><button class="p-btn sm red" data-pa="endsessions" data-n="' + esc(x.name) + '">End user sessions</button></td></tr>'; }).join('') || '<tr><td colspan="6">No active sessions.</td></tr>') + '</table></div></div>'; }
  function pDepts() {
    return '<h2>Departments</h2><div class="p-card"><b>Add a department</b><div class="p-row"><input id="nd-name" class="p-in" placeholder="e.g. Sales (letters and numbers, no spaces)" maxlength="20" autocomplete="off"><button class="p-btn pri" data-pa="adddept">Add department</button></div></div><div class="p-card" style="padding:0;overflow:auto"><table class="p-t"><tr><th>Department</th><th>Users</th><th>Channels</th><th></th></tr>' + depts.map(function (d) {
      var nu = pu.filter(function (u) { return u.department === d; }).length, nc = adminChans.filter(function (c) { return c.scope === d || (c.depts || []).indexOf(d) > -1; }).length;
      return '<tr><td><b>' + esc(d) + '</b></td><td>' + nu + '</td><td>' + nc + '</td><td>' + (nu || nc ? '<span style="color:#94a3b8;font-size:12px">Move its users/channels first to remove</span>' : '<button class="p-btn sm red" data-pa="rmdept" data-n="' + esc(d) + '">Remove</button>') + '</td></tr>';
    }).join('') + '</table></div>';
  }
  function deptBoxes(cls, sel) { return '<div class="p-depts">' + depts.map(function (d) { return '<label class="p-chk"><input type="checkbox" class="' + cls + '" value="' + esc(d) + '"' + (sel.indexOf(d) > -1 ? ' checked' : '') + '> ' + esc(d) + '</label>'; }).join('') + '</div>'; }
  function chanDepts(c) { return c.scope === 'all' ? [] : (c.depts || [c.scope]); }
  function pChans() {
    var h = '<h2>Channels</h2><div class="p-card"><b>Create a channel</b><div class="p-row"><input id="nc-name" class="p-in" placeholder="Channel name, e.g. budget-2027" maxlength="30" autocomplete="off"><input id="nc-desc" class="p-in" placeholder="Description" maxlength="100"></div><div class="p-row"><select id="nc-scope" class="p-in"><option value="all">Everyone (all departments, including new ones)</option><option value="multi">Only the departments ticked below</option></select></div>' + deptBoxes('ncd', []) + '<div class="p-row"><label class="p-chk"><input type="checkbox" id="nc-lock"> Only admins and managers can post</label><button class="p-btn pri" data-pa="mkchan" style="margin-left:auto">Create channel</button></div></div>';
    adminChans.forEach(function (c, i) {
      if (c.members) return;
      var P = 'pc' + i + '-', who = c.scope === 'all' ? 'Everyone' : chanDepts(c).join(' + ');
      h += '<div class="p-card"><b># ' + esc(c.id) + '</b> <span class="p-tag on">' + esc(who) + '</span>' + (c.locked ? ' <span class="p-tag off">LOCKED</span>' : '') + (c.archived ? ' <span class="p-tag" style="background:#e2e8f0;color:#475569">ARCHIVED</span>' : '') + '<div class="p-row"><input id="' + P + 'desc" class="p-in" value="' + esc(c.desc || '') + '" placeholder="Description"><select id="' + P + 'scope" class="p-in"><option value="all"' + (c.scope === 'all' ? ' selected' : '') + '>Everyone (all departments, including new ones)</option><option value="multi"' + (c.scope !== 'all' ? ' selected' : '') + '>Only the departments ticked below</option></select></div>' + deptBoxes('pcd' + i, chanDepts(c)) + '<div class="p-row"><label class="p-chk"><input type="checkbox" id="' + P + 'lock"' + (c.locked ? ' checked' : '') + '> Only admins and managers can post</label><label class="p-chk"><input type="checkbox" id="' + P + 'arch"' + (c.archived ? ' checked' : '') + '> Archived (read-only)</label><span style="margin-left:auto;display:flex;gap:8px"><button class="p-btn pri sm" data-pa="savech" data-i="' + i + '">Save</button>' + (c.id === 'general' ? '' : '<button class="p-btn red sm" data-pa="delch" data-i="' + i + '">Delete</button>') + '</span></div></div>';
    });
    return h;
  }
  function pGroups() {
    var people = pu.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    var box = function (cls, sel) { return '<div class="p-members">' + people.map(function (p) { return '<label class="p-chk"><input type="checkbox" class="' + cls + '" value="' + esc(p.name) + '"' + (sel && sel.indexOf(lc(p.name)) > -1 ? ' checked' : '') + '> ' + esc(p.name) + ' <span style="color:#94a3b8;font-size:11px">' + esc(p.department) + '</span></label>'; }).join('') + '</div>'; };
    var h = '<h2>Groups</h2><div class="p-card"><b>Create a group</b><div class="p-row"><input id="ng-name" class="p-in" placeholder="Group name" maxlength="40" autocomplete="off"></div>' + box('gm-new') + '<div class="p-row"><button class="p-btn pri" data-pa="mkgrp" style="margin-left:auto">Create group</button></div></div>';
    adminChans.forEach(function (c, i) {
      if (!c.members) return;
      var P = 'pg' + i + '-';
      h += '<div class="p-card"><b>\ud83d\udc65 ' + esc(c.label) + '</b>' + (c.locked ? ' <span class="p-tag off">LOCKED</span>' : '') + (c.archived ? ' <span class="p-tag" style="background:#e2e8f0;color:#475569">ARCHIVED</span>' : '') + '<div class="p-row"><input id="' + P + 'label" class="p-in" value="' + esc(c.label) + '" placeholder="Group name"><input id="' + P + 'desc" class="p-in" value="' + esc(c.desc || '') + '" placeholder="Description"></div>' + box('gm' + i, c.members) + '<div class="p-row"><label class="p-chk"><input type="checkbox" id="' + P + 'lock"' + (c.locked ? ' checked' : '') + '> Only admins and managers can post</label><label class="p-chk"><input type="checkbox" id="' + P + 'arch"' + (c.archived ? ' checked' : '') + '> Archived (read-only)</label><span style="margin-left:auto;display:flex;gap:8px"><button class="p-btn pri sm" data-pa="savegrp" data-i="' + i + '">Save</button><button class="p-btn red sm" data-pa="delch" data-i="' + i + '">Delete</button></span></div></div>';
    });
    return h;
  }
  function pClear() {
    return '<h2>Clear messages</h2><div class="p-card"><p style="color:#64748b;font-size:13.5px;margin-bottom:10px">Cleared messages and their files cannot be recovered. Client cases, IT tickets and the IT Library are not touched. Every clear is recorded in the activity log.</p><div class="p-row"><select id="cl-target" class="p-in"><option value="">Choose what to clear\u2026</option><option value="__all">ALL messages in every chat</option>' + adminChans.map(function (c) { return '<option value="' + esc(c.id) + '">' + (c.members ? '\ud83d\udc65 ' + esc(c.label) : '# ' + esc(c.id)) + '</option>'; }).join('') + '</select><input id="cl-conf" class="p-in" placeholder="Type DELETE to confirm" autocomplete="off"><button class="p-btn red" data-pa="clear">Clear</button></div></div>';
  }
  function pLog() { return '<h2>Activity log</h2><div class="p-card"><div class="p-row" style="margin:0 0 8px"><span style="color:#64748b;font-size:13px">Every admin action is recorded here (newest first).</span><button class="p-btn sm" data-pa="reflog" style="margin-left:auto">Refresh</button></div>' + (plog.map(function (l) { return '<div class="p-log">' + esc(l) + '</div>'; }).join('') || '<div style="color:#64748b;font-size:13px">No activity yet.</div>') + '</div>'; }
  function checked(cls) { return Array.prototype.map.call($('p-body').querySelectorAll('.' + cls + ':checked'), function (x) { return x.value; }); }
  $('p-body').onclick = function (e) {
    var t = e.target.closest('[data-pa]'); if (!t) return;
    var a = t.getAttribute('data-pa'), n = t.getAttribute('data-n'), v = t.getAttribute('data-v'), i = t.getAttribute('data-i');
    function two(go) { if (t.getAttribute('data-sure')) return go(); var o = t.textContent; t.setAttribute('data-sure', '1'); t.textContent = 'Click again to confirm'; setTimeout(function () { t.removeAttribute('data-sure'); t.textContent = o; }, 4000); }
    if (a === 'go') return socket.emit('admin login', pv('p-code'));
    if (a === 'adduser') return socket.emit('admin add user', { name: pv('nu-name'), department: pv('nu-dept'), password: pv('nu-pw'), publisher: $('nu-it').checked, manager: $('nu-mgr').checked });
    if (a === 'resetpw') return socket.emit('admin reset password', { name: pv('rp-name'), password: pv('rp-pw') });
    if (a === 'endsessions') return two(function () { socket.emit('admin revoke sessions', { name: n }); });
    if (a === 'pr') { var k = t.getAttribute('data-k'); return socket.emit(k === 'pub' ? 'admin set publisher' : k === 'mgr' ? 'admin set manager' : 'admin set nocreate', { name: n, value: v === '1' }); }
    if (a === 'dis') return socket.emit('admin set disabled', { name: n, value: v === '1' });
    if (a === 'rmuser') return two(function () { socket.emit('admin remove user', { name: n }); });
    if (a === 'adddept') return socket.emit('admin add dept', { name: pv('nd-name') });
    if (a === 'rmdept') return two(function () { socket.emit('admin remove dept', { name: n }); });
    if (a === 'mkchan') return socket.emit('admin create channel', { name: pv('nc-name'), desc: pv('nc-desc'), scope: pv('nc-scope'), depts: checked('ncd'), locked: $('nc-lock').checked });
    if (a === 'savech') { var c = adminChans[i], P = 'pc' + i + '-'; return socket.emit('admin edit channel', { id: c.id, desc: pv(P + 'desc'), scope: pv(P + 'scope'), depts: checked('pcd' + i), locked: $(P + 'lock').checked, archived: $(P + 'arch').checked }); }
    if (a === 'delch') return two(function () { socket.emit('admin delete channel', { id: adminChans[i].id }); });
    if (a === 'mkgrp') return socket.emit('admin create group', { name: pv('ng-name'), members: checked('gm-new') });
    if (a === 'savegrp') { var g = adminChans[i], Q = 'pg' + i + '-'; return socket.emit('admin edit channel', { id: g.id, label: pv(Q + 'label'), desc: pv(Q + 'desc'), members: checked('gm' + i), locked: $(Q + 'lock').checked, archived: $(Q + 'arch').checked }); }
    if (a === 'clear') {
      var tg = pv('cl-target'); if (!tg) return notice('Choose what to clear first.');
      if (pv('cl-conf').trim().toUpperCase() !== 'DELETE') return notice('Type DELETE to confirm.');
      socket.emit('admin clear', tg === '__all' ? { scope: 'all' } : { scope: 'channel', channel: tg }); $('cl-conf').value = '';
      setTimeout(pReq, 400); return;
    }
    if (a === 'reflog') return pReq();
  };
  $('p-body').addEventListener('change', function (e) { var n = e.target.getAttribute && e.target.getAttribute('data-dpsel'); if (n) socket.emit('admin edit user', { name: n, department: e.target.value }); });
  $('p-body').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'p-code') $('p-body').querySelector('[data-pa="go"]').click(); });
  socket.on('admin ok', function () { adminOn = true; updateComposer(); pTouch(); if (pOn()) { pReq(); pRender(); } });
  socket.on('admin users', function (l) { pu = l || []; if (pOn()) pRender(); });
  socket.on('admin sessions', function (l) { psessions = l || []; if (pOn() && ptab === 'sessions') pRender(); });
  socket.on('admin stats', function (s) { pst = s; if (pOn() && ptab === 'dash') pRender(); });
  socket.on('admin log', function (l) { plog = l; if (pOn() && (ptab === 'log' || ptab === 'dash')) pRender(); });

  $('chan-all').onchange = function () {
    var on = this.checked;
    Array.prototype.forEach.call(document.querySelectorAll('.cdp'), function (x) { if (x.value !== me.department) { x.disabled = on; if (on) x.checked = false; } });
    $('chan-depts').style.opacity = on ? 0.5 : 1;
  };

  // ---------- account & message clear helpers ----------
  socket.on('info', function (t) { notice(t); if (/^Password changed/.test(t)) { $('pw-modal').style.display = 'none'; $('pw-old').value = $('pw-new').value = ''; } });
  $('pw-btn').onclick = function () { $('pw-modal').style.display = 'flex'; };
  $('pw-cancel').onclick = function () { $('pw-modal').style.display = 'none'; };
  $('pw-save').onclick = function () { socket.emit('change password', { old: $('pw-old').value, password: $('pw-new').value }); };
  socket.on('cleared', function (d) {
    msgs = d.scope === 'all' ? [] : msgs.filter(function (m) { return m.channel !== d.channel; });
    if (d.scope === 'all') unread = {}; else unread[d.channel] = 0;
    badges(); rowCache = {}; render(); checkUrgent(); notice('Messages were cleared by an administrator.');
  });

  // ---------- people directory and groups ----------
  var directory = [];
  socket.on('directory', function (l) { directory = l; renderUsers(); });
  $('user-search').oninput = renderUsers;
  $('new-grp').onclick = function () {
    var box = $('grp-people'); box.innerHTML = '';
    directory.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (p) {
      if (lc(p.name) === lc(me.name)) return;
      box.innerHTML += '<label style="display:flex;gap:8px;align-items:center;font-weight:400;margin:4px 0"><input type="checkbox" value="' + esc(p.name) + '" style="width:auto;margin:0"> ' + esc(p.name) + ' <span style="color:#64748b;font-size:11px">' + esc(p.department) + '</span></label>';
    });
    if (!box.innerHTML) box.textContent = 'No other people have signed in yet.';
    $('grp-modal').style.display = 'flex'; $('grp-name').focus();
  };
  $('grp-cancel').onclick = function () { $('grp-modal').style.display = 'none'; };
  $('grp-create').onclick = function () {
    var names = Array.prototype.map.call($('grp-people').querySelectorAll('input:checked'), function (i) { return i.value; });
    socket.emit('create group', { name: $('grp-name').value, members: names });
  };

  // ---------- status, mute, quick replies ----------
  var myStatus = 'Available', muted = {};
  try { muted = JSON.parse(localStorage.getItem('oc_muted') || '{}'); } catch (e) {}
  function updateMute() { var b = $('mute-btn'), m = !!muted[active]; b.innerHTML = ic(m ? 'bell-off' : 'bell'); b.classList.toggle('on', m); b.title = m ? 'Muted \u2013 tap to turn alerts back on' : 'Mute alerts for this chat (urgent still comes through)'; }
  $('mute-btn').onclick = function () {
    muted[active] = !muted[active];
    try { localStorage.setItem('oc_muted', JSON.stringify(muted)); } catch (e) {}
    updateMute(); notice(muted[active] ? 'Channel muted. Urgent messages and @mentions still alert you.' : 'Channel alerts on.');
  };
  $('status-sel').onchange = function () { socket.emit('set status', this.value); };

  // ---------- client cases ----------
  var cases = [], cfiles = {}, attachFor = null;
  var CSTAT = ['Requested', 'In progress', 'Confirmed', 'Receipt attached', 'Closed', 'Rejected'];
  var CCOL = { 'Requested': '#b45309', 'In progress': '#1d4ed8', 'Confirmed': '#15803d', 'Receipt attached': '#0f766e', 'Closed': '#475569', 'Rejected': '#b91c1c' };
  function isOpen(c) { return c.status !== 'Closed' && c.status !== 'Rejected'; }
  function mineWait(c) { return isOpen(c) && me && c.createdDept !== me.department && (c.status === 'Requested' || c.status === 'In progress'); }
  function overdue(c) { var h = c.history[c.history.length - 1]; return isOpen(c) && Date.now() - (h ? h.ts : c.ts) > 86400000; }
  function renderCases() {
    var l = $('case-list'), openN = cases.filter(isOpen).length;
    $('cases-badge').style.display = openN ? 'inline-block' : 'none'; $('cases-badge').textContent = openN;
    var f = $('case-filter').value, q = $('case-search').value.trim().toLowerCase();
    $('case-summary').textContent = 'Open: ' + openN + '   \u2022   Waiting on my team: ' + cases.filter(mineWait).length + '   \u2022   Overdue (no update for 24h+): ' + cases.filter(overdue).length;
    var list = cases.filter(function (c) {
      if (q && (c.client + ' ' + c.id).toLowerCase().indexOf(q) < 0) return false;
      return f === 'open' ? isOpen(c) : f === 'mine' ? mineWait(c) : f === 'done' ? !isOpen(c) : true;
    }).reverse();
    l.innerHTML = list.length ? '' : '<div class="empty" style="padding:20px;text-align:center">No cases yet. Click "+ New request".</div>';
    list.forEach(function (c) {
      var id = esc(c.id), hist = c.history.map(function (x) {
        return '<div style="font-size:12px;color:#475569;margin-top:3px">' + new Date(x.ts).toLocaleString() + ' \u2022 <b>' + esc(x.status) + '</b> \u2013 ' + esc(x.by) + ' (' + esc(x.dept) + ')' + (x.note ? ': ' + esc(x.note) : '') + (x.file && /^\/uploads\//.test(x.file.url) ? ' \u2022 <a href="' + esc(x.file.url) + '" target="_blank" rel="noopener">' + esc(x.file.originalName) + '</a>' : '') + '</div>';
      }).join('');
      var ctl = c.status === 'Closed' ? '' : '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><select id="cs-' + id + '" style="padding:7px;border:1px solid #cbd5e1;border-radius:8px">' + CSTAT.map(function (s) { return '<option' + (s === c.status ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select><input id="cn-' + id + '" placeholder="Note (optional)" style="flex:1;min-width:140px;padding:7px;border:1px solid #cbd5e1;border-radius:8px"><button data-cattach="' + id + '" style="padding:7px 12px;border:1px solid #cbd5e1;background:#fff;border-radius:8px">Attach receipt</button><button data-cupd="' + id + '" style="padding:7px 14px;border:none;background:#1d4ed8;color:#fff;border-radius:8px">Update</button></div>';
      var d = document.createElement('div');
      d.style.cssText = 'border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin-bottom:12px';
      d.innerHTML = '<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><b>' + id + '</b> \u00b7 ' + esc(c.client) + ' \u00b7 ' + esc(c.kind) + (c.amount ? ' \u00b7 ' + esc(c.amount) : '') + '</div><span>' + (overdue(c) ? '<span class="tag" style="font-size:12px;background:#fee2e2;color:#b91c1c">OVERDUE</span> ' : '') + '<span class="tag" style="font-size:12px;color:#fff;background:' + (CCOL[c.status] || '#475569') + '">' + esc(c.status) + '</span></span></div>' + hist + ctl;
      l.appendChild(d);
    });
  }
  $('case-filter').onchange = renderCases;
  $('case-search').oninput = renderCases;
  $('case-new').onclick = function () { var f = $('case-form'); f.style.display = f.style.display === 'none' ? 'block' : 'none'; };
  $('case-submit').onclick = function () {
    socket.emit('create case', { client: $('cf-client').value, kind: $('cf-kind').value, amount: $('cf-amount').value, note: $('cf-note').value, urgent: $('cf-urgent').checked });
    ['cf-client', 'cf-amount', 'cf-note'].forEach(function (i) { $(i).value = ''; });
    $('cf-urgent').checked = false; $('case-form').style.display = 'none';
  };
  $('case-list').onclick = function (e) {
    var t = e.target, g = function (n) { return t.getAttribute && t.getAttribute(n); }, id;
    if ((id = g('data-cattach'))) { attachFor = id; return $('case-file').click(); }
    if ((id = g('data-cupd'))) {
      socket.emit('update case', { id: id, status: $('cs-' + id).value, note: $('cn-' + id).value, file: cfiles[id] || null });
      delete cfiles[id];
    }
  };
  $('case-file').onchange = async function () {
    var file = this.files[0]; this.value = '';
    if (!file || !attachFor) return;
    var fd = new FormData(); fd.append('file', file); var id = attachFor;
    try {
      var r = await fetch('/upload', { method: 'POST', headers: { 'x-token': tokStore().getItem('oc_token') || '' }, body: fd }), d = await r.json();
      if (d.url) { cfiles[id] = d; $('cs-' + id).value = 'Receipt attached'; notice('Attached ' + d.originalName + '. Now click Update.'); }
      else notice(d.error || 'Upload failed');
    } catch (e) { notice('Upload failed. Check your connection.'); }
  };
  socket.on('cases', function (l) { cases = l; renderCases(); });
  socket.on('case update', function (c) {
    var i = cases.findIndex(function (x) { return x.id === c.id; });
    if (i > -1 && cases[i].status !== c.status && /^(Confirmed|Closed)$/.test(c.status)) celebrate();
    if (i > -1) cases[i] = c; else cases.push(c);
    renderCases();
  });
  function wake() { if (!socket.connected) socket.connect(); } // phones drop the connection when the screen sleeps
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { wake(); unreadTotal = 0; document.title = title; markSeen(); } });

  // ---------- downloads: every [data-dl] link saves with the original name (and a "Save as" dialog where the browser allows it) ----------
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-dl]'); if (!a) return;
    e.preventDefault();
    var lid = a.getAttribute('data-lid'); if (lid) socket.emit('library hit', { id: lid });
    OCFiles.save(a.getAttribute('data-dl'), a.getAttribute('data-name'), Number(a.getAttribute('data-size')) || 0);
  });
  OCFiles.init({ notice: notice });
  if (window.OCCal) OCCal.init({ getName: function () { return me ? me.name : ''; } });

  // ---------- shared with the Help Desk module ----------
  window.OC = { socket: socket, esc: esc, lc: lc, notice: notice, ping: ping, desktopNotify: desktopNotify, celebrate: celebrate, me: function () { return me; }, isIT: function () { return canPub; }, lib: function () { return lib; }, status: function () { return myStatus; }, show: showView, badge: setBadge };

  // ---------- header menu ----------
  (function () {
    var btn = $('hdr-menu-btn'), dd = $('hdr-dd');
    btn.addEventListener('click', function (e) { e.stopPropagation(); var open = dd.classList.toggle('open'); btn.setAttribute('aria-expanded', String(open)); });
    dd.addEventListener('click', function (e) { var it = e.target.closest('.dd-item'); if (it && it.id !== 'notify-btn') { dd.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); } });
    document.addEventListener('click', function (e) { if (!e.target.closest('.dd-wrap')) { dd.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); } });
  })();

  // ---------- editable quick replies ----------
  (function () {
    var KEY = 'office_connect_quick_replies_v1', DEF = ['Received, thank you', 'Working on it now', 'Please confirm', 'Payment confirmed', 'Receipt attached', 'Need more details'];
    function load() { try { var p = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(p) && p.length ? p : DEF.slice(); } catch (_) { return DEF.slice(); } }
    function save(l) { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch (_) {} }
    var replies = load(), tg = $('qr-toggle'), pop = $('qr-pop'), list = $('qr-list'), form = $('qr-form'), inp = $('qr-new-in'), cnt = $('qr-count'), msg = $('msg-in');
    function close() { pop.classList.remove('open'); tg.setAttribute('aria-expanded', 'false'); }
    function draw() {
      cnt.textContent = '(' + replies.length + ')'; list.innerHTML = '';
      if (!replies.length) { list.innerHTML = '<div class="muted small" style="padding:6px 8px">No quick replies yet. Add one below.</div>'; return; }
      replies.forEach(function (text, idx) {
        var row = document.createElement('div'); row.className = 'qr-row';
        var pick = document.createElement('button'); pick.type = 'button'; pick.className = 'qr-pick'; pick.title = text; pick.textContent = text;
        pick.onclick = function () { msg.value = text; msg.dispatchEvent(new Event('input', { bubbles: true })); msg.focus(); close(); };
        var del = document.createElement('button'); del.type = 'button'; del.className = 'qr-del'; del.title = 'Remove'; del.textContent = '\u2715';
        del.onclick = function (ev) { ev.stopPropagation(); replies = replies.filter(function (_, i) { return i !== idx; }); save(replies); draw(); };
        row.appendChild(pick); row.appendChild(del); list.appendChild(row);
      });
    }
    tg.addEventListener('click', function (e) { e.stopPropagation(); var open = pop.classList.toggle('open'); tg.setAttribute('aria-expanded', String(open)); if (open) inp.focus(); });
    document.addEventListener('click', function (e) { if (!e.target.closest('.qr-bar')) close(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); var v = inp.value.trim(); if (!v) return; if (replies.indexOf(v) < 0) { replies.push(v); save(replies); draw(); } inp.value = ''; inp.focus(); });
    draw();
  })();

  // ---------- image viewer: pictures open inside the app (also keeps the Android app from navigating away) ----------
  function lightbox(src, name) {
    var o = document.createElement('div'); o.className = 'lightbox'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true');
    o.innerHTML = '<img alt=""><div class="lb-bar"><a class="btn pri" href="' + esc(src) + '" data-dl="' + esc(src) + '" data-name="' + esc(name || 'image') + '">' + ic('download') + 'Save</a><button type="button" class="btn" data-lb-close>Close</button></div>';
    o.querySelector('img').src = src;
    o.addEventListener('click', function (e) { if (e.target === o || e.target.hasAttribute('data-lb-close')) o.remove(); });
    document.body.appendChild(o);
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[target="_blank"]'); if (!a || !a.querySelector('img') || !a.closest('#messages, .td-shot')) return;
    e.preventDefault();
    var side = a.parentNode && a.parentNode.querySelector('[data-dl]');
    lightbox(a.getAttribute('href'), side ? side.getAttribute('data-name') : 'image');
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { var o = document.querySelector('.lightbox'); if (o) o.remove(); } });
})();