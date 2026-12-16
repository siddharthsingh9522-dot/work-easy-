const $ = id => document.getElementById(id);
let cur = null, data = null;

function say(t) { $("msg").textContent = t || ""; if (t) setTimeout(() => { if ($("msg").textContent === t) $("msg").textContent = ""; }, 2500); }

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
  cur = cn; data = null; $("cn").value = cn; document.title = "CN Query – " + cn;
  $("out").innerHTML = CNQ.loading(cn);
  let r;
  try { r = await messenger.runtime.sendMessage({ type: "cn-fetch", cn, force: !!force }); }
  catch (e) { r = { error: String(e && e.message || e) }; }
  if (cur !== cn) return;
  if (!r || !r.data) { $("out").innerHTML = CNQ.err(cn, r && r.error, r && r.code); return; }
  data = r.data;
  const ok = /deliver/i.test(data.main.currentStatus || "");
  $("out").innerHTML = '<div class="pkh" style="margin-bottom:14px;border-radius:8px;display:flex;gap:10px;align-items:center">CN QUERY – ' + CNQ.esc(cn) +
    ' <span class="pill ' + (ok ? "ok" : "warning") + '">' + CNQ.esc(data.main.currentStatus || "—") + "</span></div>" + CNQ.full(data);
  loadAct(cn);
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
  else if (a === "subclose") $("sub").style.display = "none";
  else if (a.startsWith("sub:") && data) { const s = CNQ.sub(a.slice(4), data, cur); $("subT").textContent = s.t; $("subB").innerHTML = s.h; $("sub").style.display = "flex"; }
});
$("sub").addEventListener("click", ev => { if (ev.target === $("sub")) $("sub").style.display = "none"; });
$("cn").addEventListener("keydown", ev => { if (ev.key === "Enter") load($("cn").value, false); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape") $("sub").style.display = "none"; });

const q = new URLSearchParams(location.search).get("cn");
if (q) load(q, false); else $("cn").focus();
