const $ = id => document.getElementById(id);
let cur = null, data = null, pcur = null, moreOpen = false, cnHit = null, pHit = null;

function say(t) { $("msg").textContent = t || ""; if (t) setTimeout(() => { if ($("msg").textContent === t) $("msg").textContent = ""; }, 2500); }

function tab(name) {
  const p = name === "party";
  $("cnBar").style.display = p ? "none" : "";
  $("pBar").style.display = p ? "" : "none";
  $("out").style.display = p ? "none" : "";
  $("pout").style.display = p ? "" : "none";
  $("pMore").style.display = p && moreOpen ? "flex" : "none";
  $("tabCn").classList.toggle("on", !p);
  $("tabParty").classList.toggle("on", p);
  document.title = p ? "Party Code" : (cur ? "CN Query – " + cur : "CN Query");
  (p ? $("pc") : $("cn")).focus();
}

// ---------------- CN Query ----------------
async function loadAct(cn) {
  const put = h => { if (cur === cn && $("cnAct")) $("cnAct").innerHTML = h; };
  try {
    const r = await messenger.runtime.sendMessage({ type: "cn-activity", cn });
    if (!r || r.error) return put('<span class="muted small">Activity log nahi mila: ' + CNQ.esc(r && r.error || "") + "</span>");
    let a = r.data;
    a = Array.isArray(a) ? a : (a && Array.isArray(a.logs) ? a.logs : [a]);
    put(a.length && typeof a[0] === "object"
      ? CNQ.table(Object.keys(a[0]), a.map(x => Object.values(x).map(v => v && typeof v === "object" ? JSON.stringify(v) : v)))
      : '<span class="muted small">Koi activity nahi.</span>');
  } catch (e) { put('<span class="muted small">Activity log nahi mila.</span>'); }
}

async function load(cn, force) {
  cn = String(cn || "").trim();
  if (!cn) return;
  cur = cn; data = null; cnHit = null; $("cn").value = cn; document.title = "CN Query – " + cn;
  $("out").innerHTML = CNQ.loading(cn);
  let r;
  try { r = await messenger.runtime.sendMessage({ type: "cn-fetch", cn, force: !!force }); }
  catch (e) { r = { error: String(e && e.message || e) }; }
  if (cur !== cn) return;
  if (!r || !r.data) { cnHit = false; $("out").innerHTML = CNQ.err(cn, r && r.error, r && r.code); return; }
  data = r.data; cnHit = true;
  const ok = /deliver/i.test(data.main.currentStatus || "");
  $("out").innerHTML = '<div class="pkh" style="margin-bottom:14px;border-radius:8px;display:flex;gap:10px;align-items:center">CN QUERY – ' + CNQ.esc(cn) +
    ' <span class="pill ' + (ok ? "ok" : "warning") + '">' + CNQ.esc(data.main.currentStatus || "—") + "</span></div>" + CNQ.full(data);
  loadAct(cn);
}

// ---------------- Party Code ----------------
function pfields() {
  return { ccode: $("pc").value.trim(), cname: $("pname").value.trim(), mcode: $("pmcode").value.trim(),
           custgst: $("pgst").value.trim(), lcode: $("ploc").value.trim(), blcode: $("pbl").value.trim() };
}

function prender(r, f) {
  const E = CNQ.esc;
  let h = '<div class="pkh" style="margin-bottom:14px;border-radius:8px">PARTY SEARCH – ' + E(f.ccode || f.cname || f.mcode || f.custgst || "") +
    ' <span class="muted small" style="font-weight:400">(' + r.rows.length + " record)</span></div>";
  if (!r.rows.length) return h + '<p class="muted small">Koi record nahi mila.</p>';
  if (r.rows.length === 1) {
    h += '<div class="pk">' + r.headers.map((k, i) => "<div><label>" + E(k) + "</label>" + (r.rows[0][i] ? E(r.rows[0][i]) : "—") + "</div>").join("") + "</div>";
  } else {
    h += CNQ.table(r.headers, r.rows);
  }
  return h;
}

function perr(r) {
  const E = CNQ.esc;
  return '<div class="cnb"><div style="color:#b42335;font-weight:700">Party search nahi hua (' + E(r && r.error || "unknown error") + ")</div>" +
    '<p class="small muted">Options → Party Code me API URL check karo, aur ERP site tak internet / VPN chalu hai ya nahi dekho.</p>' +
    '<div style="display:flex;gap:6px"><button class="btnb" data-act="pretry">Retry</button><button class="btnb" data-act="opts">Options kholo</button></div>' +
    (r && r.raw ? '<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Raw response</summary><pre style="white-space:pre-wrap;font-size:11px;background:#f5f7fb;padding:10px;border-radius:8px;max-height:300px;overflow:auto">' + E(r.raw) + "</pre></details>" : "") +
    "</div>";
}

async function psearch(force) {
  const f = pfields();
  if (!f.ccode && !f.cname && !f.mcode && !f.custgst) { $("pout").innerHTML = '<p class="muted">Party code (ya name / master code / GST) daalo.</p>'; return; }
  const key = JSON.stringify(f); pcur = key; pHit = null;
  $("pout").innerHTML = '<div class="cnb muted small">Party search ho raha hai…</div>';
  let r;
  try { r = await messenger.runtime.sendMessage({ type: "party-search", f, force: !!force }); }
  catch (e) { r = { error: String(e && e.message || e) }; }
  if (pcur !== key) return;
  pHit = r && r.rows ? r.rows.length : false;
  $("pout").innerHTML = r && r.rows ? prender(r, f) : perr(r);
}

// Auto: a bare number can be a CN or a party code, so look in both and show whichever has data.
async function autoSearch(q) {
  q = String(q || "").trim();
  if (!q) return;
  $("q").value = q; say("CN aur Party dono me dhoondh raha hoon…");
  ["pname", "pmcode", "pgst", "ploc", "pbl"].forEach(id => { $(id).value = ""; });
  $("pc").value = q;
  let cnReq;
  if (/^[A-Za-z0-9_-]{3,30}$/.test(q)) cnReq = load(q, false);
  else { cnHit = false; $("out").innerHTML = '<p class="muted">Ye number CN format me nahi hai.</p>'; cnReq = Promise.resolve(); }
  await Promise.all([cnReq, psearch(false)]);
  const hasCn = cnHit === true, hasP = typeof pHit === "number" && pHit > 0, E = CNQ.esc;
  $("tabCn").textContent = "CN" + (hasCn ? " ✓" : "");
  $("tabParty").textContent = "Party Code" + (hasP ? " ✓ (" + pHit + ")" : "");
  const note = (id, h) => $(id).insertAdjacentHTML("afterbegin", '<div class="notice" style="margin-bottom:12px">' + h + "</div>");
  if (hasCn && hasP) {
    tab("cn");
    note("out", "Is number se <b>Party code bhi mila</b> (" + pHit + ' record). <button class="btnb" data-act="tab:party">Party tab dekho</button>');
    note("pout", 'Is number se <b>CN bhi mila</b>. <button class="btnb" data-act="tab:cn">CN tab dekho</button>');
  } else if (hasP) tab("party");
  else if (hasCn) tab("cn");
  else { tab("cn"); note("out", "<b>" + E(q) + "</b> na CN me mila, na Party code me. Number check karo, ya Access key / ERP login dekho."); }
  say("");
}

document.addEventListener("click", ev => {
  const el = ev.target.closest && ev.target.closest("[data-act]");
  if (!el) return;
  const a = el.dataset.act;
  if (a === "go") load($("cn").value, false);
  else if (a === "refresh") load(cur || $("cn").value, true);
  else if (a === "retry") load(cur, true);
  else if (a === "opts") messenger.runtime.sendMessage({ type: "cn-options" });
  else if (a === "copy") { if (cur) navigator.clipboard.writeText(cur).then(() => say("Copied " + cur), () => say("Copy nahi hua")); }
  else if (a === "auto") autoSearch($("q").value);
  else if (a === "tab:cn") tab("cn");
  else if (a === "tab:party") tab("party");
  else if (a === "pgo") psearch(false);
  else if (a === "pretry") psearch(true);
  else if (a === "pmore") { moreOpen = !moreOpen; $("pMore").style.display = moreOpen ? "flex" : "none"; }
  else if (a === "pclear") { ["pc", "pname", "pmcode", "pgst", "ploc", "pbl"].forEach(id => { $(id).value = ""; }); pcur = null; $("pout").innerHTML = '<p class="muted">Party code daalo aur Search dabao.</p>'; $("pc").focus(); }
  else if (a.startsWith("party:")) { ["pname", "pmcode", "pgst", "ploc", "pbl"].forEach(id => { $(id).value = ""; }); $("pc").value = a.slice(6); tab("party"); psearch(false); window.scrollTo(0, 0); }
  else if (a === "subclose") $("sub").style.display = "none";
  else if (a.startsWith("sub:") && data) { const s = CNQ.sub(a.slice(4), data, cur); $("subT").textContent = s.t; $("subB").innerHTML = s.h; $("sub").style.display = "flex"; }
});
$("sub").addEventListener("click", ev => { if (ev.target === $("sub")) $("sub").style.display = "none"; });
$("cn").addEventListener("keydown", ev => { if (ev.key === "Enter") load($("cn").value, false); });
$("q").addEventListener("keydown", ev => { if (ev.key === "Enter") autoSearch($("q").value); });
["pc", "pname", "pmcode", "pgst", "ploc", "pbl"].forEach(id => $(id).addEventListener("keydown", ev => { if (ev.key === "Enter") psearch(false); }));
document.addEventListener("keydown", ev => { if (ev.key === "Escape") $("sub").style.display = "none"; });

const qs = new URLSearchParams(location.search);
if (qs.get("q")) autoSearch(qs.get("q"));
else if (qs.get("party")) { tab("party"); $("pc").value = qs.get("party"); psearch(false); }
else if (qs.get("tab") === "party") tab("party");
else if (qs.get("cn")) load(qs.get("cn"), false);
else $("cn").focus();
