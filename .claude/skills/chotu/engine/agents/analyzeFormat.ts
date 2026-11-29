// Analyze agent: schemas and the Telegram message. Pure (tests import it directly); the agent is analyzeAgent.ts.
import { z } from "zod";
import { escapeHtml, normalizeCompany, truncate } from "../lib/util.ts";
import type { Keyboard } from "../telegram/api";

// Step 1 — read the post (image and/or text): what it says, which companies it names.
export const Extraction = z.object({
  platform: z.string().catch("unknown").default("unknown"),          // linkedin | x | other | unknown
  author: z.string().nullable().catch(null).default(null),           // "Jane Doe, partner at Foo VC"
  summary: z.string().catch("").default(""),                          // 1-2 sentences: what the post is about
  companies: z.array(z.object({
    name: z.string(),
    domain: z.string().nullable().catch(null).default(null),          // only if visible in the post
    context: z.string().catch("").default(""),                        // what the post says about it (raised, hiring, launched…)
  })).catch([]).default([]),
  ideas: z.array(z.string()).catch([]).default([]),                   // product / research ideas worth noting
});
export type Extraction = z.infer<typeof Extraction>;

// Step 2 — judge each company against the profile.
export const Verdict = z.enum(["research", "maybe", "skip"]);
export const Analysis = z.object({
  summary: z.string().catch("").default(""),
  companies: z.array(z.object({
    name: z.string(),
    verdict: Verdict.catch("maybe"),
    what_they_do: z.string().catch("").default(""),
    why: z.string().catch("").default(""),                            // tied to the candidate's profile / constraints
    visa: z.string().catch("").default(""),                           // what's known about sponsorship
    next_step: z.string().catch("").default(""),                      // e.g. "dossier + outreach", "watch their careers page"
  })).catch([]).default([]),
  ideas: z.array(z.object({ idea: z.string(), why: z.string().catch("").default("") })).catch([]).default([]),
  take: z.string().catch("").default(""),                             // one-line overall advice
});
export type Analysis = z.infer<typeof Analysis>;

/** What Chotu already knows about a company the post mentions. */
export interface KnownFacts {
  name: string;
  companyId: string | null;
  review: string | null;            // approved | rejected (from /review)
  visa_status: string | null;
  ind_sponsor: boolean;
  tracked: boolean;                 // job board fetched daily
  live_jobs: number;
  applications: string[];           // statuses
  liked: boolean;                   // flagged with /like
  dossier: boolean;                 // researched in the last 60 days
}

export function factsLine(f: KnownFacts): string {
  if (!f.companyId && !f.ind_sponsor) return `${f.name}: not in Chotu's database yet.`;
  const bits = [
    f.ind_sponsor ? "on the IND recognised-sponsor register" : f.visa_status ? `visa: ${f.visa_status}` : "visa: unchecked",
    f.tracked ? "job board tracked" : "",
    f.live_jobs ? `${f.live_jobs} open role(s) in the pipeline` : "",
    f.applications.length ? `candidate's applications there: ${f.applications.join(", ")}` : "",
    f.liked ? "candidate flagged it as interesting (/like)" : "",
    f.review === "rejected" ? "candidate REJECTED this company in /review" : f.review === "approved" ? "candidate kept it in /review" : "",
    f.dossier ? "already researched recently" : "",
  ].filter(Boolean);
  return `${f.name}: ${bits.join("; ")}.`;
}

/** Drop duplicate companies the model listed twice ("Foo" and "Foo B.V."). */
export function dedupeCompanies<T extends { name: string }>(xs: T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = normalizeCompany(x.name) || x.name.toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const ICON = { research: "✅", maybe: "🤔", skip: "⏭" } as const;
const HEAD = { research: "Worth researching", maybe: "Maybe", skip: "Skip" } as const;

/** The Telegram reply: grouped verdicts, ideas, and a 🔎 button per company worth a dossier. */
export function analysisMessage(a: Analysis, analysisId: string): { html: string; keyboard: Keyboard } {
  const lines = [`🔍 <b>Post analysis</b>${a.summary ? `\n<i>${escapeHtml(truncate(a.summary, 400))}</i>` : ""}`];
  if (!a.companies.length) lines.push("\nNo companies named in this post.");
  for (const v of ["research", "maybe", "skip"] as const) {
    const group = a.companies.filter((c) => c.verdict === v);
    if (!group.length) continue;
    lines.push(`\n${ICON[v]} <b>${HEAD[v]}</b>`);
    for (const c of group) {
      if (v === "skip") {
        lines.push(`• <b>${escapeHtml(c.name)}</b> — ${escapeHtml(truncate(c.why, 200))}`);
        continue;
      }
      lines.push(`• <b>${escapeHtml(c.name)}</b>${c.what_they_do ? ` — ${escapeHtml(truncate(c.what_they_do, 160))}` : ""}`);
      if (c.why) lines.push(`  ${escapeHtml(truncate(c.why, 300))}`);
      const meta = [c.visa ? `🛂 ${truncate(c.visa, 120)}` : "", c.next_step ? `➡️ ${truncate(c.next_step, 120)}` : ""].filter(Boolean);
      if (meta.length) lines.push(`  <i>${escapeHtml(meta.join(" · "))}</i>`);
    }
  }
  if (a.ideas.length) {
    lines.push(`\n💡 <b>Ideas</b>`);
    for (const i of a.ideas.slice(0, 5)) lines.push(`• ${escapeHtml(truncate(i.idea, 200))}${i.why ? ` — <i>${escapeHtml(truncate(i.why, 160))}</i>` : ""}`);
  }
  if (a.take) lines.push(`\n🧭 ${escapeHtml(truncate(a.take, 300))}`);

  const keyboard: Keyboard = a.companies
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.verdict !== "skip")
    .slice(0, 6)
    .map(({ c, i }) => [{ text: `🔎 Research ${truncate(c.name, 26)}`, callback_data: `an:r:${analysisId}:${i}` }]);
  return { html: lines.join("\n"), keyboard };
}
