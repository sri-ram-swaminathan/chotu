// ─────────────────────────────────────────────────────────────────────────────
// RESEARCH AGENT — open-ended research on demand, performed by Claude (references/research-topic.md).
//   "Research computer-vision companies in defence & aerospace in Poland; top 3 for my profile."
//   "Which Eindhoven startups raised a seed round this year and could use an ML engineer?"
//   "What does the ELLIS PhD programme look for?"
//
// Claude plans the queries, searches, reads, and submits either an answer (question mode) or candidate
// companies + its ranked picks (companies mode). Hard rules stay in code (applyTopic):
//   • every candidate becomes a tracked company
//   • your constraints (pipeline/constraints.ts) and the visa agent's verdicts are checked deterministically
//   • a pick that breaks a constraint is dropped and listed under "filtered by your constraints"
// Each pick in the report gets a button that queues the deep dossier (companyResearch.ts).
// ─────────────────────────────────────────────────────────────────────────────
import { z } from "zod";
import type { Env } from "../env";
import { first, run } from "../lib/db";
import { escapeHtml, nowIso, truncate, uid } from "../lib/util";
import { checkConstraints, constraintsDigest } from "../pipeline/constraints";
import type { Profile } from "../profile/profile";
import { upsertCompany } from "../profile/sync";
import { feedbackDigest } from "../orchestrator/feedback";
import type { Keyboard } from "../telegram/api";
import { checkVisa, saveVisa, VISA_BADGE } from "./visaAgent";

const VisaVerdict = z.enum(["confirmed", "likely", "unknown", "unlikely"]);

const CandidateSchema = z.object({
  name: z.string(), domain: z.string().nullable().default(null), location: z.string().nullable().default(null),
  what: z.string(), stage: z.string().nullable().default(null), evidence: z.string().default(""),
  // Optional: a visa verdict Claude established from web evidence while researching.
  visa: VisaVerdict.nullable().optional(), visa_reasoning: z.string().nullable().optional(),
});
type Candidate = Omit<z.infer<typeof CandidateSchema>, "visa"> & { visa?: string; companyId?: string; visaNote?: string; blockers?: string[]; flags?: string[] };

const Pick = z.object({
  name: z.string(),
  why_fit: z.string(),
  how_to_help: z.array(z.string()).default([]),   // concrete ways to be useful even without an opening
  next_step: z.string(),
  risks: z.array(z.string()).default([]),
});

export const TopicResult = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("question"), answer: z.string(), sources: z.array(z.string()).default([]) }),
  z.object({
    mode: z.literal("companies"),
    explicit_location: z.boolean().default(false), // did the request name a place? (then location is a flag, not a blocker)
    summary: z.string(),
    candidates: z.array(CandidateSchema).max(15),
    picks: z.array(Pick),
    also_considered: z.array(z.string()).default([]),
    sources: z.array(z.string()).default([]),
  }),
]);

export interface Report {
  mode: "companies" | "question";
  summary: string;
  answer?: string;
  picks: z.infer<typeof Pick>[];
  also_considered: string[];
  candidates?: Candidate[];
}

/** Create a report row (status queued). The research_topic task fills it in. */
export async function createReport(env: Env, request: string): Promise<string> {
  const id = uid();
  await run(env.DB, "INSERT INTO research_reports(id, request, status, created_at) VALUES (?, ?, 'queued', ?)", id, request, nowIso());
  return id;
}

/** research_topic task: the request plus what Claude needs to judge fit (profile is printed separately). */
export async function topicContext(env: Env, profile: Profile, reportId: string) {
  const row = await first<{ request: string; status: string }>(env.DB, "SELECT request, status FROM research_reports WHERE id = ?", reportId);
  if (!row) throw new Error(`report ${reportId} not found`);
  return {
    report_id: reportId, request: row.request, status: row.status,
    constraints: constraintsDigest(profile.constraints),
    past_decisions: await feedbackDigest(env, 20),
  };
}

/** research_topic task result → deterministic checks → stored report. */
export async function applyTopic(env: Env, profile: Profile, reportId: string, raw: unknown): Promise<{ request: string; report: Report }> {
  const row = await first<{ request: string }>(env.DB, "SELECT request FROM research_reports WHERE id = ?", reportId);
  if (!row) throw new Error(`report ${reportId} not found`);
  const d = TopicResult.parse(raw);
  let report: Report;
  if (d.mode === "question") {
    report = { mode: "question", answer: d.answer, summary: truncate(d.answer, 300), picks: [], also_considered: [] };
  } else {
    const candidates: Candidate[] = [];
    for (const c of d.candidates) {
      const companyId = await upsertCompany(env, { name: c.name, domain: c.domain, region: c.location, funded_stage: c.stage, source: "research" });
      if (c.visa && c.visa !== "unknown" && c.visa_reasoning) await saveVisa(env, companyId, c.visa, `From topic research: ${c.visa_reasoning}`);
      let visa: string | undefined = c.visa ?? undefined;
      let visaNote: string | undefined = c.visa_reasoning ?? undefined;
      if (profile.constraints.visa.needs_sponsorship) {
        const v = await checkVisa(env, companyId, { location: c.location }); // IND register / cache / rules; queues a check otherwise
        if (!v.pending) { visa = v.status; visaNote = v.evidence; }
      }
      const res = checkConstraints(profile.constraints, { location: c.location, text: `${c.what} ${c.evidence}`, visa },
        { explicitLocation: d.explicit_location });
      candidates.push({ ...c, companyId, visa, visaNote, blockers: res.blockers, flags: res.flags });
    }
    const blocked = new Set(candidates.filter((c) => c.blockers?.length).map((c) => c.name.toLowerCase()));
    report = {
      mode: "companies", summary: d.summary, candidates, also_considered: d.also_considered,
      picks: d.picks.filter((p) => !blocked.has(p.name.toLowerCase())),
    };
  }
  await run(env.DB, "UPDATE research_reports SET status='done', report=?, sources=?, model='claude', finished_at=? WHERE id=?",
    JSON.stringify(report), JSON.stringify([...new Set(d.sources)]), nowIso(), reportId);
  return { request: row.request, report };
}

export function reportHtml(request: string, r: Report): { html: string; keyboard: Keyboard } {
  if (r.mode === "question") return { html: `🔬 <b>${escapeHtml(truncate(request, 120))}</b>\n\n${escapeHtml(r.answer ?? r.summary)}`, keyboard: [] };
  const byName = new Map((r.candidates ?? []).map((c) => [c.name.toLowerCase(), c]));
  const lines = [`🔬 <b>${escapeHtml(truncate(request, 120))}</b>`, escapeHtml(r.summary)];
  const keyboard: Keyboard = [];
  r.picks.forEach((p, i) => {
    const c = byName.get(p.name.toLowerCase());
    lines.push(`\n<b>${i + 1}. ${escapeHtml(p.name)}</b>${c?.location ? ` · ${escapeHtml(c.location)}` : ""}${c ? ` · 🛂 ${VISA_BADGE[c.visa ?? "unknown"] ?? "⚪"}` : ""}`);
    if (c?.what) lines.push(`<i>${escapeHtml(truncate(c.what, 160))}</i>`);
    lines.push(`✅ ${escapeHtml(p.why_fit)}`);
    for (const h of p.how_to_help.slice(0, 3)) lines.push(`🛠 ${escapeHtml(h)}`);
    if (p.risks.length) lines.push(`⚠️ ${escapeHtml(p.risks.join("; "))}`);
    lines.push(`👉 ${escapeHtml(p.next_step)}`);
    if (c?.companyId) keyboard.push([{ text: `🏢 Dossier + outreach: ${truncate(p.name, 24)}`, callback_data: `research:${c.companyId}` }]);
  });
  if (r.also_considered.length) lines.push(`\nAlso considered: ${escapeHtml(r.also_considered.slice(0, 8).join(", "))}`);
  const blocked = (r.candidates ?? []).filter((c) => c.blockers?.length);
  if (blocked.length) lines.push(`Filtered by your constraints: ${escapeHtml(blocked.slice(0, 6).map((c) => `${c.name} (${c.blockers![0]})`).join(", "))}`);
  return { html: lines.join("\n"), keyboard };
}
