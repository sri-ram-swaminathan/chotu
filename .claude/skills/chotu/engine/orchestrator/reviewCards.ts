// /review cards and texts. Pure (tests import it directly); the queries and decisions live in review.ts.
import { daysUntil } from "../lib/dates.ts";
import { escapeHtml, truncate } from "../lib/util.ts";
import type { Keyboard } from "../telegram/api";

export type Queue = "programs" | "deadlines" | "companies";
export const QUEUES: Queue[] = ["programs", "deadlines", "companies"];
export const BATCH = 5;
export type Card = { html: string; keyboard: Keyboard };

/** "phd", "PhDs", "deadline", "company"… → queue. */
export function parseQueue(arg: string): Queue | null {
  const a = arg.trim().toLowerCase();
  if (!a) return null;
  if (/^(phds?|programs?|postings?|accelerators?|hackathons?|events?|p)$/.test(a)) return "programs";
  if (/^(deadlines?|dates?|d)$/.test(a)) return "deadlines";
  if (/^(compan(y|ies)|orgs?|c)$/.test(a)) return "companies";
  return null;
}

export interface ProgramItem {
  id: string; kind: string; title: string; company: string; location: string | null; url: string | null;
  deadline: string | null; fit: number | null; interest: number | null; summary: string | null; co_band: string | null;
}
export interface DeadlineItem {
  id: string; org: string; title: string; kind: string; date: string | null; status: string;
  source_url: string | null; evidence: string | null; confidence: string;
}
export interface CompanyItem {
  id: string; name: string; source: string; region: string | null; tags: string | null; domain: string | null;
  ats: string | null; visa_status: string | null; ind_sponsor: number; live_jobs: number;
  best_title: string | null; best_score: number | null;
}

const KIND_ICON: Record<string, string> = { phd: "🎓", accelerator: "🚀", hackathon: "🏁", event: "🎟" };
const fmtDate = (iso: string) =>
  new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const when = (date: string | null, today: string) => {
  if (!date) return "rolling / no deadline";
  const n = daysUntil(date, today);
  return `${fmtDate(date)} (${n < 0 ? `${-n}d ago` : n === 0 ? "today" : `in ${n}d`})`;
};
const link = (url: string | null, text: string) => (url?.startsWith("http") ? `<a href="${escapeHtml(url)}">${text}</a>` : text);
const decisionRow = (type: string, id: string): Keyboard[number] => [
  { text: "✅ Keep", callback_data: `rv:${type}:k:${id}` },
  { text: "❌ Reject", callback_data: `rv:${type}:x:${id}` },
];

export function programCard(r: ProgramItem, today: string): Card {
  const lines = [
    `${KIND_ICON[r.kind] ?? "📌"} <b>${link(r.url, escapeHtml(truncate(r.title, 140)))}</b>`,
    `${escapeHtml(r.company)}${r.location ? ` · ${escapeHtml(r.location)}` : ""}`,
    `📅 ${when(r.deadline, today)}`,
  ];
  if (r.fit != null) lines.push(`⭐ fit ${r.fit.toFixed(1)} · interest ${r.interest?.toFixed(1) ?? "–"}${r.co_band ? ` · ${r.co_band.replace("_", " ")}` : ""}`);
  if (r.summary) lines.push(`<i>${escapeHtml(truncate(r.summary, 220))}</i>`);
  return { html: lines.join("\n"), keyboard: [decisionRow("j", r.id)] };
}

export function deadlineCard(r: DeadlineItem, today: string): Card {
  const lines = [
    `📅 <b>${escapeHtml(r.org)}</b>: ${link(r.source_url, escapeHtml(truncate(r.title, 140)))}`,
    `${r.kind} · ${when(r.date, today)}${r.confidence === "unverified" ? " · <i>unverified</i>" : ""}`,
  ];
  if (r.evidence) lines.push(`<i>“${escapeHtml(truncate(r.evidence, 200))}”</i>`);
  return {
    html: lines.join("\n"),
    keyboard: [decisionRow("d", r.id), [{ text: `🚫 Drop all of ${truncate(r.org, 24)}`, callback_data: `rv:d:p:${r.id}` }]],
  };
}

export function companyCard(r: CompanyItem): Card {
  const visa = r.ind_sponsor ? "IND sponsor ✅" : r.visa_status ? `visa: ${r.visa_status}` : "visa: unchecked";
  const src = r.source === "targets" ? "from your targets.yaml"
    : `found via ${r.source.replace(/^watch:https?:\/\/(www\.)?/, "").replace(/^board:/, "")}`;
  const roles = r.live_jobs
    ? `💼 ${r.live_jobs} open role${r.live_jobs === 1 ? "" : "s"}` +
      (r.best_title ? ` — best: ${escapeHtml(truncate(r.best_title, 60))}${r.best_score != null ? ` (${r.best_score.toFixed(1)})` : ""}` : "")
    : "💼 no open roles right now";
  const lines = [
    `🏢 <b>${link(r.domain ? `https://${r.domain}` : null, escapeHtml(r.name))}</b>`,
    [r.region, r.tags].filter(Boolean).map((x) => escapeHtml(truncate(x!, 80))).join(" · "),
    `${escapeHtml(truncate(src, 80))} · ${visa}${r.ats ? ` · job board tracked (${r.ats})` : ""}`,
    roles,
  ].filter(Boolean);
  return { html: lines.join("\n"), keyboard: [decisionRow("c", r.id)] };
}

const QUEUE_LABEL: Record<Queue, string> = {
  programs: "🎓 PhD & program postings",
  deadlines: "📅 Program deadlines",
  companies: "🏢 Companies",
};

export function reviewHeader(counts: Record<Queue, number>, showing: Queue | null): string {
  const total = QUEUES.reduce((n, q) => n + counts[q], 0);
  if (!total) return "🎉 Nothing to review — you've decided on everything Chotu is looking at.";
  const lines = [`🗂 <b>Review</b> — ${total} item${total === 1 ? "" : "s"} waiting`];
  for (const q of QUEUES) lines.push(`${q === showing ? "▶ " : "• "}${QUEUE_LABEL[q]}: <b>${counts[q]}</b>  <code>/review ${q}</code>`);
  if (counts.programs) lines.push("\n<i>Posting deadlines stay off your brief, reminders and calendar until you keep them.</i>");
  return lines.join("\n");
}

/** Footer after a batch: how many are left and a button for the next ones. */
export function reviewFooter(queue: Queue, remaining: number): Card | null {
  if (remaining <= 0) return null;
  return {
    html: `${remaining} more in ${QUEUE_LABEL[queue]}. Decide on these first, then:`,
    keyboard: [[{ text: `▶ Next ${Math.min(BATCH, remaining)}`, callback_data: `rv:more:${queue}` }]],
  };
}

/** One line for the daily brief, or null when the queues are empty. */
export function briefReviewLine(counts: Record<Queue, number>): string | null {
  const parts = [
    counts.programs ? `${counts.programs} PhD/program posting${counts.programs === 1 ? "" : "s"}` : "",
    counts.deadlines ? `${counts.deadlines} deadline${counts.deadlines === 1 ? "" : "s"}` : "",
    counts.companies ? `${counts.companies} compan${counts.companies === 1 ? "y" : "ies"}` : "",
  ].filter(Boolean);
  return parts.length ? `\n🗂 <b>To review</b>: ${parts.join(" · ")} — /review` : null;
}
