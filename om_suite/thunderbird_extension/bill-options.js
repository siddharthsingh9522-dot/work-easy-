/* Options page: Bill Mail - folder with the old bill mails + how To / CC are taken from them. */
(function () {
  const $ = id => document.getElementById(id);
  const DEF = { billUseOld: true, billFolders: [], billCount: 4, billMinAgree: 2, billDays: 365, billScan: 400, billKeepApp: false, billRequire: false };
  const NUM = ["billCount", "billMinAgree", "billDays", "billScan"], CHK = ["billUseOld", "billKeepApp", "billRequire"];
  const say = t => { $("billStatus").textContent = t; };
  const esc = v => String(v == null ? "" : v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let folders = [], selected = new Map();
  const info = () => { $("billFolderInfo").textContent = selected.size ? `${selected.size} folder select hai - turant save ho jata hai` : "Koi folder tick nahi - purani mails se To/CC tab tak nahi liye jayenge"; };
  const persist = () => messenger.storage.local.set({ billFolders: [...selected.values()] });
  function paint() {
    const q = ($("billFolderFilter").value || "").toLowerCase().trim(), box = $("billFolderBox");
    box.textContent = "";
    if (!folders.length) { box.textContent = "Folders load nahi hue - 'Folders list refresh' dabao."; info(); return; }
    let lastAcc = null;
    for (const f of folders) {
      if (q && !`${f.name} ${f.path} ${f.account}`.toLowerCase().includes(q) && !selected.has(f.key)) continue;
      if (f.account !== lastAcc) { lastAcc = f.account; const h = document.createElement("div"); h.textContent = f.account; h.style.cssText = "font-weight:700;margin:6px 0 2px;color:#2348a2"; box.appendChild(h); }
      const row = document.createElement("label"), cb = document.createElement("input");
      row.style.cssText = `display:block;margin:0;padding:2px 4px 2px ${8 + f.depth * 16}px;font-weight:normal;cursor:pointer`;
      cb.type = "checkbox"; cb.checked = selected.has(f.key); cb.style.cssText = "width:auto;margin:0 6px 0 0";
      cb.onchange = () => { if (cb.checked) selected.set(f.key, { key: f.key, name: f.name, account: f.account }); else selected.delete(f.key); info(); persist(); };
      row.appendChild(cb); row.appendChild(document.createTextNode(f.name));
      if (/bill/i.test(f.name) && !selected.size) { const sug = document.createElement("span"); sug.textContent = "  ★ yahi chahiye?"; sug.style.cssText = "color:#b45309;font-size:12px"; row.appendChild(sug); }
      box.appendChild(row);
    }
    info();
  }
  async function loadFolders() {
    try { const r = await messenger.runtime.sendMessage({ type: "bill-folders" }); folders = (r && r.folders) || []; } catch (e) { folders = []; }
    paint();
  }
  const current = () => {
    const s = { billFolders: [...selected.values()] };
    for (const k of NUM) s[k] = Math.max(1, Number($(k).value) || DEF[k]);
    for (const k of CHK) s[k] = $(k).checked;
    return s;
  };
  async function load() {
    const s = { ...DEF, ...(await messenger.storage.local.get(DEF)) };
    for (const k of NUM) $(k).value = s[k];
    for (const k of CHK) $(k).checked = !!s[k];
    selected = new Map((s.billFolders || []).map(f => [f.key, f]));
    await loadFolders();
  }
  $("billFolderFilter").addEventListener("input", paint);
  $("billFolderRefresh").onclick = loadFolders;
  $("saveBill").onclick = async () => { const s = current(); await messenger.storage.local.set(s); say(`Saved. ${s.billFolders.length} folder, ${s.billCount} purani mail, kam se kam ${s.billMinAgree} me hone chahiye.`); };
  $("billTest").onclick = async () => {
    const box = $("billResult"); box.textContent = ""; say("Folder me dhoondh rahe hain…");
    const code = $("billTestCode").value.trim(), party = $("billTestParty").value.trim();
    let r;
    try { r = await messenger.runtime.sendMessage({ type: "bill-test", branch_code: code, party_names: party ? [party] : [], settings: current() }); } catch (e) { r = { used: false, reason: String(e) }; }
    if (!r || !r.used) { say("Match nahi bana: " + ((r && r.reason) || "pata nahi")); box.innerHTML = r && r.matched ? matchedHtml(r.matched) : ""; return; }
    say(`${r.found} purani mail mili (${r.scanned} mails dekhi). To: ${r.to.length}, CC: ${r.cc.length}.` + (r.note ? " " + r.note : ""));
    box.innerHTML = `<b>To</b><div class="status">${esc(r.to.join("\n"))}</div><b>CC</b><div class="status">${esc(r.cc.join("\n") || "(khali)")}</div>`
      + (r.dropped && r.dropped.length ? `<div class="hint">Chhode gaye (kam se kam ${r.need} me nahi the): ${esc(r.dropped.map(d => `${d.addr} (${d.n})`).join(", "))}</div>` : "")
      + "<b>Kin mails se liya</b>" + matchedHtml(r.matched);
  };
  const matchedHtml = list => (list || []).map(m => `<div class="hint">• ${esc(m.subject)} <span style="color:#94a3b8">(${esc(new Date(m.date).toLocaleDateString())}, ${esc(m.folder)})</span></div>`).join("");
  load();
})();
