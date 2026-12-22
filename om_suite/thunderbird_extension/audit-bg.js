/* Bill Audit auto-reply (background). New mail in the "bill audit" folder -> Gemini reads it -> CN Query -> recipients from the
   directory / branch finder -> Gemini writes the reply in my own Sent-mail style -> draft / review window / auto-send. */
const AUD_DEF = {
  audEnabled: false, audMode: "draft", audSender: "auto", audFolder: "bill audit", audFolders: [], audGeminiKey: "", audSenders: "audit",
  audExamples: 3, audMaxPerHour: 20, audExtra: "", audPdaToo: false, audStaffRe: "booking", audFallbackAll: true,
  audMaxTo: 8, audEmpEmail: "", audBranchEmail: "", audAlwaysCc: "", audSince: 0
};
const AUD_DATA = { audSeen: {}, audLastPoll: null, auditDir: null, auditTree: null, audModels: [], audModelsAt: 0, audBlocked: {}, audDone: {}, audLog: [], audSent: [] };
const AUD_GEM = "https://generativelanguage.googleapis.com/v1beta";
const AUD_FALLBACK_MODELS = ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"].map(name => ({ name }));
// my own reply, used as an example until enough replies are found in the Sent folder
const AUD_BUILTIN_EXAMPLE = {
  subject: "Re: Reg. :- Bill Raised on Rs. 15/- per packet M/S A.A.ATTAR HOUSE",
  audit: "Bill raised on Rs. 15/- per packet - audit team asks the branch to check the rate.",
  body: "Dear Sir,\n\nAs per the Audit Team's observation, the below-mentioned docket has been booked with a Rate Per Unit of ₹15.00 per Packet.\n\nDocket Details:\n- CN No.: 2501261084889\n- Total Weight: 300 KG\n- Total Packages: 9\n- Unit Type: Packet\n- Rate Per Unit: ₹15.00\n- Freight Amount: ₹135.00\n\nKindly check and confirm whether the freight rate of ₹15.00 per Packet has been applied correctly as per the applicable Rate Card.\n\nIf the applied rate is correct, please confirm the same. If it is incorrect, kindly advise the correct applicable rate as per the Rate Card so that the necessary correction can be made.\n\nYour confirmation is required to resolve the Audit Team's query."
};

async function audSettings() {
  const s = { ...AUD_DEF, ...(await messenger.storage.local.get(AUD_DEF)) };
  if (s.audSenders === "bill_?audit") s.audSenders = "audit";   // the old default was too narrow ("bill.audit", "audit.team" ...)
  return s;
}
async function audData() { return { ...AUD_DATA, ...(await messenger.storage.local.get(AUD_DATA)) }; }
const audNorm = v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const audMails = v => AUDC.mailsOf(v);
const audSleep = ms => new Promise(r => setTimeout(r, ms));

let audIndexCache = null, audIndexKey = "";
async function audIndex() {
  const d = await audData(), key = JSON.stringify([(d.auditDir || {}).updated, (d.auditTree || {}).updated]);
  if (!audIndexCache || key !== audIndexKey) {
    audIndexCache = AUDC.buildIndex(d.auditDir ? d.auditDir.emps : [], d.auditDir ? d.auditDir.pda : [], d.auditTree ? d.auditTree.rows : []);
    audIndexKey = key;
  }
  return audIndexCache;
}

async function audAllFolders() {
  const out = [], flat = f => { if (!f) return; out.push(f); for (const c of (f.subFolders || [])) flat(c); };
  for (const a of await messenger.accounts.list(true)) {
    const before = out.length;
    if (a.rootFolder) flat(a.rootFolder); else for (const f of (a.folders || [])) flat(f);
    for (let i = before; i < out.length; i++) if (!out[i].accountId) out[i].accountId = a.id;
  }
  return out;
}
// folders picked in Options (stored as accountId|path); with nothing picked the fallback folder NAME is used
const audFolderKey = f => `${f.accountId || ""}|${f.path || f.name}`;
const audFolderMatch = (f, s) => Array.isArray(s.audFolders) && s.audFolders.length
  ? s.audFolders.some(x => x.key === audFolderKey(f))
  : String(s.audFolder || "").split(",").map(audNorm).filter(Boolean).includes(audNorm(f && f.name));
async function audSelfEmails() {
  const out = new Set();
  for (const a of await messenger.accounts.list(false)) for (const i of (a.identities || [])) if (i.email) out.add(i.email.toLowerCase());
  return out;
}

// ------------------------------------------------------------------ log
const audSenderOk = (author, rx) => { const re = new RegExp(rx, "i"); return re.test(author || "") || re.test(String(author || "").replace(/[\s._-]+/g, "")); };
// a skipped mail is logged ONCE per reason so the Options page always shows why nothing happened
async function audSkip(header, reason) {
  const d = await audData(), k = (header.headerMessageId || header.id) + "|" + reason.slice(0, 40), seen = { ...(d.audSeen || {}) };
  if (seen[k]) return;
  seen[k] = Date.now();
  for (const x of Object.keys(seen)) if (seen[x] < Date.now() - 7 * 86400e3) delete seen[x];
  await messenger.storage.local.set({ audSeen: seen });
  await audLog({ subject: header.subject, from: header.author, status: "skipped: " + reason });
}
async function audLog(entry) {
  const d = await audData(), log = [{ t: Date.now(), ...entry }, ...(d.audLog || [])].slice(0, 100);
  await messenger.storage.local.set({ audLog: log });
}

// ------------------------------------------------------------------ Gemini (all text models, newest first, switches on limits)
async function audModels(force) {
  const s = await audSettings(), d = await audData();
  if (!force && d.audModels.length && Date.now() - d.audModelsAt < 24 * 3600e3) return d.audModels;
  if (!s.audGeminiKey) return d.audModels.length ? d.audModels : AUD_FALLBACK_MODELS;
  try {
    const items = []; let token = "";
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${AUD_GEM}/models?pageSize=200${token ? "&pageToken=" + encodeURIComponent(token) : ""}`, { headers: { "x-goog-api-key": s.audGeminiKey } });
      if (!r.ok) throw new Error("models list HTTP " + r.status);
      const j = await r.json(); items.push(...(j.models || []));
      if (!j.nextPageToken) break; token = j.nextPageToken;
    }
    const ranked = AUDC.rankModels(items).map(m => ({ name: m.name, display: m.display }));
    if (!ranked.length) throw new Error("no text models returned");
    await messenger.storage.local.set({ audModels: ranked, audModelsAt: Date.now() });
    return ranked;
  } catch (e) {
    console.warn("Gemini model list failed:", e);
    return d.audModels.length ? d.audModels : AUD_FALLBACK_MODELS;
  }
}

async function audGenerate(system, user, opts) {
  opts = opts || {};
  const s = await audSettings();
  if (!s.audGeminiKey) throw new Error("Gemini API key set nahi hai (Options -> Bill Audit)");
  const models = await audModels(false);
  const d = await audData(), blocked = { ...(d.audBlocked || {}) };
  let lastErr = null;
  for (const m of models) {
    if (opts.skip && opts.skip.has(m.name)) continue;
    if ((blocked[m.name] || 0) > Date.now()) continue;
    try {
      const gen = { temperature: opts.temperature ?? 0.3 };
      if (opts.json && /^gemini/.test(m.name)) gen.responseMimeType = "application/json";
      const r = await fetch(`${AUD_GEM}/models/${m.name}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": s.audGeminiKey },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }], generationConfig: gen })
      });
      const txt = await r.text();
      if (!r.ok) {
        const c = AUDC.classifyError(r.status, txt);
        if (c.fatal) { const err = new Error(c.fatal); err.fatal = true; throw err; }
        blocked[m.name] = c.until; await messenger.storage.local.set({ audBlocked: blocked });
        lastErr = new Error(`${m.name}: ${c.why}`); continue;
      }
      let j; try { j = JSON.parse(txt); } catch (e) { lastErr = new Error(m.name + ": bad response"); continue; }
      const out = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || "").join("");
      if (!out.trim()) { blocked[m.name] = Date.now() + 5 * 60e3; await messenger.storage.local.set({ audBlocked: blocked }); lastErr = new Error(m.name + ": empty answer"); continue; }
      return { text: out, model: m.name };
    } catch (e) {
      if (e.fatal) throw e;
      blocked[m.name] = Date.now() + 30e3; lastErr = e;
    }
  }
  await messenger.storage.local.set({ audBlocked: blocked });
  throw new Error("Saare Gemini models abhi limit / error me hain" + (lastErr ? " (" + lastErr.message + ")" : ""));
}
async function audGenJson(system, user, opts) {
  const skip = new Set();
  for (let i = 0; i < 3; i++) {
    const r = await audGenerate(system, user, { ...(opts || {}), json: true, skip });
    const j = AUDC.parseJson(r.text);
    if (j) return { json: j, model: r.model };
    skip.add(r.model);
  }
  throw new Error("Gemini ne valid JSON nahi diya");
}

// ------------------------------------------------------------------ reading mails
function audBody(full) {
  let plain = "", html = "";
  (function walk(p) {
    if (!p) return;
    const ct = String(p.contentType || "").toLowerCase();
    if (typeof p.body === "string" && !p.fileName) { if (ct.startsWith("text/plain")) plain += p.body + "\n"; else if (ct.startsWith("text/html")) html += p.body + "\n"; }
    for (const c of (p.parts || [])) walk(c);
  })(full);
  return { plain: plain.trim(), html: html.trim() };
}
async function audRead(id) {
  const full = await messenger.messages.getFull(id); // no options: Thunderbird < 133 rejects them, and both default to true
  const b = audBody(full);
  return { text: b.plain || AUDC.htmlToText(b.html), html: b.html, headers: full.headers || {} };
}

async function audExamples(header, s) {
  const want = Math.max(0, Number(s.audExamples) || 0), found = [];
  if (!want) return [];
  const subjKey = String(header.subject || "").replace(/^(\s*(re|fwd?|reg)\s*[:.\-]+\s*)+/i, "").trim();
  const keyWords = subjKey.split(/\s+/).filter(w => w.length > 3).slice(0, 3).join(" ");
  const senderRe = new RegExp(s.audSenders || "bill_?audit", "i");
  try {
    const folders = (await audAllFolders()).filter(f => f.type === "sent" || /^sent/i.test(f.name || ""));
    const seen = new Map();
    for (const f of folders) {
      for (const q of [{ subject: keyWords }, { subject: "Re:" }].filter(x => x.subject)) {
        try {
          const base = { fromMe: true, fromDate: new Date(Date.now() - 365 * 86400e3), ...q };
          let res;
          try { res = await messenger.messages.query(audQuery(f, { ...base, messagesPerPage: 60, autoPaginationTimeout: 600 })); }
          catch (e) { res = await messenger.messages.query({ folder: f, ...base }); } // older Thunderbird
          for (const m of (res.messages || [])) if (!seen.has(m.id)) seen.set(m.id, m);
        } catch (e) { console.warn("example query failed", e); }
      }
    }
    const toks = new Set(audNorm(subjKey).length ? subjKey.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2) : []);
    const scored = [];
    for (const m of seen.values()) {
      if (m.headerMessageId === header.headerMessageId) continue;
      const people = [...(m.recipients || []), ...(m.ccList || [])].join(" ");
      let sc = 0;
      if (/^\s*re\s*:/i.test(m.subject || "")) sc += 2;
      if (senderRe.test(people)) sc += 3;
      const mt = String(m.subject || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
      sc += mt.filter(w => toks.has(w)).length * 0.5;
      if (sc >= 3) scored.push([sc, m]);
    }
    scored.sort((a, b) => b[0] - a[0] || new Date(b[1].date) - new Date(a[1].date));
    for (const [, m] of scored.slice(0, want * 3)) {
      if (found.length >= want) break;
      try {
        const r = await audRead(m.id);
        const body = r.html ? AUDC.replyTextFromHtml(r.html) : AUDC.stripQuote(r.text);
        if (body.length > 60) found.push({ subject: m.subject, audit: "", body: body.slice(0, 1800) });
      } catch (e) { /* skip */ }
    }
  } catch (e) { console.warn("examples failed", e); }
  for (const ex of [AUD_BUILTIN_EXAMPLE]) if (found.length < want) found.push(ex);
  return found.slice(0, want);
}

// ------------------------------------------------------------------ CN facts
const audUnit = v => ({ 1: "Packet", 2: "K/G", 3: "Fix" }[String(v).trim()] || (v == null ? "" : String(v)));
function audFacts(cn, d) {
  const m = d.main || {}, f = d.freight || {}, [eb, ed] = String(m.enterDateInfo || "").split(",");
  const unit = audUnit(f.cnRateUint), pk = Number(f.tpkgNo ?? m.pkg) || 0, wt = Number(f.twgt ?? m.chargedWeight) || 0;
  const rate = f.cnRatePerKg, amt = f.cnRatePerKgA, obs = [];
  if (unit === "Packet" && pk > 0 && wt > 0 && amt != null) {
    const per = wt / pk, eff = Number(amt) / wt;
    obs.push(`Weight per package is ${per.toFixed(1)} kg; effective freight is ₹${eff.toFixed(2)} per kg`);
    if (per >= 20 || eff < 5) obs.push("Total weight looks HIGH for a packet-rate booking (freight per kg is very low) - rate / unit type needs checking");
  }
  if (unit === "K/G" && rate != null && Number(rate) <= 3) obs.push("Rate per kg is extremely low");
  if (rate != null && f.twgt != null && amt != null && unit === "K/G" && Math.abs(Number(rate) * wt - Number(amt)) > 1) obs.push("Freight amount does not match rate x weight");
  return { cn_no: cn, cn_date: m.cnDate, status: m.currentStatus, source: m.source, destination: m.destination, consignor: m.consignor, consignee: m.consignee, billing_party: m.billingParty,
    enter_by: eb, enter_date: ed, packages: pk || undefined, total_weight_kg: f.twgt ?? m.chargedWeight, actual_weight_kg: m.actualWeight, charged_weight_kg: m.chargedWeight,
    unit_type: unit, rate_per_unit: rate, freight_amount: amt, total_freight: f.cnTotal, freight_mode: m.freightMode, remarks: m.remarks || undefined, observations: obs };
}

// CN Query has no data for a CN: build the same shape from the mail's own table row
function audFromRow(d) {
  const n = v => { const s = String(v || "").replace(/,/g, "").trim(); return s && isFinite(s) ? Number(s) : undefined; };
  return {
    main: { cnDate: d.CNDATE, source: `${d.ENTERBRANCHNO || ""} ${d.FROM || ""}`.trim(), destination: d.TO, consignor: d.CONSINOR, consignee: d.CONSIGNE, billingParty: d.PARTYNAME,
      enterDateInfo: d.EMPCODE || "", actualWeight: n(d.ACTWT), chargedWeight: n(d.CHWT), remarks: d.CNREMARKS },
    freight: { tpkgNo: n(d.PKG), twgt: n(d.CHWT), cnRateUint: { P: 1, K: 2, F: 3 }[String(d.T || "").toUpperCase()] || d.T, cnRatePerKg: n(d.RATE), cnRatePerKgA: n(d.FREIGHT), cnTotal: n(d.TOTAL) }
  };
}

// ------------------------------------------------------------------ prompts
const AUD_SYS_EXTRACT = "You read internal e-mails sent by the Bill Audit team of an Indian logistics company (OM Logistics). Answer ONLY with JSON.";
function audExtractPrompt(h, text) {
  return `Subject: ${h.subject}\nFrom: ${h.author}\n\nMail body (tab separated table rows are flattened, so read the column headers carefully):\n${text.slice(0, 14000)}\n\n` +
    `Return JSON: {"cn_numbers": ["every docket / CN number the audit team is asking about = the value in the 'CN NO' column, 7 to 14 digits (7-digit numbers are valid); NOT bill numbers, invoice numbers, party codes, or CN numbers written inside remarks"], ` +
    `"party": "party name", "audit_request": "one short sentence: what the audit team wants the branch to do (e.g. confirm the rate / explain high weight / clarify charges)"}`;
}
function audComposePrompt(h, text, group, examples, s, party, req) {
  const ex = examples.map((e, i) => `--- EXAMPLE ${i + 1} (my earlier reply${e.subject ? ", subject: " + e.subject : ""}) ---\n${e.body}`).join("\n\n");
  return `I am Aditya Sharma (PTP freight, OM Logistics). The Bill Audit team mailed this query:\n\nSubject: ${h.subject}\nFrom: ${h.author}\nAudit request: ${req || "(not clear)"}\nParty: ${party || "-"}\nOriginal mail (shortened):\n${text.slice(0, 3500)}\n\n` +
    `Facts from the CN Query system for the docket(s) (use ONLY these numbers, never invent):\n${JSON.stringify(group.facts, null, 1)}\n\n` +
    `Write my reply to the booking branch / booking staff. Study my earlier replies below and copy their tone, structure, headings and wording style as closely as the situation allows.\n\n${ex}\n\n` +
    `Rules: English; start with the same greeting style as my examples; describe the audit observation, list the docket details (CN No., Total Weight, Total Packages, Unit Type, Rate Per Unit, Freight Amount) as a list; if "observations" show a problem (for example weight too high for a packet rate) mention it clearly and ask the branch to check; ` +
    `ask them to confirm or give the correct rate as per the Rate Card. Do NOT add a signature, "Regards" or my name (the mail client adds my signature). Do NOT mention AI, the CN Query tool or these instructions.${s.audExtra ? "\nExtra instructions from me: " + s.audExtra : ""}\n\n` +
    `Return JSON: {"body_html": "<p>...</p> (only p, br, b, ul, li, table tags)"}`;
}
function audTemplate(facts, req) {
  const li = f => `<ul><li><b>CN No.:</b> ${f.cn_no}</li><li><b>Total Weight:</b> ${f.total_weight_kg ?? "-"} KG</li><li><b>Total Packages:</b> ${f.packages ?? "-"}</li><li><b>Unit Type:</b> ${f.unit_type || "-"}</li><li><b>Rate Per Unit:</b> ₹${f.rate_per_unit ?? "-"}</li><li><b>Freight Amount:</b> ₹${f.freight_amount ?? "-"}</li></ul>`;
  return `<p>Dear Sir,</p><p>As per the Audit Team's observation${req ? " (" + req.replace(/[<>]/g, "") + ")" : ""}, please check the below-mentioned docket(s).</p><p><b>Docket Details:</b></p>${facts.map(li).join("")}` +
    `<p>Kindly check and confirm whether the freight rate has been applied correctly as per the applicable Rate Card. If it is incorrect, kindly advise the correct applicable rate so that the necessary correction can be made.</p><p>Your confirmation is required to resolve the Audit Team's query.</p>`;
}

// ------------------------------------------------------------------ reply
// Sender ID: "auto" = the identity that received the mail (To / Cc / Delivered-To), or the one picked in Options
async function audPickIdentity(header, msg, s) {
  const all = [];
  for (const a of await messenger.accounts.list(false)) for (const i of (a.identities || [])) if (i.email) all.push({ id: i.id, email: i.email.toLowerCase(), label: i.email });
  const pick = s.audSender || "auto";
  if (pick === "default") return null;
  if (pick !== "auto") { const f = all.find(x => x.id === pick); if (f) return { ...f, how: "Options me chuni hui ID" }; }
  const hv = k => [].concat((msg.headers || {})[k] || []).flatMap(audMails);
  const cands = [...(header.recipients || []).flatMap(audMails), ...(header.ccList || []).flatMap(audMails), ...(header.bccList || []).flatMap(audMails), ...hv("delivered-to"), ...hv("x-original-to"), ...hv("x-envelope-to")];
  for (const e of cands) { const f = all.find(x => x.email === e); if (f) return { ...f, how: "mail isi ID par aayi thi" }; }
  return null;
}

async function audSendReply(header, group, html, mode, selfSet, s, ident) {
  const to = group.to, cc = AUDC.uniq([...audMails(header.author), ...(header.recipients || []).flatMap(audMails), ...(header.ccList || []).flatMap(audMails), ...audMails(s.audAlwaysCc)])
    .filter(e => !to.includes(e) && !selfSet.has(e) && !/no-?reply/.test(e));
  let tab;
  if (ident) { try { tab = await messenger.compose.beginReply(header.id, "replyToAll", { identityId: ident.id }); } catch (e) { tab = null; } }
  if (!tab) tab = await messenger.compose.beginReply(header.id, "replyToAll");
  let usedId = null;
  if (ident) { // make sure the compose window really uses that ID (before the body is touched, because the signature follows the ID)
    try {
      let d0 = await messenger.compose.getComposeDetails(tab.id);
      if (d0 && d0.identityId !== ident.id) { await messenger.compose.setComposeDetails(tab.id, { identityId: ident.id }); await audSleep(500); }
    } catch (e) { /* checked again below */ }
  }
  let det = null;
  for (let i = 0; i < 6; i++) { det = await messenger.compose.getComposeDetails(tab.id); if (det && (det.body || det.plainTextBody)) break; await audSleep(300); }
  const ours = `<div>${html}</div><br>`;
  let patch;
  if (det && det.isPlainText) patch = { to, cc, plainTextBody: AUDC.htmlToText(ours).trim() + "\n\n" + (det.plainTextBody || "") };
  else {
    const body = (det && det.body) || "", m = /<body[^>]*>/i.exec(body);
    patch = { to, cc, body: m ? body.slice(0, m.index + m[0].length) + ours + body.slice(m.index + m[0].length) : ours + body };
  }
  await messenger.compose.setComposeDetails(tab.id, patch);
  let idOk = true;
  if (ident) {
    try { usedId = (await messenger.compose.getComposeDetails(tab.id)).identityId; } catch (e) { /* unknown */ }
    idOk = !usedId || usedId === ident.id;
    if (!idOk && mode === "auto") mode = "draft"; // never auto-send from an ID that was not asked for
  }
  if (mode === "auto") { await messenger.compose.sendMessage(tab.id, { mode: "sendNow" }); return { to, cc, sent: true, idOk }; }
  if (mode === "draft") {
    await messenger.compose.saveMessage(tab.id, { mode: "draft" });
    try { await messenger.windows.remove(tab.windowId); } catch (e) { try { await messenger.tabs.remove(tab.id); } catch (_) { /* leave it open */ } }
    return { to, cc, sent: false, drafted: true, idOk };
  }
  return { to, cc, sent: false, review: true, idOk }; // compose window stays open for review
}

// ------------------------------------------------------------------ main pipeline
const audInflight = new Set();
let audChain = Promise.resolve();
const audEnqueue = fn => (audChain = audChain.then(fn).catch(e => console.error("audit queue", e)));

async function audProcess(header, opts) {
  opts = opts || {};
  const s = await audSettings(), key = header.headerMessageId || String(header.id), notes = [];
  const d0 = await audData();
  if (!opts.force && d0.audDone && d0.audDone[key] && d0.audDone[key].status !== "no CN") return { skipped: "already processed" };
  const selfSet = await audSelfEmails(), author = audMails(header.author)[0] || "";
  if (selfSet.has(author)) { await audSkip(header, "mail aapki apni hai (from me)"); return { skipped: "mail is from me" }; }
  if (!opts.force && s.audSenders && !audSenderOk(header.author, s.audSenders)) {
    await audSkip(header, `sender "${header.author}" Allowed senders (${s.audSenders}) se match nahi hua - Options me Allowed senders badlo ya khali chhodo`);
    return { skipped: "sender does not match the allowed Bill Audit senders" };
  }
  const hourAgo = Date.now() - 3600e3, sentLog = (d0.audSent || []).filter(t => t > hourAgo);
  if (!opts.force && sentLog.length >= Number(s.audMaxPerHour || 20)) { await audSkip(header, "hourly limit poori (" + sentLog.length + ") - agle ghante process hogi"); return { skipped: "hourly limit reached - will retry later", retry: true }; }
  const markDone = async status => { const d = await audData(), done = { ...(d.audDone || {}) }; done[key] = { t: Date.now(), status }; const cut = Date.now() - 30 * 86400e3; for (const k of Object.keys(done)) if (done[k].t < cut) delete done[k]; await messenger.storage.local.set({ audDone: done, audSent: [...sentLog, Date.now()] }); };

  const msg = await audRead(header.id);
  const idx = await audIndex();
  let ident = null;
  try { ident = await audPickIdentity(header, msg, s); } catch (e) { notes.push("Sender ID check fail: " + e.message); }
  notes.push(ident ? `Reply ID: ${ident.label} (${ident.how})` : "Reply ID: Thunderbird ka default (is mail ke recipients me koi apni ID nahi mili)");
  // 1) Gemini reads the mail -> CN numbers
  let ext = null, model = "";
  try { const r = await audGenJson(AUD_SYS_EXTRACT, audExtractPrompt(header, msg.text)); ext = r.json; model = r.model; }
  catch (e) { if (e.fatal) throw e; notes.push("Gemini extract failed: " + e.message); }
  // the "CN NO" column of the mail's table is the most reliable; Gemini and regex are fallbacks
  const rows = AUDC.cnRows(msg.html);
  let cns = rows.map(r => r.cn);
  if (cns.length) notes.push("CN mail ki table se mila");
  else cns = AUDC.uniq(((ext && ext.cn_numbers) || []).map(x => String(x).replace(/\D/g, "")).filter(x => x.length >= 5 && new RegExp("(?<!\\d)" + x + "(?!\\d)").test(msg.text)));
  if (!cns.length) { cns = AUDC.cnFromText(msg.text); if (cns.length) notes.push("CN regex se mila"); }
  if (cns.length > 8) notes.push("sirf pehle 8 CN liye, baaki: " + cns.slice(8).join(", "));
  cns = cns.slice(0, 8);
  if (!cns.length) { const out = { status: "no CN found", notes }; await audLog({ subject: header.subject, from: header.author, ...out }); if (!opts.dry) await markDone("no CN (v2)"); return out; }
  // 2) CN Query + recipients, grouped by who gets the mail
  const groups = new Map(), failed = [];
  for (const cn of cns) {
    let r;
    try { r = await cnFetch(cn, false); } catch (e) { r = { error: e.message }; }
    let data = r && r.data, fromMail = false;
    const row = rows.find(x => x.cn === cn);
    if (!data) {
      const why = (r && r.error) || "CN query failed";
      if (!row || !row.data.RATE || (r && r.code === 401)) { failed.push(cn + ": " + why); continue; }
      data = audFromRow(row.data); fromMail = true;
      notes.push(`CN ${cn}: CN Query fail (${why}), data mail ki table se liya`);
    }
    const ro = { empEmail: s.audEmpEmail, branchEmail: s.audBranchEmail, pdaToo: s.audPdaToo, staffRe: s.audStaffRe, fallbackAll: s.audFallbackAll, maxTo: s.audMaxTo };
    let rec = AUDC.resolveRecipients(idx, data.main || {}, ro);
    if (!rec.to.length && row) { // CN Query gave no e-mail: try the EMP_CODE / branch written in the mail's table
      const emp = row.data.EMPCODE || "", br = row.data.ENTERBRANCHNO || "";
      const alt = AUDC.resolveRecipients(idx, { enterDateInfo: emp, source: br }, ro);
      alt.trace = [...rec.trace, `Mail ki table se EMP ${emp || "-"}, branch ${br || "-"}`, ...alt.trace];
      rec = alt;
      if (rec.to.length) fromMail = true;
    }
    const gk = rec.to.slice().sort().join(",") || "none:" + cn;
    if (!groups.has(gk)) groups.set(gk, { to: rec.to, facts: [], trace: [] });
    const g = groups.get(gk); g.facts.push(audFacts(cn, data)); if (fromMail) g.fromMail = true; g.trace.push(`CN ${cn}: ` + rec.trace.join(" | "));
  }
  if (failed.length) notes.push("CN query failed: " + failed.join("; "));
  if (!groups.size) { const out = { status: "CN query failed", notes, cns }; await audLog({ subject: header.subject, from: header.author, ...out }); return out; }
  if (!idx.byEmp.size && !idx.byBranch.size) notes.push("Network directory upload nahi hai (Options me directory.xlsx daalo)");
  const examples = await audExamples(header, s);
  const results = [];
  for (const g of groups.values()) {
    const entry = { cns: g.facts.map(f => f.cn_no), to: g.to, trace: g.trace };
    let html = "", usedTemplate = false, mode = opts.mode || s.audMode;
    if (g.fromMail && mode === "auto") mode = "draft"; // never auto-send on mail-only data
    if (!g.to.length && mode === "auto") mode = "draft"; // no address: keep the reply as a draft
    try {
      const r = await audGenJson("You write short, polite business e-mails for an Indian logistics company, exactly in the style of the user's earlier replies. Answer ONLY with JSON.", audComposePrompt(header, msg.text, g, examples, s, ext && ext.party, ext && ext.audit_request), { temperature: 0.4 });
      html = AUDC.sanitizeHtml(String(r.json.body_html || ""), DOMParser); model = r.model;
    } catch (e) { if (e.fatal) throw e; notes.push("Gemini compose failed: " + e.message); }
    if (!html || html.length < 40) { html = audTemplate(g.facts, ext && ext.audit_request); usedTemplate = true; if (mode === "auto") mode = "draft"; }
    try {
      const sent = await audSendReply(header, g, html, mode, selfSet, s, ident);
      if (sent.idOk === false) notes.push(`Thunderbird ne ID ${ident.label} set nahi hone di - reply draft me rakhi hai, sender check kar lo`);
      Object.assign(entry, sent, { status: sent.sent ? "sent" : (sent.drafted ? "draft saved" : "review window opened") + (g.to.length ? "" : " (TO khali - email nahi mili)"), model, usedTemplate });
    } catch (e) { entry.status = "reply failed: " + e.message; }
    results.push(entry);
  }
  const ok = results.some(r => /sent|draft|review/.test(r.status));
  const out = { status: ok ? "done" : "failed", notes, results };
  await audLog({ subject: header.subject, from: header.author, cns, ...out });
  if (!opts.dry && ok) await markDone(results.map(r => r.status).join(", "));
  if (ok && typeof notify === "function") notify("Bill Audit reply", results.map(r => `${(r.cns || []).join(",")}: ${r.status}`).join("\n").slice(0, 200));
  return out;
}

// folderId needs Thunderbird 121+; older versions take the folder object
const audQuery = (f, extra) => (f.id ? { folderId: f.id, ...extra } : { folder: f, ...extra });
async function audPoll() {
  const s = await audSettings(), st = { t: Date.now(), folders: [], found: 0, queued: 0, readOld: 0, done: 0 };
  const finish = async (extra) => {
    Object.assign(st, extra || {});
    st.summary = st.note || `folder: ${st.folders.join(", ") || "-"} | mails (7 din): ${st.found} | queue me: ${st.queued} | pehle se done: ${st.done} | purani read mails (ON se pehle): ${st.readOld}`;
    await messenger.storage.local.set({ audLastPoll: st });
    return st;
  };
  if (!s.audEnabled) return finish({ skipped: "disabled", note: "Bill Audit auto-reply OFF hai (Options me ON karo)" });
  if (!s.audGeminiKey) return finish({ skipped: "no key", note: "Gemini API key nahi daali" });
  const folders = (await audAllFolders()).filter(f => audFolderMatch(f, s));
  st.folders = folders.map(f => f.name);
  if (!folders.length) return finish({ note: "Select kiya hua folder mila hi nahi - Options me folder dobara tick karo (Folders list refresh)" });
  const since = Date.now() - 7 * 86400e3;
  for (const f of folders) {
    let res;
    try { res = await messenger.messages.query(audQuery(f, { fromDate: new Date(since), messagesPerPage: 100, autoPaginationTimeout: 800 })); }
    catch (e) { try { res = await messenger.messages.query({ folder: f, fromDate: new Date(since) }); } catch (e2) { await audLog({ status: "error: folder " + f.name + " ki mails nahi padh paya: " + e2.message }); continue; } }
    const list = (res.messages || []).sort((a, b) => new Date(a.date) - new Date(b.date));
    st.found += list.length;
    for (const m of list) {
      // unread mails are always pending work; read mails only if they arrived after ON was switched on
      if (!(m.read === false || new Date(m.date).getTime() >= (s.audSince || 0))) { st.readOld++; continue; }
      const d = await audData();
      const prev = (d.audDone || {})[m.headerMessageId || String(m.id)];
      if (prev && prev.status !== "no CN") { st.done++; continue; }
      if (audInflight.has(m.id)) continue;
      audInflight.add(m.id); st.queued++;
      audEnqueue(async () => { try { await audProcess(m); } catch (e) { await audLog({ subject: m.subject, from: m.author, status: "error: " + e.message }); if (typeof notify === "function") notify("Bill Audit error", e.message.slice(0, 180)); } finally { audInflight.delete(m.id); } });
    }
  }
  return finish();
}

async function audHandle(msg) {
  try {
    switch (msg.type) {
      case "aud-status": {
        const s = await audSettings(), d = await audData();
        return { enabled: s.audEnabled, mode: s.audMode, hasKey: !!s.audGeminiKey, models: (d.audModels || []).map(m => ({ name: m.name, blockedUntil: (d.audBlocked || {})[m.name] > Date.now() ? d.audBlocked[m.name] : 0 })), modelsAt: d.audModelsAt,
          counts: { emps: d.auditDir ? d.auditDir.emps.length : 0, pda: d.auditDir ? d.auditDir.pda.length : 0, tree: d.auditTree ? d.auditTree.rows.length : 0 }, dirUpdated: d.auditDir && d.auditDir.updated, treeUpdated: d.auditTree && d.auditTree.updated, log: (d.audLog || []).slice(0, 25), lastPoll: d.audLastPoll };
      }
      case "aud-folders": {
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
      case "aud-refresh-models": { await messenger.storage.local.set({ audBlocked: {} }); const m = await audModels(true); return { count: m.length, first: m.slice(0, 3).map(x => x.name) }; }
      case "aud-poll": return await audPoll();
      case "aud-test": {
        let id = msg.messageId;
        if (!id) { const t = await messenger.mailTabs.query({ active: true, currentWindow: true }); const m = t[0] && await messenger.messageDisplay.getDisplayedMessage(t[0].id); id = m && m.id; }
        if (!id) return { error: "Koi mail select / open nahi hai - pehle ek Bill Audit mail kholo" };
        const header = await messenger.messages.get(id);
        return await audProcess(header, { force: true, mode: "review", dry: true });
      }
    }
  } catch (e) { return { error: e.message || String(e) }; }
  return undefined;
}

// triggers: new mail event + a 2-minute safety poll
try {
  if (messenger.messages.onNewMailReceived) {
    messenger.messages.onNewMailReceived.addListener(async (folder, list) => {
      const s = await audSettings();
      if (!s.audEnabled || !audFolderMatch(folder, s)) return;
      audPoll();
    });
  }
  messenger.alarms.create("omAuditPoll", { delayInMinutes: 1, periodInMinutes: 2 });
  messenger.alarms.onAlarm.addListener(a => { if (a.name === "omAuditPoll") audPoll(); });
} catch (e) { console.error("Bill audit triggers not registered:", e); }
