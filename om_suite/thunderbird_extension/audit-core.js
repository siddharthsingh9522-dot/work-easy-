/* Bill Audit auto-reply - pure logic (no WebExtension calls): directory/branch parsing, recipients, Gemini model ranking, prompts.
   Used by the background page (audit-bg.js), the options page and the tests. */
var AUDC = (function () {
  const clean = v => v == null ? "" : String(v).replace(/\u00a0/g, " ").trim();
  // "shubham. kumbhar@x" (stray space after a dot) must not turn into "kumbhar@x"
  const mailsOf = v => (clean(v).replace(/(^|[\s\/,;&])([A-Za-z0-9_-]+)\.\s+(?=[A-Za-z0-9._-]+@)/g, "$1$2.").match(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map(x => x.toLowerCase());
  const codeStr = v => { const s = clean(v); return /^\d+(\.0+)?$/.test(s) ? s.replace(/\.0+$/, "") : s; };
  const uniq = a => [...new Set(a)];

  // ------------------------------------------------------------------ spreadsheets
  function sheetRows(XLSX, ws, maxCol) {
    let last = 0;
    for (const k in ws) { if (k.charCodeAt(0) === 33) continue; const r = XLSX.utils.decode_cell(k).r; if (r > last) last = r; }
    return XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true, range: { s: { r: 0, c: 0 }, e: { r: last, c: maxCol } } });
  }

  // Network directory: every sheet that has an e-mail column. Branch rows carry the branch code, the staff rows below
  // them (blank branch cell) belong to that branch. The "PDA" sheet is parsed separately.
  function parseDirectory(XLSX, wb) {
    const emps = [], pda = [];
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      if (!ws || !ws["!ref"]) continue;
      const rows = sheetRows(XLSX, ws, 14);
      let h = rows.slice(0, 8).findIndex(r => r.some(c => /^PDA\s*CODE$/i.test(clean(c))));
      if (h >= 0) {
        const hdr = rows[h].map(c => clean(c).toUpperCase()), col = t => hdr.indexOf(t);
        const ix = { code: col("PDA CODE"), name: col("PDA NAME"), phone: col("PHONE"), mail: col("PDA EMAIL"), status: col("STATUS"), loc: col("PDA LOCATION"), ctrl: col("CONTROLLING BRANCH"), state: col("STATE"), zone: col("ZONE"), cat: col("CATEGORY") };
        for (let i = h + 1; i < rows.length; i++) {
          const r = rows[i], code = codeStr(r[ix.code]);
          if (!code) continue;
          pda.push([code, clean(r[ix.name]), mailsOf(r[ix.mail]).join(","), clean(r[ix.phone]), clean(r[ix.loc]), clean(r[ix.ctrl]), clean(r[ix.state]), clean(r[ix.zone]), clean(r[ix.status]), clean(r[ix.cat])]);
        }
        continue;
      }
      h = rows.slice(0, 8).findIndex(r => r.some(c => /E[\s\-\u2013]*MAIL/i.test(clean(c))));
      if (h < 0) continue;
      const hdr = rows[h].map(clean), col = re => hdr.findIndex(c => re.test(c));
      const cMail = col(/E[\s\-\u2013]*MAIL/i), cEmp = col(/EMP/i), cCode = col(/BRANCH\s*CODE/i);
      let cName = col(/^(OFFICIAL|EMPLOYEES?\s*NAME|NAME)$/i);
      if (cName < 0) cName = hdr.findIndex(c => /OFFICIAL|NAME/i.test(c) && !/BRANCH|STATE/i.test(c));
      let cDes = col(/DESIGNATION/i); if (cDes < 0) cDes = col(/DEPT|DEPARTMENT/i);
      if (cMail < 0) continue;
      let bc = "", bn = "";
      for (let i = h + 1; i < rows.length; i++) {
        const r = rows[i], code = cCode >= 0 ? codeStr(r[cCode]) : "";
        if (code) { bc = code; bn = clean(r[0]) || bn; }
        const nm = cName >= 0 ? clean(r[cName]) : "", em = mailsOf(r[cMail]);
        if (!em.length && !nm) continue;
        emps.push([cEmp >= 0 ? codeStr(r[cEmp]) : "", nm, cDes >= 0 ? clean(r[cDes]) : "", em.join(","), bc, bn, name]);
      }
    }
    return { emps, pda };
  }

  // branch_find.xlsx: BRANCH_CODE, BRANCH_NAME, CONTROLLING_BRANCH
  function parseTree(XLSX, wb) {
    const out = [];
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name]; if (!ws || !ws["!ref"]) continue;
      const rows = sheetRows(XLSX, ws, 5);
      const h = rows.slice(0, 5).findIndex(r => r.some(c => /CONTROL/i.test(clean(c))));
      if (h < 0) continue;
      const hdr = rows[h].map(clean), cC = hdr.findIndex(c => /CONTROL/i.test(c)), cB = hdr.findIndex(c => /BRANCH.?CODE/i.test(c)), cN = hdr.findIndex(c => /NAME/i.test(c));
      for (let i = h + 1; i < rows.length; i++) { const code = codeStr(rows[i][cB < 0 ? 0 : cB]); if (code) out.push([code, clean(rows[i][cN < 0 ? 1 : cN]), codeStr(rows[i][cC])]); }
    }
    return out;
  }

  function buildIndex(emps, pda, tree) {
    const I = { byEmp: new Map(), byBranch: new Map(), pda: new Map(), parent: new Map(), bname: new Map(), byEmail: new Map() };
    for (const [emp, name, desig, mail, branch, bname] of (emps || [])) {
      const codes = String(branch || "").split(/\s*[\/&,]\s*/).filter(Boolean); // "3407/3406", "511&504"
      const rec = { emp, name, desig, emails: mail ? mail.split(",") : [], branch: codes[0] || "", bname };
      if (emp) { const k = emp.toUpperCase(), cur = I.byEmp.get(k); if (!cur || (!cur.emails.length && rec.emails.length)) I.byEmp.set(k, rec); }
      for (const b of codes) { if (!I.byBranch.has(b)) I.byBranch.set(b, []); I.byBranch.get(b).push(rec); }
      for (const e of rec.emails) if (!I.byEmail.has(e)) I.byEmail.set(e, rec);
    }
    for (const p of (pda || [])) I.pda.set(p[0], { code: p[0], name: p[1], emails: p[2] ? p[2].split(",") : [], phone: p[3], loc: p[4], ctrlName: p[5], state: p[6], zone: p[7], status: p[8], cat: p[9] });
    // controlling branch from the PDA sheet itself; branch_find.xlsx (below) overrides it
    for (const p of (pda || [])) { const c = leadCode(p[5]); if (c) I.parent.set(p[0], c); }
    for (const [c, n, ctrl] of (tree || [])) { if (ctrl) I.parent.set(c, ctrl); if (n) I.bname.set(c, n); }
    return I;
  }

  // ------------------------------------------------------------------ recipients
  const leadCode = s => { const m = /^\s*(\d{2,6})\b/.exec(String(s || "")); return m ? m[1] : ""; };
  const PDA_RE = /(?:^RETAIL[\s-])|(?:\b(?:PDA|PD|BA|BC|RP)\b[\s\d.\-]*(?:-[A-Z .&']*)?$)/i;
  const parseKv = txt => { const m = new Map(); String(txt || "").split(/\n/).forEach(l => { const i = l.indexOf("="); if (i > 0) m.set(l.slice(0, i).trim().toUpperCase(), l.slice(i + 1).trim()); }); return m; };

  // CN "Enter By" (emp code, or a branch / PDA code) -> who + which branch -> booking staff (or the controlling branch's staff for PDA bookings)
  function resolveRecipients(I, main, o) {
    o = o || {};
    const trace = [], eb = clean(String(main.enterDateInfo || "").split(",")[0]), src = leadCode(main.source);
    const empMap = parseKv(o.empEmail), brMap = parseKv(o.branchEmail);
    let person = null, branch = "";
    if (eb && I.byEmp.has(eb.toUpperCase())) {
      person = I.byEmp.get(eb.toUpperCase()); branch = person.branch;
      trace.push(`Enter By ${eb} = ${person.name} (${person.desig || "-"}), branch ${branch || "?"}`);
    } else if (eb && (I.byBranch.has(eb) || I.parent.has(eb) || I.pda.has(eb))) {
      branch = eb; trace.push(`Enter By ${eb} ek branch / PDA code hai`);
    } else if (eb) trace.push(`Enter By ${eb} directory me nahi mila`);
    if (!branch && src) { branch = src; trace.push(`Source branch ${src} se aage badha`); }
    // Only a PDA / BA / BC / RP (booking-agent) branch hands over to its controlling branch; a normal branch keeps its own staff.
    const bnameOf = c => I.bname.get(c) || (I.pda.get(c) || {}).name || ((I.byBranch.get(c) || [])[0] || {}).bname || "";
    const isPda = c => I.pda.has(c) || PDA_RE.test(bnameOf(c));
    let target = branch, ctrl = "";
    for (let hop = 0; target && hop < 3 && isPda(target) && I.parent.get(target) && I.parent.get(target) !== target; hop++) {
      ctrl = I.parent.get(target);
      trace.push(`${target} (${bnameOf(target) || "PDA"}) PDA hai, controlling branch ${ctrl} (${bnameOf(ctrl) || "-"})`);
      target = ctrl;
    }
    const to = [], add = (list, why) => { for (const e of list) if (e && !to.includes(e)) to.push(e); if (list.length) trace.push(why); };
    if (eb && empMap.has(eb.toUpperCase())) add(empMap.get(eb.toUpperCase()).split(/[,;\s]+/).filter(x => x.includes("@")).map(x => x.toLowerCase()), `Enter By ${eb} ka email (manual list)`);
    if (person) add(person.emails, `CN feed karne wale (${person.name}) ko TO me`);
    if (o.pdaToo && branch && I.pda.get(branch)) add(I.pda.get(branch).emails, `PDA ${branch} ka apna email`);
    const staff = (I.byBranch.get(target) || []).filter(r => r.emails.length);
    const re = new RegExp(o.staffRe || "booking", "i");
    let pick = staff.filter(r => re.test(r.desig));
    if (pick.length) trace.push(`Branch ${target} ke ${pick.length} booking wale`);
    else if (o.fallbackAll !== false && staff.length) {
      const pr = r => /in-?\s?charge|manager|ops|operation/i.test(r.desig) ? 0 : 1;
      pick = [...staff].sort((a, b) => pr(a) - pr(b)).slice(0, 3);
      trace.push(`Branch ${target} me booking designation nahi mila, ${pick.length} staff liye`);
    }
    for (const r of pick) add(r.emails, "");
    if (target && brMap.has(target.toUpperCase())) add(brMap.get(target.toUpperCase()).split(/[,;\s]+/).filter(x => x.includes("@")).map(x => x.toLowerCase()), `Branch ${target} ka email (manual list)`);
    return { to: to.slice(0, Number(o.maxTo) || 8), trace: trace.filter(Boolean), person, branch, target, ctrl, enterBy: eb };
  }

  // ------------------------------------------------------------------ mail text helpers
  function htmlToText(h) {
    return String(h || "").replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<li[^>]*>/gi, "\n- ").replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/li>|<\/h\d>/gi, "\n").replace(/<\/t[dh]>/gi, "\t")
      .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }
  // reply text without the quoted original and the signature
  function stripQuote(t) {
    const lines = String(t || "").replace(/\r/g, "").split("\n"), out = [];
    for (const l of lines) {
      if (/^\s*(On .{5,200}wrote:|-{2,}\s*Original Message\s*-{2,}|From:\s.+@.+|Le .+ a écrit)\s*$/i.test(l) || /^\s*>/.test(l) || /^-- ?$/.test(l)) break;
      out.push(l);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  // text of my own reply taken from its HTML part (bullet lists stay readable), quoted original / cite line / signature removed
  function replyTextFromHtml(h) {
    const x = String(h || "").replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "").replace(/<div class="moz-cite-prefix"[\s\S]*?<\/div>/gi, "").replace(/<div class="moz-signature"[\s\S]*?<\/div>/gi, "").replace(/<pre class="moz-signature"[\s\S]*?<\/pre>/gi, "");
    return htmlToText(x).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  // CN numbers by table column: find the "CN NO" header, then read that column in every row below it (any length 5-15)
  const CN_HEAD = /^(CN|CNOTE|DOCKET|GR|LR|CONSIGNMENT)(NO|NUM|NUMBER)$|^CN$/;
  const headKey = s => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const cellText = h => htmlToText(h.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))).replace(/\s+/g, " ").trim();
  function cnRows(html) {
    const out = [], seen = new Set();
    for (const table of String(html || "").split(/<\/table\s*>/i)) {
      let head = null, col = -1;
      for (const tr of table.split(/<tr\b/i).slice(1)) {
        const cells = [];
        for (const seg of tr.split(/<\/tr\s*>/i)[0].split(/<t[dh]\b/i).slice(1)) {
          const gt = seg.indexOf(">"), span = Number((/colspan\s*=\s*["']?(\d+)/i.exec(seg.slice(0, gt)) || [])[1]) || 1;
          cells.push(cellText(seg.slice(gt + 1).split(/<\/t[dh]\s*>/i)[0]));
          for (let i = 1; i < span; i++) cells.push("");
        }
        const keys = cells.map(headKey), i = keys.findIndex(k => CN_HEAD.test(k));
        if (i >= 0) { head = keys; col = i; continue; }
        if (!head) continue;
        const cn = (cells[col] || "").replace(/\s/g, "");
        if (!/^\d{5,15}$/.test(cn) || seen.has(cn)) continue;
        seen.add(cn);
        const data = {};
        head.forEach((k, n) => { if (k) data[k] = cells[n] || ""; });
        out.push({ cn, data });
      }
    }
    return out;
  }
  // plain-text fallback: "<CN NO> <CN DATE> <PART-LOAD|FULL-LOAD>" or "CN No: <number>"
  function cnFromText(t) {
    const out = [], s = String(t || "");
    let m, re = /(?:^|[^\d])(\d{5,15})[\s*]+\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}[\s*]+(?:[A-Za-z]+[ -]?)?LOAD/gi;
    while ((m = re.exec(s))) out.push(m[1]);
    re = /\bCN\s*(?:NO\.?|NUMBER)?\s*[:\-]?\s*(\d{5,15})\b/gi;
    while ((m = re.exec(s))) out.push(m[1]);
    return uniq(out);
  }

  // ------------------------------------------------------------------ Gemini model list
  // Text models only; newest first inside a family (flash > flash-lite > pro). "*-latest" aliases first so brand-new models are picked up automatically.
  function modelRank(name) {
    const n = String(name || "").replace(/^models\//, "");
    if (!/^gemini-/.test(n)) return null;
    if (/embedding|imagen|veo|tts|audio|live|image|aqa|robotics|computer-use|vision|learnlm|dialog|-exp-?\d|thinking-exp/.test(n)) return null;
    const fam = /flash-lite|flashlite/.test(n) ? 1 : /flash/.test(n) ? 0 : /pro/.test(n) ? 2 : 3;
    const vm = /gemini-(\d+(?:\.\d+)?)/.exec(n), ver = vm ? parseFloat(vm[1]) : 0;
    const latest = /-latest$/.test(n), pre = /preview|exp/.test(n) ? 10 : 0;
    if (latest) return fam <= 1 ? fam * 10 - 10000 : 1000 + fam * 1000 - 990;
    return 1000 + fam * 1000 - ver * 10 + pre;
  }
  function rankModels(list) {
    return (list || []).filter(m => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent"))
      .map(m => ({ name: String(m.name).replace(/^models\//, ""), rank: modelRank(m.name), display: m.displayName || "" }))
      .filter(m => m.rank !== null).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  }
  // what to do after an API error: {fatal} for key problems, {until} = timestamp until which the model is skipped
  function classifyError(status, text, now) {
    now = now || Date.now();
    const body = String(text || "");
    if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(body)) return { fatal: "Gemini API key galat hai" };
    if (status === 403 && /API key|PERMISSION_DENIED|disabled|not been used/i.test(body) && !/model/i.test(body)) return { fatal: "Gemini API key / permission galat hai: " + body.slice(0, 160) };
    if (status === 429) {
      const d = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
      if (/PerDay|per day|limit:\s*0\b/i.test(body)) return { until: now + 6 * 3600e3, why: "daily limit / no free quota" };
      return { until: now + Math.max(20, d ? Math.ceil(parseFloat(d[1])) + 2 : 65) * 1000, why: "rate limit" };
    }
    if (status === 404) return { until: now + 24 * 3600e3, why: "model not available" };
    if (status === 400 || status === 403) return { until: now + 3600e3, why: "model rejected the request" };
    return { until: now + 60e3, why: "server error " + status };
  }

  // ------------------------------------------------------------------ HTML sanitizer for the generated reply
  const OK_TAGS = new Set(["P", "BR", "B", "STRONG", "I", "EM", "U", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "DIV", "SPAN"]);
  function sanitizeHtml(html, DOMParserCtor) {
    const doc = new DOMParserCtor().parseFromString("<body>" + String(html || "") + "</body>", "text/html");
    (function walk(node) {
      for (const el of Array.from(node.children)) {
        walk(el);
        if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|LINK|META|FORM|INPUT|BUTTON)$/.test(el.tagName)) { el.remove(); continue; }
        if (!OK_TAGS.has(el.tagName)) { while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el); el.remove(); continue; }
        for (const a of Array.from(el.attributes)) el.removeAttribute(a.name);
        if (el.tagName === "TABLE") el.setAttribute("border", "1"), el.setAttribute("cellpadding", "4"), el.setAttribute("style", "border-collapse:collapse");
      }
    })(doc.body);
    return doc.body.innerHTML.trim();
  }
  function parseJson(text) {
    let t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try { return JSON.parse(t); } catch (e) { /* try to find an object */ }
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* fallthrough */ } }
    return null;
  }

  return { clean, mailsOf, codeStr, uniq, parseDirectory, parseTree, buildIndex, resolveRecipients, leadCode, htmlToText, replyTextFromHtml, stripQuote, cnRows, cnFromText, modelRank, rankModels, classifyError, sanitizeHtml, parseJson };
})();
