// Stage 2 of the funnel: Claude reads the full job + your profile and scores two axes.
//   fit      — would a hiring manager see you as a strong applicant?
//   interest — does this match what YOU want (goals.md)?
// It must cite evidence, so you can audit why something scored high.
//
// Two halves: scoringContext() prints the jobs for Claude (`score next`); applyScore() validates Claude's
// JSON (`score submit`) and runs everything that follows from a score. The rubric Claude applies lives in
// references/scoring.md.
import { z } from "zod";
import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { nowIso, truncate } from "../lib/util";
import type { Profile } from "../profile/profile";
import { enqueue } from "./tasks";
import { fetchJobDescription } from "../sources/ats";
import { isNetherlandsLocation } from "./visa";
import { bandForScore, blendScores, CONFIDENCE, decisionFor, LEGITIMACY, meetsBand } from "./careerOps";

// Lenient where it's harmless (numbers as strings, one evidence item too many, a long summary) so a good
// score isn't thrown away over formatting; strict where it matters (the visa enum, the 0-10 range).
const list = z.array(z.string()).default([]).transform((a) => a.slice(0, 6));
const dim = z.coerce.number().min(1).max(5);
export const ScoreSchema = z.object({
  job_id: z.string(),
  fit: z.coerce.number().min(0).max(10),
  fit_evidence: list,
  fit_gaps: list,
  interest: z.coerce.number().min(0).max(10),
  interest_evidence: list,
  visa_mention: z.enum(["sponsors", "no_sponsorship", "none"]).catch("none"),
  seniority_ok: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]),
  summary: z.string().transform((s) => s.slice(0, 600)),
  // career-ops evaluation (see careerOps.ts). Optional + lenient: a model that skips it still yields a usable score.
  career_ops: z.object({
    cv_match: dim,
    north_star: dim,
    comp: dim.nullable().catch(null),
    culture: dim.nullable().catch(null),
    red_flags: dim,
    red_flag_notes: list,
    archetype: z.string().nullable().catch(null),
    global: z.coerce.number().min(1).max(5),
    legitimacy: z.enum(LEGITIMACY).catch("high"),
    confidence: z.enum(CONFIDENCE).catch("medium"),
  }).optional().catch(undefined),
});

interface JobRow {
  id: string; title: string; kind: string; location: string | null; description: string | null; url: string | null;
  deadline: string | null; company_id: string; company: string; ind_sponsor: number; funded_stage: string | null; visa: string;
  posted_at: string | null;
}

/** Jobs to score next: ones an instant alert is waiting on, then /add, then the keyword ranking, then backfill. */
export async function scoreQueue(env: Env, limit: number): Promise<string[]> {
  const urgent = await all<{ id: string }>(env.DB, `
    SELECT j.id FROM jobs j WHERE j.stage = 'ranked' AND (
      j.id IN (SELECT json_extract(payload, '$.jobId') FROM tasks WHERE type = 'alert_job' AND status = 'queued')
      OR EXISTS (SELECT 1 FROM kv WHERE kv.key = 'notify_on_score:' || j.id))
    ORDER BY j.first_seen_at DESC LIMIT ?`, limit);
  const ids = urgent.map((r) => r.id);
  if (ids.length < limit) {
    const rest = await all<{ id: string }>(env.DB,
      `SELECT id FROM jobs WHERE stage = 'ranked'
       ORDER BY (kind NOT IN ('job','internship')) DESC, keyword_score DESC, first_seen_at DESC LIMIT ?`, limit);
    for (const r of rest) if (ids.length < limit && !ids.includes(r.id)) ids.push(r.id);
  }
  // Nothing new to score → re-score jobs scored before career-ops scoring existed, best first, still-live ones only
  // (not yet recommended/alerted/applied, seen in the last 45 days), so they backfill gradually.
  if (!ids.length) {
    ids.push(...(await all<{ id: string }>(env.DB,
      `SELECT j.id FROM jobs j JOIN scores s ON s.job_id = j.id
       WHERE j.stage = 'scored' AND s.co_global IS NULL AND j.first_seen_at >= datetime('now', '-45 days')
         AND j.id NOT IN (SELECT job_id FROM recommendations WHERE job_id IS NOT NULL)
         AND j.id NOT IN (SELECT job_id FROM alerts)
       ORDER BY s.combined DESC LIMIT ?`, limit)).map((r) => r.id));
  }
  return ids;
}

/** What Claude needs to score these jobs (the profile is printed separately: `profile`). */
export async function scoringContext(env: Env, jobIds: string[]) {
  const out = [];
  for (const id of jobIds) {
    const job = await first<JobRow>(env.DB,
      `SELECT j.*, c.name AS company, c.ind_sponsor, c.funded_stage FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`, id);
    if (!job) continue;
    // Some sources (Workday) list jobs without descriptions: fetch it now, only for jobs worth scoring.
    if (!job.description && job.url) {
      const desc = await fetchJobDescription(job.url).catch(() => null);
      if (desc) {
        job.description = desc;
        await run(env.DB, "UPDATE jobs SET description = ? WHERE id = ?", desc, job.id);
      }
    }
    out.push({
      job_id: job.id, kind: job.kind, company: job.company, company_stage: job.funded_stage,
      ind_recognised_sponsor: !!job.ind_sponsor, title: job.title, location: job.location ?? "unknown",
      deadline: job.deadline, posted: job.posted_at?.slice(0, 10) ?? null, url: job.url,
      description: truncate(job.description, 7000) || "(no description available — score conservatively from the title)",
    });
  }
  return { today: nowIso().slice(0, 10), jobs: out };
}

/** Store one score from Claude and run its consequences (hard visa stop, auto-research of strong matches). */
export async function applyScore(env: Env, profile: Profile, raw: unknown) {
  const data = ScoreSchema.parse(raw);
  const model = "claude";
  const job = await first<JobRow>(env.DB,
    `SELECT j.*, c.name AS company, c.ind_sponsor, c.funded_stage FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`, data.job_id);
  if (!job) throw new Error(`job ${data.job_id} not found`);

  const w = profile.scoring.weights;
  let chotu = (w.fit * data.fit + w.interest * data.interest) / (w.fit + w.interest);
  if (!data.seniority_ok) chotu -= 2;
  if (job.visa === "unknown") chotu -= 0.5; // small nudge toward companies that can definitely sponsor
  let closingSoon = 0;
  if (job.deadline) {
    const days = (Date.parse(job.deadline) - Date.now()) / 86_400_000;
    if (days >= 0 && days < 10) closingSoon = 0.5; // closing soon → surface it
  }

  // career-ops: band + decision from its own score→action table. A no-sponsorship clause is a hard stop.
  const co = data.career_ops;
  const hardStop = data.visa_mention === "no_sponsorship" && profile.constraints.visa.needs_sponsorship;
  const band = co ? bandForScore(co.global)?.id ?? null : null;
  const decision = co ? decisionFor(co.global, { hardStop, suspicious: co.legitimacy === "suspicious" }) : null;
  const combined = blendScores(chotu, co?.global, profile.scoring.career_ops.weight) + closingSoon;

  await run(
    env.DB,
    `INSERT INTO scores(job_id, fit, interest, combined, summary, fit_evidence, fit_gaps, interest_evidence, visa_mention, model, scored_at,
                        chotu_combined, co_global, co_cv_match, co_north_star, co_comp, co_culture, co_red_flags, co_red_flag_notes,
                        co_archetype, co_band, co_decision, co_legitimacy, co_confidence)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(job_id) DO UPDATE SET fit=excluded.fit, interest=excluded.interest, combined=excluded.combined,
       summary=excluded.summary, fit_evidence=excluded.fit_evidence, fit_gaps=excluded.fit_gaps,
       interest_evidence=excluded.interest_evidence, visa_mention=excluded.visa_mention, model=excluded.model, scored_at=excluded.scored_at,
       chotu_combined=excluded.chotu_combined, co_global=excluded.co_global, co_cv_match=excluded.co_cv_match,
       co_north_star=excluded.co_north_star, co_comp=excluded.co_comp, co_culture=excluded.co_culture, co_red_flags=excluded.co_red_flags,
       co_red_flag_notes=excluded.co_red_flag_notes, co_archetype=excluded.co_archetype, co_band=excluded.co_band,
       co_decision=excluded.co_decision, co_legitimacy=excluded.co_legitimacy, co_confidence=excluded.co_confidence`,
    job.id, data.fit, data.interest, combined, data.summary, JSON.stringify(data.fit_evidence), JSON.stringify(data.fit_gaps),
    JSON.stringify(data.interest_evidence), data.visa_mention, model, nowIso(),
    chotu, co?.global ?? null, co?.cv_match ?? null, co?.north_star ?? null, co?.comp ?? null, co?.culture ?? null,
    co?.red_flags ?? null, co ? JSON.stringify(co.red_flag_notes) : null, co?.archetype ?? null, band, decision,
    co?.legitimacy ?? null, co?.confidence ?? null,
  );

  if (hardStop) {
    await run(env.DB, "UPDATE jobs SET stage='filtered_out', visa='blocked', filter_reason='visa: LLM found no-sponsorship clause' WHERE id=?", job.id);
    return { jobId: job.id, combined, blocked: true, researchQueued: false };
  }
  // Re-check the company: the IND register (or our matching of it) may have changed since this job was ingested.
  const indCounts = !!job.ind_sponsor && isNetherlandsLocation(job.location) !== false; // IND = Dutch jobs only
  const visa = data.visa_mention === "sponsors" || indCounts ? "confirmed" : job.visa;
  await run(env.DB, "UPDATE jobs SET stage='scored', visa=? WHERE id=?", visa, job.id);

  // Strong candidates trigger company research automatically (once per company per month).
  // Research is the most LLM-hungry agent (~15-20 calls per dossier), so cap automatic dossiers per day.
  const researchedToday = await first<{ n: number }>(env.DB,
    "SELECT COUNT(*) AS n FROM tasks WHERE type = 'research_company' AND created_at >= datetime('now', '-24 hours')");
  const strong = co ? meetsBand(co.global, profile.scoring.career_ops.research_min_band) && decision === "Apply"
                    : combined >= profile.scoring.research_threshold;
  let researchQueued = false;
  if (strong && (researchedToday?.n ?? 0) < profile.scoring.research_per_day) {
    const month = nowIso().slice(0, 7);
    await enqueue(env, "research_company", { companyId: job.company_id, jobId: job.id }, `research:${job.company_id}:${month}`);
    researchQueued = true;
  }
  return { jobId: job.id, combined, blocked: false, researchQueued };
}
