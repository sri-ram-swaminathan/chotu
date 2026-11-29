// Analyze agent: schema tolerance, dedupe, facts lines and the Telegram message. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { Analysis, analysisMessage, dedupeCompanies, Extraction, factsLine } from "../engine/agents/analyzeFormat.ts";

test("extraction survives sloppy model output", () => {
  const ex = Extraction.parse({ companies: [{ name: "Sereact", domain: 5 }], ideas: "not a list" });
  assert.equal(ex.platform, "unknown");
  assert.equal(ex.companies[0]!.domain, null);
  assert.deepEqual(ex.ideas, []);
});

test("unknown verdicts fall back to maybe", () => {
  const a = Analysis.parse({ companies: [{ name: "Foo", verdict: "definitely" }] });
  assert.equal(a.companies[0]!.verdict, "maybe");
});

test("the same company twice (legal suffix) is listed once", () => {
  const xs = dedupeCompanies([{ name: "Picnic Technologies B.V." }, { name: "picnic" }, { name: "Mollie" }]);
  assert.deepEqual(xs.map((x) => x.name), ["Picnic Technologies B.V.", "Mollie"]);
});

test("facts line tells the judge what Chotu knows", () => {
  const base = { companyId: "c1", review: null, visa_status: null, ind_sponsor: false, tracked: false, live_jobs: 0, applications: [], liked: false, dossier: false };
  assert.match(factsLine({ ...base, name: "New Co", companyId: null }), /not in Chotu's database/);
  const f = factsLine({ ...base, name: "Lely", ind_sponsor: true, applications: ["rejected"], review: "rejected" });
  assert.match(f, /IND recognised-sponsor/);
  assert.match(f, /applications there: rejected/);
  assert.match(f, /REJECTED this company in \/review/);
});

test("message groups verdicts and only offers research buttons for research/maybe", () => {
  const a = Analysis.parse({
    summary: "VC lists 3 robotics startups that raised <seed> rounds",
    companies: [
      { name: "Sereact", verdict: "research", what_they_do: "Robot picking with foundation models", why: "Matches your CV + robotics projects", visa: "IND sponsor", next_step: "dossier + outreach" },
      { name: "Some Fund", verdict: "skip", why: "A VC fund, not an employer" },
      { name: "Acme Robotics", verdict: "maybe", why: "Great fit but Boston-only" },
    ],
    ideas: [{ idea: "Sim-to-real for grasping", why: "your thesis topic" }],
    take: "Pitch Sereact this week.",
  });
  const m = analysisMessage(a, "a1");
  assert.match(m.html, /✅ <b>Worth researching<\/b>[\s\S]*Sereact/);
  assert.match(m.html, /🤔 <b>Maybe<\/b>[\s\S]*Acme Robotics/);
  assert.match(m.html, /⏭ <b>Skip<\/b>[\s\S]*Some Fund<\/b> — A VC fund/);
  assert.match(m.html, /&lt;seed&gt;/); // escaped
  assert.deepEqual(m.keyboard.map((r) => r[0]!.callback_data), ["an:r:a1:0", "an:r:a1:2"]);
});

test("callback data stays under Telegram's 64 bytes with a uuid", () => {
  const a = Analysis.parse({ companies: Array.from({ length: 8 }, (_, i) => ({ name: `Company number ${i} with a long name`, verdict: "research" })) });
  const m = analysisMessage(a, "11111111-2222-3333-4444-555555555555");
  assert.equal(m.keyboard.length, 6); // capped
  for (const b of m.keyboard.flat()) assert.ok(Buffer.byteLength(b.callback_data!) <= 64);
});
