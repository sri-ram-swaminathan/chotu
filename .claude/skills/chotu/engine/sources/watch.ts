// Generic "watch this page" source — for anything without an API: PhD portals (AcademicTransfer,
// EURAXESS search pages), accelerator calls (Antler, Rockstart, HighTechXL, YC), Brainport/StartupAmsterdam
// job boards, university group pages. We hash the page text; only when it CHANGES does Claude read it
// (a watch_extract task) and extract the opportunities. (JavaScript-rendered pages won't work with plain
// fetch — prefer their RSS/alerts.)
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Env } from "../env";
import { first, kvGet, kvSet, run } from "../lib/db";
import { fetchPage } from "../agents/tools";
import { ingestJobs } from "../pipeline/ingest";
import { enqueue } from "../pipeline/tasks";
import type { Profile } from "../profile/profile";
import { upsertCompany } from "../profile/sync";
import { queueAlerts } from "../agents/alertAgent";
import { dedupeKey, nowIso, truncate } from "../lib/util";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const WatchOpportunities = z.object({
  items: z.array(z.object({
    title: z.string(), organization: z.string(), url: z.string().nullable().default(null), location: z.string().nullable().default(null),
    deadline: z.string().nullable().default(null), description: z.string().nullable().default(null),
  })).default([]),
});

export const WatchCompanies = z.object({
  companies: z.array(z.object({
    name: z.string(), domain: z.string().nullable().default(null), what: z.string(), relevance: z.coerce.number(),
  })).default([]),
});

export interface WatchExtractPayload { url: string; kind: string; hash: string; initial: boolean; pageUrl: string; text: string }

/** watch_page task (code): fetch, hash, and hand changed pages to Claude. */
export async function watchPage(env: Env, w: { url: string; kind: string }) {
  const page = await fetchPage(w.url, 20000);
  if (!page) throw new Error(`could not fetch ${w.url}`);
  const hash = sha256(page.text);
  const previous = await kvGet(env.DB, `watch:${w.url}`);
  if (previous === hash) return { changed: false };
  const payload: WatchExtractPayload = { url: w.url, kind: w.kind, hash, initial: !previous, pageUrl: page.url, text: truncate(page.text, 15000) };
  // The hash is only stored after Claude has extracted the page, so a skipped extraction is retried.
  await enqueue(env, "watch_extract", payload, `watchx:${w.url}:${hash}`);
  return { changed: true };
}

/** watch_extract task result: {items:[…]} for opportunity pages, {companies:[…]} for kind "companies". */
export async function applyWatchExtract(env: Env, profile: Profile, p: WatchExtractPayload, raw: unknown) {
  let summary: string;
  if (p.kind === "companies") {
    const data = WatchCompanies.parse(raw);
    let tracked = 0, queued = 0;
    for (const c of data.companies.filter((c) => c.relevance >= 6)) {
      const id = await upsertCompany(env, { name: c.name, domain: c.domain, source: "discovery" });
      tracked++;
      if (c.relevance >= 8) { await enqueue(env, "research_company", { companyId: id }, `research:${id}:${nowIso().slice(0, 7)}`); queued++; }
    }
    summary = `${data.companies.length} companies listed, ${tracked} tracked, ${queued} queued for research`;
  } else {
    const data = WatchOpportunities.parse(raw);
    const stats = await ingestJobs(env, profile, data.items.map((i) => ({
      company: i.organization, title: i.title, url: i.url ?? `${p.url}#${encodeURIComponent(i.title)}`,
      location: i.location, deadline: i.deadline, description: i.description, kind: p.kind,
    })), `watch:${p.url}`);
    // A changed page = new listings. First-ever read is a backlog, not news (no alerts).
    const alerts = await queueAlerts(env, profile, stats.jobIds, `watch:${p.url}`, { initialCrawl: p.initial });
    summary = `${data.items.length} items, ${stats.inserted} new, ${stats.passed} passed filters, ${alerts} alert candidates`;
  }
  await kvSet(env.DB, `watch:${p.url}`, p.hash);
  return summary;
}

export const ExtractedJob = z.object({
  company: z.string(), title: z.string(), location: z.string().nullable().default(null),
  kind: z.enum(["job", "internship", "phd", "accelerator", "hackathon", "event"]).default("job"),
  deadline: z.string().nullable().default(null), description: z.string(),
});

/** add_job_url task: the page Claude should read (or the description you pasted). */
export async function addJobContext(p: { url: string; pasted?: string | null }) {
  if (p.pasted) return { url: p.url, source: "pasted by you", text: truncate(p.pasted, 12000) };
  const page = await fetchPage(p.url, 12000);
  return {
    url: p.url,
    source: page ? "fetched" : "could not fetch (login wall or JavaScript page) — open it with your own web tools, or reply asking for the pasted description",
    text: page?.text ?? null,
  };
}

/** /add result: ingest it (you chose it, so filters don't drop it) and mark it for scoring + a Telegram reply. */
export async function applyAddJob(env: Env, profile: Profile, p: { url: string }, raw: unknown) {
  const data = ExtractedJob.parse(raw);
  await ingestJobs(env, profile, [{ ...data, url: p.url }], "manual");
  const job = await first<{ id: string; stage: string; filter_reason: string | null }>(env.DB,
    "SELECT id, stage, filter_reason FROM jobs WHERE dedupe_key = ?", dedupeKey(data.company, data.title, data.location));
  if (!job) throw new Error("ingest failed");
  const blocked = job.filter_reason?.startsWith("visa:") ?? false;
  if (job.stage === "filtered_out" && !blocked) await run(env.DB, "UPDATE jobs SET stage='ranked', filter_reason=NULL WHERE id=?", job.id);
  if (job.stage === "scored") await run(env.DB, "UPDATE jobs SET stage='ranked' WHERE id=?", job.id); // re-score on request
  if (!blocked) await kvSet(env.DB, `notify_on_score:${job.id}`, JSON.stringify({ title: data.title, company: data.company }));
  return { jobId: job.id, title: data.title, company: data.company, blocked };
}
