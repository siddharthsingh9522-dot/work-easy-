const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
let aoa = [], billing = [], results = [], view = 'ALL', timer = null, fileName = '';
const MAX_SHOWN = 2000;

async function api(path, body) {
  const opt = body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
  try {
    const r = await fetch('/tbb-finder' + path, {...(opt || {}), headers: {...((opt && opt.headers) || {}),
      'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]').content}});
    try { return await r.json(); } catch (e) { return {ok: false, error: 'HTTP ' + r.status}; }
  } catch (e) { return {ok: false, error: 'Server se connection nahi hua: ' + e.message}; }
}
function setStatus(cls, text) { const s = $('connStatus'); s.className = 'status ' + cls; s.textContent = text; }

// ---------------------------------------------------------- Step 1: portal
async function testConnection() {
  setStatus('wait', 'Testing…');
  const d = await api('/api/test', {});
  if (d.ok) setStatus('ok', '✔ ' + d.message);
  else setStatus('bad', '✖ ' + d.error);
}
$('btnSave').onclick = async () => {
  const d = await api('/api/settings', {portal_url: $('url').value, cookie: $('cookie').value});
  if (!d.ok) return setStatus('bad', '✖ ' + d.error);
  if ($('cookie').value.trim()) $('cookie').value = '';
  $('cookie').placeholder = d.has_cookie ? 'Cookie set hai (sirf memory me). Naya paste karne par replace ho jayegi.' : 'PHPSESSID=...; other=...';
  testConnection();
};
$('btnClearCookie').onclick = async () => {
  await api('/api/settings', {clear_cookie: true});
  $('cookie').placeholder = 'PHPSESSID=...; other=...';
  setStatus('wait', 'Cookie clear ho gayi.');
};

// ------------------------------------------------------ Step 2: file / cols
const NAME_KEYS = ['CUSTOMERCUSTOMERNAME', 'CUSTOMERNAME', 'PARTYNAME', 'CUSTOMER'];
const BRANCH_KEYS = ['BILLBRANCHCODE', 'BILLINGBRANCHCODE', 'BILLBRANCH', 'BILLINGBRANCH'];
const nk = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const idx = (keys, list) => { for (const w of list) { const i = keys.indexOf(w); if (i >= 0) return i; } return -1; };

function findHeader() {
  for (let i = 0; i < Math.min(aoa.length, 25); i++) {
    const keys = aoa[i].map(nk), n = idx(keys, NAME_KEYS), b = idx(keys, BRANCH_KEYS);
    if (n >= 0 && b >= 0) return {row: i, n, b};
  }
  return null;
}
function buildBilling(hrow, n, b) {
  const seen = {}, header = aoa[hrow].map((h, i) => {
    let t = String(h ?? '').trim() || 'COL_' + (i + 1);
    seen[t] = (seen[t] || 0) + 1;
    return seen[t] > 1 ? t + '_' + seen[t] : t;
  });
  billing = []; let incomplete = 0;
  for (let i = hrow + 1; i < aoa.length; i++) {
    const row = aoa[i];
    if (!row.some(c => String(c ?? '').trim() !== '')) continue;          // fully blank row
    const name = String(row[n] ?? '').trim(), branch = String(row[b] ?? '').trim();
    if (!name || !branch) incomplete++;                                    // kept, shown as UNKNOWN (never dropped)
    const raw = {}; header.forEach((h, j) => raw[h] = row[j] ?? '');
    billing.push({name, branch, raw});
  }
  results = []; renderTable(); resetSummary();
  const approx = new Set(billing.map(r => r.name.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim())).size;
  $('fileinfo').textContent = `Loaded ${billing.length} billing rows from ${fileName} (header row ${hrow + 1}; ~${approx} unique names)` +
    (incomplete ? `; ${incomplete} rows me name ya branch khali hai (UNKNOWN dikhengi)` : '');
  $('sRows').textContent = billing.length;
  $('run').disabled = !billing.length;
  $('log').textContent = billing.length ? 'Ready. "Start TBB Search" dabao.' : 'Koi valid row nahi mili.';
}
$('file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  if (typeof XLSX === 'undefined') return alert('Excel reader (static/vendor/xlsx.full.min.js) load nahi hua.');
  try {
    const wb = XLSX.read(await f.arrayBuffer(), {type: 'array'});
    aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {header: 1, defval: '', raw: true});
    fileName = f.name;
  } catch (err) { return alert('File read nahi hui: ' + err.message); }
  if (!aoa.length) return alert('File khali hai');
  const h = findHeader();
  $('colpick').hidden = !!h;
  if (h) return buildBilling(h.row, h.n, h.b);
  let hr = 0, best = -1;                                    // fall back: manual column selection
  aoa.slice(0, 25).forEach((r, i) => { const c = r.filter(x => String(x ?? '').trim()).length; if (c > best) { best = c; hr = i; } });
  const opts = aoa[hr].map((x, i) => `<option value="${i}">${esc(String(x || 'COL_' + (i + 1)))}</option>`).join('');
  $('selName').innerHTML = opts; $('selBranch').innerHTML = opts; $('colpick').dataset.hr = hr;
  $('run').disabled = true; $('fileinfo').textContent = '';
};
$('btnUseCols').onclick = () => {
  buildBilling(+$('colpick').dataset.hr, +$('selName').value, +$('selBranch').value);
  $('colpick').hidden = true;
};

// ------------------------------------------------------------------ search
$('run').onclick = async () => {
  $('run').disabled = true; results = []; renderTable(); resetSummary(); $('sRows').textContent = billing.length;
  $('log').textContent = 'Starting…';
  const d = await api('/api/start', {rows: billing.map(r => ({name: r.name, branch: r.branch})),
    options: {use_cache: $('useCache').checked, ignore_inactive: $('ignoreInactive').checked, delay: parseFloat($('delay').value) || 1.5}});
  if (!d.ok) { $('log').textContent = 'Error: ' + d.error; $('run').disabled = false; return; }
  $('stop').hidden = false; $('bar').hidden = false;
  clearInterval(timer); timer = setInterval(poll, 800); poll();
};
$('stop').onclick = async () => { $('stop').disabled = true; await api('/api/stop', {}); };

async function poll() {
  const p = await api('/api/progress');
  if (p.total !== undefined) {
    $('bar').max = Math.max(p.total, 1); $('bar').value = p.done; $('sParties').textContent = p.total;
    let t = `${p.status.toUpperCase()}: ${p.done}/${p.total} parties` + (p.current ? ` — ${p.current}` : '') +
      `\nPortal (live): ${p.live} · Cache: ${p.cached} · Failed: ${p.failed}`;
    if (p.notice) t += '\n⏳ ' + p.notice;
    if (p.message) t += '\n' + p.message;
    if (p.errors && p.errors.length) t += '\nErrors:\n' + p.errors.map(x => `${x.name}: ${x.error}`).join('\n');
    $('log').textContent = t;
  }
  if (p.status && p.status !== 'running') {
    clearInterval(timer); $('stop').hidden = true; $('stop').disabled = false; $('bar').hidden = true; $('run').disabled = !billing.length;
    if (p.has_result) {
      const d = await api('/api/result');
      if (d.ok) { results = d.rows; $('sParties').textContent = d.parties; showCounts(d.counts); renderTable(); }
    }
    if (p.auth_needed) setStatus('bad', '✖ Login/session chahiye — Cookie paste karke Save & Test karo');
    if (p.blocked) setStatus('bad', '✖ Portal ne 403 diya — thodi der ruk kar "Start" dubara dabao (done parties cache se aayengi)');
    loadParty();
  }
}

// ------------------------------------------------------------------ result
function resetSummary() { ['sTbb', 'sRtl', 'sUnk', 'sParties'].forEach(i => $(i).textContent = 0); $('tableNote').textContent = ''; }
function showCounts(c) { $('sTbb').textContent = c.TBB; $('sRtl').textContent = c.RTL; $('sUnk').textContent = c.UNKNOWN; }
function komHtml(r) {
  if (!r.kom) return '';
  return `${esc(r.kom_name)} <small>(${esc(r.kom_emp)})</small><br><small>${esc(r.kom_mobile)} ${esc(r.kom_email)}</small>`;
}
function renderTable() {
  const counts = {ALL: results.length, TBB: 0, RTL: 0, UNKNOWN: 0};
  results.forEach(r => counts[r.result]++);
  $('filters').innerHTML = ['ALL', 'TBB', 'RTL', 'UNKNOWN'].map(k =>
    `<button class="fbtn ${view === k ? 'on' : ''}" data-v="${k}" type="button">${k} (${counts[k] || 0})</button>`).join('');
  document.querySelectorAll('.fbtn').forEach(b => b.onclick = () => { view = b.dataset.v; renderTable(); });
  const q = $('q').value.trim().toUpperCase(), out = [];
  for (let i = 0; i < billing.length && results[i]; i++) {
    const r = results[i], b = billing[i];
    if (view !== 'ALL' && r.result !== view) continue;
    if (q && !b.name.toUpperCase().includes(q)) continue;
    out.push(`<tr><td>${i + 1}</td><td>${esc(b.name)}</td><td>${esc(b.branch)}</td><td><span class="badge ${r.result}">${esc(r.label)}</span></td>` +
      `<td>${esc(r.tbb_branches)}</td><td>${esc(r.matched_on)}${r.name_match === 'similar' ? ' <small>(similar name)</small>' : ''}</td>` +
      `<td>${komHtml(r)}</td><td>${esc(r.source)}</td><td>${esc(r.note)}</td></tr>`);
  }
  $('tbody').innerHTML = out.slice(0, MAX_SHOWN).join('');
  $('tableNote').textContent = out.length > MAX_SHOWN ? `Pehli ${MAX_SHOWN} rows dikh rahi hain (${out.length} me se). Poori list Excel me download karo.` : '';
}
$('q').oninput = renderTable;

function downloadAnalysis(onlyTbb) {
  if (!results.length) return alert('Pehle search chalao');
  const out = [];
  billing.forEach((b, i) => {
    const r = results[i] || {};
    if (onlyTbb && r.result !== 'TBB') return;
    out.push({...b.raw, 'TBB_RESULT': r.label || '', 'TBB_BRANCHES': r.tbb_branches || '', 'MATCHED_ON': r.matched_on || '',
      'TBB_CUSTOMER_CODE': r.tbb_ccode || '', 'KOM_EMP_CODE': r.kom_emp || '', 'KOM_NAME': r.kom_name || '', 'KOM_MOBILE': r.kom_mobile || '',
      'KOM_EMAIL': r.kom_email || '', 'KOM_RAW': r.kom || '', 'NAME_MATCH': r.name_match || '', 'SOURCE': r.source || '', 'NOTE': r.note || ''});
  });
  if (!out.length) return alert('Is filter me koi row nahi hai');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(out), 'Analysis');
  XLSX.writeFile(wb, onlyTbb ? 'TBB_Customer_Finder_TBB_Cases.xlsx' : 'TBB_Customer_Finder_Analysis.xlsx');
}
$('btnXlsx').onclick = () => downloadAnalysis(false);
$('btnXlsxTbb').onclick = () => downloadAnalysis(true);

// --------------------------------------------------------------- party sheet
async function loadParty() {
  const d = await api('/api/party_sheet');
  if (!d.ok) return;
  $('partyCount').textContent = `· ${d.total} rows`;
  $('partyTable').innerHTML = '<thead><tr>' + d.columns.map(c => `<th>${esc(c.h)}</th>`).join('') + '</tr></thead><tbody>' +
    d.rows.map(r => '<tr>' + d.columns.map(c => `<td>${esc(r[c.k])}</td>`).join('') + '</tr>').join('') + '</tbody>';
}
$('btnClear').onclick = async () => {
  if (!confirm('Poora party cache / Party Sheet clear karna hai? Agli baar sab parties dubara portal se search hongi.')) return;
  await api('/api/cache/clear', {}); loadParty();
};

// -------------------------------------------------------------------- init
(async () => {
  const s = await api('/api/state');
  if (s.portal_url) $('url').value = s.portal_url;
  if (s.has_cookie) $('cookie').placeholder = 'Cookie set hai (sirf memory me). Naya paste karne par replace ho jayegi.';
  loadParty(); testConnection();
  if (s.job && s.job.status === 'running') { $('run').disabled = true; $('stop').hidden = false; $('bar').hidden = false; timer = setInterval(poll, 800); }
})();
