/*
 * Office Connect – IT Help Desk (page).
 * People: pick a category, describe the problem, follow the request and rate the result.
 * IT staff: queue with filters, one-click "Take it", instant status / assignee / priority changes, quick replies, overview.
 * Talks to the server with the same socket events as before (tickets, ticket update, create ticket, ticket comment, ticket set, ticket rate, ticket reopen).
 */
(function () {
  'use strict';
  const OC = window.OC, $ = id => document.getElementById(id), esc = OC.esc, lc = OC.lc;

  const CATS = [['Laptop / Computer', '💻'], ['Network / Wi-Fi', '📶'], ['Printer', '🖨️'], ['Software / Apps', '🧩'], ['Email / Password', '🔑'], ['ODOO / ERP', '📊'], ['CCTV', '📹'], ['Other', '❓']];
  const TIPS = {
    'Laptop / Computer': 'Save your work and restart the computer. Most slowness and freezing is fixed by a restart.',
    'Network / Wi-Fi': 'Turn Wi-Fi off and on, then try another website. Tell us if people near you are affected too.',
    'Printer': 'Check paper, toner and that the printer is switched on. Note the printer name or location.',
    'Software / Apps': 'Write down the exact error message. A screenshot helps IT fix it much faster.',
    'Email / Password': 'Check that Caps Lock is off. Try signing out and in again before requesting a reset.',
    'ODOO / ERP': 'Refresh the page (Ctrl+F5). Tell us which screen or document you were working on.',
    'CCTV': 'Tell us the camera name or location and what you see (no image, blurry, offline).'
  };
  const STATUSES = ['Open', 'In progress', 'Waiting on user', 'Resolved', 'Closed'];
  const SLA = { Urgent: 4, High: 8, Normal: 24 };
  const QUICK = ['Looking into it now.', 'Please restart and try again.', 'Could you send a screenshot or the exact error?', 'Fixed. Please check and confirm.', 'I will come to your desk shortly.'];
  const STCLS = { 'Open': 'st-open', 'In progress': 'st-prog', 'Waiting on user': 'st-wait', 'Resolved': 'st-done', 'Closed': 'st-closed' };

  let tickets = [], staff = [], stats = {}, filter = 'active', query = '', openId = null, pendingOpen = false;
  let draft = { cat: '', prio: 'Normal', file: null, preview: '' }, rate = { id: '', n: 0 };

  // ---------- helpers ----------
  const me = () => OC.me() || { name: '', department: '' };
  const isIT = () => !!OC.isIT();
  const done = t => t.status === 'Resolved' || t.status === 'Closed';
  const mine = t => lc(t.createdBy) === lc(me().name);
  const dueMs = t => t.ts + (SLA[t.priority] || 24) * 3600000;
  const late = t => !done(t) && Date.now() > dueMs(t);
  const icon = c => (CATS.find(x => x[0] === c) || [0, '❓'])[1];
  const ago = ts => { const m = Math.max(0, (Date.now() - ts) / 60000); return m < 1 ? 'just now' : m < 60 ? Math.round(m) + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
  const short = ts => { const m = Math.max(0, (Date.now() - ts) / 60000); return m < 1 ? 'now' : m < 60 ? Math.round(m) + 'm' : m < 1440 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd'; };
  const dur = ms => { const m = Math.round(Math.abs(ms) / 60000); return m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d'; };
  const when = ts => { const d = new Date(ts); let s = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); if (window.OCCal) s += ' · ' + OCCal.fmtEthShort(OCCal.toEth(d)); return s; };
  const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const av = (name, cls) => '<span class="dk-av ' + (cls || '') + '" style="background:hsl(' + hue(name) + ' 55% 42%)" title="' + esc(name) + '">' + esc(String(name).charAt(0).toUpperCase()) + '</span>';
  const svg = n => '<svg class="ic"><use href="#i-' + n + '"/></svg>';
  const prioOrder = { Urgent: 0, High: 1, Normal: 2 };
  const get = id => tickets.find(t => t.id === id);

  function needsMe(t) { return isIT() ? (t.status === 'Open' && !t.assignedTo) : (t.status === 'Waiting on user' || (t.status === 'Resolved' && !t.rating)); }
  function badge() { OC.badge('desk', tickets.filter(t => (isIT() || mine(t)) && needsMe(t)).length); }
  const scope = () => isIT() ? tickets : tickets.filter(mine);

  // ---------- skeleton ----------
  function build() {
    $('desk').innerHTML =
      '<div class="dk" id="dk">' +
        '<section class="dk-side">' +
          '<div class="page-head"><div><h1>Help Desk</h1><p id="dk-sub"></p></div><div class="ph-actions"><button type="button" class="icon-btn" id="dk-export" title="Export to CSV" style="display:none">' + svg('download') + '</button><button type="button" class="btn pri" id="dk-new">' + svg('plus') + '<span>New request</span></button></div></div>' +
          '<div class="dk-hero" id="dk-hero"></div>' +
          '<div class="dk-tools"><label class="search-box">' + svg('search') + '<input id="dk-search" type="search" placeholder="Search requests" autocomplete="off"></label></div>' +
          '<div class="chips" id="dk-chips" role="tablist"></div>' +
          '<div class="dk-list" id="dk-list"></div>' +
        '</section>' +
        '<section class="dk-main" id="dk-main"></section>' +
      '</div>' +
      '<div class="overlay" id="dk-sheet" style="display:none" role="dialog" aria-modal="true" aria-labelledby="dk-sheet-t"><div class="box sheet" id="dk-sheet-box"></div></div>';

    $('dk-new').onclick = () => openSheet();
    $('dk-search').oninput = e => { query = e.target.value.trim().toLowerCase(); renderList(); };
    $('dk-export').onclick = exportCsv;
    $('dk-chips').onclick = e => { const b = e.target.closest('[data-f]'); if (b) { filter = b.getAttribute('data-f'); renderList(); } };
    $('dk-list').onclick = e => { const b = e.target.closest('[data-id]'); if (b) openTicket(b.getAttribute('data-id')); };
    $('dk-hero').onclick = e => { const b = e.target.closest('[data-cat]'); if (b) openSheet(b.getAttribute('data-cat')); const s = e.target.closest('[data-f]'); if (s) { filter = s.getAttribute('data-f'); renderList(); } };
    $('dk-main').addEventListener('click', onMainClick);
    $('dk-main').addEventListener('change', onMainChange);
    $('dk-main').addEventListener('keydown', e => { if (e.target.id === 'td-in' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendReply(); } });
    $('dk-main').addEventListener('input', e => { if (e.target.id === 'td-in') { e.target.style.height = 'auto'; e.target.style.height = Math.min(140, e.target.scrollHeight) + 'px'; } });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('dk-sheet').style.display === 'flex') closeSheet(); });
    $('dk-sheet').addEventListener('mousedown', e => { if (e.target === $('dk-sheet')) closeSheet(); });
    renderAll();
  }

  // ---------- hero (home strip on top of the list) ----------
  function renderHero() {
    const first = String(me().name).split(' ')[0], it = isIT(), list = scope(), open = list.filter(t => !done(t));
    $('dk-sub').textContent = it ? 'Requests from everyone in the office' : 'Tell IT what is not working';
    $('dk-export').style.display = it ? '' : 'none';
    if (it) {
      const unassigned = open.filter(t => !t.assignedTo).length, urgent = open.filter(t => t.priority === 'Urgent').length, overdue = open.filter(late).length, week = stats.resolvedWeek || 0;
      const tile = (n, label, f, cls) => '<button type="button" class="dk-stat ' + cls + '" data-f="' + f + '"><b>' + n + '</b><span>' + label + '</span></button>';
      $('dk-hero').innerHTML = '<div class="dk-stats">' + tile(open.length, 'Open', 'active', '') + tile(unassigned, 'Unassigned', 'new', unassigned ? 'warn' : '') + tile(urgent, 'Urgent', 'urg', urgent ? 'bad' : '') + tile(overdue, 'Overdue', 'late', overdue ? 'bad' : '') + '</div>' +
        '<div class="dk-hero-line">' + week + ' resolved this week' + (stats.avgRating ? ' · rating <b>' + stats.avgRating + '</b>/5' : '') + (stats.medianResponseMin ? ' · first reply ~' + stats.medianResponseMin + ' min' : '') + '</div>';
    } else {
      const n = open.length;
      $('dk-hero').innerHTML = '<div class="dk-hello"><b>Hi ' + esc(first) + ' 👋</b><span>' + (n ? 'You have ' + n + ' open request' + (n > 1 ? 's' : '') + '. IT is on it.' : 'How can IT help you today?') + (stats.medianResponseMin ? ' IT usually replies in about ' + stats.medianResponseMin + ' min.' : '') + '</span></div>' +
        '<div class="dk-quick">' + CATS.map(c => '<button type="button" data-cat="' + esc(c[0]) + '"><span>' + c[1] + '</span>' + esc(c[0]) + '</button>').join('') + '</div>';
    }
  }

  // ---------- list ----------
  function chipsFor() {
    const list = scope(), act = list.filter(t => !done(t)), m = me().name;
    const defs = isIT()
      ? [['active', 'Active', act.length], ['new', 'Unassigned', act.filter(t => !t.assignedTo).length], ['me', 'Mine', act.filter(t => t.assignedTo && lc(t.assignedTo) === lc(m)).length], ['urg', 'Urgent', act.filter(t => t.priority === 'Urgent').length], ['late', 'Overdue', act.filter(late).length], ['done', 'Resolved', list.filter(done).length], ['all', 'All', list.length]]
      : [['active', 'Active', act.length], ['done', 'Resolved', list.filter(done).length], ['all', 'All', list.length]];
    return defs;
  }
  function filtered() {
    const m = me().name;
    let l = scope().filter(t => {
      switch (filter) {
        case 'all': return true;
        case 'done': return done(t);
        case 'new': return !done(t) && !t.assignedTo;
        case 'me': return !done(t) && t.assignedTo && lc(t.assignedTo) === lc(m);
        case 'urg': return !done(t) && t.priority === 'Urgent';
        case 'late': return late(t);
        default: return !done(t);
      }
    });
    if (query) l = l.filter(t => [t.id, t.title, t.desc, t.createdBy, t.dept, t.category, t.assignedTo].join(' ').toLowerCase().includes(query));
    return l.sort((a, b) => (done(a) - done(b)) || (done(a) ? b.ts - a.ts : (prioOrder[a.priority] - prioOrder[b.priority]) || a.ts - b.ts));
  }
  function renderList() {
    const defs = chipsFor();
    if (!defs.some(d => d[0] === filter)) filter = 'active';
    $('dk-chips').innerHTML = defs.map(d => '<button type="button" role="tab" class="chip' + (d[0] === filter ? ' on' : '') + '" data-f="' + d[0] + '">' + d[1] + (d[2] ? '<em>' + d[2] + '</em>' : '') + '</button>').join('');
    const list = filtered(), it = isIT();
    $('dk-list').innerHTML = list.length ? list.slice(0, 200).map(t => {
      const lt = late(t);
      return '<button type="button" class="tk pr-' + t.priority.toLowerCase() + (t.id === openId ? ' sel' : '') + (lt ? ' late' : '') + '" data-id="' + esc(t.id) + '">' +
        '<span class="tk-ic">' + icon(t.category) + '</span>' +
        '<span class="tk-body"><span class="tk-top"><b>' + esc(t.title) + '</b><time>' + short(t.ts) + '</time></span>' +
        '<span class="tk-sub">' + esc(t.id) + ' · ' + esc(t.category) + (it ? ' · ' + esc(t.createdBy) + ' (' + esc(t.dept) + ')' : '') + '</span>' +
        '<span class="tk-tags"><span class="pill ' + STCLS[t.status] + '">' + esc(t.status) + '</span>' + (t.priority !== 'Normal' ? '<span class="pill pr-' + t.priority.toLowerCase() + '">' + t.priority + '</span>' : '') + (lt ? '<span class="pill late">Overdue</span>' : '') +
        (t.assignedTo ? '<span class="tk-who">' + av(t.assignedTo, 'sm') + '</span>' : (!done(t) ? '<span class="tk-who muted">Waiting for IT</span>' : '')) + (t.rating ? '<span class="tk-star">' + '★'.repeat(t.rating) + '</span>' : '') + '</span></span></button>';
    }).join('') + (list.length > 200 ? '<div class="dk-empty">Showing the first 200. Use search to narrow down.</div>' : '') :
      '<div class="dk-empty"><div class="dk-empty-ic">' + (it ? '☕' : '✅') + '</div><b>' + (query ? 'Nothing matches your search' : it ? 'All quiet here' : 'No requests here') + '</b><p>' + (query ? 'Try different words.' : it ? 'Nothing in this list. Enjoy the calm.' : 'If something is not working, tap “New request”.') + '</p></div>';
  }

  // ---------- main pane: overview or ticket ----------
  function renderOverview() {
    const it = isIT(), list = scope(), open = list.filter(t => !done(t));
    if (it) {
      const cats = CATS.map(c => [c[1] + ' ' + c[0], open.filter(t => t.category === c[0]).length]).filter(r => r[1]), maxc = Math.max(1, ...cats.map(r => r[1]));
      const d0 = new Date(); d0.setHours(0, 0, 0, 0); const days = [];
      for (let k = 6; k >= 0; k--) { const a = d0.getTime() - k * 864e5, b = a + 864e5; days.push({ l: new Date(a).toLocaleDateString([], { weekday: 'short' }), n: tickets.filter(t => t.ts >= a && t.ts < b).length, r: tickets.filter(t => t.resolvedAt >= a && t.resolvedAt < b).length }); }
      const maxd = Math.max(1, ...days.map(d => Math.max(d.n, d.r)));
      return '<div class="dk-over"><h2>Overview</h2><p class="muted">Select a request on the left to work on it.</p><div class="dk-grid2">' +
        '<div class="dk-card"><h3>Open by category</h3>' + (cats.length ? cats.map(r => '<div class="bar-row"><span>' + esc(r[0]) + '</span><div class="bar"><i style="width:' + Math.round(r[1] / maxc * 100) + '%"></i></div><b>' + r[1] + '</b></div>').join('') : '<p class="muted">Nothing open 🎉</p>') + '</div>' +
        '<div class="dk-card"><h3>Last 7 days</h3><div class="cols">' + days.map(d => '<div class="col"><div class="col-bars"><i class="n" style="height:' + Math.round(d.n / maxd * 100) + '%" title="' + d.n + ' new"></i><i class="r" style="height:' + Math.round(d.r / maxd * 100) + '%" title="' + d.r + ' resolved"></i></div><span>' + esc(d.l) + '</span></div>').join('') + '</div><div class="legend"><span><i class="n"></i>New</span><span><i class="r"></i>Resolved</span></div></div></div></div>';
    }
    return '<div class="dk-over"><div class="dk-welcome"><div class="dk-welcome-ic">🛟</div><h2>We are here to help</h2><p class="muted">Send a request and follow it here. You will get a notification when IT replies.</p>' +
      '<ol class="dk-steps"><li><b>1</b><span>Choose what is wrong</span></li><li><b>2</b><span>Describe it, add a screenshot</span></li><li><b>3</b><span>IT replies and fixes it</span></li></ol><button type="button" class="btn pri lg" data-act="new">' + svg('plus') + '<span>New request</span></button>' +
      (staff.length ? '<p class="muted small">IT team: ' + staff.map(esc).join(', ') + '</p>' : '') + '</div></div>';
  }

  function stepper(t) {
    const idx = done(t) ? 2 : (t.status === 'Open' ? 0 : 1), labels = ['Received', t.status === 'Waiting on user' ? 'Waiting for you' : 'In progress', 'Resolved'];
    return '<ol class="stepper">' + labels.map((l, i) => '<li class="' + (i < idx ? 'past' : i === idx ? 'now' : '') + (i === 1 && t.status === 'Waiting on user' ? ' wait' : '') + '"><i>' + (i < idx || (i === idx && idx === 2) ? '✓' : i + 1) + '</i><span>' + esc(l) + '</span></li>').join('') + '</ol>';
  }
  function topHtml(t) {
    const it = isIT(), lt = late(t);
    const meta = [
      ['Requested by', esc(t.createdBy) + ' · ' + esc(t.dept)],
      ['Category', icon(t.category) + ' ' + esc(t.category)],
      ['Created', esc(when(t.ts))],
      ['Assigned to', t.assignedTo ? av(t.assignedTo, 'sm') + ' ' + esc(t.assignedTo) : '<span class="muted">Waiting for an IT person</span>']
    ];
    if (it && !done(t)) meta.push(['Target', lt ? '<span class="bad">Overdue by ' + dur(Date.now() - dueMs(t)) + '</span>' : 'Due in ' + dur(dueMs(t) - Date.now())]);
    if (t.firstResponseAt) meta.push(['First reply', dur(t.firstResponseAt - t.ts)]);
    const shot = t.file && /^\/uploads\//.test(t.file.url) ? '<div class="td-shot"><a href="' + esc(t.file.url) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + esc(t.file.url) + '" alt="Attached screenshot"></a><a class="link" href="' + esc(t.file.url) + '" data-dl="' + esc(t.file.url) + '" data-name="' + esc(t.file.originalName || 'screenshot') + '">' + svg('download') + ' Save ' + esc(t.file.originalName || 'file') + '</a></div>' : '';
    return '<div class="td-title"><span class="td-id">' + esc(t.id) + '</span><h2>' + esc(t.title) + '</h2><div class="td-pills"><span class="pill ' + STCLS[t.status] + '">' + esc(t.status) + '</span><span class="pill pr-' + t.priority.toLowerCase() + '">' + esc(t.priority) + '</span>' + (lt ? '<span class="pill late">Overdue</span>' : '') + '</div></div>' +
      stepper(t) +
      '<div class="td-card"><div class="td-meta">' + meta.map(m => '<div><span>' + m[0] + '</span><b>' + m[1] + '</b></div>').join('') + '</div></div>' +
      '<div class="td-card"><h3>Details</h3><p class="td-desc">' + (t.desc ? esc(t.desc) : '<span class="muted">No extra details were added.</span>') + '</p>' + shot + '</div>';
  }
  function timelineHtml(t) {
    if (!t.history.length) return '<div class="tl-empty">No messages yet. ' + (isIT() ? 'Reply to the person below.' : 'IT will reply here.') + '</div>';
    return t.history.map(x => {
      if (x.role === 'sys') return '<div class="tl-sys"><span>' + esc(x.text) + '</span><time>' + esc(x.by) + ' · ' + ago(x.ts) + '</time></div>';
      const mineMsg = lc(x.by) === lc(me().name);
      return '<div class="tl-msg' + (mineMsg ? ' mine' : '') + '">' + av(x.by) + '<div class="tl-bub"><div class="tl-h"><b>' + esc(x.by) + '</b>' + (x.role === 'it' ? '<span class="pill it">IT</span>' : '') + '<time>' + ago(x.ts) + '</time></div><div class="tl-t">' + esc(x.text) + '</div></div></div>';
    }).join('');
  }
  function controlsHtml(t) {
    const it = isIT();
    if (it) {
      const opt = (arr, cur) => arr.map(o => '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('');
      const meIsOwner = t.assignedTo && lc(t.assignedTo) === lc(me().name);
      return '<div class="td-ctl">' + (meIsOwner ? '' : '<button type="button" class="btn ok" data-act="take">🚀 Take it</button>') +
        '<label>Status<select data-set="status">' + opt(STATUSES.map(s => [s, s]), t.status) + '</select></label>' +
        '<label>Assigned to<select data-set="assign">' + opt([['', 'Unassigned']].concat(staff.map(n => [n, n])), t.assignedTo || '') + '</select></label>' +
        '<label>Priority<select data-set="priority">' + opt(['Normal', 'High', 'Urgent'].map(s => [s, s]), t.priority) + '</select></label>' +
        (!done(t) ? '<button type="button" class="btn ghost-btn" data-act="resolve">✓ Mark resolved</button>' : '') + '</div>';
    }
    if (done(t)) {
      if (t.rating) return '<div class="td-rate done">Thanks for your feedback! ' + '★'.repeat(t.rating) + '<br><button type="button" class="link" data-act="reopen">Not fixed? Reopen</button></div>';
      const n = rate.id === t.id ? rate.n : 0;
      return '<div class="td-rate"><b>🎉 IT says this is resolved. How did we do?</b><div class="stars">' + [1, 2, 3, 4, 5].map(i => '<button type="button" class="' + (i <= n ? 'on' : '') + '" data-star="' + i + '" aria-label="' + i + ' star">★</button>').join('') + '</div>' +
        '<input id="td-fb" type="text" maxlength="300" placeholder="Anything to add? (optional)"><div class="td-rate-b"><button type="button" class="btn pri" data-act="rate"' + (n ? '' : ' disabled') + '>Send feedback</button><button type="button" class="btn ghost-btn" data-act="reopen">Not fixed – reopen</button></div></div>';
    }
    return t.status === 'Waiting on user' ? '<div class="td-wait">⏳ IT is waiting for your reply.</div>' : '';
  }
  function openHtml(t) {
    const it = isIT(), canReply = it || !done(t);
    return '<div class="td"><header class="td-bar"><button type="button" class="icon-btn only-m" data-act="back" aria-label="Back to requests">' + svg('left') + '</button><span>' + esc(t.id) + '</span></header>' +
      '<div class="td-scroll" id="td-scroll"><div id="td-top">' + topHtml(t) + '</div><div class="td-tl" id="td-tl">' + timelineHtml(t) + '</div><div id="td-ctl">' + controlsHtml(t) + '</div></div>' +
      (canReply ? '<footer class="td-foot">' + (it ? '<div class="td-quick">' + QUICK.map(q => '<button type="button" data-quick="' + esc(q) + '">' + esc(q) + '</button>').join('') + '</div>' : '') + '<div class="td-compose"><textarea id="td-in" rows="1" maxlength="2000" placeholder="Write a reply…" enterkeyhint="send"></textarea><button type="button" class="send" data-act="send" aria-label="Send reply">' + svg('send') + '</button></div></footer>' : '') + '</div>';
  }

  function renderMain(keepScroll) {
    const box = $('dk-main'), t = openId && get(openId);
    document.getElementById('dk').classList.toggle('has-open', !!t);
    if (!t) { openId = null; box.innerHTML = renderOverview(); return; }
    if (!$('td-top') || box.getAttribute('data-id') !== t.id) { box.setAttribute('data-id', t.id); box.innerHTML = openHtml(t); const s = $('td-scroll'); s.scrollTop = s.scrollHeight; return; }
    const s = $('td-scroll'), atBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 90, prev = s.scrollTop;
    $('td-top').innerHTML = topHtml(t); $('td-tl').innerHTML = timelineHtml(t);
    const ctl = $('td-ctl'), active = document.activeElement;
    if (!(active && ctl.contains(active) && active.tagName !== 'BUTTON')) ctl.innerHTML = controlsHtml(t); // do not close a dropdown the person is using
    s.scrollTop = atBottom ? s.scrollHeight : prev;
  }
  function renderAll() { renderHero(); renderList(); renderMain(); badge(); }

  // ---------- actions ----------
  function openTicket(id) { openId = id; $('dk-main').removeAttribute('data-id'); renderList(); renderMain(); const inp = $('td-in'); if (inp && window.matchMedia && matchMedia('(pointer:fine)').matches) inp.focus(); }
  function closeTicket() { openId = null; $('dk-main').removeAttribute('data-id'); renderList(); renderMain(); }
  function sendReply() {
    const inp = $('td-in'); if (!inp || !openId) return; const v = inp.value.trim(); if (!v) return;
    OC.socket.emit('ticket comment', { id: openId, text: v }); inp.value = ''; inp.style.height = 'auto';
  }
  function onMainClick(e) {
    const q = e.target.closest('[data-quick]'); if (q) { const i = $('td-in'); if (i) { i.value = q.getAttribute('data-quick'); i.focus(); } return; }
    const st = e.target.closest('[data-star]'); if (st && openId) { rate = { id: openId, n: Number(st.getAttribute('data-star')) }; $('td-ctl').innerHTML = controlsHtml(get(openId)); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.getAttribute('data-act'), t = openId && get(openId);
    if (act === 'new') return openSheet();
    if (act === 'back') return closeTicket();
    if (act === 'send') return sendReply();
    if (!t) return;
    if (act === 'take') OC.socket.emit('ticket set', { id: t.id, assign: me().name, status: t.status === 'Open' ? 'In progress' : t.status });
    else if (act === 'resolve') OC.socket.emit('ticket set', { id: t.id, status: 'Resolved' });
    else if (act === 'reopen') OC.socket.emit('ticket reopen', { id: t.id });
    else if (act === 'rate' && rate.id === t.id && rate.n) OC.socket.emit('ticket rate', { id: t.id, stars: rate.n, feedback: ($('td-fb') || {}).value || '' });
  }
  function onMainChange(e) {
    const k = e.target.getAttribute && e.target.getAttribute('data-set'); if (!k || !openId) return;
    const msg = { id: openId }; msg[k] = e.target.value; OC.socket.emit('ticket set', msg);
  }

  // ---------- new request ----------
  function sheetHtml() {
    const it = isIT();
    return '<div class="sheet-head"><h2 id="dk-sheet-t">New IT request</h2><button type="button" class="icon-btn" data-x="close" aria-label="Close">' + svg('x') + '</button></div>' +
      '<div class="sheet-body"><div class="fld"><label>1 · What is it about?</label><div class="cat-grid">' + CATS.map(c => '<button type="button" class="cat' + (draft.cat === c[0] ? ' on' : '') + '" data-cat="' + esc(c[0]) + '"><span>' + c[1] + '</span>' + esc(c[0]) + '</button>').join('') + '</div></div>' +
      '<div class="fld"><label for="dk-title">2 · What is the problem?</label><input id="dk-title" maxlength="120" placeholder="Example: Printer on the 2nd floor shows an error" autocomplete="off"></div>' +
      '<div class="fld"><label for="dk-desc">More details <small>(optional)</small></label><textarea id="dk-desc" rows="3" maxlength="2000" placeholder="When did it start? What did you see?"></textarea></div>' +
      '<div class="fld"><label>3 · How urgent is it?</label><div class="seg prio" id="dk-prio">' + [['Normal', 'Normal', 'I can work meanwhile'], ['High', 'High', 'It slows my work'], ['Urgent', 'Urgent', 'I cannot work']].map(p => '<button type="button" data-prio="' + p[0] + '" class="' + (draft.prio === p[0] ? 'on ' : '') + 'p-' + p[0].toLowerCase() + '"><b>' + p[1] + '</b><small>' + p[2] + '</small></button>').join('') + '</div></div>' +
      '<div class="fld"><label>Screenshot <small>(optional)</small></label><div class="drop" id="dk-drop">' + (draft.preview ? '<img src="' + esc(draft.preview) + '" alt="Screenshot preview"><button type="button" class="link" data-x="rmfile">Remove</button>' : '<span>' + svg('image') + '</span><b>Click, drop or paste a screenshot</b><small>PNG, JPG up to 50 MB</small>') + '<input id="dk-file" type="file" accept="image/*" hidden></div></div>' +
      '<div class="dk-tips" id="dk-tips"></div></div>' +
      '<div class="sheet-foot"><button type="button" class="btn ghost-btn" data-x="close">Cancel</button><button type="button" class="btn pri" id="dk-send" data-x="send" disabled>Send to IT</button></div>';
  }
  function openSheet(cat) {
    draft = { cat: cat || '', prio: 'Normal', file: null, preview: '' };
    const sh = $('dk-sheet'), box = $('dk-sheet-box'); box.innerHTML = sheetHtml(); sh.style.display = 'flex';
    box.onclick = onSheetClick;
    box.oninput = e => { if (e.target.id === 'dk-title' || e.target.id === 'dk-desc') { $('dk-send').disabled = $('dk-title').value.trim().length < 3; tips(); } };
    box.onchange = e => { if (e.target.id === 'dk-file' && e.target.files[0]) setFile(e.target.files[0]); };
    const drop = $('dk-drop');
    box.ondragover = e => { e.preventDefault(); };
    box.ondrop = e => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) setFile(f); };
    box.onpaste = e => { const it = [...(e.clipboardData ? e.clipboardData.items : [])].find(x => x.type.indexOf('image') === 0); if (it) { setFile(it.getAsFile()); e.preventDefault(); } };
    tips(); setTimeout(() => { const t = $('dk-title'); if (t) t.focus(); }, 50);
    return drop;
  }
  function closeSheet() { $('dk-sheet').style.display = 'none'; if (draft.preview) URL.revokeObjectURL(draft.preview); draft = { cat: '', prio: 'Normal', file: null, preview: '' }; }
  function setFile(f) {
    if (!f || !/^image\//.test(f.type)) return OC.notice('Please choose an image file.');
    if (draft.preview) URL.revokeObjectURL(draft.preview);
    draft.file = f; draft.preview = URL.createObjectURL(f); refreshDrop();
  }
  function refreshDrop() {
    $('dk-drop').innerHTML = (draft.preview ? '<img src="' + esc(draft.preview) + '" alt="Screenshot preview"><button type="button" class="link" data-x="rmfile">Remove</button>' : '<span>' + svg('image') + '</span><b>Click, drop or paste a screenshot</b><small>PNG, JPG up to 50 MB</small>') + '<input id="dk-file" type="file" accept="image/*" hidden>';
  }
  function tips() {
    const txt = ($('dk-title').value + ' ' + $('dk-desc').value), el = $('dk-tips'); let h = '';
    if (/\b(urgent|asap|emergency|cannot work|can'?t work|not working at all|everyone|all users|down)\b/i.test(txt) && draft.prio === 'Normal') {
      draft.prio = 'High'; document.querySelectorAll('#dk-prio [data-prio]').forEach(b => b.classList.toggle('on', b.getAttribute('data-prio') === 'High'));
      h += '<div class="tip warn">⚡ This sounds important, so priority was set to High. You can change it above.</div>';
    }
    if (TIPS[draft.cat]) h += '<div class="tip">💡 <b>Quick tip:</b> ' + esc(TIPS[draft.cat]) + '</div>';
    const words = txt.toLowerCase().split(/\W+/).filter(w => w.length >= 4), hits = words.length ? OC.lib().filter(x => { const s = (x.title + ' ' + x.desc).toLowerCase(); return words.some(w => s.includes(w)); }).slice(0, 3) : [];
    if (hits.length) h += '<div class="tip">📚 <b>This might help right now:</b> ' + hits.map(x => '<a href="' + esc(x.file.url) + '" data-dl="' + esc(x.file.url) + '" data-name="' + esc(x.file.originalName) + '">' + esc(x.title) + '</a>').join(' · ') + '</div>';
    el.innerHTML = h;
  }
  async function onSheetClick(e) {
    const c = e.target.closest('[data-cat]'); if (c) { draft.cat = c.getAttribute('data-cat'); document.querySelectorAll('#dk-sheet .cat').forEach(b => b.classList.toggle('on', b === c)); tips(); return; }
    const p = e.target.closest('[data-prio]'); if (p) { draft.prio = p.getAttribute('data-prio'); document.querySelectorAll('#dk-prio [data-prio]').forEach(b => b.classList.toggle('on', b === p)); return; }
    if (e.target.closest('#dk-drop') && !e.target.closest('[data-x]') && !draft.preview) { $('dk-file').click(); return; }
    const x = e.target.closest('[data-x]'); if (!x) return;
    const k = x.getAttribute('data-x');
    if (k === 'close') return closeSheet();
    if (k === 'rmfile') { if (draft.preview) URL.revokeObjectURL(draft.preview); draft.file = null; draft.preview = ''; refreshDrop(); return; }
    if (k === 'send') {
      const title = $('dk-title').value.trim(); if (title.length < 3) return OC.notice('Please describe the problem in a few words.');
      const btn = $('dk-send'); btn.disabled = true; btn.textContent = 'Sending…';
      let file = null;
      if (draft.file) { try { file = await OCFiles.postFile('/upload', draft.file, { delay: 0 }); } catch (err) { btn.disabled = false; btn.textContent = 'Send to IT'; return OC.notice('The screenshot could not be uploaded: ' + err.message); } }
      pendingOpen = true;
      OC.socket.emit('create ticket', { title, desc: $('dk-desc').value, category: draft.cat || 'Other', priority: draft.prio, file });
      closeSheet(); filter = 'active'; query = ''; $('dk-search').value = '';
    }
  }

  function exportCsv() {
    const rows = [['ID', 'Created', 'Requester', 'Department', 'Category', 'Priority', 'Status', 'Assigned to', 'First reply (min)', 'Resolved', 'Rating', 'Title']];
    tickets.forEach(t => rows.push([t.id, new Date(t.ts).toLocaleString(), t.createdBy, t.dept, t.category, t.priority, t.status, t.assignedTo || '', t.firstResponseAt ? Math.round((t.firstResponseAt - t.ts) / 60000) : '', t.resolvedAt ? new Date(t.resolvedAt).toLocaleString() : '', t.rating || '', t.title]));
    const csv = rows.map(r => r.map(c => { c = String(c); if (/^[=+\-@]/.test(c)) c = "'" + c; return '"' + c.replace(/"/g, '""') + '"'; }).join(',')).join('\r\n');
    OCFiles.saveBlob(new Blob(['\ufeff' + csv], { type: 'text/csv' }), 'it-help-desk.csv');
  }

  // ---------- live updates ----------
  const S = OC.socket;
  S.on('tickets', l => { tickets = l; renderAll(); });
  S.on('ticket update', t => {
    const i = tickets.findIndex(x => x.id === t.id), prev = i > -1 ? tickets[i] : null;
    if (i > -1) tickets[i] = t; else tickets.push(t);
    if (prev && prev.status !== 'Resolved' && t.status === 'Resolved' && mine(t)) OC.celebrate();
    renderHero(); renderList(); badge();
    if (!prev && pendingOpen && mine(t)) { pendingOpen = false; openTicket(t.id); } else if (t.id === openId) renderMain();
  });
  S.on('desk stats', s => { stats = s; renderHero(); if (!openId) renderMain(); });
  S.on('it staff', l => { staff = l; renderMain(); });
  S.on('ticket alert', a => {
    if (!a.urgent && OC.status() !== 'Available') return;
    OC.ping(a.urgent); OC.notice(a.head + ' – ' + a.body);
    OC.desktopNotify(a.head, a.body, a.urgent, a.id, () => { OC.show('desk'); if (a.id && get(a.id)) openTicket(a.id); });
  });
  S.on('publisher', () => { renderAll(); });
  setInterval(() => { if ($('desk').style.display !== 'none') { renderList(); } }, 60000);

  window.OCDesk = {
    open(id) { OC.show('desk'); if (id && get(id)) openTicket(id); },
    newRequest(cat) { OC.show('desk'); openSheet(cat); },
    refresh: renderAll,
    reset() { tickets = []; staff = []; stats = {}; openId = null; renderAll(); }
  };
  build();
})();
