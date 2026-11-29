// ─────────────────────────────────────────────────────────────────────────────
// DISCOVERY AGENT — weekly (and /discover). Finds companies and roles you never told it about.
// Performed by Claude (references/discovery.md):
//
//   reflect — read your profile + what you APPLIED to vs IGNORED (and why), propose hypotheses:
//             adjacent roles, sectors, concrete search queries (at least one outside your obvious lane)
//   search  — run them with web search
//   extract — concrete companies with a 0-10 relevance rating
//
// applyDiscovery() tracks every company rated ≥ 6 and queues a dossier for up to 3 rated ≥ 8
// (→ dossier → outreach draft → maybe an "explore" recommendation slot).
// ─────────────────────────────────────────────────────────────────────────────
import { z } from "zod";
import type { Env } from "../env";
import { first } from "../lib/db";
import { feedbackDigest } from "../orchestrator/feedback";
import { normalizeCompany, nowIso } from "../lib/util";
import { enqueue } from "../pipeline/tasks";
import { upsertCompany } from "../profile/sync";

export const DiscoveryResult = z.object({
  observations: z.array(z.string()).default([]),
  adjacent_roles: z.array(z.string()).default([]),
  queries: z.array(z.string()).default([]),
  companies: z.array(z.object({
    name: z.string(), domain: z.string().nullable().default(null), location: z.string().nullable().default(null),
    what: z.string(), stage: z.string().nullable().default(null), relevance: z.coerce.number().min(0).max(10), why: z.string().default(""),
  })),
});

export async function discoveryContext(env: Env) {
  const known = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM companies");
  return { recent_decisions: await feedbackDigest(env, 30), companies_already_tracked: known?.n ?? 0,
    note: "Use `sql` to check whether a company is already tracked (companies.normalized_name) before rating it as new." };
}

export async function applyDiscovery(env: Env, raw: unknown) {
  const d = DiscoveryResult.parse(raw);
  let added = 0, queued = 0;
  for (const c of d.companies.filter((c) => c.relevance >= 6)) {
    const existed = await first(env.DB, "SELECT 1 FROM companies WHERE normalized_name = ?", normalizeCompany(c.name));
    const id = await upsertCompany(env, { name: c.name, domain: c.domain, region: c.location, funded_stage: c.stage, source: "discovery" });
    if (!existed) added++;
    if (c.relevance >= 8 && queued < 3) {
      await enqueue(env, "research_company", { companyId: id }, `research:${id}:${nowIso().slice(0, 7)}`);
      queued++;
    }
  }
  return { hypotheses: d, found: d.companies.length, added, queued };
}
