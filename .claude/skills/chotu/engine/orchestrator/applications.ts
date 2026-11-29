// Manual application management: add, update the status of, and remove tracked applications.
// Used by the Telegram commands (/addapp, /status, /rmapp), the orchestrator tools and the dashboard API.
import type { Env } from "../env";
import { all, first } from "../lib/db";
import { escapeHtml, truncate } from "../lib/util";
import { upsertCompany } from "../profile/sync";
import { looksLikeId } from "./appParse";
import { addApplicationEvent, createApplication } from "./recommend";

export interface AppRow { id: string; company: string; title: string | null; status: string; channel: string | null; notes: string | null; updated_at: string }

const SELECT = `SELECT a.id, c.name AS company, COALESCE(j.title, a.notes) AS title, a.status, a.channel, a.notes, a.updated_at
  FROM applications a JOIN companies c ON c.id = a.company_id LEFT JOIN jobs j ON j.id = a.job_id`;

/** Applications matching an id prefix (as /apps shows them) or a company name; most recently updated first. */
export async function findApplications(env: Env, ref: string): Promise<AppRow[]> {
  const r = ref.trim();
  if (!r) return [];
  if (looksLikeId(r)) {
    const byId = await all<AppRow>(env.DB, `${SELECT} WHERE a.id LIKE ? ORDER BY a.updated_at DESC LIMIT 10`, `${r.toLowerCase()}%`);
    if (byId.length) return byId;
  }
  const exact = await all<AppRow>(env.DB, `${SELECT} WHERE lower(c.name) = lower(?) ORDER BY a.updated_at DESC LIMIT 10`, r);
  if (exact.length) return exact;
  return all<AppRow>(env.DB, `${SELECT} WHERE lower(c.name) LIKE '%' || lower(?) || '%' ORDER BY a.updated_at DESC LIMIT 10`, r);
}

export type Resolved = { app: AppRow } | { none: true } | { many: AppRow[] };
/** Exactly one application, or tell the caller there were none / several. */
export async function resolveApplication(env: Env, ref: string): Promise<Resolved> {
  const rows = await findApplications(env, ref);
  if (!rows.length) return { none: true };
  if (rows.length === 1) return { app: rows[0]! };
  return { many: rows };
}

/** Add an application by hand (e.g. one made outside Chotu). Links a known job when the role matches one. */
export async function addManualApplication(env: Env, a: { company: string; role?: string | null; status?: string; note?: string | null; source: string }) {
  const companyId = await upsertCompany(env, { name: a.company, source: "manual" });
  const job = a.role ? await first<{ id: string }>(env.DB,
    "SELECT id FROM jobs WHERE company_id = ? AND lower(title) LIKE '%' || lower(?) || '%' ORDER BY first_seen_at DESC LIMIT 1", companyId, a.role) : null;
  const prior = await all<AppRow>(env.DB, `${SELECT} WHERE a.company_id = ? ORDER BY a.updated_at DESC`, companyId);
  // createApplication returns the existing row if that exact job is already tracked (no double-applying).
  const existed = job ? await first<{ id: string }>(env.DB, "SELECT id FROM applications WHERE job_id = ?", job.id) : null;
  const id = await createApplication(env, companyId, job?.id ?? null, "portal", a.source);
  if (!job && a.role) await env.DB.prepare("UPDATE applications SET notes = ? WHERE id = ?").bind(truncate(a.role, 200), id).run();
  const status = a.status ?? "applied";
  if (status !== "intent" || a.note) await addApplicationEvent(env, id, status === "intent" ? "note" : status, a.note ?? null, a.source);
  return { id, linkedJob: !!job, duplicate: !!existed, prior: prior.filter((p) => p.id !== id) };
}

/** Change an application's status (or add a note). */
export async function setApplicationStatus(env: Env, id: string, status: string, note: string | null, source: string) {
  await addApplicationEvent(env, id, status, note, source);
}

/** Delete an application with its history and tailored resumes. Irreversible. */
export async function deleteApplication(env: Env, id: string): Promise<AppRow | null> {
  const app = await first<AppRow>(env.DB, `${SELECT} WHERE a.id = ?`, id);
  if (!app) return null;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM resumes WHERE application_id = ?").bind(id),
    env.DB.prepare("DELETE FROM application_events WHERE application_id = ?").bind(id),
    env.DB.prepare("DELETE FROM applications WHERE id = ?").bind(id),
  ]);
  return app;
}

/** One line for Telegram: "<code>3fa2c1</code> Mollie — ML Engineer · applied". */
export const appLine = (a: AppRow) =>
  `<code>${a.id.slice(0, 6)}</code> <b>${escapeHtml(a.company)}</b>${a.title ? ` — ${escapeHtml(truncate(a.title, 40))}` : ""} · ${a.status}`;

/** Plain-text variant for the orchestrator's observations. */
export const appText = (a: AppRow) => `${a.id.slice(0, 6)} ${a.company}${a.title ? ` — ${a.title}` : ""} [${a.status}, updated ${a.updated_at.slice(0, 10)}]`;

/** Confirmation card for deleting: the 🗑 button carries the full id. */
export const removeCard = (a: AppRow) => ({
  html: `🗑 Remove this application and its history?\n${appLine(a)}\n<i>This can't be undone.</i>`,
  keyboard: [[{ text: "🗑 Remove", callback_data: `rm:y:${a.id}` }, { text: "Keep", callback_data: `rm:n:${a.id}` }]],
});
