// The deadlines calendar: one data source (the deadlines table), exported as an iCalendar file.
// /calendar on Telegram sends chotu-deadlines.ics — open it on your phone to add every deadline at once.
// (The hosted web calendar + subscribable feed needed the Cloudflare Worker and went away with it.)
import type { Env } from "../env";
import { all, run } from "../lib/db";
import { nowIso } from "../lib/util";
import type { CalendarItem } from "./ics";

export type { CalendarItem } from "./ics";
export { toIcs } from "./ics";

export async function calendarItems(env: Env): Promise<CalendarItem[]> {
  // Everything still open, plus the last 60 days of done/overdue items.
  return all<CalendarItem>(env.DB, `
    SELECT d.id, d.org, d.title, d.kind, d.date, d.status, d.confidence, d.evidence, d.source_url, j.url AS job_url
    FROM deadlines d LEFT JOIN jobs j ON j.id = d.job_id
    WHERE d.review IN ('auto', 'approved')   -- pending = waiting for /review, rejected = you said no
      AND (d.status IN ('open', 'rolling') OR (d.status = 'done' AND d.date >= date('now', '-60 days')))
    ORDER BY d.date IS NULL, d.date LIMIT 500`);
}

export async function setDeadlineStatus(env: Env, id: string, status: string) {
  if (!["open", "done", "dismissed"].includes(status)) throw new Error("bad status");
  await run(env.DB, "UPDATE deadlines SET status = ?, updated_at = ? WHERE id = ?", status, nowIso(), id);
}
