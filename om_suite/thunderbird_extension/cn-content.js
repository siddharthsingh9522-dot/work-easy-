/* OM Suite Mail Bridge - CN numbers inside a displayed mail become clickable; click = mini CN Query, click mini = full CN Query tab. */
(async function () {
  if (window.__cnqLoaded) return;
  window.__cnqLoaded = true;
  const api = typeof messenger !== "undefined" ? messenger : browser;
  let cfg = { linkify: true, pattern: "\\b\\d{12,13}\\b" };
  try { cfg = (await api.runtime.sendMessage({ type: "cn-settings" })) || cfg; } catch (e) { /* background not ready */ }
  if (!cfg.linkify) return;
  let re;
  try { re = new RegExp(cfg.pattern, "g"); } catch (e) { re = /\b\d{12,13}\b/g; }

  const SKIP = new Set(["SCRIPT", "STYLE", "A", "TEXTAREA", "INPUT", "BUTTON", "SELECT", "OPTION"]);
  function linkify(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        for (let p = n.parentNode; p && p !== root; p = p.parentNode) {
          if (SKIP.has(p.nodeName) || (p.classList && (p.classList.contains("omcn") || p.classList.contains("cnq-pop")))) return NodeFilter.FILTER_REJECT;
        }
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

  let pop = null, curCn = null, curRect = null;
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
  async function show(cn, rect, force) {
    ensurePop(); curCn = cn; curRect = rect || curRect;
    pop.style.display = "block"; pop.innerHTML = CNQ.loading(cn); place();
    let r;
    try { r = await api.runtime.sendMessage({ type: "cn-fetch", cn, force: !!force }); }
    catch (e) { r = { error: String(e && e.message || e) }; }
    if (curCn !== cn || pop.style.display === "none") return; // user moved on
    pop.innerHTML = r && r.data ? CNQ.mini(cn, r.data) : CNQ.err(cn, r && r.error, r && r.code);
    place();
  }
  function hide() { if (pop) pop.style.display = "none"; curCn = null; }

  document.addEventListener("click", ev => {
    const t = ev.target;
    const link = t.closest && t.closest(".omcn");
    if (link) { ev.preventDefault(); ev.stopPropagation(); show(link.dataset.cn, link.getBoundingClientRect(), false); return; }
    const act = t.closest && t.closest("[data-act]");
    if (act && pop && pop.contains(act)) {
      ev.preventDefault(); ev.stopPropagation();
      const a = act.dataset.act;
      if (a === "close") hide();
      else if (a === "full") { api.runtime.sendMessage({ type: "cn-open", cn: curCn }); hide(); }
      else if (a === "retry") show(curCn, curRect, true);
      else if (a === "opts") api.runtime.sendMessage({ type: "cn-options" });
      return;
    }
    if (pop && pop.style.display !== "none" && !pop.contains(t)) hide();
  }, true);
  document.addEventListener("keydown", ev => { if (ev.key === "Escape") hide(); });
  window.addEventListener("scroll", () => { if (pop && pop.style.display !== "none" && curCn) hide(); }, true);

  try { linkify(document.body); } catch (e) { console.error("CN linkify failed", e); }
})();
