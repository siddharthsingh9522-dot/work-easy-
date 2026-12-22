/* Options page: Bill Audit auto-reply settings, directory / branch-finder upload (parsed here with the bundled SheetJS), model list, log. */
(function () {
  const $ = id => document.getElementById(id);
  const TEXT = ["audFolder", "audGeminiKey", "audSenders", "audStaffRe", "audAlwaysCc", "audExtra", "audEmpEmail", "audBranchEmail"];
  const NUM = ["audMaxPerHour", "audExamples", "audMaxTo"], CHK = ["audEnabled", "audPdaToo", "audFallbackAll"];
  const DEF = { audEnabled: false, audMode: "draft", audSender: "auto", audFolder: "bill audit", audFolders: [], audGeminiKey: "", audSenders: "audit", audExamples: 3, audMaxPerHour: 20, audExtra: "", audPdaToo: false, audStaffRe: "booking", audFallbackAll: true, audMaxTo: 8, audEmpEmail: "", audBranchEmail: "", audAlwaysCc: "", audSince: 0 };
  const say = t => { $("audStatus").textContent = t; };
  const fmt = t => t ? new Date(t).toLocaleString() : "-";
  const esc = v => String(v == null ? "" : v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let folders = [], selected = new Map();
  const info = () => {
    const miss = [...selected.keys()].filter(k => !folders.some(f => f.key === k)).length;
    $("audFolderInfo").textContent = selected.size ? `${selected.size} folder select hai` + (miss ? ` (${miss} ab list me nahi mil rahe)` : "") + " - turant save ho jata hai" : "Koi folder tick nahi - fallback naam wale folder use honge";
  };
  const persist = () => messenger.storage.local.set({ audFolders: [...selected.values()] });
  function paintFolders() {
    const q = ($("audFolderFilter").value || "").toLowerCase().trim(), box = $("audFolderBox"), fb = String($("audFolder").value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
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
      if (fb && f.name.toLowerCase().replace(/[^a-z0-9]/g, "") === fb && !selected.size) { const sug = document.createElement("span"); sug.textContent = "  ★ yahi chahiye?"; sug.style.cssText = "color:#b45309;font-size:12px"; row.appendChild(sug); }
      box.appendChild(row);
    }
    info();
  }
  async function loadFolders() {
    try { const r = await messenger.runtime.sendMessage({ type: "aud-folders" }); folders = (r && r.folders) || []; } catch (e) { folders = []; }
    paintFolders();
  }
  $("audFolderFilter").addEventListener("input", paintFolders);
  $("audFolderRefresh").onclick = loadFolders;
  async function loadIdentities(cur) {
    const sel = $("audSender");
    while (sel.options.length > 2) sel.remove(2);
    try {
      for (const a of await messenger.accounts.list(false)) for (const i of (a.identities || [])) {
        if (!i.email) continue;
        const o = document.createElement("option");
        o.value = i.id; o.textContent = `Hamesha ye ID: ${i.email}${i.name ? " (" + i.name + ")" : ""} - ${a.name}`;
        sel.appendChild(o);
      }
    } catch (e) { /* only auto / default then */ }
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : "auto";
  }
  async function load() {
    const s = { ...DEF, ...(await messenger.storage.local.get(DEF)) };
    selected = new Map((s.audFolders || []).map(x => [x.key, x]));
    loadFolders();
    for (const k of TEXT) $(k).value = s[k];
    for (const k of NUM) $(k).value = s[k];
    for (const k of CHK) $(k).checked = !!s[k];
    $("audMode").value = s.audMode;
    await loadIdentities(s.audSender);
    refresh();
  }
  async function save() {
    const prev = { ...DEF, ...(await messenger.storage.local.get(DEF)) }, o = {};
    for (const k of TEXT) o[k] = $(k).value.trim();
    for (const k of NUM) o[k] = Number($(k).value) || DEF[k];
    for (const k of CHK) o[k] = $(k).checked;
    o.audMode = $("audMode").value;
    o.audSender = $("audSender").value;
    o.audFolders = [...selected.values()];
    try { new RegExp(o.audSenders || "."); new RegExp(o.audStaffRe || "booking"); } catch (e) { return say("Regex galat hai: " + e.message); }
    o.audSince = o.audEnabled && !prev.audSince ? Date.now() : prev.audSince;   // only mails that arrive after switching on
    await messenger.storage.local.set(o);
    say("Saved." + (o.audEnabled ? " Ab se aane wali Bill Audit mails process hongi (mode: " + o.audMode + ")." : ""));
    refresh();
  }
  async function readSheet(file) {
    const buf = await file.arrayBuffer();
    return XLSX.read(new Uint8Array(buf), { type: "array" });
  }
  $("audDirFile").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return; e.target.value = "";
    try {
      say("Directory padh raha hoon…");
      const d = AUDC.parseDirectory(XLSX, await readSheet(f));
      if (!d.emps.length) return say("Is file me koi e-mail column wali sheet nahi mili");
      await messenger.storage.local.set({ auditDir: { emps: d.emps, pda: d.pda, updated: Date.now(), name: f.name } });
      say(`Directory saved: ${d.emps.length} log, ${d.pda.length} PDA`); refresh();
    } catch (err) { say("Directory padhne me error: " + err.message); }
  });
  $("audTreeFile").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return; e.target.value = "";
    try {
      const rows = AUDC.parseTree(XLSX, await readSheet(f));
      if (!rows.length) return say("BRANCH_CODE / CONTROLLING_BRANCH columns nahi mile");
      await messenger.storage.local.set({ auditTree: { rows, updated: Date.now(), name: f.name } });
      say(`Branch finder saved: ${rows.length} branches`); refresh();
    } catch (err) { say("Branch finder padhne me error: " + err.message); }
  });
  async function refresh() {
    let st; try { st = await messenger.runtime.sendMessage({ type: "aud-status" }); } catch (e) { return; }
    if (!st || st.error) return;
    $("audPollInfo").textContent = st.lastPoll ? "Last check (" + fmt(st.lastPoll.t) + "): " + st.lastPoll.summary : "Abhi tak folder check nahi hua";
    $("audDirInfo").textContent = st.counts.emps ? `${st.counts.emps} log, ${st.counts.pda} PDA (saved ${fmt(st.dirUpdated)})` : "upload nahi hua";
    $("audTreeInfo").textContent = st.counts.tree ? `${st.counts.tree} branches (saved ${fmt(st.treeUpdated)})` : "upload nahi hua";
    $("audModelList").innerHTML = st.models.length
      ? "<b>Gemini models (is order me try hote hain):</b> " + st.models.slice(0, 14).map(m => `<span style="${m.blockedUntil ? "color:#b45309" : ""}">${esc(m.name)}${m.blockedUntil ? " (limit, till " + new Date(m.blockedUntil).toLocaleTimeString() + ")" : ""}</span>`).join(" &rsaquo; ") + (st.models.length > 14 ? " …" : "") + " <span class='hint'>(list updated " + fmt(st.modelsAt) + ")</span>"
      : "<span class='hint'>Model list abhi load nahi hui - API key daal kar &quot;Refresh Gemini models&quot; dabao.</span>";
    $("audLogBox").innerHTML = st.log.length ? "<table style='width:100%;border-collapse:collapse;font-size:12px'><tr><th align=left>Time</th><th align=left>Mail</th><th align=left>CN</th><th align=left>Result</th></tr>" + st.log.map(l => `<tr style="border-top:1px solid #e2e8f0"><td>${fmt(l.t)}</td><td>${esc((l.subject || "").slice(0, 50))}</td><td>${esc((l.cns || []).join(", "))}</td><td>${esc(l.status || "")}${(l.results || []).map(r => "<br>→ " + esc((r.to || []).join(", ")) + " : " + esc(r.status || "") + (r.model ? " [" + esc(r.model) + "]" : "") + ((r.to || []).length ? "" : "<br><small>" + esc((r.trace || []).join("; ")) + "</small>")).join("")}${(l.notes || []).length ? "<br><i>" + esc(l.notes.join("; ")) + "</i>" : ""}</td></tr>`).join("") + "</table>" : "<span class='hint'>Abhi koi activity nahi.</span>";
  }
  $("saveAud").onclick = save;
  $("audModelsBtn").onclick = async () => { await save(); say("Models la raha hoon…"); const r = await messenger.runtime.sendMessage({ type: "aud-refresh-models" }); say(r && r.error ? "Error: " + r.error : `${r.count} Gemini models mile (pehle: ${r.first.join(", ")})`); refresh(); };
  $("audTest").onclick = async () => { await save(); say("Khuli hui mail par test chal raha hai (review window me reply khulegi)…"); const r = await messenger.runtime.sendMessage({ type: "aud-test" }); say(r && r.error ? "Error: " + r.error : "Test: " + (r.status || JSON.stringify(r).slice(0, 300))); refresh(); };
  $("audRun").onclick = async () => { await save(); const r = await messenger.runtime.sendMessage({ type: "aud-poll" }); say(r && r.summary ? r.summary : "Check nahi chala"); setTimeout(refresh, 4000); };
  $("audBackfill").onclick = async () => { await messenger.storage.local.set({ audSince: Date.now() - 24 * 3600e3 }); say("Pichle 24 ghante ki mails bhi process hongi."); };
  load();
})();
