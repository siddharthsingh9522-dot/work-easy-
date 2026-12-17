/* CN Query (Thunderbird) - Party Code search: POSTs the ERP "Customer Detail" form (customer.php) and parses the result table. */
const PARTY_DEFAULTS = {
  partyApiUrl: "https://scmomsanchar.omlogistics.co.in/oracle/query/customer.php?u=39942",
  partyBl: "",          // optional default Billing Location (blcode) filter; empty = no filter
  partyLinkify: true,   // make party codes inside a mail clickable
  partyPattern: ""      // optional regex for party codes that have no "Party Code:" label in the mail
};
const partyCache = new Map();

async function partySettings() {
  return { ...PARTY_DEFAULTS, ...(await messenger.storage.local.get(PARTY_DEFAULTS)) };
}

const partyNorm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const partyTxt = el => (el.textContent || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

// Finds the result table (header row has CCode + CNAME) and returns { headers, rows } or null.
function partyParse(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tables = Array.from(doc.querySelectorAll("table")).reverse(); // inner tables first
  for (const tb of tables) {
    const rows = Array.from(tb.rows);
    const hi = rows.findIndex(tr => {
      const n = Array.from(tr.cells).map(c => partyNorm(partyTxt(c)));
      return n.includes("ccode") && n.includes("cname");
    });
    if (hi < 0) continue;
    const headers = Array.from(rows[hi].cells).map(partyTxt);
    const out = [];
    for (const tr of rows.slice(hi + 1)) {
      const cells = Array.from(tr.cells).map(partyTxt);
      if (cells.length < Math.min(headers.length, 3) || !cells.some(Boolean)) continue;
      out.push(headers.map((_, i) => cells[i] || ""));
    }
    return { headers, rows: out };
  }
  return null;
}

async function partySearch(f, force) {
  f = f || {};
  const clean = k => String(f[k] || "").trim().slice(0, 80);
  const s = await partySettings();
  const fields = {
    cname: clean("cname"), ccode: clean("ccode"), lcode: clean("lcode"),
    blcode: clean("blcode") || String(s.partyBl || "").trim(),
    mcode: clean("mcode"), custgst: clean("custgst")
  };
  if (!fields.ccode && !fields.cname && !fields.mcode && !fields.custgst) return { error: "Party code (ya name / master code / GST) daalo" };

  const key = JSON.stringify(fields);
  const hit = partyCache.get(key);
  if (!force && hit && Date.now() - hit.t < 5 * 60 * 1000) return hit.d;

  const body = new URLSearchParams({ ...fields, submit: "Search" }).toString();
  const r = await fetch(s.partyApiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body, credentials: "include", cache: "no-store"
  });
  if (!r.ok) return { error: "HTTP " + r.status, code: r.status };
  const html = await r.text();
  const parsed = partyParse(html);
  if (!parsed) {
    if (/type\s*=\s*["']?password/i.test(html)) return { error: "Login page aaya - ERP login / session chahiye", raw: html.slice(0, 3000) };
    if (/no\s+(record|data)|not\s+found/i.test(html)) return { headers: [], rows: [] };
    return { error: "Result table nahi mila (page ka format alag lag raha hai)", raw: html.slice(0, 4000) };
  }
  partyCache.set(key, { t: Date.now(), d: parsed });
  return parsed;
}

async function partyOpen(code) {
  code = String(code || "").trim();
  const url = messenger.runtime.getURL("cnquery.html") + (code ? "?party=" + encodeURIComponent(code) : "?tab=party");
  await messenger.tabs.create({ url });
  return { ok: true };
}

async function partyHandle(msg) {
  try {
    switch (msg.type) {
      case "party-search": return await partySearch(msg.f, !!msg.force);
      case "party-open": return await partyOpen(msg.code);
      case "party-settings": { const s = await partySettings(); return { linkify: !!s.partyLinkify, pattern: String(s.partyPattern || "") }; }
    }
  } catch (e) {
    return { error: "Server tak nahi pahunch paya: " + (e && e.message ? e.message : e) + ". Options → Party Code me API URL check karo, aur internet / VPN dekho." };
  }
  return undefined;
}

// Right-click a selected party code -> Party Code search
try {
  if (messenger.menus) {
    messenger.menus.create({ id: "party-query-sel", title: 'Party Code: "%s"', contexts: ["selection"] });
    messenger.menus.onClicked.addListener(info => {
      if (info.menuItemId !== "party-query-sel") return;
      const c = (info.selectionText || "").trim().split(/\s+/)[0];
      if (c) partyOpen(c);
    });
  }
} catch (e) { console.error("Party context menu not created:", e); }
