/* Bill Mail: To / CC from the OLD bill mails in the folder the user picked (background page).
   When the web app queues a Bill Generated Mail with match_old=true, sendJob() (background.js) calls billResolve() first:
   it finds the newest `billCount` old mails of the same branch in the chosen folder(s) and keeps To / CC according to them.
   Never throws into the send: no folder / no old mail -> the app's own recipients are used (unless "require match" is on). */
const BILL_DEF = {
  billUseOld: true,        // use the old mails at send time
  billFolders: [],         // [{key, name, account}]   key = accountId|path (same format as the Bill Audit folder picker)
  billCount: 4,            // how many old mails to look at
  billMinAgree: 2,         // an address stays if it was on at least this many of them (1 = everybody on any of them)
  billDays: 365,           // how far back to look
  billScan: 400,           // max mails read per folder when the subject search finds too few
  billKeepApp: false,      // also keep the recipients the web app suggested
  billRequire: false       // no old mail found -> do NOT send
};
async function billSettings() { return { ...BILL_DEF, ...(await messenger.storage.local.get(BILL_DEF)) }; }

const billFolderKey = f => `${f.accountId || ""}|${f.path || f.name}`;
const billQ = (f, extra) => (f.id ? { folderId: f.id, ...extra } : { folder: f, ...extra });

async function billAllFolders() {
  const out = [], flat = f => { if (!f) return; out.push(f); for (const c of (f.subFolders || [])) flat(c); };
  for (const a of await messenger.accounts.list(true)) {
    const before = out.length;
    if (a.rootFolder) flat(a.rootFolder); else for (const f of (a.folders || [])) flat(f);
    for (let i = before; i < out.length; i++) if (!out[i].accountId) out[i].accountId = a.id;
  }
  return out;
}

async function billQuery(folder, extra, cap) {
  const out = [];
  let page;
  try { page = await messenger.messages.query(billQ(folder, { ...extra, messagesPerPage: 100, autoPaginationTimeout: 800 })); }
  catch (e) { try { page = await messenger.messages.query({ folder, ...extra }); } catch (e2) { return out; } }
  for (;;) {
    for (const m of (page.messages || [])) { out.push(m); if (out.length >= cap) return out; }
    if (!page.id) return out;
    try { page = await messenger.messages.continueList(page.id); } catch (e) { return out; }
  }
}

async function billBody(id) {
  try {
    const full = await messenger.messages.getFull(id);
    const parts = [];
    (function walk(p) { if (!p) return; if (typeof p.body === "string" && String(p.contentType || "").startsWith("text/")) parts.push(p.body); for (const c of (p.parts || [])) walk(c); })(full);
    return parts.join("\n").replace(/<[^>]+>/g, " ").slice(0, 20000);
  } catch (e) { return ""; }
}

// To / Cc of an old (sent) mail: message fields first, then the headers (old Thunderbird versions fill the fields late)
async function billRecipients(m) {
  let to = m.recipients || [], cc = m.ccList || [];
  if (!to.length || (!cc.length && m.ccList === undefined)) {
    try {
      const h = messenger.messages.getHeaders ? await messenger.messages.getHeaders(m.id) : (await messenger.messages.getFull(m.id)).headers;
      if (!to.length) to = (h && (h.to || h.To)) || [];
      if (!cc.length) cc = (h && (h.cc || h.Cc)) || [];
    } catch (e) { /* keep what we have */ }
  }
  return { to: BILLC.dispOf(to), cc: BILLC.dispOf(cc) };
}

async function billMatch(ctx, s, app) {
  const all = await billAllFolders();
  const folders = all.filter(f => s.billFolders.some(x => x.key === billFolderKey(f)));
  if (!folders.length) return { used: false, reason: "Select kiya hua Bill Mail folder mila nahi - Options me folder dobara tick karo (Folders list refresh)." };
  const fromDate = new Date(Date.now() - Math.max(1, Number(s.billDays) || 365) * 86400000);
  const want = Math.max(1, Number(s.billCount) || 4), code = String(ctx.branch_code || "").replace(/\D/g, "");
  const cands = new Map();
  let scanned = 0;
  const consider = async (m, folder, withBody) => {
    if (cands.has(m.id)) return;
    let sc = BILLC.scoreOld({ subject: m.subject }, ctx);
    if (sc.score < BILLC.MIN_SCORE && withBody && !BILLC.parseSubject(m.subject).bill) sc = BILLC.scoreOld({ subject: m.subject, body: await billBody(m.id) }, ctx);
    if (sc.score >= BILLC.MIN_SCORE) cands.set(m.id, { m, folder: folder.name, date: m.date, subject: m.subject, score: sc.score });
  };
  for (const f of folders) {
    // 1) cheap: the bill number inside the subject starts with the branch code
    for (const m of await billQuery(f, { fromDate, subject: code }, 600)) { scanned++; await consider(m, f, false); }
    // 2) too few found: read the newest mails of the folder (bodies only for a limited number)
    if (cands.size < want) {
      const list = (await billQuery(f, { fromDate }, Math.max(50, Number(s.billScan) || 400))).sort((a, b) => new Date(b.date) - new Date(a.date));
      let bodies = 0;
      for (const m of list) { scanned++; await consider(m, f, ++bodies <= 60); if (cands.size >= want * 3) break; }
    }
  }
  const picked = BILLC.pickTop([...cands.values()], want);
  if (!picked.length) return { used: false, reason: `Folder me branch ${ctx.branch_code} ki koi purani bill mail nahi mili (${scanned} mails dekhi, ${folders.map(f => f.name).join(", ")}).`, scanned };
  const matched = [];
  for (const c of picked) matched.push({ subject: c.subject, date: c.date, folder: c.folder, score: c.score, ...(await billRecipients(c.m)) });
  const withRcpt = matched.filter(x => x.to.length || x.cc.length);
  if (!withRcpt.length) return { used: false, reason: "Purani mails mili par unme recipients padh nahi paye.", matched, scanned };
  let res = BILLC.consensus(withRcpt, s.billMinAgree);
  if (s.billKeepApp) res = BILLC.mergeApp(res, app);
  if (!res.to.length) return { used: false, reason: "Purani mails se To list nahi bani.", matched, scanned };
  return { used: true, to: res.to, cc: res.cc, matched, need: res.need, found: res.found, dropped: res.dropped, note: res.note, scanned };
}

// called by sendJob() for a queued bill mail
async function billResolve(p) {
  const s = await billSettings();
  if (!s.billUseOld) return { used: false, reason: "Bill folder match Options me OFF hai." };
  if (!s.billFolders.length) return { used: false, reason: "Bill Mail folder select nahi kiya (Options -> Bill Mail)." };
  const ctx = p.match || {};
  if (!ctx.branch_code) return { used: false, reason: "Mail ke saath branch code nahi aaya." };
  return await billMatch(ctx, s, { to: p.to, cc: p.cc });
}

async function billHandle(msg) {
  try {
    switch (msg.type) {
      case "bill-folders": {
        const out = [], seen = new Set();
        const walk = (f, a, depth) => {
          if (!f) return;
          const key = `${f.accountId || a.id}|${f.path || f.name}`;
          if (!seen.has(key)) { seen.add(key); out.push({ key, id: f.id, name: f.name, path: f.path || "/" + f.name, type: f.type || "", account: a.name || a.id, depth }); }
          for (const c of (f.subFolders || [])) walk(c, a, depth + 1);
        };
        for (const a of await messenger.accounts.list(true)) {
          if (a.rootFolder) { for (const c of (a.rootFolder.subFolders || [])) walk(c, a, 0); }
          else for (const f of (a.folders || [])) walk(f, a, Math.max(0, String(f.path || "").split("/").length - 2));
        }
        return { folders: out };
      }
      case "bill-test": {              // dry run from Options: nothing is sent
        const s = { ...(await billSettings()), ...(msg.settings || {}) };
        if (!s.billFolders.length) return { used: false, reason: "Pehle Bill Mail folder tick karo." };
        const ctx = { branch_code: String(msg.branch_code || "").trim(), branch_name: msg.branch_name || "", party_names: msg.party_names || [], bill_nos: [] };
        if (!ctx.branch_code) return { used: false, reason: "Branch code daalo (jaise 2605)." };
        return await billMatch(ctx, s, { to: [], cc: [] });
      }
    }
  } catch (e) { return { used: false, reason: "Error: " + (e.message || e) }; }
  return undefined;
}
