// Application commands (/addapp, /status) and the main agent's editable instructions/examples. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeId, normalizeStatus, parseAddApp, parseStatus } from "../engine/orchestrator/appParse.ts";
import {
  addExample, addInstruction, configPrompt, removeExample, removeInstruction, updateInstruction, type AgentConfig,
} from "../engine/agents/agentConfig.ts";

test("/addapp parses company, role, status and note in any order", () => {
  assert.deepEqual(parseAddApp("/addapp Mollie | ML Engineer | applied | via referral"),
    { company: "Mollie", role: "ML Engineer", status: "applied", note: "via referral" });
  assert.deepEqual(parseAddApp("/addapp Booking Holdings — interview — Data Scientist"),
    { company: "Booking Holdings", role: "Data Scientist", status: "interview", note: null });
  assert.deepEqual(parseAddApp("/addapp Picnic"), { company: "Picnic", role: null, status: "applied", note: null });
  assert.equal(parseAddApp("/addapp Helsing | sent")!.status, "outreach_sent");
  assert.equal(parseAddApp("/addapp   "), null);
});

test("/status splits company names with spaces from the note at the first status word", () => {
  assert.deepEqual(parseStatus("/status Booking Holdings interview round 2"), { ref: "Booking Holdings", status: "interview", note: "round 2" });
  assert.deepEqual(parseStatus("/status 3fa2c1 rejected"), { ref: "3fa2c1", status: "rejected", note: null });
  assert.deepEqual(parseStatus("/status Adyen note recruiter called"), { ref: "Adyen", status: "note", note: "recruiter called" });
  assert.equal(parseStatus("/status Adyen"), null);
  assert.equal(parseStatus("/status interview"), null); // no reference before the status
});

test("status aliases and id detection", () => {
  assert.equal(normalizeStatus("Interviewing"), "interview");
  assert.equal(normalizeStatus("banana"), null);
  assert.equal(normalizeStatus("intent"), null); // not settable via /status
  assert.ok(looksLikeId("3fa2c1"));
  assert.ok(!looksLikeId("Adyen"));
});

const cfg = (): AgentConfig => ({ instructions: [], examples: [], nextId: 1 });

test("agent instructions: add, update, remove, prompt block", () => {
  const c = cfg();
  assert.equal(configPrompt(c), "");
  assert.equal(addInstruction(c, "Always include deadlines for PhDs.", "t"), "Added instruction #1.");
  assert.equal(addExample(c, "anything new at Helsing?", "company(Helsing), list jobs ≥7", "t"), "Added example #2.");
  assert.equal(updateInstruction(c, 1, "Always include deadlines and links for PhDs.", "t"), "Updated instruction #1.");
  const p = configPrompt(c);
  assert.match(p, /USER INSTRUCTIONS[\s\S]*deadlines and links/);
  assert.match(p, /USER: anything new at Helsing\?\nIDEAL: company\(Helsing\)/);
  assert.equal(removeInstruction(c, 9), "No instruction #9.");
  assert.equal(removeInstruction(c, 1), "Removed instruction #1.");
  assert.equal(removeExample(c, 2), "Removed example #2.");
  assert.equal(configPrompt(c), "");
  assert.equal(addInstruction(c, "  ", "t"), "Instruction text is empty.");
});
