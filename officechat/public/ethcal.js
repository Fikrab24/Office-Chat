/*
 * Office Connect – dual calendar (Ethiopian / Gregorian), Ethiopian clock, public holidays, and the sidebar date card.
 * No dependencies. The conversion is calculated here (Amete Mihret), so it works in every browser and offline.
 */
(function (root) {
  'use strict';

  const EPOCH = 1723856; // Julian Day Number offset of the Ethiopian calendar
  const M_AM = ['መስከረም', 'ጥቅምት', 'ኅዳር', 'ታኅሣሥ', 'ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ', 'ሐምሌ', 'ነሐሴ', 'ጳጉሜን'];
  const M_EN = ['Meskerem', 'Tikimt', 'Hidar', 'Tahsas', 'Tir', 'Yekatit', 'Megabit', 'Miazia', 'Genbot', 'Sene', 'Hamle', 'Nehase', 'Pagume'];
  const D_AM = ['እሑድ', 'ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'ዓርብ', 'ቅዳሜ'];
  const D_AM_SHORT = ['እሑ', 'ሰኞ', 'ማክ', 'ረቡ', 'ሐሙ', 'ዓር', 'ቅዳ'];
  const D_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const G_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const G_MON_SHORT = G_MONTHS.map(m => m.slice(0, 3));

  // ---------- conversion ----------
  const gregToJdn = (y, m, d) => {
    const a = Math.floor((14 - m) / 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
    return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
  };
  const jdnToGreg = j => {
    const a = j + 32044, b = Math.floor((4 * a + 3) / 146097), c = a - Math.floor(146097 * b / 4);
    const d = Math.floor((4 * c + 3) / 1461), e = c - Math.floor(1461 * d / 4), m = Math.floor((5 * e + 2) / 153);
    return { y: 100 * b + d - 4800 + Math.floor(m / 10), m: m + 3 - 12 * Math.floor(m / 10), d: e - Math.floor((153 * m + 2) / 5) + 1 };
  };
  const jdnToEth = j => {
    const r = (j - EPOCH) % 1461, n = (r % 365) + 365 * Math.floor(r / 1460);
    return { y: 4 * Math.floor((j - EPOCH) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460), m: Math.floor(n / 30) + 1, d: (n % 30) + 1 };
  };
  const ethToJdn = (y, m, d) => EPOCH + 365 + 365 * (y - 1) + Math.floor(y / 4) + 30 * m + d - 31;
  const ethMonthLen = (y, m) => m < 13 ? 30 : (y % 4 === 3 ? 6 : 5);
  const dateToJdn = dt => gregToJdn(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
  const jdnWeekday = j => (j + 1) % 7; // 0 = Sunday
  const toEth = dt => { const j = dateToJdn(dt), e = jdnToEth(j); e.dow = jdnWeekday(j); e.jdn = j; return e; };

  // ---------- Ethiopian clock: the day starts at 6:00 (our 6 AM is 12:00 o'clock) ----------
  const ethTime = dt => {
    const h = dt.getHours(), eh = (h + 6) % 12 || 12;
    const period = h >= 6 && h < 12 ? 'ጠዋት' : h >= 12 && h < 18 ? 'ከሰዓት' : h >= 18 ? 'ማታ' : 'ሌሊት';
    return { text: eh + ':' + String(dt.getMinutes()).padStart(2, '0'), period };
  };

  // ---------- formatting ----------
  const fmtEthLong = e => D_AM[e.dow != null ? e.dow : jdnWeekday(ethToJdn(e.y, e.m, e.d))] + '፣ ' + M_AM[e.m - 1] + ' ' + e.d + ' ቀን ' + e.y + ' ዓ.ም';
  const fmtEthShort = e => M_AM[e.m - 1] + ' ' + e.d;
  const fmtGregLong = dt => D_EN[dt.getDay()] + ', ' + dt.getDate() + ' ' + G_MONTHS[dt.getMonth()] + ' ' + dt.getFullYear();

  // ---------- public holidays ----------
  // Orthodox Easter (Julian computus, +13 days to the Gregorian calendar; valid 1900-2099)
  const orthodoxEasterJdn = gy => {
    const a = gy % 4, b = gy % 7, c = gy % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
    const m = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1;
    return gregToJdn(gy, m, day) + 13;
  };
  const ETH_FIXED = { '1-1': ['Ethiopian New Year (Enkutatash)', 'እንቁጣጣሽ'], '1-17': ['Finding of the True Cross (Meskel)', 'መስቀል'], '6-23': ['Victory of Adwa', 'የዓድዋ ድል በዓል'], '8-27': ["Patriots' Victory Day", 'የአርበኞች ቀን'], '9-20': ['Downfall of the Derg', 'ደርግ የወደቀበት ቀን'] };
  const GREG_FIXED = { '1-7': ['Christmas (Genna)', 'ገና'], '1-19': ['Epiphany (Timket)', 'ጥምቀት'], '5-1': ['International Labour Day', 'የሠራተኞች ቀን'] };
  const hijriCache = {};
  const hijri = (g) => { // approximate: the Hijri calendar depends on moon sighting, so Islamic holidays can differ by a day
    const key = g.y + '-' + g.m + '-' + g.d;
    if (hijriCache[key] !== undefined) return hijriCache[key];
    let out = null;
    try {
      const parts = new Intl.DateTimeFormat('en-u-ca-islamic-civil', { day: 'numeric', month: 'numeric', timeZone: 'UTC' }).formatToParts(new Date(Date.UTC(g.y, g.m - 1, g.d, 12)));
      const get = t => Number((parts.find(p => p.type === t) || {}).value);
      if (get('day') && get('month')) out = { m: get('month'), d: get('day') };
    } catch (e) { /* Intl without this calendar */ }
    return (hijriCache[key] = out);
  };
  const holidaysOn = jdn => {
    const e = jdnToEth(jdn), g = jdnToGreg(jdn), out = [];
    const add = (v, extra) => out.push(Object.assign({ en: v[0], am: v[1] }, extra || {}));
    if (ETH_FIXED[e.m + '-' + e.d]) add(ETH_FIXED[e.m + '-' + e.d]);
    if (GREG_FIXED[g.m + '-' + g.d]) add(GREG_FIXED[g.m + '-' + g.d]);
    const easter = orthodoxEasterJdn(g.y);
    if (jdn === easter) add(['Easter (Fasika)', 'ፋሲካ']);
    if (jdn === easter - 2) add(['Good Friday (Siklet)', 'ስቅለት']);
    const h = hijri(g);
    if (h) {
      if (h.m === 10 && h.d === 1) add(['Eid al-Fitr', 'ኢድ አል-ፈጥር'], { approx: true });
      if (h.m === 12 && h.d === 10) add(['Eid al-Adha', 'ኢድ አል-አድሐ'], { approx: true });
      if (h.m === 3 && h.d === 12) add(['Mawlid (Prophet’s birthday)', 'መውሊድ'], { approx: true });
    }
    return out;
  };

  const api = { M_AM, M_EN, D_AM, D_EN, G_MONTHS, gregToJdn, jdnToGreg, jdnToEth, ethToJdn, ethMonthLen, toEth, ethTime, fmtEthLong, fmtEthShort, fmtGregLong, holidaysOn, orthodoxEasterJdn, jdnWeekday };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  // =====================================================================
  // UI: sidebar date card + calendar dialog
  // =====================================================================
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let getName = () => '';

  const greeting = dt => { const h = dt.getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

  function updateCard() {
    const card = $('datecard'); if (!card) return;
    const now = new Date(), e = toEth(now), t = ethTime(now), hol = holidaysOn(e.jdn);
    const first = String(getName() || '').split(' ')[0];
    $('dc-greet').textContent = greeting(now) + (first ? ', ' + first : '');
    $('dc-eth').textContent = fmtEthLong(e);
    $('dc-greg').textContent = fmtGregLong(now);
    $('dc-time').innerHTML = '<span>' + esc(now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) + '</span><span class="dc-sep">·</span><span title="Ethiopian time">ኢት ' + esc(t.text) + ' ' + esc(t.period) + '</span>';
    const h = $('dc-hol');
    if (hol.length) { h.style.display = ''; h.textContent = '🎉 ' + hol.map(x => x.am).join(' · ') + (hol[0].approx ? ' (~)' : ''); h.title = hol.map(x => x.en).join(', '); }
    else h.style.display = 'none';
  }

  // ---------- calendar dialog ----------
  const st = { mode: 'eth', y: 0, m: 0, sel: null, open: false };
  const monthStartFor = (mode, y, m) => mode === 'eth' ? ethToJdn(y, m, 1) : gregToJdn(y, m, 1);
  const monthLen = (mode, y, m) => mode === 'eth' ? ethMonthLen(y, m) : new Date(y, m, 0).getDate();

  function gotoToday() {
    const now = new Date(), j = dateToJdn(now);
    st.sel = j;
    if (st.mode === 'eth') { const e = jdnToEth(j); st.y = e.y; st.m = e.m; } else { st.y = now.getFullYear(); st.m = now.getMonth() + 1; }
  }
  function shift(delta) {
    if (st.mode === 'eth') { st.m += delta; if (st.m > 13) { st.m = 1; st.y++; } if (st.m < 1) { st.m = 13; st.y--; } }
    else { st.m += delta; if (st.m > 12) { st.m = 1; st.y++; } if (st.m < 1) { st.m = 12; st.y--; } }
  }
  function switchMode(mode) { // keep the same moment in time when switching calendars
    const j = st.sel || dateToJdn(new Date());
    st.mode = mode;
    if (mode === 'eth') { const e = jdnToEth(j); st.y = e.y; st.m = e.m; } else { const g = jdnToGreg(j); st.y = g.y; st.m = g.m; }
  }

  function draw() {
    const box = $('cal-body'); if (!box) return;
    const mode = st.mode, start = monthStartFor(mode, st.y, st.m), len = monthLen(mode, st.y, st.m), today = dateToJdn(new Date());
    const lead = (jdnWeekday(start) + 6) % 7; // Monday first
    const gA = jdnToGreg(start), gB = jdnToGreg(start + len - 1), eA = jdnToEth(start), eB = jdnToEth(start + len - 1);
    const title = mode === 'eth' ? M_AM[st.m - 1] + ' ' + st.y + ' ዓ.ም' : G_MONTHS[st.m - 1] + ' ' + st.y;
    const sub = mode === 'eth'
      ? M_EN[st.m - 1] + ' ' + st.y + ' E.C. · ' + G_MON_SHORT[gA.m - 1] + ' ' + gA.d + (gA.m !== gB.m || gA.y !== gB.y ? ' – ' + G_MON_SHORT[gB.m - 1] + ' ' + gB.d : ' – ' + gB.d) + ', ' + gB.y
      : (eA.m === eB.m ? M_AM[eA.m - 1] : M_AM[eA.m - 1] + ' – ' + M_AM[eB.m - 1]) + ' ' + eB.y + ' ዓ.ም';
    const heads = [1, 2, 3, 4, 5, 6, 0].map(d => '<div class="cal-dow' + (d === 0 || d === 6 ? ' we' : '') + '" title="' + D_EN[d] + '">' + (mode === 'eth' ? D_AM_SHORT[d] : D_EN[d].slice(0, 3)) + '</div>').join('');
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<div class="cal-cell blank"></div>';
    const hols = [];
    for (let k = 0; k < len; k++) {
      const j = start + k, g = jdnToGreg(j), e = jdnToEth(j), dow = jdnWeekday(j), hs = holidaysOn(j);
      hs.forEach(h => hols.push({ j, h }));
      const main = mode === 'eth' ? e.d : g.d;
      const sec = mode === 'eth' ? (g.d === 1 || k === 0 ? G_MON_SHORT[g.m - 1] + ' ' + g.d : g.d) : (e.d === 1 || k === 0 ? M_AM[e.m - 1] + ' ' + e.d : e.d);
      cells += '<button type="button" class="cal-cell' + (j === today ? ' today' : '') + (j === st.sel ? ' sel' : '') + (dow === 0 || dow === 6 ? ' we' : '') + (hs.length ? ' hol' : '') + '" data-j="' + j + '"><b>' + main + '</b><small>' + esc(sec) + '</small>' + (hs.length ? '<i></i>' : '') + '</button>';
    }
    const sj = st.sel, sg = sj && jdnToGreg(sj), se = sj && jdnToEth(sj), sdt = sj && new Date(sg.y, sg.m - 1, sg.d), sh = sj ? holidaysOn(sj) : [];
    const detail = sj ? '<div class="cal-sel"><div class="cal-sel-am">' + esc(fmtEthLong({ y: se.y, m: se.m, d: se.d, dow: jdnWeekday(sj) })) + '</div><div class="cal-sel-en">' + esc(fmtGregLong(sdt)) + '</div>' +
      sh.map(h => '<div class="cal-badge">🎉 ' + esc(h.am) + ' · ' + esc(h.en) + (h.approx ? ' <em>(may differ by a day)</em>' : '') + '</div>').join('') + '</div>' : '';
    const list = hols.length ? '<div class="cal-hols"><div class="cal-hols-t">Holidays this month</div>' + hols.map(x => { const g = jdnToGreg(x.j), e = jdnToEth(x.j); return '<button type="button" class="cal-hol" data-j="' + x.j + '"><span>' + (mode === 'eth' ? e.d : g.d) + '</span><div><b>' + esc(x.h.am) + '</b> <small>' + esc(x.h.en) + (x.h.approx ? ' ~' : '') + '</small></div></button>'; }).join('') + '</div>' : '';
    box.innerHTML = '<div class="cal-nav"><button type="button" class="icon-btn" data-act="prev" aria-label="Previous month"><svg class="ic"><use href="#i-left"/></svg></button><div class="cal-title"><h3>' + esc(title) + '</h3><p>' + esc(sub) + '</p></div><button type="button" class="icon-btn" data-act="next" aria-label="Next month"><svg class="ic"><use href="#i-right"/></svg></button></div>' +
      '<div class="cal-grid">' + heads + cells + '</div>' + detail + list;
    document.querySelectorAll('#cal-modal [data-mode]').forEach(b => b.classList.toggle('on', b.getAttribute('data-mode') === mode));
  }

  function open() {
    let m = $('cal-modal');
    if (!m) {
      m = document.createElement('div'); m.id = 'cal-modal'; m.className = 'overlay'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Calendar');
      m.innerHTML = '<div class="box cal"><div class="cal-top"><div class="seg" role="tablist"><button type="button" data-mode="eth" class="on">ኢትዮጵያ · Ethiopian</button><button type="button" data-mode="greg">Gregorian</button></div><button type="button" class="btn ghost-btn" data-act="today">Today</button><button type="button" class="icon-btn" data-act="close" aria-label="Close"><svg class="ic"><use href="#i-x"/></svg></button></div><div id="cal-body"></div><div class="cal-foot" id="cal-foot"></div></div>';
      document.body.appendChild(m);
      m.addEventListener('click', ev => {
        if (ev.target === m) return close();
        const b = ev.target.closest('button'); if (!b) return;
        const act = b.getAttribute('data-act'), mode = b.getAttribute('data-mode'), j = b.getAttribute('data-j');
        if (mode) switchMode(mode);
        else if (act === 'prev') shift(-1);
        else if (act === 'next') shift(1);
        else if (act === 'today') gotoToday();
        else if (act === 'close') return close();
        else if (j) { st.sel = Number(j); }
        draw(); foot();
      });
    }
    if (!st.y) gotoToday(); else if (!st.sel) st.sel = dateToJdn(new Date());
    gotoToday(); draw(); foot();
    m.style.display = 'flex'; st.open = true;
  }
  function close() { const m = $('cal-modal'); if (m) m.style.display = 'none'; st.open = false; }
  function foot() {
    const f = $('cal-foot'); if (!f) return;
    const now = new Date(), t = ethTime(now);
    f.innerHTML = 'Now: <b>' + esc(now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) + '</b> &nbsp;·&nbsp; Ethiopian time: <b>' + esc(t.text) + ' ' + esc(t.period) + '</b>';
  }

  function init(opts) {
    getName = (opts && opts.getName) || getName;
    const card = $('datecard');
    if (card && !card.__bound) {
      card.__bound = true;
      card.addEventListener('click', open);
      card.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
    }
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && st.open) close(); });
    updateCard();
    setInterval(() => { updateCard(); if (st.open) foot(); }, 20000);
  }

  root.OCCal = Object.assign({}, api, { init, update: updateCard, open, close });
})(typeof window !== 'undefined' ? window : globalThis);
