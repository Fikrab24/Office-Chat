/*
 * Office Connect – file transfers.
 *  - save():          download with a "Save as" dialog (Chrome/Edge), original file name, live progress
 *  - postFile():      upload a chat/help-desk attachment with progress
 *  - uploadLibrary(): big files as parallel, resumable parts
 * Every transfer shows in a small tray with speed, time left and a cancel button.
 */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const token = () => { try { return (window.OfficeApp ? localStorage : sessionStorage).getItem('oc_token') || ''; } catch (e) { return ''; } };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const fmtSize = b => {
    b = Number(b) || 0;
    if (b < 1024) return b + ' B';
    const u = ['KB', 'MB', 'GB', 'TB']; let i = -1;
    do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
    return (b >= 100 ? b.toFixed(0) : b >= 10 ? b.toFixed(1) : b.toFixed(2)) + ' ' + u[i];
  };
  const fmtEta = s => !isFinite(s) || s < 0 ? '' : s < 60 ? Math.ceil(s) + ' s left' : s < 3600 ? Math.ceil(s / 60) + ' min left' : (s / 3600).toFixed(1) + ' h left';
  const ext = n => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(n || ''); return m ? '.' + m[1].toLowerCase() : ''; };

  let say = () => {};
  function init(opts) { if (opts && opts.notice) say = opts.notice; }

  // ---------- progress tray ----------
  function tray() {
    let t = $('transfers');
    if (!t) { t = document.createElement('div'); t.id = 'transfers'; t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
    return t;
  }
  function track(dir, name, opts) {
    opts = opts || {};
    const el = document.createElement('div'); el.className = 'tx';
    el.innerHTML = '<div class="tx-ic">' + (dir === 'up' ? '↑' : '↓') + '</div><div class="tx-main"><div class="tx-name">' + esc(name) + '</div><div class="tx-bar"><i></i></div><div class="tx-meta">Starting…</div></div><button type="button" class="tx-x" aria-label="Cancel">✕</button>';
    const bar = el.querySelector('.tx-bar i'), meta = el.querySelector('.tx-meta'), x = el.querySelector('.tx-x');
    let shown = false, finished = false, cancelFn = null, samples = [];
    const show = () => { if (!shown && !finished) { shown = true; tray().appendChild(el); } };
    const timer = setTimeout(show, opts.delay == null ? 0 : opts.delay);
    const remove = ms => setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
    x.onclick = () => { if (finished) { el.remove(); return; } if (cancelFn) cancelFn(); finish('Cancelled', 'warn'); };
    function finish(msg, kind) {
      finished = true; clearTimeout(timer); el.classList.add(kind || 'ok'); x.textContent = '✕'; x.setAttribute('aria-label', 'Dismiss');
      meta.textContent = msg; if (kind !== 'err' || true) bar.style.width = kind === 'ok' || !kind ? '100%' : bar.style.width;
      if (shown) remove(kind === 'err' ? 12000 : 4500); else if (kind === 'err') { show(); remove(12000); }
    }
    return {
      update(done, total) {
        if (finished) return;
        const now = Date.now(); samples.push([now, done]); samples = samples.filter(s => now - s[0] <= 3000);
        const first = samples[0], rate = samples.length > 1 ? (done - first[1]) / Math.max(0.2, (now - first[0]) / 1000) : 0;
        if (total) bar.style.width = Math.min(100, done / total * 100).toFixed(1) + '%';
        meta.textContent = total ? fmtSize(done) + ' of ' + fmtSize(total) + (rate > 0 ? ' · ' + fmtSize(rate) + '/s · ' + fmtEta((total - done) / rate) : '') : fmtSize(done);
      },
      finish: msg => finish(msg, 'ok'), fail: msg => finish(msg, 'err'),
      onCancel(fn) { cancelFn = fn; }
    };
  }

  // ---------- download ----------
  const withDl = u => u + (u.indexOf('?') > -1 ? '&' : '?') + 'dl=1';
  function fallbackDownload(url, name) {
    const a = document.createElement('a'); a.href = withDl(url); a.download = name || ''; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
    try {
      if (!sessionStorage.getItem('oc_dl_hint') && window.matchMedia && matchMedia('(pointer:fine)').matches) {
        sessionStorage.setItem('oc_dl_hint', '1');
        say('Download started. To choose the folder each time, turn on “Ask where to save each file” in your browser’s download settings.');
      }
    } catch (e) { /* ignore */ }
  }
  async function save(url, name, size) {
    name = name || 'download';
    if (typeof root.showSaveFilePicker !== 'function') return fallbackDownload(url, name);
    let handle;
    try {
      const e = ext(name), opts = { suggestedName: name };
      if (e) opts.types = [{ description: e.slice(1).toUpperCase() + ' file', accept: { 'application/octet-stream': [e] } }];
      handle = await root.showSaveFilePicker(opts);
    } catch (err) {
      if (err && err.name === 'AbortError') return; // the person closed the dialog
      return fallbackDownload(url, name);
    }
    const t = track('down', handle.name || name), ctl = new AbortController(); t.onCancel(() => ctl.abort());
    let w = null;
    try {
      const res = await fetch(withDl(url), { headers: { 'x-token': token() }, signal: ctl.signal });
      if (!res.ok) throw new Error(res.status === 403 ? 'You do not have permission to download this file.' : res.status === 401 ? 'Please sign in again.' : res.status === 404 ? 'The file is no longer on the server.' : 'Server error ' + res.status);
      const total = Number(res.headers.get('content-length')) || Number(size) || 0;
      w = await handle.createWritable();
      const reader = res.body.getReader(); let done = 0;
      for (;;) { const r = await reader.read(); if (r.done) break; await w.write(r.value); done += r.value.length; t.update(done, total); }
      await w.close(); w = null;
      t.finish('Saved · ' + (handle.name || name));
    } catch (err) {
      if (w) { try { await w.abort(); } catch (e2) { /* ignore */ } }
      if (!(err && err.name === 'AbortError')) { t.fail(err && err.message || 'Download failed.'); }
    }
  }

  // ---------- upload (chat / help desk attachments) ----------
  function postFile(url, file, opts) {
    opts = opts || {};
    return new Promise((resolve, reject) => {
      const t = track('up', file.name || 'file', { delay: opts.delay == null ? 700 : opts.delay }), x = new XMLHttpRequest();
      x.open('POST', url); x.setRequestHeader('x-token', token());
      x.upload.onprogress = e => { t.update(e.loaded, e.total || file.size); if (opts.onProgress) opts.onProgress(e.loaded, e.total || file.size); };
      x.onload = () => {
        let j = {}; try { j = JSON.parse(x.responseText); } catch (e) { /* not JSON */ }
        if (x.status >= 200 && x.status < 300) { t.finish('Uploaded'); resolve(j); }
        else { const m = j.error || (x.status === 413 ? 'The file is too big.' : 'Upload failed (' + x.status + ').'); t.fail(m); reject(new Error(m)); }
      };
      x.onerror = () => { t.fail('Network error. Please try again.'); reject(new Error('Network error')); };
      x.onabort = () => reject(new Error('Cancelled'));
      t.onCancel(() => x.abort());
      const fd = new FormData(); fd.append('file', file, file.name); x.send(fd);
    });
  }

  // ---------- upload (IT library, any size, parallel + resumable) ----------
  const PARALLEL = 4;
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: Object.assign({ 'x-token': token() }, body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch (e) { /* empty */ }
    if (!r.ok) { const e = new Error(j.error || 'Server error ' + r.status); e.fatal = r.status < 500 && r.status !== 408 && r.status !== 429; e.restart = !!j.restart; throw e; }
    return j;
  }
  async function uploadLibrary(file, meta) {
    const t = track('up', file.name);
    let aborted = false, uploadId = null; const xhrs = new Set();
    t.onCancel(() => { aborted = true; xhrs.forEach(x => x.abort()); if (uploadId) api('DELETE', '/library/upload/' + uploadId).catch(() => {}); });
    try {
      const key = ['lib', file.name, file.size, file.lastModified].join('|');
      const init = await api('POST', '/library/upload/init', Object.assign({ name: file.name, size: file.size, key }, meta || {}));
      uploadId = init.uploadId;
      const total = init.total, chunk = init.chunk, have = new Set(init.received || []);
      const partSize = i => i === total - 1 ? file.size - chunk * (total - 1) : chunk;
      const sent = new Array(total).fill(0); have.forEach(i => { sent[i] = partSize(i); });
      const report = () => t.update(sent.reduce((a, b) => a + b, 0), file.size);
      const queue = []; for (let i = 0; i < total; i++) if (!have.has(i)) queue.push(i);
      report();
      const putPart = i => new Promise((resolve, reject) => {
        const x = new XMLHttpRequest(); xhrs.add(x);
        x.open('PUT', '/library/upload/' + uploadId + '/' + i); x.setRequestHeader('x-token', token());
        x.upload.onprogress = e => { sent[i] = e.loaded; report(); };
        x.onload = () => {
          xhrs.delete(x); let j = {}; try { j = JSON.parse(x.responseText); } catch (e) { /* ignore */ }
          if (x.status === 200) { sent[i] = partSize(i); report(); resolve(); }
          else { const e = new Error(j.error || 'Upload failed (' + x.status + ')'); e.fatal = x.status >= 400 && x.status < 500 && x.status !== 408 && x.status !== 429; reject(e); }
        };
        x.onerror = () => { xhrs.delete(x); reject(new Error('Network error')); };
        x.onabort = () => { xhrs.delete(x); const e = new Error('Cancelled'); e.fatal = true; reject(e); };
        x.send(file.slice(i * chunk, i * chunk + partSize(i)));
      });
      let failure = null;
      const worker = async () => {
        while (queue.length && !aborted && !failure) {
          const i = queue.shift(); let tries = 0;
          for (;;) {
            try { await putPart(i); break; }
            catch (e) { sent[i] = 0; if (aborted || e.fatal || ++tries > 4) { failure = failure || e; return; } await sleep(700 * tries); }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
      if (aborted) throw new Error('Cancelled');
      if (failure) throw failure;
      await api('POST', '/library/upload/' + uploadId + '/complete');
      t.finish('Published to the IT Library');
      return { ok: true };
    } catch (e) {
      if (!aborted) t.fail(e.message || 'Upload failed.');
      throw e;
    }
  }

  // save something created in the page (for example a CSV export)
  async function saveBlob(blob, name) {
    if (typeof root.showSaveFilePicker === 'function') {
      try {
        const e = ext(name), opts = { suggestedName: name };
        if (e) opts.types = [{ description: e.slice(1).toUpperCase() + ' file', accept: { 'application/octet-stream': [e] } }];
        const h = await root.showSaveFilePicker(opts), w = await h.createWritable();
        await w.write(blob); await w.close(); say('Saved ' + (h.name || name)); return;
      } catch (err) { if (err && err.name === 'AbortError') return; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  root.OCFiles = { init, save, saveBlob, postFile, uploadLibrary, fmtSize };
})(window);
