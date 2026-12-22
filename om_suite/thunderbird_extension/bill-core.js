/* Bill Mail - purani mails se To / CC (pure logic, no WebExtension calls).
   Used by the background page (bill-bg.js) and by the Node tests (tests/js/bill_core.test.js).

   Idea: the user keeps the bill mails he already sent in ONE Thunderbird folder. For a new bill mail of branch 2605 we find the
   3-4 newest old mails of that branch in that folder and keep To / CC "according to them": an address stays if it was on at least
   `minAgree` of those mails (a one-off person who was on only one old mail is dropped). Display names are kept as they were. */
var BILLC = (function () {
  const norm = v => String(v == null ? "" : v).toLowerCase().replace(/\s+/g, " ").trim();
  const alnum = v => norm(v).replace(/[^a-z0-9]/g, "");
  const ADDR_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

  // "A, B <b@x.in>" -> ["A", "B <b@x.in>"]   (commas inside quotes / <> do not split)
  function splitAddrs(s) {
    const out = []; let cur = "", q = false, a = false;
    for (const ch of String(s || "")) {
      if (ch === '"') q = !q; else if (!q && ch === "<") a = true; else if (!q && ch === ">") a = false;
      if (ch === "," && !q && !a) { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur);
    return out.map(x => x.trim()).filter(Boolean);
  }

  // header values / recipient strings -> [{addr, disp}]   disp = 'Name <addr>' (name kept as it was) or just 'addr'
  function parseAddrs(list) {
    const out = [];
    for (const raw of (Array.isArray(list) ? list : [list])) {
      for (const part of splitAddrs(raw)) {
        const m = part.match(ADDR_RE);
        if (!m) continue;
        const addr = m[0].toLowerCase();
        const name = part.replace(/<[^>]*>/g, "").replace(/^[\s"']+|[\s"']+$/g, "").replace(new RegExp(m[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "").trim();
        const q = /[",;<>@]/.test(name) ? `"${name.replace(/"/g, "'")}"` : name;
        out.push({ addr, disp: name ? `${q} <${addr}>` : addr });
      }
    }
    return out;
  }
  const dispOf = list => parseAddrs(list).map(x => x.disp);
  const addrOf = s => (parseAddrs([s])[0] || {}).addr || "";

  // "SCM Retail Express:-Bill No.- 130726201092 Auto Generated Freight Bill For The M/S:-ACME LTD" -> {bill, party}
  function parseSubject(subject) {
    const s = String(subject || "");
    const bill = (s.match(/bill\s*no\.?\s*[-:]*\s*(\d{6,})/i) || [])[1] || "";
    const party = ((s.match(/\bm\s*\/\s*s\s*[:\-\s]*(.+)$/i) || [])[1] || "").trim();
    return { bill, party, isBillMail: /auto generated freight bill|scm retail express/i.test(s) || !!bill };
  }

  // bill number = <branch code><2 digit year><6 digit running no>:  1307 26 201092.  3-digit codes ("301") are 11 digits long.
  function billBelongsToBranch(bill, code) {
    const b = String(bill || "").replace(/\D/g, ""), c = String(code || "").replace(/\D/g, "");
    if (!b || !c) return false;
    if (c.length >= 4) return b.startsWith(c);
    return (b.startsWith(c) && b.length === c.length + 8) || b.startsWith(c.padStart(4, "0"));
  }

  function sameParty(a, b) {
    const x = alnum(a), y = alnum(b);
    return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x))));
  }

  // ctx = {branch_code, branch_name, party_names[], bill_nos[]}   msg = {subject, body?}
  function scoreOld(msg, ctx) {
    ctx = ctx || {};
    const subject = String(msg.subject || ""), p = parseSubject(subject), ev = {};
    let score = 0;
    if (p.bill && billBelongsToBranch(p.bill, ctx.branch_code)) { score += 50; ev.branch_bill = true; }
    else if (msg.body && ctx.branch_code) {
      const rx = new RegExp("(^|[^0-9])" + String(ctx.branch_code).replace(/\D/g, "") + "([^0-9]|$)");
      if (rx.test(msg.body) && p.isBillMail) { score += 40; ev.body_code = true; }
    }
    if (p.party && (ctx.party_names || []).some(n => sameParty(n, p.party))) { score += 25; ev.party = true; }
    if (p.isBillMail) score += 10;
    const bn = norm(ctx.branch_name);
    if (bn && bn.length > 3 && (norm(subject).includes(bn) || norm(msg.body).includes(bn))) { score += 5; ev.branch_name = true; }
    if (p.bill && (ctx.bill_nos || []).map(String).includes(p.bill)) ev.same_bill = true;
    return { score, evidence: ev };
  }
  const MIN_SCORE = 50;     // = "this old mail is of the same branch"

  // newest first, best score first inside the same day is NOT needed: same-branch mails are equal, recency decides
  function pickTop(cands, n) {
    return cands.filter(c => c.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score || new Date(b.date || 0) - new Date(a.date || 0))
      .slice(0, Math.max(1, n || 4))
      .sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  }

  // matched = [{to:[...], cc:[...]}] (newest first). Address stays when it was on >= need of them.
  function consensus(matched, minAgree) {
    const found = matched.length, need = Math.max(1, Math.min(Number(minAgree) || 2, found));
    const stat = new Map();
    matched.forEach((m, i) => {
      const seen = new Set();
      for (const [list, kind] of [[m.to, "to"], [m.cc, "cc"]]) {
        for (const x of parseAddrs(list || [])) {
          if (seen.has(x.addr)) continue;                     // To wins when an old mail had it in both
          seen.add(x.addr);
          const s = stat.get(x.addr) || { addr: x.addr, disp: x.disp, to: 0, cc: 0, n: 0, order: stat.size };
          s[kind]++; s.n++;
          if (x.disp.includes("<") && !s.disp.includes("<")) s.disp = x.disp;
          stat.set(x.addr, s);
        }
      }
    });
    const keep = [...stat.values()].filter(s => s.n >= need).sort((a, b) => a.order - b.order);
    let to = keep.filter(s => s.to >= s.cc).map(s => s.disp), cc = keep.filter(s => s.to < s.cc).map(s => s.disp);
    let note = "";
    if (!to.length && found) {                                // nobody agreed on a To: fall back to the newest old mail as it was
      to = dispOf(matched[0].to || []); cc = dispOf(matched[0].cc || []);
      note = "Purani mails ke To me common log nahi the - sabse nayi mail ki list li.";
    }
    const inTo = new Set(to.map(addrOf));
    cc = cc.filter(x => !inTo.has(addrOf(x)));
    const dropped = [...stat.values()].filter(s => s.n < need).map(s => ({ addr: s.addr, n: s.n }));
    return { to, cc, need, found, dropped, note };
  }

  // keep the app's own recipients as well (optional): addresses not already present are appended
  function mergeApp(res, app) {
    const have = new Set([...res.to, ...res.cc].map(addrOf));
    const to = res.to.slice(), cc = res.cc.slice();
    for (const x of parseAddrs((app && app.to) || [])) if (!have.has(x.addr)) { have.add(x.addr); to.push(x.disp); }
    for (const x of parseAddrs((app && app.cc) || [])) if (!have.has(x.addr)) { have.add(x.addr); cc.push(x.disp); }
    return { ...res, to, cc };
  }

  return { norm, parseAddrs, dispOf, addrOf, parseSubject, billBelongsToBranch, sameParty, scoreOld, pickTop, consensus, mergeApp, MIN_SCORE };
})();
if (typeof module !== "undefined" && module.exports) module.exports = BILLC;
