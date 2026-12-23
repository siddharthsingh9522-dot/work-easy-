/* NEXUS Region Mail - page UI. Needs globals from index.html: audits, $, esc, norm, pick, fmtDate, readFile, loadStore, saveStore, cnApiCfg, RM */
(function () {
  const el = id => document.getElementById(id);
  const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* blocked */ } } };
  let DIR = null, ITEMS = [], pollTimer = null, serverInfo = null;

  /* ---------- directory ---------- */
  function setDir(people, info, ok) {
    DIR = people ? RM.indexDirectory(people) : null;
    const b = el('rmDirInfo'); b.textContent = info; b.style.color = ok ? '#168653' : '#d92d45';
  }
  (function restore() {
    const d = loadStore('nexusDir');
    if (d && d.people && d.people.length) setDir(d.people, `${d.name} • ${d.people.length} people • saved ${d.date}`, true);
  })();
  el('rmDirFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const wb = await readFile(f);
      const sheets = wb.SheetNames.map(n => ({ name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null, raw: true }) }));
      const dir = RM.parseDirectory(sheets);
      if (!dir.count) throw new Error('Directory me EMP CODE + E-MAIL wali sheet nahi mili');
      const saved = saveStore('nexusDir', { name: f.name, date: new Date().toLocaleString(), people: dir.people });
      setDir(dir.people, `${f.name} • ${dir.count} people • ${dir.branches} branches${saved ? ' • saved in browser' : ' • (browser storage blocked)'}`, true);
      refreshRegions();
    } catch (err) { setDir(null, 'Directory read nahi hui: ' + err.message, false); }
  });

  /* ---------- server ---------- */
  function apiBase() { return String(cnApiCfg()).replace(/\/api\/cn\/.*$/, '').replace(/\/$/, '') + '/api/mail'; }
  async function api(path, opt) {
    const go = () => { const k = LS.get('nexusCnKey', ''); return fetch(apiBase() + path, { cache: 'no-store', ...opt, headers: { ...(opt && opt.headers || {}), 'X-CSRF-Token': (document.querySelector('meta[name="csrf-token"]') || {}).content || '', ...(k ? { 'x-access-key': k } : {}) } }); };
    let r = await go();
    if (r.status === 401) {
      const k = prompt('Access key daalo:');
      if (k) { LS.set('nexusCnKey', k.trim()); r = await go(); }
    }
    let j = null; try { j = await r.json(); } catch (e) { /* non json */ }
    if (!r.ok) throw new Error((j && j.message) || 'HTTP ' + r.status);
    return j;
  }
  const post = (p, body) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function checkServer() {
    const s = el('rmServer'); s.textContent = 'Checking…'; s.style.color = '#718096';
    try {
      serverInfo = await api('/health');
      s.textContent = serverInfo.gemini ? `Server OK • Gemini ready (${serverInfo.model})` : 'Server OK • Gemini key missing (Netlify env GEMINI_API_KEY) — built-in template use hoga';
      s.style.color = serverInfo.gemini ? '#168653' : '#9a5700';
    } catch (e) { serverInfo = null; s.textContent = 'Server error: ' + e.message; s.style.color = '#d92d45'; }
  }
  el('rmCheck').onclick = checkServer;

  /* ---------- options ---------- */
  const OPT_IDS = ['rmCrit', 'rmWarn', 'rmRev', 'rmLang', 'rmArea', 'rmTest', 'rmTestMail', 'rmSign'];
  function loadOpts() {
    try { const o = JSON.parse(LS.get('nexusRegionMail', '{}')); OPT_IDS.forEach(i => { if (o[i] === undefined) return; const x = el(i); if (x.type === 'checkbox') x.checked = !!o[i]; else x.value = o[i]; }); } catch (e) { /* ignore */ }
  }
  function saveOpts() { const o = {}; OPT_IDS.forEach(i => { const x = el(i); o[i] = x.type === 'checkbox' ? x.checked : x.value; }); LS.set('nexusRegionMail', JSON.stringify(o)); }
  OPT_IDS.forEach(i => el(i).addEventListener('change', () => { saveOpts(); if (['rmCrit', 'rmWarn', 'rmRev'].includes(i)) refreshRegions(); }));
  loadOpts();
  const opts = () => ({
    buckets: [el('rmCrit').checked && 'CRITICAL', el('rmWarn').checked && 'WARNING', el('rmRev').checked && 'REVIEW'].filter(Boolean),
    language: el('rmLang').value, includeArea: el('rmArea').checked, test: el('rmTest').checked, testMail: el('rmTestMail').value.trim(), signature: el('rmSign').value.trim()
  });

  /* ---------- grouping ---------- */
  const enterKeyCache = {};
  function getEnter(a) {
    const r = a.original || {};
    let k = enterKeyCache.k;
    if (k === undefined || !(k in r)) { k = Object.keys(r).find(x => norm(x) === 'CNENTERBY' || norm(x) === 'ENTEREDBY') || null; enterKeyCache.k = k; }
    return k ? r[k] : '';
  }
  const getDate = a => { try { return fmtDate(pick(a.original, 'date') || ''); } catch (e) { return ''; } };
  function groups() {
    const o = opts();
    const gs = RM.groupDockets(audits, { buckets: o.buckets, getEnter, dir: DIR });
    gs.forEach(g => { if (!g.region && DIR) { const c = g.branchCode || (DIR.nameToCode.get(String(g.branchName).toUpperCase().replace(/[^A-Z0-9]/g, '')) || ''); g.region = DIR.stateOf.get(c) || ''; } if (!g.region) g.region = 'UNKNOWN'; });
    return gs;
  }
  function refreshRegions() {
    const sel = el('rmRegion'), cur = sel.value || 'ALL';
    if (typeof audits === 'undefined' || !audits.length) { sel.innerHTML = '<option value="ALL">All regions</option>'; return; }
    const gs = groups(), m = {};
    gs.forEach(g => { m[g.region] = m[g.region] || { b: 0, d: 0 }; m[g.region].b++; m[g.region].d += g.dockets.length; });
    sel.innerHTML = `<option value="ALL">All regions (${gs.length} branches, ${gs.reduce((s, g) => s + g.dockets.length, 0)} dockets)</option>` +
      Object.entries(m).sort().map(([r, v]) => `<option value="${esc(r)}">${esc(r)} — ${v.b} branches, ${v.d} dockets</option>`).join('');
    sel.value = [...sel.options].some(x => x.value === cur) ? cur : 'ALL';
  }
  document.querySelector('[data-page="regionmail"]').addEventListener('click', () => { refreshRegions(); if (!serverInfo) checkServer(); });

  /* ---------- generate ---------- */
  function finalMail(it) {
    const o = opts();
    const test = o.test;
    const banner = test ? { to: it.rec.to.map(x => x.email).join(', ') || '(none)', cc: it.rec.cc.map(x => x.email).join(', ') || '(none)' } : null;
    const m = RM.buildMail(it.g, it.rec, it.draft, { language: o.language, signature: o.signature, getDate, dir: DIR, testBanner: banner });
    return { ...m, subject: (test ? '[TEST] ' : '') + m.subject, to: test ? [o.testMail] : it.rec.to.map(x => x.email), cc: test ? [] : it.rec.cc.map(x => x.email) };
  }

  async function generate() {
    if (!audits.length) { alert('Pehle booking report upload karke audit run karo.'); return false; }
    if (!DIR) { alert('Pehle Employee Directory (xlsx) upload karo.'); return false; }
    const o = opts();
    if (!o.buckets.length) { alert('Kam se kam ek status (Critical / Warning / Review) select karo.'); return false; }
    const reg = el('rmRegion').value;
    let gs = groups(); if (reg !== 'ALL') gs = gs.filter(g => g.region === reg);
    gs.sort((a, b) => a.region.localeCompare(b.region) || b.dockets.length - a.dockets.length);
    if (!gs.length) { alert('Is selection me koi error wala docket nahi hai.'); return false; }
    if (!serverInfo) await checkServer();
    ITEMS = gs.map(g => ({ g, rec: RM.resolve(DIR, { branchCode: g.branchCode, branchName: g.branchName, enterCodes: [...g.enterCodes], includeArea: o.includeArea }), draft: null, status: '', checked: true, note: '' }));
    renderItems();
    const st = el('rmStatus'); let done = 0, aiFail = 0, queue = ITEMS.slice();
    const useAI = serverInfo && serverInfo.gemini;
    const worker = async () => {
      while (queue.length) {
        const it = queue.shift();
        st.textContent = `Mail likh raha hu… ${done}/${ITEMS.length}`;
        if (useAI) {
          try { const r = await post('/draft', RM.draftRequest(it.g, o)); if (r.status === 'success') it.draft = r.draft; else throw new Error(r.message); }
          catch (e) { aiFail++; it.note = 'Gemini fail: ' + e.message; }
        }
        if (!it.draft) it.draft = RM.fallbackDraft(it.g, o.language);
        done++; updateRow(it);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    st.textContent = `${ITEMS.length} mails ready` + (useAI ? ` • Gemini: ${ITEMS.length - aiFail}, template: ${aiFail}` : ' • template (Gemini key nahi)') + '. Preview dekh lo, phir Send dabao.';
    renderItems();
    return true;
  }

  /* ---------- table ---------- */
  const chips = (l, c) => l.length ? l.map(x => `<span title="${esc(x.role + ' • ' + x.desig)}" style="display:inline-block;background:${c};border-radius:10px;padding:2px 7px;margin:1px;font-size:11px">${esc(x.email)}</span>`).join('') : '<span class="muted">—</span>';
  function statusHtml(it) {
    const m = { queued: ['⏳ Queued (Thunderbird)', '#334bb2'], sending: ['📤 Sending…', '#9a5700'], sent: ['✅ Sent', '#087443'], error: ['❌ ' + (it.err || 'Error'), '#b42335'] }[it.status];
    return m ? `<b style="color:${m[1]}">${esc(m[0])}</b>` : '';
  }
  function rowHtml(i, it) {
    const o = opts(), noTo = !it.rec.to.length && !o.test;
    return `<td><input type="checkbox" data-i="${i}" class="rmChk" ${it.checked && !noTo ? 'checked' : ''} ${noTo ? 'disabled' : ''}></td>
 <td>${esc(it.g.region)}</td><td><b>${esc(it.g.branchName || it.g.branchCode)}</b><div class="small muted">${esc(it.g.branchCode)}</div></td>
 <td>${it.g.dockets.length}</td><td style="white-space:normal;min-width:220px">${chips(it.rec.to, '#e3f2ff')}</td><td style="white-space:normal;min-width:220px">${chips(it.rec.cc, '#eef0f4')}</td>
 <td style="white-space:normal;min-width:200px;font-size:11px;color:#9a5700">${it.rec.warnings.concat(it.note ? [it.note] : []).map(esc).join('<br>')}</td>
 <td>${it.draft ? (it.draft.source === 'gemini' ? '<span class="pill ok">Gemini</span>' : '<span class="pill">Template</span>') : '<span class="muted">…</span>'}</td>
 <td>${statusHtml(it)}</td><td><button class="secondary rmPrev" data-i="${i}" ${it.draft ? '' : 'disabled'}>Preview</button></td>`;
  }
  function renderItems() {
    el('rmRows').innerHTML = ITEMS.map((it, i) => `<tr id="rmr${i}" style="cursor:default">${rowHtml(i, it)}</tr>`).join('');
    el('rmCount').textContent = ITEMS.length ? `${ITEMS.length} branch mails • ${ITEMS.reduce((s, x) => s + x.g.dockets.length, 0)} dockets` : '';
  }
  function updateRow(it) { const i = ITEMS.indexOf(it), r = el('rmr' + i); if (r) r.innerHTML = rowHtml(i, it); }
  el('rmRows').addEventListener('click', e => {
    const p = e.target.closest('.rmPrev');
    if (p) {
      const i = +p.dataset.i, ex = el('rmp' + i);
      if (ex) { ex.remove(); return; }
      const m = finalMail(ITEMS[i]);
      const tr = document.createElement('tr'); tr.id = 'rmp' + i; tr.style.cursor = 'default';
      tr.innerHTML = `<td colspan="10" style="white-space:normal;background:#f8faff"><div class="small"><b>Subject:</b> ${esc(m.subject)}<br><b>To:</b> ${esc(m.to.join(', '))} &nbsp; <b>CC:</b> ${esc(m.cc.join(', '))}</div><iframe sandbox style="width:100%;height:380px;border:1px solid #d9e0eb;background:#fff;margin-top:8px"></iframe></td>`;
      el('rmr' + i).after(tr); tr.querySelector('iframe').srcdoc = m.html; return;
    }
    const c = e.target.closest('.rmChk'); if (c) ITEMS[+c.dataset.i].checked = c.checked;
  });
  el('rmAll').onclick = () => { const on = ITEMS.some(x => !x.checked); ITEMS.forEach(x => { x.checked = on; }); renderItems(); };

  /* ---------- send ---------- */
  async function sendSelected(skipConfirm) {
    const o = opts();
    if (o.test && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.testMail)) { alert('Test mode ON hai — "Test email" me apni mail id daalo.'); return; }
    const todo = ITEMS.filter(x => x.checked && x.draft && (o.test || x.rec.to.length) && x.status !== 'sent' && x.status !== 'queued' && x.status !== 'sending');
    if (!todo.length) { alert('Bhejne ke liye koi mail select nahi hai.'); return; }
    const total = todo.reduce((s, x) => s + x.g.dockets.length, 0);
    if (!skipConfirm || !o.test) {
      const msg = o.test
        ? `TEST MODE: ${todo.length} mails sirf ${o.testMail} par jayengi (branch ko nahi). Queue karun?`
        : `⚠ REAL MAIL: ${todo.length} branches ke ${total} dockets ki mail asli recipients (To + CC) ko jayegi, aapke Thunderbird se. Pakka bhejun?`;
      if (!confirm(msg)) return;
    }
    const st = el('rmStatus'); st.textContent = 'Queue me daal raha hu…';
    try {
      for (let i = 0; i < todo.length; i += 8) {
        const chunk = todo.slice(i, i + 8), jobs = chunk.map(it => { const m = finalMail(it); return { branch: it.g.branchName || it.g.branchCode, region: it.g.region, to: m.to, cc: m.cc, subject: m.subject, html: m.html, plain_text: m.plain_text }; });
        const r = await post('/queue', { jobs });
        r.jobs.forEach((j, k) => { const it = chunk[k]; if (j.id) { it.jobId = j.id; it.status = 'queued'; it.err = ''; } else { it.status = 'error'; it.err = j.error; } updateRow(it); });
      }
      st.textContent = `${todo.length} mails queue me hain. Thunderbird extension 1 minute ke andar bhej dega (extension ke popup me Sync dabane se turant).`;
      startPolling();
    } catch (e) { st.textContent = 'Queue fail: ' + e.message; }
  }
  function startPolling() {
    clearInterval(pollTimer); const t0 = Date.now();
    pollTimer = setInterval(async () => {
      const act = ITEMS.filter(x => x.jobId && (x.status === 'queued' || x.status === 'sending'));
      if (!act.length || Date.now() - t0 > 20 * 60000) { clearInterval(pollTimer); return; }
      try {
        const r = await api('/jobs?ids=' + act.map(x => x.jobId).join(','));
        r.jobs.forEach(j => { const it = act.find(x => x.jobId === j.id); if (!it) return; const ns = j.status === 'pending' ? 'queued' : j.status; if (ns !== it.status || j.error) { it.status = ns === 'missing' ? 'error' : ns; it.err = j.error || (ns === 'missing' ? 'job nahi mila' : ''); updateRow(it); } });
        const left = ITEMS.filter(x => x.status === 'queued' || x.status === 'sending').length, sent = ITEMS.filter(x => x.status === 'sent').length, bad = ITEMS.filter(x => x.status === 'error').length;
        el('rmStatus').textContent = `Sent ${sent} • waiting ${left} • failed ${bad}`;
      } catch (e) { /* retry next tick */ }
    }, 7000);
  }

  el('rmGen').onclick = async () => { el('rmGen').disabled = true; try { await generate(); } finally { el('rmGen').disabled = false; } };
  el('rmSend').onclick = () => sendSelected(false);
  el('rmOne').onclick = async () => { el('rmOne').disabled = true; try { if (await generate()) await sendSelected(false); } finally { el('rmOne').disabled = false; } };
})();
