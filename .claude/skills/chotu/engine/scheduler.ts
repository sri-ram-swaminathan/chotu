// The heartbeat. A scheduled Claude run (or you, interactively) calls `heartbeat`; it does every
// deterministic step and returns the AGENDA: the work only Claude can do.
//
//   1. Telegram   — poll both bots, run commands and button presses, collect chat messages
//   2. Sources    — queue due ATS boards / site-wide boards / watched pages, poll Gmail, sync deadlines
//   3. Code tasks — fetch + ingest + triage (no LLM), alerts whose scores are in
//   4. Daily      — after 11:00 local, once a day: brief → deadline reminders → check-in → ask for recommendations
//   5. Weekly     — discovery task + IND sponsor register refresh
//   6. Agenda     — chat to answer, jobs to score, Claude tasks, recommendation slots to fill
//
// Agents and where they run now:
//   alert agent     — alert_job (code) waits for Claude's score + visa check, then pings (agents/alertAgent.ts)
//   research agent  — research_topic / research_company tasks → Claude (agents/researchAgent.ts, companyResearch.ts)
//   visa agent      — rules in code, web evidence via visa_check tasks → Claude (agents/visaAgent.ts)
//   recommender     — rules in code, the pick + pitch by Claude (orchestrator/recommend.ts)
//   orchestrator    — Claude itself, answering the inbox (references/chat.md)
//   analyze agent   — analyze_post tasks: screenshots / text of LinkedIn & X posts → Claude (agents/analyzeAgent.ts)
import type { Env } from "./env";
import { all, first, kvGet, kvSet, run } from "./lib/db";
import { escapeHtml, errMsg, localDay, normalizeCompany, nowIso } from "./lib/util";
import { ingestJobs, triage } from "./pipeline/ingest";
import { CLAUDE_TASKS, enqueue, runTasks, type Handler, type TaskType } from "./pipeline/tasks";
import { loadProfile, type Profile } from "./profile/profile";
import { fetchAts } from "./sources/ats";
import { boardKey, fetchBoard, type BoardConfig } from "./sources/boards";
import { likeCompany } from "./orchestrator/interests";
import { pollGmail } from "./sources/email";
import { refreshIndRegister } from "./sources/ind";
import { watchPage } from "./sources/watch";
import { sendBrief } from "./orchestrator/brief";
import { freeSlots, requestRefill } from "./orchestrator/recommend";
import { getUpdates, notify } from "./telegram/api";
import { handleTelegram } from "./telegram/bot";
import { queueAlerts, runAlert } from "./agents/alertAgent";
import { sendCheckin } from "./orchestrator/checkin";
import { queueDeadlineHunts, sendDeadlineReminders, syncJobDeadlines, syncPersonalDeadlines } from "./agents/deadlineAgent";

/** Deterministic task handlers. Claude tasks are listed by the agenda and handled in claude.ts. */
export function codeHandlers(profile: Profile): Partial<Record<TaskType, Handler>> {
  return {
    async fetch_company(env, { companyId }: { companyId: string }) {
      const c = await first<{ id: string; name: string; ats: string; ats_slug: string; last_fetched_at: string | null }>(env.DB,
        "SELECT id, name, ats, ats_slug, last_fetched_at FROM companies WHERE id = ?", companyId);
      if (!c) return;
      const target = profile.targets.companies.find((t) => normalizeCompany(t.name) === normalizeCompany(c.name));
      const raws = await fetchAts(c.name, c.ats, c.ats_slug, target?.search);
      const stats = await ingestJobs(env, profile, raws, `ats:${c.ats}`);
      // Postings that appeared since the last poll are news → alert agent. The first crawl is a backlog.
      await queueAlerts(env, profile, stats.jobIds, `ats:${c.name}`, { initialCrawl: !c.last_fetched_at });
      await run(env.DB, "UPDATE companies SET last_fetched_at = ? WHERE id = ?", nowIso(), c.id);
    },

    async fetch_board(env, b: BoardConfig) {
      const raws = await fetchBoard(b);
      // Boards list hundreds of postings from hundreds of companies. Run the free triage first (with a neutral
      // company: visa/sponsor info only exists once the company is stored) and only ingest plausible matches,
      // newest first, so one board can't flood the database.
      const neutral = { ind_sponsor: 0, funded_stage: null, funding_eur: null };
      const keep = raws
        .filter((r) => r.title && r.url && r.company && triage(r, profile, neutral).pass)
        .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""))
        .slice(0, 25);
      const key = `board_fetched:${boardKey(b)}`;
      const initialCrawl = !(await kvGet(env.DB, key));
      const stats = await ingestJobs(env, profile, keep, `board:${boardKey(b)}`);
      await queueAlerts(env, profile, stats.jobIds, `board:${b.name ?? b.provider}`, { initialCrawl });
      await kvSet(env.DB, key, nowIso());
    },

    async like_company(env, p: { input: string; reason: string }) {
      const r = await likeCompany(env, p);
      await notify(env, [
        `💚 <b>${escapeHtml(r.name)}</b> added to your interests.`,
        r.board ? `📋 Job board found (${r.board.ats}) — its openings are checked daily from now on.`
          : "📋 No public job board found — I'll research it and catch its jobs via boards and email alerts.",
        "🏢 Dossier + outreach ideas queued. 🧠 Updating my beliefs about what you like…",
      ].join("\n"));
    },

    async watch_page(env, w: { url: string; kind: string }) {
      await watchPage(env, w);
    },

    async alert_job(env, p: { jobId: string; source?: string }) {
      await runAlert(env, profile, p);
    },
  };
}

async function recordRun<T>(env: Env, kind: string, fn: () => Promise<T>): Promise<T> {
  const res = await run(env.DB, "INSERT INTO runs(kind, started_at) VALUES (?, ?)", kind, nowIso());
  const id = res.meta.last_row_id;
  try {
    const stats = await fn();
    await run(env.DB, "UPDATE runs SET finished_at = ?, stats = ? WHERE id = ?", nowIso(), JSON.stringify(stats ?? {}).slice(0, 4000), id);
    return stats;
  } catch (e) {
    await run(env.DB, "UPDATE runs SET finished_at = ?, error = ? WHERE id = ?", nowIso(), errMsg(e), id);
    throw e;
  }
}

/** Poll both bots and handle every update. Commands and buttons are done here; chat lands in `inbox`. */
export async function pollTelegram(env: Env) {
  let handled = 0;
  const errors: string[] = [];
  for (const bot of ["main", "alert"] as const) {
    const key = `tg_offset:${bot}`;
    const offset = Number((await kvGet(env.DB, key)) || 0);
    let updates;
    try { updates = await getUpdates(env, bot, offset); }
    catch (e) {
      const m = errMsg(e);
      errors.push(`${bot}: ${m}${/webhook/i.test(m) ? " → run `telegram-setup` once to switch the bot from webhook to polling" : ""}`);
      continue;
    }
    for (const u of updates) {
      // Advance the offset first: one broken update must not block every later one.
      await kvSet(env.DB, key, String(u.update_id + 1));
      try { await handleTelegram(env, u as never, bot); handled++; }
      catch (e) { errors.push(`${bot} update ${u.update_id}: ${errMsg(e)}`); }
    }
  }
  return { handled, errors };
}

/** Queue due fetches (each company/board once per fetch_every_hours, watched pages per their interval). */
async function queueSources(env: Env, profile: Profile) {
  const everyMs = profile.targets.fetch_every_hours * 3600_000;
  const bucket = Math.floor(Date.now() / everyMs);
  const due = await all<{ id: string }>(env.DB,
    `SELECT id FROM companies WHERE ats IS NOT NULL AND ats_slug IS NOT NULL AND COALESCE(review, '') != 'rejected'
     AND (last_fetched_at IS NULL OR last_fetched_at < ?) ORDER BY last_fetched_at IS NOT NULL, last_fetched_at LIMIT 40`,
    new Date(Date.now() - everyMs).toISOString());
  for (const c of due) await enqueue(env, "fetch_company", { companyId: c.id }, `fetch:${c.id}:${bucket}`);
  const hours = Math.floor(Date.now() / 3600_000);
  for (const w of profile.targets.watch_pages) {
    await enqueue(env, "watch_page", { url: w.url, kind: w.kind }, `watch:${w.url}:${Math.floor(hours / w.every_hours)}`);
  }
  for (const b of profile.targets.boards) await enqueue(env, "fetch_board", b, `board:${boardKey(b)}:${bucket}`);
  return due.length;
}

const localHour = (tz: string, d = new Date()) =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(d));

export async function daily(env: Env, profile: Profile) {
  await syncPersonalDeadlines(env, profile);
  await syncJobDeadlines(env);
  await sendBrief(env, profile);
  const reminded = await sendDeadlineReminders(env, profile);
  // Ask about yesterday's suggestions BEFORE sending new ones. Answers free slots → replacements arrive.
  const asked = await sendCheckin(env);
  await requestRefill(env);
  return { checkinItems: asked, deadlineReminders: reminded };
}

export async function weekly(env: Env) {
  await enqueue(env, "discover", {}, `discover:${nowIso().slice(0, 10)}`);
  let sponsors: number | string;
  try { sponsors = await refreshIndRegister(env); } catch (e) { sponsors = errMsg(e); }
  return { sponsors, discoveryQueued: true };
}

/** Everything deterministic, then the agenda. `fetch: false` skips the slow source polling. */
export async function heartbeat(env: Env, opts: { fetch?: boolean; daily?: boolean } = {}) {
  return recordRun(env, "heartbeat", async () => {
    const profile = await loadProfile(env);
    const stats: Record<string, unknown> = {};
    stats.telegram = await pollTelegram(env);

    if (opts.fetch !== false) {
      stats.queuedFetches = await queueSources(env, profile);
      try { stats.deadlines = { synced: await syncJobDeadlines(env), huntsQueued: await queueDeadlineHunts(env, profile) }; }
      catch (e) { stats.deadlinesError = errMsg(e); }
      try { stats.gmail = await pollGmail(env); } catch (e) { stats.gmailError = errMsg(e); }
    }
    // Code tasks always run (a /like from Telegram, alerts whose score just arrived); --no-fetch only skips
    // polling the sources above.
    stats.tasks = await runTasks(env, codeHandlers(profile), Number(env.TICK_BATCH_SIZE));

    const today = localDay(env.TIMEZONE);
    if (opts.daily || (localHour(env.TIMEZONE) >= Number(env.DAILY_LOCAL_HOUR) && (await kvGet(env.DB, "daily_done")) !== today)) {
      await kvSet(env.DB, "daily_done", today);
      stats.daily = await daily(env, profile);
    }
    const lastWeekly = await kvGet(env.DB, "weekly_done");
    if (!lastWeekly || Date.now() - Date.parse(lastWeekly) > 6.5 * 86_400_000) {
      await kvSet(env.DB, "weekly_done", nowIso());
      stats.weekly = await weekly(env);
    }
    return { stats, agenda: await agenda(env, profile) };
  });
}

/** The work waiting for Claude, highest value first. */
export async function agenda(env: Env, profile: Profile) {
  const inbox = await all<{ id: number; text: string; received_at: string }>(env.DB,
    "SELECT id, text, received_at FROM inbox WHERE status = 'pending' ORDER BY id LIMIT 20");
  const tasks = await all<{ type: string; n: number; oldest: string }>(env.DB,
    `SELECT type, COUNT(*) AS n, MIN(created_at) AS oldest FROM tasks WHERE status = 'queued' AND run_after <= ?
       AND type IN (${CLAUDE_TASKS.map(() => "?").join(",")}) GROUP BY type ORDER BY MAX(priority) DESC`, nowIso(), ...CLAUDE_TASKS);
  const toScore = await first<{ n: number; urgent: number }>(env.DB, `SELECT
    (SELECT COUNT(*) FROM jobs WHERE stage = 'ranked') AS n,
    (SELECT COUNT(*) FROM tasks WHERE type = 'alert_job' AND status = 'queued' AND last_error LIKE 'waiting on Claude: score%') AS urgent`);
  const waiting = await all<{ type: string; last_error: string }>(env.DB,
    "SELECT type, last_error FROM tasks WHERE status = 'queued' AND last_error LIKE 'waiting on Claude%' LIMIT 10");
  const slots = await freeSlots(env);
  return {
    chat: inbox,
    score: { ranked_jobs: toScore?.n ?? 0, waiting_alerts: toScore?.urgent ?? 0, per_run: profile.scoring.claude_scores_per_run },
    claude_tasks: tasks,
    recommendations: slots.requested ? { free_slots: slots.free, force: slots.force } : null,
    blocked_code_tasks: waiting,
  };
}
