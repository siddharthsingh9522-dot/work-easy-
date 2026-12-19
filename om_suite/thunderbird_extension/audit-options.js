/* Options page: Bill Audit auto-reply settings, directory / branch-finder upload (parsed here with the bundled SheetJS), model list, log. */
(function () {
  const $ = id => document.getElementById(id);
  const TEXT = ["audFolder", "audGeminiKey", "audSenders", "audStaffRe", "audAlwaysCc", "audExtra", "audEmpEmail", "audBranchEmail"];
  const NUM = ["audMaxPerHour", "audExamples", "audMaxTo"], CHK = ["audEnabled", "audPdaToo", "audFallbackAll"];
  const DEF = { audEnabled: false, audMode: "draft", audFolder: "bill audit", audGeminiKey: "", audSenders: "bill_?audit", audExamples: 3, audMaxPerHour: 20, audExtra: "", audPdaToo: false, audStaffRe: "booking", audFallbackAll: true, audMaxTo: 8, audEmpEmail: "", audBranchEmail: "", audAlwaysCc: "", audSince: 0 };
  const say = t => { $("audStatus").textContent = t; };
  const fmt = t => t ? new Date(t).toLocaleString() : "-";
  const esc = v => String(v == null ? "" : v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  async function load() {
    const s = { ...DEF, ...(await messenger.storage.local.get(DEF)) };
    for (const k of TEXT) $(k).value = s[k];
    for (const k of NUM) $(k).value = s[k];
    for (const k of CHK) $(k).checked = !!s[k];
    $("audMode").value = s.audMode;
    refresh();
  }
  async function save() {
    const prev = { ...DEF, ...(await messenger.storage.local.get(DEF)) }, o = {};
    for (const k of TEXT) o[k] = $(k).value.trim();
    for (const k of NUM) o[k] = Number($(k).value) || DEF[k];
    for (const k of CHK) o[k] = $(k).checked;
    o.audMode = $("audMode").value;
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
    $("audDirInfo").textContent = st.counts.emps ? `${st.counts.emps} log, ${st.counts.pda} PDA (saved ${fmt(st.dirUpdated)})` : "upload nahi hua";
    $("audTreeInfo").textContent = st.counts.tree ? `${st.counts.tree} branches (saved ${fmt(st.treeUpdated)})` : "upload nahi hua";
    $("audModelList").innerHTML = st.models.length
      ? "<b>Gemini models (is order me try hote hain):</b> " + st.models.slice(0, 14).map(m => `<span style="${m.blockedUntil ? "color:#b45309" : ""}">${esc(m.name)}${m.blockedUntil ? " (limit, till " + new Date(m.blockedUntil).toLocaleTimeString() + ")" : ""}</span>`).join(" &rsaquo; ") + (st.models.length > 14 ? " …" : "") + " <span class='hint'>(list updated " + fmt(st.modelsAt) + ")</span>"
      : "<span class='hint'>Model list abhi load nahi hui - API key daal kar &quot;Refresh Gemini models&quot; dabao.</span>";
    $("audLogBox").innerHTML = st.log.length ? "<table style='width:100%;border-collapse:collapse;font-size:12px'><tr><th align=left>Time</th><th align=left>Mail</th><th align=left>CN</th><th align=left>Result</th></tr>" + st.log.map(l => `<tr style="border-top:1px solid #e2e8f0"><td>${fmt(l.t)}</td><td>${esc((l.subject || "").slice(0, 50))}</td><td>${esc((l.cns || []).join(", "))}</td><td>${esc(l.status || "")}${(l.results || []).map(r => "<br>→ " + esc((r.to || []).join(", ")) + " : " + esc(r.status || "") + (r.model ? " [" + esc(r.model) + "]" : "")).join("")}${(l.notes || []).length ? "<br><i>" + esc(l.notes.join("; ")) + "</i>" : ""}</td></tr>`).join("") + "</table>" : "<span class='hint'>Abhi koi activity nahi.</span>";
  }
  $("saveAud").onclick = save;
  $("audModelsBtn").onclick = async () => { await save(); say("Models la raha hoon…"); const r = await messenger.runtime.sendMessage({ type: "aud-refresh-models" }); say(r && r.error ? "Error: " + r.error : `${r.count} Gemini models mile (pehle: ${r.first.join(", ")})`); refresh(); };
  $("audTest").onclick = async () => { await save(); say("Khuli hui mail par test chal raha hai (review window me reply khulegi)…"); const r = await messenger.runtime.sendMessage({ type: "aud-test" }); say(r && r.error ? "Error: " + r.error : "Test: " + (r.status || JSON.stringify(r).slice(0, 300))); refresh(); };
  $("audRun").onclick = async () => { await save(); const r = await messenger.runtime.sendMessage({ type: "aud-poll" }); say(r && r.skipped ? "Skipped: " + r.skipped + " (enable + API key chahiye)" : `${(r && r.queued) || 0} mail queue me`); setTimeout(refresh, 4000); };
  $("audBackfill").onclick = async () => { await messenger.storage.local.set({ audSince: Date.now() - 24 * 3600e3 }); say("Pichle 24 ghante ki mails bhi process hongi."); };
  load();
})();
