/* CN Query (Thunderbird) - CN backend: fetches CN data, registers mail-pane script, right-click menu. */
const CN_DEFAULTS = {
  cnApiUrl: "https://ratecorrect.netlify.app/api/cn/{cn}",
  cnAccessKey: "",
  cnLinkify: true,
  cnPattern: "\\b\\d{12,13}\\b"
};
const CN_RE = /^[A-Za-z0-9_-]{3,30}$/;
const cnCache = new Map();

async function cnSettings() {
  return { ...CN_DEFAULTS, ...(await messenger.storage.local.get(CN_DEFAULTS)) };
}

function cnBuildUrl(tpl, cn, kind) {
  const c = encodeURIComponent(cn);
  const u = tpl.includes("{cn}") ? tpl.split("{cn}").join(c) : tpl.replace(/\/+$/, "") + "/" + c;
  if (kind === "activity") return u.includes("/api/cn/") ? u.replace("/api/cn/", "/api/activity/") : null;
  return u;
}

async function cnGetJson(url, key) {
  const r = await fetch(url, { cache: "no-store", headers: key ? { "x-access-key": key } : {} });
  let j = null;
  try { j = await r.json(); } catch (e) { /* non-JSON body */ }
  return { status: r.status, ok: r.ok, j };
}

function cnNetErr(e) {
  return "Server tak nahi pahunch paya: " + (e && e.message ? e.message : e) +
    ". Options → CN Query me API URL / permission check karo, aur internet / VPN dekho.";
}

async function cnFetch(cn, force) {
  cn = String(cn || "").trim();
  if (!CN_RE.test(cn)) return { error: "Invalid CN number" };
  const hit = cnCache.get(cn);
  if (!force && hit && Date.now() - hit.t < 5 * 60 * 1000) return { data: hit.d };
  const s = await cnSettings();
  const r = await cnGetJson(cnBuildUrl(s.cnApiUrl, cn, "cn"), s.cnAccessKey);
  if (r.status === 401) return { error: "Access key galat ya missing — Options → CN Query me daalo", code: 401 };
  if (!r.ok) return { error: "HTTP " + r.status + (r.j && r.j.message ? " – " + r.j.message : ""), code: r.status };
  if (!r.j || !r.j.data || !r.j.data.main) return { error: (r.j && r.j.message) || "CN data nahi mila" };
  cnCache.set(cn, { t: Date.now(), d: r.j.data });
  return { data: r.j.data };
}

async function cnActivity(cn) {
  cn = String(cn || "").trim();
  if (!CN_RE.test(cn)) return { error: "Invalid CN number" };
  const s = await cnSettings();
  const url = cnBuildUrl(s.cnApiUrl, cn, "activity");
  if (!url) return { error: "Activity URL nahi ban saka (API URL me /api/cn/ hona chahiye)" };
  const r = await cnGetJson(url, s.cnAccessKey);
  if (r.status === 401) return { error: "Access key galat ya missing", code: 401 };
  if (!r.ok || !r.j || r.j.status === "error" || !r.j.data) return { error: (r.j && r.j.message) || ("HTTP " + r.status) };
  return { data: r.j.data };
}

async function cnOpenFull(cn) {
  cn = String(cn || "").trim();
  if (cn && !CN_RE.test(cn)) return { error: "Invalid CN number" };
  const url = messenger.runtime.getURL("cnquery.html") + (cn ? "?cn=" + encodeURIComponent(cn) : "");
  await messenger.tabs.create({ url });
  return { ok: true };
}

async function cnOpenAuto(q) {
  q = String(q || "").trim();
  if (!q) return await cnOpenFull("");
  if (!/^[A-Za-z0-9._\/-]{1,40}$/.test(q)) return { error: "Invalid number" };
  await messenger.tabs.create({ url: messenger.runtime.getURL("cnquery.html") + "?q=" + encodeURIComponent(q) });
  return { ok: true };
}

async function cnHandle(msg) {
  try {
    switch (msg.type) {
      case "cn-settings": { const s = await cnSettings(); return { linkify: !!s.cnLinkify, pattern: s.cnPattern }; }
      case "cn-options": await messenger.runtime.openOptionsPage(); return { ok: true };
      case "cn-open": return await cnOpenFull(msg.cn);
      case "cn-auto": return await cnOpenAuto(msg.q);
      case "cn-fetch": return await cnFetch(msg.cn, !!msg.force);
      case "cn-activity": return await cnActivity(msg.cn);
    }
  } catch (e) { return { error: cnNetErr(e) }; }
  return undefined;
}

// Message-pane script: makes CN numbers inside a displayed mail clickable.
// Needs a persistent background page (registrations of message display scripts end when an event page is unloaded).
(async function registerCnScripts() {
  try {
    if (messenger.messageDisplayScripts) {
      await messenger.messageDisplayScripts.register({
        js: [{ file: "cn-shared.js" }, { file: "cn-content.js" }],
        css: [{ file: "cn.css" }]
      });
    }
  } catch (e) { console.error("CN message scripts not registered:", e); }
})();

// Right-click a selected CN number anywhere -> CN Query
try {
  if (messenger.menus) {
    messenger.menus.create({ id: "cnq-auto-sel", title: 'CN / Party (auto): "%s"', contexts: ["selection"] });
    messenger.menus.create({ id: "cn-query-sel", title: 'CN Query: "%s"', contexts: ["selection"] });
    messenger.menus.onClicked.addListener(async info => {
      if (info.menuItemId === "cnq-auto-sel") { const q = (info.selectionText || "").trim().split(/\s+/)[0]; if (q) cnOpenAuto(q); return; }
      if (info.menuItemId !== "cn-query-sel") return;
      const s = await cnSettings();
      let m = null;
      try { m = (info.selectionText || "").match(new RegExp(s.cnPattern)); } catch (e) { /* bad pattern */ }
      const cn = (m && m[0]) || (info.selectionText || "").trim().split(/\s+/)[0];
      if (cn) cnOpenFull(cn);
    });
  }
} catch (e) { console.error("CN context menu not created:", e); }
