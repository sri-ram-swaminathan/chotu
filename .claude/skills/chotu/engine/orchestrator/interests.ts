// ─────────────────────────────────────────────────────────────────────────────
// INTERESTS & BELIEFS — you tell Chotu about companies you find interesting, and why.
//
//   /like Sereact — robot manipulation with foundation models, small team, Stuttgart is fine
//   /like https://jobs.ashbyhq.com/sereact — …
//
// What happens (task "like_company"):
//   1. The company is added/updated and its job board found (from the URL, or by probing the usual ATSs),
//      so its openings are fetched every day from now on.
//   2. Your reason is stored (table company_interest).
//   3. The BELIEFS document is rewritten by Claude (update_beliefs task, references/beliefs.md): a short list of what Chotu has learned about your preferences,
//      from every company you flagged + your apply/skip feedback. It's stored in kv "beliefs" and
//      loadProfile() puts it into every profile digest, so scoring ("interest"), the daily recommender,
//      discovery and research all use it.
//   4. A company dossier is queued (research agent), with outreach ideas.
//
// See your beliefs any time with /beliefs. They're regenerated from the evidence each time, not appended,
// so a preference you've since contradicted fades out.
// ─────────────────────────────────────────────────────────────────────────────
import { z } from "zod";
import type { Env } from "../env";
import { all, first, kvGet, kvSet, run } from "../lib/db";
import { escapeHtml, normalizeCompany, nowIso, truncate, uid } from "../lib/util";
import { enqueue } from "../pipeline/tasks";
import { upsertCompany } from "../profile/sync";
import { detectAts, probeAts } from "../sources/ats";
import { companyFromTarget } from "./likeParse";
export { parseLike } from "./likeParse";
import { feedbackDigest } from "./feedback";

export async function likeCompany(env: Env, p: { input: string; reason: string }) {
  const { name, domain, url } = companyFromTarget(p.input);
  const known = await first<{ id: string; name: string; ats: string | null; ats_slug: string | null; domain: string | null }>(env.DB,
    "SELECT id, name, ats, ats_slug, domain FROM companies WHERE normalized_name = ? OR (? IS NOT NULL AND domain = ?) LIMIT 1",
    normalizeCompany(name), domain, domain);
  const board = (url && detectAts(url)) || (known?.ats ? { ats: known.ats, slug: known.ats_slug! } : await probeAts(name, domain ?? known?.domain));
  const companyId = await upsertCompany(env, {
    name: known?.name ?? name, domain, ats: board?.ats ?? null, ats_slug: board?.slug ?? null, tags: "liked", source: "liked",
  });
  await run(env.DB, "INSERT INTO company_interest(id, company_id, reason, input, created_at) VALUES (?, ?, ?, ?, ?)",
    uid(), companyId, truncate(p.reason, 1000), p.input, nowIso());

  if (board) await enqueue(env, "fetch_company", { companyId }, `fetch:${companyId}:liked`);
  await enqueue(env, "research_company", { companyId }, `research:${companyId}:${nowIso().slice(0, 10)}`);
  await enqueue(env, "update_beliefs", {}, `beliefs:${nowIso().slice(0, 13)}`);
  return { companyId, name: known?.name ?? name, board };
}

export async function interestDigest(env: Env, limit = 30): Promise<string> {
  const rows = await all<{ name: string; reason: string; tags: string | null; created_at: string }>(env.DB,
    `SELECT c.name, i.reason, c.tags, i.created_at FROM company_interest i JOIN companies c ON c.id = i.company_id
     ORDER BY i.created_at DESC LIMIT ?`, limit);
  return rows.map((r) => `- ${r.name}${r.tags ? ` [${r.tags}]` : ""}: "${truncate(r.reason, 300)}"`).join("\n");
}

export const BeliefsSchema = z.object({ beliefs: z.array(z.string()).min(1).max(15) });

/** update_beliefs task: ALL the evidence, so the document is re-derived rather than appended to. */
export async function beliefsContext(env: Env) {
  const [interests, decisions, previous] = await Promise.all([interestDigest(env, 40), feedbackDigest(env, 30), kvGet(env.DB, "beliefs")]);
  return {
    flagged_companies_newest_first: interests || "(none)",
    apply_skip_decisions: decisions,
    previous_beliefs: previous || "(none)",
  };
}

/** update_beliefs task result: {beliefs: [str]}. */
export async function applyBeliefs(env: Env, raw: unknown): Promise<string> {
  const data = BeliefsSchema.parse(raw);
  const doc = data.beliefs.map((b) => `- ${b.replace(/^[-•]\s*/, "")}`).join("\n");
  await kvSet(env.DB, "beliefs", doc);
  await kvSet(env.DB, "beliefs_updated_at", nowIso());
  return doc;
}

export async function beliefsMessage(env: Env): Promise<string> {
  const [doc, at, n] = await Promise.all([
    kvGet(env.DB, "beliefs"), kvGet(env.DB, "beliefs_updated_at"),
    first<{ n: number }>(env.DB, "SELECT COUNT(DISTINCT company_id) AS n FROM company_interest"),
  ]);
  if (!doc) return "🧠 No beliefs yet. Flag a company you like:\n<code>/like Sereact — robot learning with foundation models, small strong team</code>";
  return `🧠 <b>What I've learned about you</b> <i>(from ${n?.n ?? 0} companies you flagged + your feedback; updated ${escapeHtml((at ?? "").slice(0, 10))})</i>\n${escapeHtml(doc)}`;
}
