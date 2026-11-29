// Parsing what you type after /addapp and /status. Pure (tests import it directly).

export const APP_STATUSES = ["intent", "applied", "outreach_sent", "replied", "interview", "offer", "rejected", "withdrawn"] as const;
export type AppStatus = (typeof APP_STATUSES)[number];
/** Event types /status accepts: every status plus "note" (adds history without changing the status). */
export const APP_EVENTS = ["applied", "outreach_sent", "replied", "interview", "offer", "rejected", "withdrawn", "note"] as const;

const ALIASES: Record<string, string> = {
  outreach: "outreach_sent", sent: "outreach_sent", reply: "replied", interviewing: "interview",
  rejection: "rejected", reject: "rejected", withdraw: "withdrawn", offered: "offer", apply: "applied",
};
/** "Interviewing" → "interview", "sent" → "outreach_sent"; null if it isn't a status word. */
export function normalizeStatus(word: string, allowed: readonly string[] = APP_EVENTS): string | null {
  const w = word.toLowerCase().replace(/[^a-z_]/g, "");
  const s = ALIASES[w] ?? w;
  return allowed.includes(s) ? s : null;
}

/**
 * "/addapp <company> [| role] [| status] [| note]" — parts split on " | " or " — ".
 * The status may sit in any part after the company; default "applied".
 */
export function parseAddApp(text: string): { company: string; role: string | null; status: string; note: string | null } | null {
  const body = text.replace(/^\/addapp(@\w+)?\s*/i, "").trim();
  if (!body) return null;
  const [company, ...rest] = body.split(/\s+[|—–]\s+|\s*\|\s*/).map((p) => p.trim()).filter(Boolean);
  if (!company) return null;
  let status = "applied";
  const others: string[] = [];
  for (const p of rest) {
    const s = !p.includes(" ") ? normalizeStatus(p, APP_STATUSES) : null;
    if (s) status = s; else others.push(p);
  }
  return { company, role: others[0] ?? null, status, note: others.slice(1).join(" — ") || null };
}

/**
 * "/status <app-id or company> <status> [note]" — the first status word splits the reference from the note,
 * so company names may contain spaces ("/status Booking Holdings interview round 2").
 */
export function parseStatus(text: string): { ref: string; status: string; note: string | null } | null {
  const words = text.replace(/^\/status(@\w+)?\s*/i, "").trim().split(/\s+/).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    const s = normalizeStatus(words[i]!);
    if (s) return { ref: words.slice(0, i).join(" "), status: s, note: words.slice(i + 1).join(" ") || null };
  }
  return null;
}

/** Does this look like an application id (or a prefix of one, as /apps shows them)? */
export const looksLikeId = (ref: string) => /^[0-9a-f]{4,8}(-[0-9a-f-]*)?$/i.test(ref);
