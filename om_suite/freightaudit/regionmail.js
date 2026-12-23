/* NEXUS Region Mail - core logic (no DOM). Works in browser (window.RM) and node (module.exports) for testing.
   1) parseDirectory  : OM Group directory xlsx rows -> people index (emp code, branch code)
   2) groupDockets    : audit results -> one group per branch (+ region)
   3) resolve         : CN_ENTER_BY emp codes + branch -> To / CC recipients
   4) buildMail       : HTML + plain-text mail (docket table built by code, intro text from Gemini or fallback) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RM = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  const up = v => String(v == null ? '' : v).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const nameKey = v => up(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
  function normCode(v) {
    let s = up(v);
    if (/^\d+(\.0+)?$/.test(s)) s = String(parseInt(s, 10));
    return s.toUpperCase();
  }
  const emailsOf = v => [...new Set((String(v == null ? '' : v).match(EMAIL_RE) || []).map(x => x.toLowerCase()))];
  const h = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cleanName = n => up(n).replace(/^(MR|MRS|MS|MISS|SHRI|SMT|DR)\s*\.?\s*/i, '').replace(/\s+/g, ' ');

  /* ---------- 1. DIRECTORY ---------- */
  // sheets: [{name, rows:[[cell,...],...]}]  (array-of-arrays, e.g. XLSX.utils.sheet_to_json(ws,{header:1}))
  function parseDirectory(sheets) {
    const people = [];
    for (const sh of sheets) {
      const rows = sh.rows || [];
      let hi = -1, cols = null;
      for (let i = 0; i < Math.min(rows.length, 12); i++) {
        const cells = (rows[i] || []).map(c => up(c).toUpperCase());
        const find = (re, not) => cells.findIndex(c => c && re.test(c) && !(not && not.test(c)));
        const cMail = find(/MAIL/), cEmp = find(/EMP\.?\s*(CODE|NO)/);
        if (cMail < 0 || cEmp < 0) continue;
        cols = {
          mail: cMail, emp: cEmp,
          des: find(/DESIG/),
          bcode: find(/BRANCH\s*CODE/),
          name: find(/NAME|OFFICIAL/, /BRANCH|PDA|STATE|EMP\.?\s*CODE/),
          br: find(/BRANCH|STATE/, /CODE/)
        };
        hi = i; break;
      }
      if (hi < 0) continue; // sheet without emp code + email (PDA, OM TRANS ...) is skipped
      let state = '', cur = null;
      for (let i = hi + 1; i < rows.length; i++) {
        const r = rows[i] || [];
        if (!r.some(c => c !== null && c !== undefined && up(c) !== '')) continue;
        const g = k => (k >= 0 ? r[k] : null);
        const brName = up(g(cols.br)), bCode = normCode(g(cols.bcode));
        const code = normCode(g(cols.emp)), name = up(g(cols.name)), des = up(g(cols.des));
        const filled = r.filter(c => c !== null && c !== undefined && up(c) !== '').length;
        if (filled === 1 && brName && !bCode) { state = brName; continue; } // "TELANGANA" style row
        if (bCode && /^\d+$/.test(bCode)) cur = { code: bCode, name: brName, state };
        if (code || name) {
          people.push({
            code, name, desig: des, emails: emailsOf(g(cols.mail)),
            branchCode: cur ? cur.code : '', branchName: cur ? cur.name : '', state: cur ? cur.state : state, sheet: sh.name
          });
        }
      }
    }
    return indexDirectory(people);
  }

  function indexDirectory(people) {
    const byCode = new Map(), byBranch = new Map(), nameToCode = new Map(), stateOf = new Map();
    for (const p of people) {
      if (p.code) {
        const old = byCode.get(p.code);
        if (!old || (!old.emails.length && p.emails.length)) byCode.set(p.code, p);
      }
      if (p.branchCode) {
        if (!byBranch.has(p.branchCode)) byBranch.set(p.branchCode, []);
        byBranch.get(p.branchCode).push(p);
        if (p.branchName && !nameToCode.has(nameKey(p.branchName))) nameToCode.set(nameKey(p.branchName), p.branchCode);
        if (p.state && !stateOf.has(p.branchCode)) stateOf.set(p.branchCode, p.state);
      }
    }
    return { people, byCode, byBranch, nameToCode, stateOf, count: people.length, branches: byBranch.size };
  }

  /* ---------- roles by designation ---------- */
  function roles(desig) {
    const d = up(desig).toUpperCase().replace(/[-–\/]/g, ' ').replace(/\s+/g, ' ');
    const area = /\bAREA\b/.test(d);
    const sales = /SALES|MKT|MARKETING|BDM|BUSINESS DEV/.test(d);
    const bm = !area && !sales && /(BRANCH|HUB)\s*MANAGER/.test(d);
    const bi = !area && (/BRANCH\s*(IN\s*CHARGE|INCHARGE)/.test(d) || /^(IN\s*CHARGE|INCHARGE)$/.test(d));
    const booking = /BOOKING/.test(d);
    const bookingIC = booking && /IN\s*CHARGE|INCHARGE|\bI C\b/.test(d);
    const mgr = !area && !sales && /MANAGER|IN\s*CHARGE|INCHARGE/.test(d);
    const areaMgr = area && /MANAGER/.test(d) && !/AUDITOR/.test(d);
    return { area, bm, bi, booking, bookingIC, mgr, areaMgr };
  }

  /* ---------- 2. GROUPING ---------- */
  function enterCode(raw, dir) {
    const s = up(raw);
    if (!s) return '';
    const n = normCode(s);
    if (dir && dir.byCode.has(n)) return n;
    for (const t of s.toUpperCase().match(/[A-Z]*\d{3,}/g) || []) {
      const k = normCode(t);
      if (!dir || dir.byCode.has(k)) return k;
    }
    return n;
  }

  const PRIO = { CRITICAL: 0, WARNING: 1, REVIEW: 2, OK: 3 };
  // audits: page audit objects. opts: {buckets:[...], getEnter(a)->raw, dir}
  function groupDockets(audits, opts) {
    const buckets = new Set(opts.buckets || ['CRITICAL']);
    const m = new Map();
    for (const a of audits) {
      if (!a.error || !buckets.has(a.bucket)) continue;
      const code = up(a.source) ? normCode(a.source) : '';
      const key = code ? 'C' + code : 'N' + nameKey(a.branch);
      let g = m.get(key);
      if (!g) { g = { key, branchCode: code, branchName: up(a.branch) === 'Not available' ? '' : up(a.branch), dockets: [], enterCodes: new Set(), zones: {} }; m.set(key, g); }
      const ec = enterCode(opts.getEnter ? opts.getEnter(a) : '', opts.dir);
      a.__enter = ec;
      if (ec) g.enterCodes.add(ec);
      g.dockets.push(a);
      const z = up(a.originZone);
      if (z && z !== '#N/A') g.zones[z] = (g.zones[z] || 0) + 1;
    }
    const out = [];
    for (const g of m.values()) {
      g.dockets.sort((x, y) => (PRIO[x.bucket] - PRIO[y.bucket]) || ((y.severe ? 1 : 0) - (x.severe ? 1 : 0)) || String(x.cn).localeCompare(String(y.cn)));
      const z = Object.entries(g.zones).sort((a, b) => b[1] - a[1])[0];
      g.region = z ? z[0] : '';
      out.push(g);
    }
    return out;
  }

  /* ---------- 3. RECIPIENTS ---------- */
  function resolve(dir, o) {
    const warnings = [], to = new Map(), cc = new Map();
    const add = (map, p, role) => {
      for (const e of p.emails) if (!map.has(e)) map.set(e, { email: e, name: cleanName(p.name), role, desig: p.desig, code: p.code });
    };
    let bcode = o.branchCode ? normCode(o.branchCode) : '';
    let ppl = bcode ? dir.byBranch.get(bcode) : null;
    if (!ppl && o.branchName) {
      const c = dir.nameToCode.get(nameKey(o.branchName));
      if (c) { bcode = c; ppl = dir.byBranch.get(c); }
    }
    // 1) who entered the CN (CN_ENTER_BY = emp code)
    const enterers = [];
    for (const c of o.enterCodes || []) {
      const p = dir.byCode.get(normCode(c));
      if (!p) { enterers.push({ code: c, found: false }); warnings.push(`CN_ENTER_BY ${c}: directory me nahi mila`); continue; }
      enterers.push({ code: c, found: true, name: cleanName(p.name), emails: p.emails });
      if (!p.emails.length) warnings.push(`${cleanName(p.name)} (${c}): directory me email nahi hai`);
      else add(to, p, 'Entered CN');
      if (!ppl && p.branchCode) { bcode = p.branchCode; ppl = dir.byBranch.get(bcode); }
    }
    if (!ppl) { warnings.push('Branch directory me nahi mili (branch code / naam match nahi hua)'); ppl = []; }
    const withMail = ppl.filter(p => p.emails.length);

    // 2) booking in-charge (or booking staff if no in-charge)
    const bk = withMail.filter(p => roles(p.desig).booking);
    const bkIC = bk.filter(p => roles(p.desig).bookingIC);
    (bkIC.length ? bkIC : bk).forEach(p => add(to, p, bkIC.length ? 'Booking in-charge' : 'Booking'));
    if (!bk.length) warnings.push('Booking in-charge / booking wala koi banda directory me nahi mila');

    // 3) their managers: Branch Manager + Branch In-charge  (AREA MANAGER never)
    const bms = withMail.filter(p => roles(p.desig).bm), bis = withMail.filter(p => roles(p.desig).bi);
    bms.forEach(p => add(cc, p, 'Branch Manager'));
    bis.forEach(p => add(cc, p, 'Branch In-charge'));
    if (!bms.length && !bis.length) {
      let fb = withMail.filter(p => roles(p.desig).mgr);
      if (!fb.length) fb = withMail.filter(p => !roles(p.desig).area).slice(0, 5);
      fb.forEach(p => add(cc, p, 'Branch contact (fallback)'));
      warnings.push('Branch Manager / Branch In-charge nahi mila' + (fb.length ? ' — branch ke available log CC me daale' : ''));
    }
    if (o.includeArea) withMail.filter(p => roles(p.desig).areaMgr).forEach(p => add(cc, p, 'Area Manager'));

    for (const e of to.keys()) cc.delete(e);
    return { to: [...to.values()], cc: [...cc.values()], enterers, warnings, branchCode: bcode, state: dir.stateOf.get(bcode) || '' };
  }

  /* ---------- 4. MAIL TEXT ---------- */
  const KIND_TXT = {
    en: {
      'severe low rate': 'Rate entered is extremely low. Please verify the agreed rate with the party/sales and correct the CN.',
      'below minimum rate': 'Rate is below the minimum allowed for the mode. Please re-check and correct the rate.',
      'wrong freight (pkt)': 'Packet freight is too low for the charged weight. Please verify package count / rate / charged weight.',
      'freight gap': 'Billed freight is lower than the calculated freight. Please check the freight entered against rate x weight/packets.',
      'over-billing': 'Billed freight is higher than calculated. Please verify and correct.',
      'missing data': 'Mandatory data (CN / mode / unit / rate) is missing. Please complete it in the system.',
      'no rule matched': 'Rate is not within the approved audit rules. Please verify the rate or share the approval.'
    },
    hi: {
      'severe low rate': 'Rate bahut kam enter hua hai. Party/sales se agreed rate verify karke CN me correct karein.',
      'below minimum rate': 'Rate mode ke minimum se kam hai. Kripya rate dobara check karke correct karein.',
      'wrong freight (pkt)': 'Charged weight ke hisaab se packet freight bahut kam hai. Package count / rate / charged weight check karein.',
      'freight gap': 'Billed freight calculated freight se kam hai. Rate x weight/packets se freight check karein.',
      'over-billing': 'Billed freight calculated se zyada hai. Verify karke correct karein.',
      'missing data': 'Zaroori data (CN / mode / unit / rate) missing hai. System me complete karein.',
      'no rule matched': 'Rate approved audit rule me nahi aa raha. Rate verify karein ya approval share karein.'
    }
  };

  function summarize(g) {
    const kinds = new Map();
    let gap = 0, leak = 0;
    for (const a of g.dockets) {
      const k = a.errKind || 'Other';
      let r = kinds.get(k);
      if (!r) { r = { kind: k, count: 0, example: String(a.error || '').split(' | ')[0].slice(0, 220) }; kinds.set(k, r); }
      r.count++;
      if (a.gap > 0) gap += a.gap;
      if (a.leak > 0) leak += a.leak;
    }
    return {
      total: g.dockets.length,
      kinds: [...kinds.values()].sort((a, b) => b.count - a.count),
      gap: Math.round(gap * 100) / 100, shortfall: Math.round(leak * 100) / 100
    };
  }

  function fallbackDraft(g, lang) {
    const s = summarize(g), hi = lang === 'hinglish', T = KIND_TXT[hi ? 'hi' : 'en'];
    const intro = hi
      ? `Aapki branch (${g.branchName || g.branchCode}) ke ${s.total} docket(s) ka freight audit kiya gaya hai, jinme neeche likhe errors mile hain. Kripya har docket check karke correction karein.`
      : `We audited the bookings of your branch (${g.branchName || g.branchCode}) and found ${s.total} docket(s) with the issues listed below. Please review each docket and make the necessary correction.`;
    const points = s.kinds.map(k => `${k.kind} (${k.count}): ` + (T[String(k.kind).toLowerCase()] || (hi ? 'Detail neeche table me hai, kripya check karein.' : 'Details are in the table below, please review.')));
    const closing = hi ? 'Correction ke baad update share karein. Dhanyavaad.' : 'Please share an update once the corrections are done. Thank you.';
    return { intro, points, closing, source: 'template' };
  }

  // what we send to the Gemini function (no CN-by-CN dump, only issue summary + a few samples)
  function draftRequest(g, o) {
    const s = summarize(g);
    return {
      branch: g.branchName || g.branchCode, region: g.region, language: o.language || 'english',
      total: s.total, gap: s.gap, shortfall: s.shortfall, kinds: s.kinds,
      samples: g.dockets.slice(0, 8).map(a => ({ cn: String(a.cn), party: a.party, route: a.route, mode: a.mode, unit: a.unit, issue: String(a.error || '').slice(0, 260) }))
    };
  }

  const money = v => (v === null || v === undefined || v === '' || isNaN(v)) ? '—' : '₹' + Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function buildMail(g, rec, draft, o) {
    o = o || {};
    const maxRows = o.maxRows || 250, dir = o.dir;
    const s = summarize(g), when = o.date || new Date().toLocaleDateString('en-GB');
    const label = g.branchName || g.branchCode || 'Branch';
    const subject = `Freight Audit | ${label}${g.branchCode ? ' (' + g.branchCode + ')' : ''} | ${s.total} docket${s.total > 1 ? 's' : ''} need correction | ${when}`;
    const enterName = c => { if (!c) return ''; const p = dir && dir.byCode.get(c); return p ? `${cleanName(p.name)} (${c})` : c; };
    const rows = g.dockets.slice(0, maxRows);
    const th = 'style="background:#edf2fa;border:1px solid #d5dbe8;padding:6px 8px;text-align:left;font-size:12px;white-space:nowrap"';
    const td = 'style="border:1px solid #e1e6f0;padding:6px 8px;font-size:12px;vertical-align:top"';
    const trs = rows.map(a => `<tr><td ${td}><b>${h(a.cn)}</b></td><td ${td}>${h(o.getDate ? o.getDate(a) : '')}</td><td ${td}>${h(a.party)}</td><td ${td}>${h(a.route)}</td><td ${td}>${h(a.mode)}${a.unit ? ' / ' + h(a.unit) : ''}</td><td ${td} align="right">${money(a.rate)}</td><td ${td} align="right">${money(a.right)}</td><td ${td}><span style="color:${a.bucket === 'CRITICAL' ? '#b42335' : '#9a5700'};font-weight:bold">${h(a.bucket)}</span><br>${h(a.error)}</td><td ${td}>${h(enterName(a.__enter))}</td></tr>`).join('');
    const more = g.dockets.length > rows.length ? `<p style="font-size:12px;color:#718096">Note: ${g.dockets.length - rows.length} more docket(s) not shown here.</p>` : '';
    const sig = h(o.signature || 'Freight Audit Team').replace(/\n/g, '<br>');
    const banner = o.testBanner ? `<div style="background:#fff8e7;border:1px solid #f3dfae;padding:8px 10px;margin-bottom:12px;font-size:12px;color:#76500a"><b>TEST MODE</b> — real recipients were NOT mailed.<br>Original To: ${h(o.testBanner.to)}<br>Original CC: ${h(o.testBanner.cc)}</div>` : '';
    const html = `<div style="font-family:Arial,sans-serif;font-size:13px;color:#172033;line-height:1.5">${banner}
<p>Dear ${h(label)} Team,</p>
<p>${h(draft.intro)}</p>
${draft.points && draft.points.length ? '<ul>' + draft.points.map(p => `<li>${h(p)}</li>`).join('') + '</ul>' : ''}
<table style="border-collapse:collapse;margin:10px 0"><thead><tr><th ${th}>CN / Docket</th><th ${th}>Date</th><th ${th}>Party</th><th ${th}>Route</th><th ${th}>Mode / Unit</th><th ${th}>Rate</th><th ${th}>Right Rate</th><th ${th}>Status / Issue</th><th ${th}>Entered by</th></tr></thead><tbody>${trs}</tbody></table>${more}
<p>${h(draft.closing)}</p>
<p>Regards,<br>${sig}</p></div>`;
    const lines = rows.map(a => `${a.cn} | ${o.getDate ? o.getDate(a) : ''} | ${a.party} | ${a.route} | ${a.bucket}: ${a.error} | by ${enterName(a.__enter)}`);
    const plain = `Dear ${label} Team,\n\n${draft.intro}\n\n${(draft.points || []).map(p => '- ' + p).join('\n')}\n\n${lines.join('\n')}\n\n${draft.closing}\n\nRegards,\n${o.signature || 'Freight Audit Team'}`;
    return { subject, html, plain_text: plain };
  }

  return { parseDirectory, indexDirectory, roles, enterCode, groupDockets, resolve, summarize, fallbackDraft, draftRequest, buildMail, normCode, cleanName, emailsOf, up, h, money };
});
