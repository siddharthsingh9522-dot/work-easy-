// Bill Mail: To / CC from the old mails of the same branch (thunderbird_extension/bill-core.js)
const test = require("node:test"), assert = require("node:assert/strict");
const B = require("../../thunderbird_extension/bill-core.js");

const subj = (bill, party) => `SCM Retail Express:-Bill No.- ${bill} Auto Generated Freight Bill For The M/S:-${party}`;
const ctx = { branch_code: "2605", branch_name: "PITHAMPUR", party_names: ["ACME LTD"], bill_nos: ["260526200999"] };

test("subject -> bill number and party", () => {
  assert.deepEqual(B.parseSubject(subj("260526200841", "ACME LTD")), { bill: "260526200841", party: "ACME LTD", isBillMail: true });
  assert.equal(B.parseSubject("Hello").isBillMail, false);
});

test("bill number belongs to the branch (4 digit and 3 digit codes)", () => {
  assert.ok(B.billBelongsToBranch("260526200841", "2605"));
  assert.ok(!B.billBelongsToBranch("260526200841", "2606"));
  assert.ok(B.billBelongsToBranch("30126200841", "301"));          // 3 digit code: 11 digit bill
  assert.ok(!B.billBelongsToBranch("301226200841", "301"));        // that is branch 3012
});

test("only mails of the same branch qualify; same party scores higher", () => {
  const same = B.scoreOld({ subject: subj("260526200841", "ACME LTD") }, ctx);
  const other = B.scoreOld({ subject: subj("260526200842", "BETA CO") }, ctx);
  const foreign = B.scoreOld({ subject: subj("130726200841", "ACME LTD") }, ctx);
  assert.ok(same.score > other.score && other.score >= B.MIN_SCORE);
  assert.ok(foreign.score < B.MIN_SCORE);
  assert.ok(B.scoreOld({ subject: "Re: lunch" }, ctx).score < B.MIN_SCORE);
});

test("pickTop keeps the newest N of the same branch", () => {
  const c = [1, 2, 3, 4, 5, 6].map(d => ({ date: `2026-0${d}-01`, score: 60 }));
  c.push({ date: "2026-12-01", score: 10 });                       // not this branch
  const top = B.pickTop(c, 4);
  assert.equal(top.length, 4);
  assert.deepEqual(top.map(x => x.date), ["2026-06-01", "2026-05-01", "2026-04-01", "2026-03-01"]);
});

test("addresses keep their display names, quotes and are lower-cased", () => {
  const r = B.parseAddrs(['2601 Mayank DBP <Mayank@olsc.in>, "Sharma, Raj" <raj@x.com>', "plain@x.com"]);
  assert.deepEqual(r.map(x => x.disp), ["2601 Mayank DBP <mayank@olsc.in>", '"Sharma, Raj" <raj@x.com>', "plain@x.com"]);
});

test("consensus: address stays when it was on >= 2 of the old mails", () => {
  const m = [
    { to: ["bm@x.in", "ops@x.in"], cc: ["boss@x.in", "ho@x.in"] },
    { to: ["BM@x.in", "ops@x.in", "oneoff@x.in"], cc: ["boss@x.in"] },
    { to: ["bm@x.in", "ops@x.in"], cc: ["boss@x.in", "ho@x.in"] },
    { to: ["bm@x.in"], cc: ["boss@x.in", "ho@x.in"] },
  ];
  const r = B.consensus(m, 2);
  assert.deepEqual(r.to, ["bm@x.in", "ops@x.in"]);
  assert.deepEqual(r.cc, ["boss@x.in", "ho@x.in"]);
  assert.deepEqual(r.dropped, [{ addr: "oneoff@x.in", n: 1 }]);
  assert.equal(B.consensus(m, 1).to.includes("oneoff@x.in"), true);          // 1 = everybody
});

test("consensus with fewer old mails than the threshold keeps everything of those mails", () => {
  const r = B.consensus([{ to: ["a@x.in"], cc: ["c@x.in"] }], 2);
  assert.deepEqual([r.to, r.cc, r.need], [["a@x.in"], ["c@x.in"], 1]);
});

test("someone who was in To once and CC twice is a CC; CC never repeats a To address", () => {
  const r = B.consensus([{ to: ["a@x.in", "p@x.in"], cc: ["q@x.in"] }, { to: ["a@x.in"], cc: ["p@x.in", "q@x.in"] }, { to: ["a@x.in", "q@x.in"], cc: ["p@x.in"] }], 2);
  assert.deepEqual(r.to, ["a@x.in"]);
  assert.deepEqual(r.cc, ["p@x.in", "q@x.in"]);
  assert.ok(!r.cc.some(x => r.to.includes(x)));
});

test("no common To -> newest old mail is used as it was", () => {
  const r = B.consensus([{ to: ["a@x.in"], cc: [] }, { to: ["b@x.in"], cc: [] }], 2);
  assert.deepEqual(r.to, ["a@x.in"]);
  assert.match(r.note, /sabse nayi/);
});

test("mergeApp adds the web app's recipients without duplicates", () => {
  const r = B.mergeApp({ to: ["a@x.in"], cc: ["c@x.in"] }, { to: ["A@x.in", "n@x.in"], cc: ["c@x.in", "m@x.in"] });
  assert.deepEqual([r.to, r.cc], [["a@x.in", "n@x.in"], ["c@x.in", "m@x.in"]]);
});
