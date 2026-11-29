// ─────────────────────────────────────────────────────────────────────────────
// ANALYZE AGENT — "here's a LinkedIn / X post about some companies: which are worth my time?"
//
// Send the bot a screenshot (or several, as an album), optionally with a caption ("they're hiring CV people"),
// or /analyze <pasted post text>. An `analyze_post` task for Claude (references/analyze.md):
//   1. READ    — Claude views the screenshots (saved to local files by analyzeContext) and extracts the
//                companies and ideas in the post.
//   2. CHECK   — `facts <name>…`: what Chotu already knows (applied? rejected in /review? IND sponsor? job board
//                tracked? researched?) + Claude's own web search for unknown startups.
//   3. JUDGE   — research / maybe / skip per company against the profile, beliefs and hard constraints.
//   4. REPLY   — applyAnalysis stores it in post_analyses and sends grouped verdicts with a 🔎 Research button
//                per promising company (dossier + outreach draft).
// ─────────────────────────────────────────────────────────────────────────────
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { normalizeCompany, nowIso, truncate, uid } from "../lib/util";
import { downloadFile } from "../telegram/api";
import { Analysis, analysisMessage, dedupeCompanies, Extraction, factsLine, type KnownFacts } from "./analyzeFormat";

export interface AnalyzeInput { fileIds?: string[]; text?: string | null; albumId?: string }

const MAX_IMAGES = 4;
const MAX_COMPANIES = 8;

/** analyze_post task: the post as files Claude can look at, plus the user's note. */
export async function analyzeContext(env: Env, p: AnalyzeInput) {
  let fileIds = p.fileIds ?? [];
  let text = p.text ?? null;
  if (p.albumId) {
    // An album arrives as one message per photo; polling parked each one in kv (album:<id>:<message id>).
    const parts = await all<{ value: string }>(env.DB, "SELECT value FROM kv WHERE key LIKE ? ORDER BY key", `album:${p.albumId}:%`);
    const items = parts.map((r) => JSON.parse(r.value) as { fileId: string; caption?: string | null });
    fileIds = items.map((i) => i.fileId);
    text = items.map((i) => i.caption).filter(Boolean).join("\n") || null;
  }
  const dir = join(tmpdir(), "chotu-posts");
  mkdirSync(dir, { recursive: true });
  const images: string[] = [];
  for (const id of fileIds.slice(0, MAX_IMAGES)) {
    const f = await downloadFile(env, id);
    const path = join(dir, `${id.slice(-24).replace(/[^\w-]/g, "")}.${f.ext}`);
    writeFileSync(path, f.bytes);
    images.push(path);
  }
  if (!images.length && !text?.trim()) throw new Error("nothing to analyze (no images, no text)");
  return {
    image_files: images,
    how_to_view: images.length ? "Open each file with the Read tool to see the screenshot." : null,
    users_note_or_post_text: text,
    max_companies: MAX_COMPANIES,
  };
}

/** `facts <name>…`: what Chotu already knows about companies named in a post. */
export async function knownFacts(env: Env, name: string): Promise<KnownFacts> {
  const norm = normalizeCompany(name);
  const c = norm ? await first<{ id: string; review: string | null; visa_status: string | null; ind_sponsor: number; ats: string | null; ats_slug: string | null }>(
    env.DB, "SELECT id, review, visa_status, ind_sponsor, ats, ats_slug FROM companies WHERE normalized_name = ?", norm) : null;
  const sponsor = !c && norm
    ? await first(env.DB, "SELECT 1 FROM sponsors WHERE normalized_name = ?1 OR (length(?1) >= 3 AND (normalized_name LIKE ?1 || ' %' OR normalized_name LIKE '% ' || ?1)) LIMIT 1", norm)
    : null;
  if (!c) {
    return { name, companyId: null, review: null, visa_status: null, ind_sponsor: !!sponsor, tracked: false, live_jobs: 0, applications: [], liked: false, dossier: false };
  }
  const apps = await all<{ status: string }>(env.DB, "SELECT status FROM applications WHERE company_id = ? ORDER BY updated_at DESC LIMIT 5", c.id);
  const extra = await first<{ live: number; liked: number; dossier: number }>(env.DB, `SELECT
      (SELECT COUNT(*) FROM jobs WHERE company_id = ?1 AND stage IN ('ranked','scored','recommended')) AS live,
      (SELECT COUNT(*) FROM company_interest WHERE company_id = ?1) AS liked,
      (SELECT COUNT(*) FROM company_research WHERE company_id = ?1 AND created_at >= datetime('now','-60 days')) AS dossier`, c.id);
  return {
    name, companyId: c.id, review: c.review, visa_status: c.visa_status, ind_sponsor: !!c.ind_sponsor,
    tracked: !!(c.ats && c.ats_slug), live_jobs: extra?.live ?? 0, applications: apps.map((a) => a.status),
    liked: !!extra?.liked, dossier: !!extra?.dossier,
  };
}

export const factsText = async (env: Env, names: string[]) =>
  (await Promise.all(names.map((n) => knownFacts(env, n)))).map(factsLine);

export const AnalyzeResult = z.object({ extraction: Extraction, analysis: Analysis });

/** analyze_post task result: store it, return the Telegram message. */
export async function applyAnalysis(env: Env, p: AnalyzeInput, raw: unknown) {
  const { extraction, analysis } = AnalyzeResult.parse(raw);
  extraction.companies = dedupeCompanies(extraction.companies).slice(0, MAX_COMPANIES);
  analysis.companies = dedupeCompanies(analysis.companies);
  let note = p.text ?? null;
  let imageCount = p.fileIds?.length ?? 0;
  if (p.albumId) {
    const parts = await all<{ value: string }>(env.DB, "SELECT value FROM kv WHERE key LIKE ?", `album:${p.albumId}:%`);
    imageCount = parts.length;
    note = parts.map((r) => (JSON.parse(r.value) as { caption?: string | null }).caption).filter(Boolean).join("\n") || null;
    await run(env.DB, "DELETE FROM kv WHERE key LIKE ?", `album:${p.albumId}:%`);
  }
  const id = uid();
  await run(env.DB,
    "INSERT INTO post_analyses(id, input_text, image_count, extraction, result, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, note ? truncate(note, 4000) : null, Math.min(imageCount, MAX_IMAGES), JSON.stringify(extraction), JSON.stringify(analysis), "claude", nowIso());
  return { id, message: analysisMessage(analysis, id) };
}

/** The 🔎 button: the company from a saved analysis. */
export async function analyzedCompany(env: Env, analysisId: string, index: number) {
  const row = await first<{ result: string; extraction: string }>(env.DB, "SELECT result, extraction FROM post_analyses WHERE id = ?", analysisId);
  if (!row) return null;
  const a = Analysis.parse(JSON.parse(row.result));
  const c = a.companies[index];
  if (!c) return null;
  const ex = Extraction.parse(JSON.parse(row.extraction));
  const domain = ex.companies.find((x) => normalizeCompany(x.name) === normalizeCompany(c.name))?.domain ?? null;
  return { name: c.name, domain: domain?.replace(/^https?:\/\//, "").replace(/\/.*$/, "") || null };
}
