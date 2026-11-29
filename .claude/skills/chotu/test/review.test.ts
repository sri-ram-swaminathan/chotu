// /review: queue parsing, cards and texts. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  briefReviewLine, companyCard, deadlineCard, parseQueue, programCard, reviewFooter, reviewHeader,
} from "../engine/orchestrator/reviewCards.ts";

test("review queue names are forgiving", () => {
  assert.equal(parseQueue("phd"), "programs");
  assert.equal(parseQueue("PhDs"), "programs");
  assert.equal(parseQueue(" deadlines "), "deadlines");
  assert.equal(parseQueue("company"), "companies");
  assert.equal(parseQueue("companies"), "companies");
  assert.equal(parseQueue(""), null);
  assert.equal(parseQueue("banana"), null);
});

test("program card shows the deadline and keep/reject buttons with short callback data", () => {
  const c = programCard({
    id: "11111111-2222-3333-4444-555555555555", kind: "phd", title: "PhD Position: Movement Ecology", company: "Radboud University",
    location: "Nijmegen", url: "https://example.org/phd", deadline: "2026-12-13", fit: 3, interest: 2, summary: "Ecology <field work>", co_band: "skip",
  }, "2026-11-14");
  assert.match(c.html, /🎓/);
  assert.match(c.html, /in 29d/);
  assert.match(c.html, /&lt;field work&gt;/); // escaped
  assert.deepEqual(c.keyboard[0]!.map((b) => b.callback_data), [
    "rv:j:k:11111111-2222-3333-4444-555555555555", "rv:j:x:11111111-2222-3333-4444-555555555555"]);
  for (const b of c.keyboard.flat()) assert.ok(Buffer.byteLength(b.callback_data!) <= 64, "Telegram limit is 64 bytes");
});

test("deadline card offers dropping the whole program; rolling deadlines say so", () => {
  const c = deadlineCard({
    id: "d1", org: "Antler", title: "Canada Rolling intake", kind: "accelerator", date: null, status: "rolling",
    source_url: null, evidence: null, confidence: "verified",
  }, "2026-11-14");
  assert.match(c.html, /rolling/);
  assert.equal(c.keyboard[1]![0]!.callback_data, "rv:d:p:d1");
});

test("company card explains where it came from and what's open", () => {
  const c = companyCard({
    id: "c1", name: "Acme", source: "watch:https://www.ycombinator.com/jobs", region: null, tags: null, domain: "acme.dev",
    ats: null, visa_status: null, ind_sponsor: 0, live_jobs: 2, best_title: "CV Engineer", best_score: 7.25,
  });
  assert.match(c.html, /found via ycombinator\.com\/jobs/);
  assert.match(c.html, /2 open roles — best: CV Engineer \(7\.3\)/);
  assert.match(c.html, /href="https:\/\/acme\.dev"/);
});

test("header, footer and brief line", () => {
  const none = { programs: 0, deadlines: 0, companies: 0 };
  assert.match(reviewHeader(none, null), /Nothing to review/);
  assert.equal(briefReviewLine(none), null);
  const some = { programs: 6, deadlines: 1, companies: 40 };
  assert.match(reviewHeader(some, "programs"), /47 items waiting/);
  assert.match(briefReviewLine(some)!, /6 PhD\/program postings · 1 deadline · 40 companies/);
  assert.equal(reviewFooter("programs", 0), null);
  assert.equal(reviewFooter("programs", 3)!.keyboard[0]![0]!.callback_data, "rv:more:programs");
});
