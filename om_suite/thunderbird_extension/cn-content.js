/* CN Query (Thunderbird) - CN numbers and Party Codes inside a displayed mail become clickable.
   Click = mini popup; click the mini popup = full page tab. */
(async function () {
  if (window.__cnqLoaded) return;
  window.__cnqLoaded = true;
  const api = typeof messenger !== "undefined" ? messenger : browser;
  let cfg = { linkify: true, pattern: "\\b\\d{12,13}\\b" };
  let pcfg = { linkify: true, pattern: "" };
  try { cfg = (await api.runtime.sendMessage({ type: "cn-settings" })) || cfg; } catch (e) { /* background not ready */ }
  try { pcfg = (await api.runtime.sendMessage({ type: "party-settings" })) || pcfg; } catch (e) { /* background not ready */ }
  let re = null;
  if (cfg.linkify) { try { re = new RegExp(cfg.pattern, "g"); } catch (e) { re = /\b\d{12,13}\b/g; } }
  let pre = null;
  if (pcfg.linkify && pcfg.pattern) { try { pre = new RegExp(pcfg.pattern, "g"); } catch (e) { pre = null; } }
  if (!re && !pcfg.linkify && !cfg.linkify) return;

  const SKIP = new Set(["SCRIPT", "STYLE", "A", "TEXTAREA", "INPUT", "BUTTON", "SELECT", "OPTION"]);
  const MARK = ["omcn", "omparty", "cnq-pop", "cnq-chip"];
  function inSkip(n, root) {
    for (let p = n.parentNode; p && p !== root; p = p.parentNode) {
      if (SKIP.has(p.nodeName) || (p.classList && MARK.some(c => p.classList.contains(c)))) return true;
    }
    return false;
  }
  const isCn = c => /^\d{12,13}$/.test(c);

  // ---------------- CN numbers ----------------
  function linkifyCn(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (inSkip(n, root)) return NodeFilter.FILTER_REJECT;
        re.lastIndex = 0;
        return re.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const t = n.nodeValue, frag = document.createDocumentFragment();
      let last = 0, m, hit = false;
      re.lastIndex = 0;
      while ((m = re.exec(t))) {
        if (m[0] === "") { re.lastIndex++; continue; }
        if (t[m.index - 1] === "+") continue; // looks like a phone number
        hit = true;
        if (m.index > last) frag.appendChild(document.createTextNode(t.slice(last, m.index)));
        const sp = document.createElement("span");
        sp.className = "omcn"; sp.dataset.cn = m[0]; sp.title = "CN Query";
        sp.textContent = m[0];
        frag.appendChild(sp);
        last = m.index + m[0].length;
      }
      if (!hit) continue;
      if (last < t.length) frag.appendChild(document.createTextNode(t.slice(last)));
      n.parentNode.replaceChild(frag, n);
    }
  }

  // ---------------- Labelled codes: Party Code and manual CN ----------------
  // A bare 5-6 digit number can be a party code OR a manual CN, so the LABEL decides:
  //   "Party Code: 1234", "CCode"                          -> Party
  //   "CN No: 1234", "Docket", "Manual CN", "LR No"        -> CN (any length, 5+ chars)
  // The same works for a table column headed with such a label. Anything else: select it -> "CN ▸ | Party ▸" chip.
  const LBL_P = "(?:(?:party|customer|cust|bill(?:ing)?\\s*party)\\s*(?:code|cd|id|no\\.?)|ccode|pcode)";
  const LBL_C = "(?:(?:manual\\s*)?(?:cn|c\\.n\\.?|docket|consignment|lr|gr)(?:\\s*(?:no\\.?|number|num|#|id))?|manual\\s*(?:no\\.?|number|docket))(?![A-Za-z])";
  const TOK = "(?=[A-Za-z0-9._/\\-]*\\d)[A-Za-z0-9][A-Za-z0-9._/\\-]{1,24}";
  const SEP = "\\s*[:=\\-\u2013]?\\s*";
  const trimTail = c => c.replace(/[._\/-]+$/, "");
  const isDate = c => /^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}$/.test(c);

  function collectText(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) { return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; }
    });
    const out = [];
    while (w.nextNode()) {
      const n = w.currentNode, p = n.parentElement;
      if (p && p.closest && p.closest("script,style")) continue;
      out.push({ n, locked: inSkip(n, root) });
    }
    return out;
  }

  function makeLinker(o) {
    const INLINE = new RegExp("\\b" + o.lbl + SEP + "(" + TOK + ")", "gi");
    const LABEL = new RegExp("^\\s*" + o.lbl + SEP + "$", "i");
    const NEXT = new RegExp("^\\s*(" + TOK + ")(?=\\s|$|[,;)])");
    const CELL = new RegExp("^\\s*(" + TOK + ")\\s*$");
    const good = c => c.length >= o.min && !o.reject(c) && !isDate(c);
    return function (root) {
      const items = collectText(root), plan = new Map();
      const add = (n, s, e, code) => {
        let a = plan.get(n); if (!a) plan.set(n, a = []);
        if (a.some(r => s < r.e && e > r.s)) return;
        a.push({ s, e, code });
      };
      const cellMap = new Map();
      for (const it of items) {
        const c = it.n.parentElement && it.n.parentElement.closest && it.n.parentElement.closest("td,th");
        if (c) { if (!cellMap.has(c)) cellMap.set(c, []); cellMap.get(c).push(it); }
      }
      const custom = o.custom();
      for (let i = 0; i < items.length; i++) {
        const { n, locked } = items[i], t = n.nodeValue;
        let m;
        if (!locked) {
          INLINE.lastIndex = 0;
          while ((m = INLINE.exec(t))) {
            const code = trimTail(m[1]);
            if (!good(code)) continue;
            const s = m.index + m[0].length - m[1].length;
            add(n, s, s + code.length, code);
          }
          if (custom) {
            custom.lastIndex = 0;
            while ((m = custom.exec(t))) {
              if (m[0] === "") { custom.lastIndex++; continue; }
              if (!o.reject(m[0]) && t[m.index - 1] !== "+") add(n, m.index, m.index + m[0].length, m[0]);
            }
          }
        }
        // label sits alone in its own text node ("Party Code" | "12345" in the next cell)
        if (LABEL.test(t) && items[i + 1] && !items[i + 1].locked) {
          const nx = items[i + 1].n;
          m = NEXT.exec(nx.nodeValue);
          if (m) {
            const code = trimTail(m[1]);
            if (good(code)) { const s = m[0].length - m[1].length; add(nx, s, s + code.length, code); }
          }
        }
      }
      // table whose column header is such a label: every cell below holding just a code
      for (const tb of root.querySelectorAll("table")) {
        const rows = Array.from(tb.rows);
        rows.forEach((row, ri) => {
          Array.from(row.cells).forEach((cell, ci) => {
            if (!LABEL.test(cell.textContent)) return;
            for (const r2 of rows.slice(ri + 1)) {
              const its = cellMap.get(r2.cells[ci]);
              if (!its) continue;
              for (const it of its) {
                if (it.locked) continue;
                const m = CELL.exec(it.n.nodeValue);
                if (!m) continue;
                const code = trimTail(m[1]);
                if (!good(code)) continue;
                const s = it.n.nodeValue.indexOf(m[1]);
                add(it.n, s, s + code.length, code);
              }
            }
          });
        });
      }
      for (const [n, ranges] of plan) {
        if (!n.parentNode) continue;
        ranges.sort((a, b) => a.s - b.s);
        const t = n.nodeValue, frag = document.createDocumentFragment();
        let last = 0;
        for (const r of ranges) {
          if (r.s > last) frag.appendChild(document.createTextNode(t.slice(last, r.s)));
          const sp = document.createElement("span");
          sp.className = o.cls; sp.dataset[o.key] = r.code; sp.title = o.title;
          sp.textContent = t.slice(r.s, r.e);
          frag.appendChild(sp);
          last = r.e;
        }
        if (last < t.length) frag.appendChild(document.createTextNode(t.slice(last)));
        n.parentNode.replaceChild(frag, n);
      }
    };
  }
  const linkifyParty = makeLinker({ lbl: LBL_P, min: 2, reject: isCn, cls: "omparty", key: "party", title: "Party Code Query", custom: () => pre });
  const linkifyCnLabel = makeLinker({ lbl: LBL_C, min: 5, reject: () => false, cls: "omcn", key: "cn", title: "CN Query", custom: () => null });

  // ---------------- popup ----------------
  let pop = null, curKind = null, curCode = null, curRect = null;
  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement("div");
    pop.className = "cnq cnq-pop";
    pop.style.display = "none";
    document.body.appendChild(pop);
    return pop;
  }
  function place() {
    if (!pop || !curRect) return;
    const w = Math.min(350, window.innerWidth - 16);
    let left = Math.max(8, Math.min(curRect.left, window.innerWidth - w - 8));
    let top = curRect.bottom + 6;
    const h = Math.min(pop.offsetHeight || 260, window.innerHeight * 0.8);
    if (top + h > window.innerHeight - 8) top = Math.max(8, curRect.top - h - 6);
    pop.style.left = left + "px"; pop.style.top = top + "px";
  }
  async function show(kind, code, rect, force) {
    ensurePop(); curKind = kind; curCode = code; curRect = rect || curRect;
    pop.style.display = "block"; pop.innerHTML = kind === "cn" ? CNQ.loading(code) : CNQ.ploading(code); place();
    let r;
    try {
      r = kind === "cn"
        ? await api.runtime.sendMessage({ type: "cn-fetch", cn: code, force: !!force })
        : await api.runtime.sendMessage({ type: "party-search", f: { ccode: code }, force: !!force });
    } catch (e) { r = { error: String(e && e.message || e) }; }
    if (curCode !== code || curKind !== kind || pop.style.display === "none") return; // user moved on
    const TRY = k => '<div class="cnb" style="padding-top:0"><button class="btnb" data-act="try:' + k + '">' + (k === "party" ? "Party code me dhoondho" : "CN me dhoondho") + "</button></div>";
    if (kind === "cn") pop.innerHTML = r && r.data ? CNQ.mini(code, r.data) : CNQ.err(code, r && r.error, r && r.code) + (r && r.code === 401 ? "" : TRY("party"));
    else pop.innerHTML = r && r.rows ? CNQ.pmini(code, r) + (r.rows.length ? "" : TRY("cn")) : CNQ.perr(code, r && r.error) + TRY("cn");
    place();
  }
  function hide() { if (pop) pop.style.display = "none"; curCode = null; curKind = null; }

  // ---------------- chip: select ANY number in the mail -> "CN ▸ | Party ▸" ----------------
  const SEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{2,24}$/;
  let chip = null;
  function hideChip() { if (chip) { chip.remove(); chip = null; } }
  function showChip(code, rect) {
    hideChip();
    chip = document.createElement("div");
    chip.className = "cnq cnq-chip"; chip.dataset.code = code; chip.title = code;
    for (const [k, label] of [["cn", "CN ▸"], ["party", "Party ▸"]]) {
      const b = document.createElement("span"); b.dataset.k = k; b.textContent = label; chip.appendChild(b);
    }
    document.body.appendChild(chip);
    chip.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 150)) + "px";
    chip.style.top = (rect.bottom + 30 > window.innerHeight ? Math.max(4, rect.top - 30) : rect.bottom + 4) + "px";
  }
  function checkSel() {
    try {
      const sel = window.getSelection(), t = sel ? sel.toString().trim() : "";
      if (!t || !SEL_RE.test(t) || !/\d/.test(t) || (pop && sel.anchorNode && pop.contains(sel.anchorNode))) { hideChip(); return; }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) { hideChip(); return; }
      showChip(t, rect);
    } catch (e) { hideChip(); }
  }

  document.addEventListener("click", ev => {
    const t = ev.target;
    const ch = t.closest && t.closest(".cnq-chip");
    if (ch) { ev.preventDefault(); ev.stopPropagation(); const kb = t.closest("[data-k]"), code = ch.dataset.code, rect = ch.getBoundingClientRect(); hideChip(); show(kb ? kb.dataset.k : "party", code, rect, false); return; }
    const link = t.closest && t.closest(".omcn");
    if (link) { ev.preventDefault(); ev.stopPropagation(); show("cn", link.dataset.cn, link.getBoundingClientRect(), false); return; }
    const plink = t.closest && t.closest(".omparty");
    if (plink) { ev.preventDefault(); ev.stopPropagation(); show("party", plink.dataset.party, plink.getBoundingClientRect(), false); return; }
    const act = t.closest && t.closest("[data-act]");
    if (act && pop && pop.contains(act)) {
      ev.preventDefault(); ev.stopPropagation();
      const a = act.dataset.act;
      if (a === "close") hide();
      else if (a === "full") {
        if (curKind === "party") api.runtime.sendMessage({ type: "party-open", code: curCode });
        else api.runtime.sendMessage({ type: "cn-open", cn: curCode });
        hide();
      }
      else if (a.startsWith("try:")) show(a.slice(4), curCode, curRect, false);
      else if (a.startsWith("party:")) show("party", a.slice(6), curRect, false);
      else if (a === "retry") show(curKind, curCode, curRect, true);
      else if (a === "opts") api.runtime.sendMessage({ type: "cn-options" });
      return;
    }
    if (pop && pop.style.display !== "none" && !pop.contains(t)) hide();
  }, true);
  document.addEventListener("keydown", ev => { if (ev.key === "Escape") { hide(); hideChip(); } });
  window.addEventListener("scroll", () => { hideChip(); if (pop && pop.style.display !== "none" && curCode) hide(); }, true);
  if (pcfg.linkify || cfg.linkify) {
    document.addEventListener("mousedown", ev => { if (chip && !(ev.target.closest && ev.target.closest(".cnq-chip"))) hideChip(); }, true);
    document.addEventListener("mouseup", ev => {
      if (ev.target.closest && ev.target.closest(".cnq-chip, .cnq-pop")) return;
      setTimeout(checkSel, 10);
    }, true);
  }

  if (re) { try { linkifyCn(document.body); } catch (e) { console.error("CN linkify failed", e); } }
  if (pcfg.linkify) { try { linkifyParty(document.body); } catch (e) { console.error("Party linkify failed", e); } }
  if (cfg.linkify) { try { linkifyCnLabel(document.body); } catch (e) { console.error("CN label linkify failed", e); } }
})();
