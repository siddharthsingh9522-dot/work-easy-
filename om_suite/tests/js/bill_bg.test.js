// Bill Mail: bill-bg.js against a fake Thunderbird (messenger) - folder pick, subject search, newest 4, To/CC consensus, fallbacks
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), vm = require("vm");
const EXT = path.join(__dirname, "../../thunderbird_extension");

const subj = (bill, party) => `SCM Retail Express:-Bill No.- ${bill} Auto Generated Freight Bill For The M/S:-${party}`;
let id = 0;
const mail = (bill, party, date, to, cc) => ({ id: ++id, subject: subj(bill, party), date: new Date(date), recipients: to, ccList: cc });

function world(messages, stored) {
  const store = { ...stored };
  const folder = (fid, name) => ({ id: fid, name, path: "/" + name, accountId: "a1", subFolders: [] });
  const bill = folder("f-bill", "BILL MAIL"), inbox = folder("f-in", "Inbox");
  const msgs = { "f-bill": messages, "f-in": [mail("130726200001", "SPAM", "2026-12-01", ["x@x.in"], [])] };
  const messenger = {
    storage: { local: { get: async d => ({ ...d, ...Object.fromEntries(Object.keys(d).filter(k => k in store).map(k => [k, store[k]])) }), set: async o => Object.assign(store, o) } },
    accounts: { list: async () => [{ id: "a1", name: "Acc", rootFolder: { id: "f0", name: "root", path: "/", accountId: "a1", subFolders: [bill, inbox] } }] },
    messages: {
      query: async q => ({ messages: (msgs[q.folderId] || []).filter(m => !q.subject || m.subject.includes(q.subject)) }),
      getHeaders: async () => ({}), getFull: async () => ({ headers: {}, parts: [] }),
    },
  };
  const ctx = vm.createContext({ messenger, console, Date, Math, Number, String, Array, Map, Set, RegExp, JSON, Promise });
  for (const f of ["bill-core.js", "bill-bg.js"]) vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx, { filename: f });
  return { ctx, store };
}
// results come out of a vm context (other Array prototype): clone them before deepEqual
const run = async (ctx, fn, arg) => JSON.parse(JSON.stringify(await vm.runInContext(fn, ctx)(arg)));
const BM = "2605 Bm Person BM <bm@x.in>", OPS = "2605 Ops Person OPS <ops@x.in>";
const old = [
  mail("260526200010", "ACME LTD", "2026-11-01", [BM, OPS], ["boss@x.in", "ho@x.in"]),
  mail("260526200009", "BETA CO", "2026-10-20", [BM, OPS, "oneoff@x.in"], ["boss@x.in"]),
  mail("260526200008", "ACME LTD", "2026-10-01", [BM, OPS], ["boss@x.in", "ho@x.in"]),
  mail("260526200007", "ZETA", "2026-09-01", [BM], ["boss@x.in", "ho@x.in"]),
  mail("260526200006", "ANCIENT", "2026-01-05", ["gone@x.in"], ["gone2@x.in"]),         // 5th: must not be used
  mail("130726200010", "ACME LTD", "2026-11-02", ["tikri@x.in"], []),                    // other branch
];
const folders = [{ key: "a1|/BILL MAIL", name: "BILL MAIL", account: "Acc" }];
const job = (extra = {}) => ({ to: ["app@x.in"], cc: [], match: { branch_code: "2605", branch_name: "PITHAMPUR", party_names: ["ACME LTD"], bill_nos: [] }, ...extra });

test("uses the 4 newest mails of the branch in the chosen folder: To/CC like they were", async () => {
  const { ctx } = world(old, { billFolders: folders });
  const r = await run(ctx, "billResolve", job());
  assert.equal(r.used, true);
  assert.equal(r.found, 4);
  assert.deepEqual(r.matched.map(m => m.subject.match(/\d{12}/)[0]), ["260526200010", "260526200009", "260526200008", "260526200007"]);
  assert.deepEqual(r.to, [BM, OPS]);                                   // display names kept; oneoff dropped (1 of 4)
  assert.deepEqual(r.cc, ["boss@x.in", "ho@x.in"]);
  assert.deepEqual(r.dropped, [{ addr: "oneoff@x.in", n: 1 }]);
});

test("min agree 1 keeps everybody; keep-app adds the web app's address", async () => {
  const { ctx } = world(old, { billFolders: folders, billMinAgree: 1, billKeepApp: true });
  const r = await run(ctx, "billResolve", job());
  assert.ok(r.to.includes("oneoff@x.in") && r.to.includes("app@x.in"));
});

test("fewer old mails than asked: every one of them is used", async () => {
  const { ctx } = world([old[0]], { billFolders: folders });
  const r = await run(ctx, "billResolve", job());
  assert.deepEqual([r.used, r.found, r.to, r.cc], [true, 1, [BM, OPS], ["boss@x.in", "ho@x.in"]]);
});

test("no folder chosen / switch off / branch without old mails -> not used, with a reason", async () => {
  let w = world(old, {});
  let r = await run(w.ctx, "billResolve", job());
  assert.equal(r.used, false); assert.match(r.reason, /folder select nahi/);
  w = world(old, { billFolders: folders, billUseOld: false });
  assert.match((await run(w.ctx, "billResolve", job())).reason, /OFF/);
  w = world(old, { billFolders: folders });
  r = await run(w.ctx, "billResolve", job({ match: { branch_code: "9999", party_names: [] } }));
  assert.equal(r.used, false); assert.match(r.reason, /9999/);
  r = await run(w.ctx, "billResolve", { to: ["app@x.in"], cc: [] });
  assert.match(r.reason, /branch code/);
});

test("mails of other folders are never read, and the folder list is offered to Options", async () => {
  const { ctx } = world(old, { billFolders: [{ key: "a1|/Inbox", name: "Inbox", account: "Acc" }] });
  const r = await run(ctx, "billResolve", job());
  assert.equal(r.used, false);
  const list = (await run(ctx, "billHandle", { type: "bill-folders" })).folders;
  assert.ok(list.some(f => f.key === "a1|/BILL MAIL" && f.name === "BILL MAIL"));
});

test("Options test button: dry run with the typed branch code", async () => {
  const { ctx } = world(old, { billFolders: folders });
  const r = await run(ctx, "billHandle", { type: "bill-test", branch_code: "2605", party_names: [] });
  assert.equal(r.used, true); assert.equal(r.to.length, 2);
  assert.equal((await run(ctx, "billHandle", { type: "bill-test", branch_code: "" })).used, false);
});
