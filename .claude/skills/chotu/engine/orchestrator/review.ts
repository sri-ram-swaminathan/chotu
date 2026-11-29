// /review — you decide what Chotu keeps looking at.
//
// Three queues, each item a card with ✅ Keep / ❌ Reject (cards and texts: reviewCards.ts):
//   programs   PhD positions, accelerator / hackathon / event postings. They skip the keyword filter, so listing
//              pages like AcademicTransfer bring in many irrelevant ones. Their deadlines stay out of your
//              brief, reminders and calendar until you keep them.
//   deadlines  deadlines found for the programs you watch (deadline hunter). Shown already; reject to drop.
//              "🚫 Drop all" also stops the hunter looking for that program.
//   companies  companies being tracked or with open roles. Rejecting stops fetching their job board,
//              filters their roles out and never recommends them.
//
// Every decision is stored (jobs.review / deadlines.review / companies.review), so nothing you reject comes back.
import type { Env } from "../env";
import { all, first, kvSet, run } from "../lib/db";
import { localDay, normalizeCompany, nowIso, truncate } from "../lib/util";
import { BLOCKED_PROGRAMS_KEY, blockedPrograms } from "../agents/deadlineAgent";
import {
  BATCH, companyCard, deadlineCard, programCard,
  type Card, type CompanyItem, type DeadlineItem, type ProgramItem, type Queue,
} from "./reviewCards";

export * from "./reviewCards";

// ── Queues ───────────────────────────────────────────────────────────────────
// Program postings that are live (or whose deadline was copied) and you haven't decided on.
const PROGRAMS_WHERE = `
  j.kind NOT IN ('job','internship') AND j.review IS NULL AND COALESCE(c.review, '') != 'rejected'
  AND (j.deadline IS NULL OR j.deadline >= date('now'))
  AND (j.stage IN ('ranked','scored','recommended')
       OR EXISTS (SELECT 1 FROM deadlines d WHERE d.job_id = j.id AND d.review = 'pending' AND d.status IN ('open','rolling')))`;

// Deadlines not tied to a posting (postings are reviewed as programs above), excluding your own.
const DEADLINES_WHERE = `
  d.job_id IS NULL AND d.kind != 'personal' AND d.review IN ('pending','auto') AND d.status IN ('open','rolling')
  AND (d.date IS NULL OR d.date >= date('now', '-1 day'))`;

// Companies you haven't decided on that are actually being looked at: a tracked job board or a live role.
const COMPANIES_WHERE = `
  c.review IS NULL AND (
    (c.ats IS NOT NULL AND c.ats_slug IS NOT NULL)
    OR EXISTS (SELECT 1 FROM jobs j WHERE j.company_id = c.id AND j.stage IN ('ranked','scored','recommended')))`;

export async function reviewCounts(env: Env): Promise<Record<Queue, number>> {
  const r = await first<Record<Queue, number>>(env.DB, `SELECT
    (SELECT COUNT(*) FROM jobs j JOIN companies c ON c.id = j.company_id WHERE ${PROGRAMS_WHERE}) AS programs,
    (SELECT COUNT(*) FROM deadlines d WHERE ${DEADLINES_WHERE}) AS deadlines,
    (SELECT COUNT(*) FROM companies c WHERE ${COMPANIES_WHERE}) AS companies`);
  return { programs: r?.programs ?? 0, deadlines: r?.deadlines ?? 0, companies: r?.companies ?? 0 };
}

/** Next undecided items of a queue, soonest deadline / most relevant first. */
export async function nextCards(env: Env, queue: Queue, limit = BATCH): Promise<Card[]> {
  const today = localDay(env.TIMEZONE);
  if (queue === "programs") {
    const rows = await all<ProgramItem>(env.DB, `
      SELECT j.id, j.kind, j.title, c.name AS company, j.location, j.url,
             COALESCE(j.deadline, (SELECT d.date FROM deadlines d WHERE d.job_id = j.id LIMIT 1)) AS deadline,
             s.fit, s.interest, s.summary, s.co_band
      FROM jobs j JOIN companies c ON c.id = j.company_id LEFT JOIN scores s ON s.job_id = j.id
      WHERE ${PROGRAMS_WHERE}
      ORDER BY deadline IS NULL, deadline, j.first_seen_at LIMIT ?`, limit);
    return rows.map((r) => programCard(r, today));
  }
  if (queue === "deadlines") {
    const rows = await all<DeadlineItem>(env.DB, `
      SELECT d.id, d.org, d.title, d.kind, d.date, d.status, d.source_url, d.evidence, d.confidence
      FROM deadlines d WHERE ${DEADLINES_WHERE} ORDER BY d.date IS NULL, d.date, d.org LIMIT ?`, limit);
    return rows.map((r) => deadlineCard(r, today));
  }
  // Companies Chotu found by itself first (you picked the targets.yaml ones), then those with roles, best first.
  const rows = await all<CompanyItem>(env.DB, `
    SELECT c.id, c.name, c.source, c.region, c.tags, c.domain, c.ats, c.visa_status, c.ind_sponsor,
      (SELECT COUNT(*) FROM jobs j WHERE j.company_id = c.id AND j.stage IN ('ranked','scored','recommended')) AS live_jobs,
      (SELECT j.title FROM jobs j JOIN scores s ON s.job_id = j.id WHERE j.company_id = c.id AND j.stage IN ('scored','recommended')
        ORDER BY s.combined DESC LIMIT 1) AS best_title,
      (SELECT MAX(s.combined) FROM jobs j JOIN scores s ON s.job_id = j.id WHERE j.company_id = c.id AND j.stage IN ('scored','recommended')) AS best_score
    FROM companies c WHERE ${COMPANIES_WHERE}
    ORDER BY c.source = 'targets', live_jobs = 0, best_score IS NULL, best_score DESC, c.name LIMIT ?`, limit);
  return rows.map(companyCard);
}

// ── Decisions ────────────────────────────────────────────────────────────────
const CLOSE_RECS = (where: string) =>
  `UPDATE recommendations SET status = 'ignored', ignore_reason = 'other', reason_note = 'Rejected in /review', decided_at = ?
   WHERE status = 'pending' AND ${where}`;

/** Apply a card button: type j(ob) / d(eadline) / c(ompany), action k(eep) / x (reject) / p (drop whole program). */
export async function applyReview(env: Env, type: string, action: string, id: string): Promise<string> {
  const now = nowIso();
  const keep = action === "k";

  if (type === "j") {
    const job = await first<{ title: string }>(env.DB, "SELECT title FROM jobs WHERE id = ?", id);
    if (!job) return "Not found";
    if (keep) {
      await env.DB.batch([
        env.DB.prepare("UPDATE jobs SET review = 'approved' WHERE id = ?").bind(id),
        env.DB.prepare("UPDATE deadlines SET review = 'approved', updated_at = ? WHERE job_id = ? AND review != 'rejected'").bind(now, id),
      ]);
      return "✅ Kept — its deadline is on your calendar";
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET review = 'rejected', stage = 'filtered_out', filter_reason = 'rejected in review' WHERE id = ?").bind(id),
      env.DB.prepare("UPDATE deadlines SET review = 'rejected', status = 'dismissed', updated_at = ? WHERE job_id = ?").bind(now, id),
      env.DB.prepare(CLOSE_RECS("job_id = ?")).bind(now, id),
    ]);
    return "❌ Rejected — won't show again";
  }

  if (type === "d") {
    const d = await first<{ org: string; org_norm: string }>(env.DB, "SELECT org, org_norm FROM deadlines WHERE id = ?", id);
    if (!d) return "Not found";
    if (keep) {
      await run(env.DB, "UPDATE deadlines SET review = 'approved', updated_at = ? WHERE id = ?", now, id);
      return "✅ Kept";
    }
    if (action === "p") {
      // The whole program: every deadline from it, and the hunter stops searching for new ones.
      await run(env.DB, "UPDATE deadlines SET review = 'rejected', status = 'dismissed', updated_at = ? WHERE org_norm = ? AND kind != 'personal'",
        now, d.org_norm);
      const blocked = await blockedPrograms(env);
      blocked.add(d.org_norm || normalizeCompany(d.org));
      await kvSet(env.DB, BLOCKED_PROGRAMS_KEY, JSON.stringify([...blocked]));
      return `🚫 Dropped everything from ${truncate(d.org, 30)}`;
    }
    await run(env.DB, "UPDATE deadlines SET review = 'rejected', status = 'dismissed', updated_at = ? WHERE id = ?", now, id);
    return "❌ Rejected";
  }

  if (type === "c") {
    const c = await first<{ name: string }>(env.DB, "SELECT name FROM companies WHERE id = ?", id);
    if (!c) return "Not found";
    if (keep) {
      await run(env.DB, "UPDATE companies SET review = 'approved' WHERE id = ?", id);
      return "✅ Kept — still tracking";
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE companies SET review = 'rejected' WHERE id = ?").bind(id),
      env.DB.prepare("UPDATE jobs SET stage = 'filtered_out', filter_reason = 'company rejected in review' WHERE company_id = ? AND stage IN ('new','ranked','scored')").bind(id),
      env.DB.prepare("UPDATE deadlines SET review = 'rejected', status = 'dismissed', updated_at = ? WHERE job_id IN (SELECT id FROM jobs WHERE company_id = ?)").bind(now, id),
      env.DB.prepare(CLOSE_RECS("(company_id = ? OR job_id IN (SELECT id FROM jobs WHERE company_id = ?))")).bind(now, id, id),
    ]);
    return `❌ Rejected — no longer tracking ${truncate(c.name, 30)}`;
  }
  return "Unknown item";
}
