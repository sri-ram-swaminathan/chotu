// ─────────────────────────────────────────────────────────────────────────────
// EMAIL AGENT — triages every email in your job-search inbox. Claude classifies and extracts
// (references/email.md); this file applies the result deterministically:
//
//   job_alert          → jobs   → ingest + triage → fresh matches go to the alert agent
//   application_update → event  → application tracker updated, you get pinged
//   opportunity        → one PhD/accelerator/hackathon/event → ingested if relevant, pinged if urgent
//   funding_news       → startups raising money → tracked companies, the most relevant get a dossier
//   newsletter / noise → just recorded
//
// The "funding_news" branch is a discovery engine: "Startup X raised €8M" in a newsletter
// becomes a tracked company and (if relevant) a research task — jobs you'd never have searched for.
// ─────────────────────────────────────────────────────────────────────────────
import { z } from "zod";
import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { escapeHtml, normalizeCompany, nowIso, truncate, uid } from "../lib/util";
import { ingestJobs } from "../pipeline/ingest";
import { enqueue } from "../pipeline/tasks";
import type { Profile } from "../profile/profile";
import { upsertCompany } from "../profile/sync";
import { queueAlerts } from "./alertAgent";

export interface Notification { urgent: boolean; text: string }

const Category = z.enum(["job_alert", "application_update", "opportunity", "funding_news", "newsletter", "noise"]);

export const EmailResult = z.object({
  category: Category,
  summary: z.string(),
  jobs: z.array(z.object({
    title: z.string(), company: z.string(), location: z.string().nullable().optional(), url: z.string(), snippet: z.string().nullable().optional(),
  })).default([]),
  application_update: z.object({
    company: z.string(), role: z.string().nullable().default(null), event: z.enum(["applied", "replied", "interview", "offer", "rejected"]),
    action_needed: z.string().nullable().default(null), deadline: z.string().nullable().default(null),
  }).nullable().default(null),
  opportunity: z.object({
    title: z.string(), organization: z.string(), kind: z.enum(["hackathon", "accelerator", "phd", "event", "job"]),
    url: z.string().nullable().default(null), location: z.string().nullable().default(null), deadline: z.string().nullable().default(null),
    relevance: z.coerce.number(), why: z.string(),
  }).nullable().default(null),
  companies: z.array(z.object({
    name: z.string(), domain: z.string().nullable().default(null), stage: z.string().nullable().default(null),
    amount_eur: z.coerce.number().nullable().default(null), location: z.string().nullable().default(null), what: z.string(),
    relevance: z.coerce.number(),
  })).default([]),
});

/** process_email task: the email, as Claude should read it. */
export async function emailContext(env: Env, emailId: string) {
  const e = await first<{ id: string; from_addr: string; subject: string; body: string; received_at: string; processed_at: string | null }>(
    env.DB, "SELECT id, from_addr, subject, body, received_at, processed_at FROM emails WHERE id = ?", emailId);
  if (!e) throw new Error(`email ${emailId} not found`);
  return { email_id: e.id, from: e.from_addr, subject: e.subject, received_at: e.received_at, already_processed: !!e.processed_at, body: truncate(e.body, 12000) };
}

/** process_email task result → effects. Returns the Telegram notifications to send. */
export async function applyEmail(env: Env, profile: Profile, emailId: string, raw: unknown): Promise<Notification[]> {
  const e = await first<{ id: string; body: string; processed_at: string | null }>(env.DB, "SELECT id, body, processed_at FROM emails WHERE id = ?", emailId);
  if (!e) throw new Error(`email ${emailId} not found`);
  if (e.processed_at) return []; // idempotent
  const d = EmailResult.parse(raw);
  let summary = d.summary;
  const notes: Notification[] = [];

  if (d.category === "job_alert") {
    const raws = d.jobs
      .filter((j) => /^https?:\/\//.test(j.url))
      .map((j) => ({ company: j.company, title: j.title, url: cleanTrackingUrl(j.url), location: j.location ?? null, description: j.snippet ?? null }));
    const stats = await ingestJobs(env, profile, raws, `email:${emailId}`);
    // Job-alert emails are the freshest source there is → hand new matches to the alert agent.
    const alerts = await queueAlerts(env, profile, stats.jobIds, `email:${emailId}`);
    summary = `${summary} — extracted ${raws.length} jobs, ${stats.passed} passed filters, ${alerts} sent to the alert agent.`;
  }

  if (d.category === "application_update" && d.application_update) {
    const u = d.application_update;
    const app = await first<{ id: string }>(env.DB,
      `SELECT a.id FROM applications a JOIN companies c ON c.id = a.company_id WHERE c.normalized_name = ? ORDER BY a.updated_at DESC LIMIT 1`,
      normalizeCompany(u.company));
    if (app) {
      const now = nowIso();
      await run(env.DB, "INSERT INTO application_events(id, application_id, type, note, source, at) VALUES (?, ?, ?, ?, ?, ?)",
        uid(), app.id, u.event, d.summary, `email:${emailId}`, now);
      await run(env.DB, "UPDATE applications SET status = ?, updated_at = ? WHERE id = ?", u.event, now, app.id);
    }
    const icon = { offer: "🎉", interview: "📅", replied: "💬", rejected: "🪦", applied: "📨" }[u.event];
    notes.push({
      urgent: u.event !== "applied",
      text: `${icon} <b>${escapeHtml(u.company)}</b>${u.role ? ` — ${escapeHtml(u.role)}` : ""}: ${u.event}${app ? "" : " (not in tracker yet)"}\n${escapeHtml(d.summary)}` +
        (u.action_needed ? `\n👉 ${escapeHtml(u.action_needed)}${u.deadline ? ` by ${u.deadline}` : ""}` : ""),
    });
  }

  if (d.category === "opportunity" && d.opportunity) {
    const o = d.opportunity;
    if (o.relevance >= 5) {
      await ingestJobs(env, profile, [{
        company: o.organization, title: o.title, kind: o.kind, url: o.url ?? `email:${emailId}`,
        location: o.location, deadline: o.deadline, description: `${o.why}\n\n${truncate(e.body, 4000)}`,
      }], `email:${emailId}`);
    }
    const daysLeft = o.deadline ? (Date.parse(o.deadline) - Date.now()) / 86_400_000 : Infinity;
    if (o.relevance >= 6 && daysLeft <= 7) {
      notes.push({ urgent: true, text: `⏰ <b>${escapeHtml(o.title)}</b> (${o.kind}, ${escapeHtml(o.organization)}) — deadline ${o.deadline}\n${escapeHtml(o.why)}${o.url ? `\n${o.url}` : ""}` });
    }
  }

  if (d.category === "funding_news") {
    let queued = 0;
    for (const c of d.companies.filter((c) => c.relevance >= 5)) {
      const id = await upsertCompany(env, {
        name: c.name, domain: c.domain, funded_stage: c.stage, funding_eur: c.amount_eur ? Math.round(c.amount_eur) : null,
        region: c.location, source: "email",
      });
      if (c.relevance >= 7) { await enqueue(env, "research_company", { companyId: id }, `research:${id}:${nowIso().slice(0, 7)}`); queued++; }
    }
    summary = `${summary} — ${d.companies.length} companies, ${queued} queued for research.`;
  }

  await run(env.DB, "UPDATE emails SET category = ?, summary = ?, processed_at = ? WHERE id = ?", d.category, summary, nowIso(), emailId);
  return notes;
}

/** LinkedIn & co. wrap links in tracking redirects; strip query noise so dedupe-by-URL works. */
function cleanTrackingUrl(url: string): string {
  try {
    const u = new URL(url);
    const li = u.pathname.match(/\/jobs\/view\/(\d+)/);
    if (u.hostname.includes("linkedin.com") && li) return `https://www.linkedin.com/jobs/view/${li[1]}/`;
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|trk|ref|refId|trackingId|lipi|midToken|midSig|eid|otpToken)/i.test(p)) u.searchParams.delete(p);
    return u.toString();
  } catch {
    return url;
  }
}

/** Store an incoming email (Gmail polling) and queue it for Claude. */
export async function storeEmail(env: Env, m: { messageId: string; from: string; subject: string; body: string; receivedAt?: string }) {
  const id = uid();
  const res = await run(
    env.DB,
    `INSERT INTO emails(id, message_id, from_addr, subject, received_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING`,
    id, m.messageId, m.from, m.subject, m.receivedAt ?? nowIso(), truncate(m.body, 60000),
  );
  if (res.meta.changes) await enqueue(env, "process_email", { emailId: id }, `email:${id}`);
  return res.meta.changes > 0;
}

export async function recentEmails(env: Env, limit = 50) {
  return all(env.DB, "SELECT id, from_addr, subject, received_at, category, summary FROM emails ORDER BY received_at DESC LIMIT ?", limit);
}
