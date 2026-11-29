// ─────────────────────────────────────────────────────────────────────────────
// COMPANY RESEARCH AGENT — now performed by Claude (references/research-company.md).
//
// Goal: for a (usually small) company, build a dossier good enough to write a handcrafted
// outreach email with a concrete proof-of-work idea — instead of being applicant #10,000.
//
//   researchContext()  — deterministic: the company row, the open role, your LinkedIn contacts there,
//                        the last dossier, the visa verdict so far. Claude then reads the company's site,
//                        searches the web (funding, news, people, stack, visa evidence) and writes:
//   applyResearch()    — validates the dossier + outreach (zod), stores them, feeds facts back into the
//                        company row (domain, stage, funding, headcount, visa verdict).
// ─────────────────────────────────────────────────────────────────────────────
import { z } from "zod";
import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { nowIso, truncate, uid } from "../lib/util";
import { saveVisa } from "./visaAgent";

interface CompanyRow {
  id: string; name: string; domain: string | null; region: string | null; funded_stage: string | null; ind_sponsor: number;
  tags: string | null; headcount: string | null; visa_status: string | null; visa_evidence: string | null;
}
interface ContactRow { first_name: string; last_name: string; position: string; url: string }

// LLMs write "2-3 days" or "~2" for estimates: take the first number, default 3.
const EffortDays = z.preprocess((v) => (typeof v === "string" ? Number(v.match(/\d+(\.\d+)?/)?.[0]) : v), z.number().catch(3));

export const DossierSchema = z.object({
  one_liner: z.string(),
  product: z.string(),
  customers: z.string().default(""),
  business_model: z.string().default(""),
  stage: z.string().default("unknown"),
  funding: z.object({
    total_eur: z.coerce.number().nullable().catch(null).default(null),
    last_round: z.string().nullable().default(null),
    investors: z.array(z.string()).default([]),
  }).default({}),
  headcount_estimate: z.string().default("unknown"),
  hq: z.string().default("unknown"),
  locations: z.array(z.string()).default([]),
  tech_stack: z.array(z.string()).default([]),
  recent_news: z.array(z.string()).default([]),
  hiring_signals: z.array(z.string()).default([]),
  people: z.array(z.object({ name: z.string(), role: z.string(), why_contact: z.string().default("") })).default([]),
  visa_assessment: z.object({ verdict: z.enum(["confirmed", "likely", "unknown", "unlikely"]), reasoning: z.string() }),
  fit_for_me: z.object({ score: z.coerce.number().min(0).max(10), reasons: z.array(z.string()).default([]) }),
  interest_for_me: z.object({ score: z.coerce.number().min(0).max(10), reasons: z.array(z.string()).default([]) }),
  pain_points_i_could_help_with: z.array(z.string()).default([]),
  proof_of_work_ideas: z.array(z.object({ title: z.string(), description: z.string(), effort_days: EffortDays })).default([]),
  red_flags: z.array(z.string()).default([]),
});
export type Dossier = z.infer<typeof DossierSchema>;

export const OutreachSchema = z.object({
  recipient_name: z.string().nullable(),
  recipient_role: z.string(),
  channel: z.enum(["email", "linkedin"]),
  subject: z.string(),
  body: z.string(),
  proof_of_work: z.object({ title: z.string(), description: z.string(), effort_days: EffortDays }),
  warm_intro_message: z.string().nullable().default(null),
  follow_up_days: z.coerce.number().catch(5).default(5),
});
export type Outreach = z.infer<typeof OutreachSchema>;

export const ResearchResult = z.object({
  domain: z.string().nullable().optional(),
  dossier: DossierSchema,
  outreach: OutreachSchema.nullable().default(null),
  sources: z.array(z.string()).default([]),
});

/** research_company task: everything known before Claude starts researching. */
export async function researchContext(env: Env, p: { companyId: string; jobId?: string | null }) {
  const company = await first<CompanyRow>(env.DB, "SELECT * FROM companies WHERE id = ?", p.companyId);
  if (!company) throw new Error(`company ${p.companyId} not found`);
  const job = p.jobId
    ? await first<{ title: string; url: string | null; description: string | null }>(env.DB, "SELECT title, url, description FROM jobs WHERE id = ?", p.jobId)
    : null;
  const contacts = await all<ContactRow>(env.DB,
    "SELECT first_name, last_name, position, url FROM contacts WHERE normalized_company = (SELECT normalized_name FROM companies WHERE id = ?) LIMIT 10",
    p.companyId);
  const last = await first<{ dossier: string; created_at: string }>(env.DB,
    "SELECT dossier, created_at FROM company_research WHERE company_id = ? ORDER BY created_at DESC LIMIT 1", p.companyId);
  return {
    company: {
      id: company.id, name: company.name, domain: company.domain, region: company.region, stage: company.funded_stage,
      headcount: company.headcount, tags: company.tags, on_ind_register: !!company.ind_sponsor,
      visa_status: company.visa_status, visa_evidence: company.visa_evidence,
    },
    open_role: job ? { title: job.title, url: job.url, description: truncate(job.description, 3000) } : null,
    people_you_know_there: contacts.map((c) => `${c.first_name} ${c.last_name} — ${c.position}`),
    previous_dossier: last ? { created_at: last.created_at, dossier: JSON.parse(last.dossier) as Dossier } : null,
  };
}

/** research_company task result. Returns what the Telegram summary needs. */
export async function applyResearch(env: Env, companyId: string, raw: unknown) {
  const r = ResearchResult.parse(raw);
  const company = await first<CompanyRow>(env.DB, "SELECT * FROM companies WHERE id = ?", companyId);
  if (!company) throw new Error(`company ${companyId} not found`);
  const d = r.dossier;
  const id = uid();
  await run(env.DB,
    "INSERT INTO company_research(id, company_id, dossier, sources, outreach, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, companyId, JSON.stringify(d), JSON.stringify(r.sources), r.outreach ? JSON.stringify(r.outreach) : null, "claude", nowIso());
  // Feed what we learned back into the company record (used by the visa rules).
  const domain = r.domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") || null;
  await run(env.DB,
    `UPDATE companies SET domain = COALESCE(domain, ?), funded_stage = COALESCE(funded_stage, ?),
       funding_eur = COALESCE(funding_eur, ?), headcount = ? WHERE id = ?`,
    domain, d.stage !== "unknown" ? d.stage : null, d.funding.total_eur, d.headcount_estimate, companyId);
  // The dossier's visa verdict is web evidence too — unless the IND register already settles it.
  if (!company.ind_sponsor && d.visa_assessment.verdict !== "unknown") {
    await saveVisa(env, companyId, d.visa_assessment.verdict, `From the company dossier: ${d.visa_assessment.reasoning}`);
  }
  const contacts = await all<ContactRow>(env.DB,
    "SELECT first_name, last_name, position, url FROM contacts WHERE normalized_company = ? LIMIT 10",
    (await first<{ n: string }>(env.DB, "SELECT normalized_name AS n FROM companies WHERE id = ?", companyId))?.n ?? "");
  return { id, company: { id: company.id, name: company.name }, dossier: d, outreach: r.outreach, contacts };
}
