// Telegram: your phone is the primary interface. Every heartbeat polls both bots (getUpdates) and runs
// each update through here:
//   /commands       → fast, deterministic shortcuts handled in code (no Claude needed)
//   plain messages  → stored in the `inbox` table; Claude answers them in the same run (references/chat.md),
//                     querying the database and dispatching research / visa / recommender work as needed
//   inline buttons  → decisions on recommendations, check-ins and alerts (feed the recommender)
//
// Two bots share this handler. `bot` says which one received the update, so answers and button edits
// go back through the same bot (Telegram requires that).
import type { Env } from "../env";
import { all, first, kvSet } from "../lib/db";
import { escapeHtml, localDay, nowIso, truncate } from "../lib/util";
import type { Outreach } from "../agents/companyResearch";
import { decideAlert } from "../agents/alertAgent";
import { analyzedCompany } from "../agents/analyzeAgent";
import { deadlineLine, rollingPrograms, upcomingDeadlines } from "../agents/deadlineAgent";
import { createReport } from "../agents/researchAgent";
import { enqueue } from "../pipeline/tasks";
import { loadProfile } from "../profile/profile";
import { upsertCompany } from "../profile/sync";
import { sendBrief } from "../orchestrator/brief";
import { handleCheckin, refill, sendCheckin } from "../orchestrator/checkin";
import { calendarItems, toIcs } from "../api/calendar";
import { awaitReason, consumeReason, IGNORE_REASONS } from "../orchestrator/feedback";
import { logPrep, prepLine, prepStatus } from "../orchestrator/prep";
import {
  addApplicationEvent, createApplication, decide, freeSlots, outreachHtml, recommendationCard, requestRefill,
} from "../orchestrator/recommend";
import { notify, sendDocument, tg, typing, type Bot } from "./api";
import { beliefsMessage, parseLike } from "../orchestrator/interests";
import { run } from "../lib/db";
import { addManualApplication, appLine, deleteApplication, removeCard, resolveApplication, setApplicationStatus } from "../orchestrator/applications";
import { APP_EVENTS, APP_STATUSES, parseAddApp, parseStatus } from "../orchestrator/appParse";
import { configListing, loadAgentConfig } from "../agents/agentConfig";
import { applyReview, nextCards, parseQueue, QUEUES, reviewCounts, reviewFooter, reviewHeader, type Queue } from "../orchestrator/review";

interface Update {
  message?: {
    message_id: number; chat: { id: number }; text?: string;
    caption?: string; media_group_id?: string;
    photo?: { file_id: string; width: number; height: number }[];              // sizes, smallest → largest
    document?: { file_id: string; mime_type?: string; file_name?: string };   // an image sent "as file" (uncompressed)
  };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } };
}

const HELP = `<b>Chotu</b> — just talk to me, e.g.
• <i>How many applications did I make last week?</i>
• <i>What were the last 3 suggestions I ignored?</i>
• <i>Research computer vision companies in defence &amp; aerospace in Poland, top 3 for my profile</i>
• <i>Does Picnic sponsor visas?</i> · <i>I applied to Mollie today</i>
• 📸 Send a screenshot of a LinkedIn / X post (add a caption if you like) — I'll tell you which companies in it are worth researching

<b>Shortcuts</b>
/recs — pending recommendations · /more — fill empty slots now
/checkin — did you apply to the pending ones?
/apps — applications · /status &lt;app-id or company&gt; &lt;applied|replied|interview|offer|rejected|withdrawn|note&gt; [note]
/addapp &lt;company&gt; [| role] [| status] [| note] — add one · /rmapp &lt;app-id or company&gt; — remove one
/agent &lt;message&gt; — talk to the main agent directly; it can update its own instructions &amp; examples
/alerts — recent instant alerts · /deadlines — upcoming deadlines
/review [phd|deadlines|companies] — keep or reject the PhDs, deadlines and companies I'm looking at
/analyze &lt;pasted post text&gt; — same as sending a screenshot: which companies in it are worth researching
/add &lt;url&gt; [pasted description] — add &amp; score a job
/like &lt;company or URL&gt; — &lt;why&gt; — flag a company you like (updates my beliefs) · /beliefs
/calendar — all deadlines as a calendar file (.ics)
/research &lt;company | any research request&gt;
/prep — today's prep · /log &lt;item&gt; &lt;amount&gt; [note]
/discover — find new companies/roles · /brief · /stats

<i>I check messages every heartbeat (about hourly), so replies can take a little while.</i>`;

export async function handleTelegram(env: Env, update: Update, bot: Bot = "main") {
  if (update.callback_query) return handleCallback(env, update.callback_query, bot);
  const msg = update.message;
  if (!msg) return;
  const chatId = String(msg.chat.id);
  const reply = (html: string) => notify(env, html, undefined, chatId, bot);

  // Screenshots (a LinkedIn / X post) → the analyze agent.
  const imageId = msg.photo?.at(-1)?.file_id ?? (msg.document?.mime_type?.startsWith("image/") ? msg.document.file_id : undefined);
  if (imageId) {
    if (chatId !== env.TELEGRAM_CHAT_ID) return;
    try { return await queueAnalysis(env, reply, msg.message_id, imageId, msg.caption ?? null, msg.media_group_id); }
    catch (e) { return reply(`⚠️ ${escapeHtml(e instanceof Error ? e.message : String(e))}`); }
  }
  if (!msg.text) return;
  const text = msg.text.trim();

  if (text.startsWith("/start")) {
    return reply(`👋 Your chat id is <code>${chatId}</code>.\nSet it as the <code>TELEGRAM_CHAT_ID</code> environment variable of your Chotu runs.\n\n${HELP}`);
  }
  if (chatId !== env.TELEGRAM_CHAT_ID) return; // personal bot: ignore everyone else

  try {
    // Plain text: either a reason you were asked to type, or a message for Claude (answered this run).
    if (!text.startsWith("/")) {
      if (await consumeReason(env, text)) return reply("📝 Got it — noted as the reason. That shapes tomorrow's picks.");
      await run(env.DB, "INSERT INTO inbox(bot, text, received_at, status) VALUES (?, ?, ?, 'pending')", bot, truncate(text, 4000), nowIso());
      await typing(env, bot);
      return;
    }
    return await command(env, text, reply);
  } catch (e) {
    return reply(`⚠️ ${escapeHtml(e instanceof Error ? e.message : String(e))}`);
  }
}

export async function command(env: Env, text: string, reply: (html: string) => Promise<unknown>) {
  const [rawCmd, ...rest] = text.split(/\s+/);
  const cmd = rawCmd!.toLowerCase().replace(/@\w+$/, "");
  const args = rest.join(" ");

  switch (cmd) {
    case "/help": return reply(HELP);
    case "/recs": {
      const recs = await all<{ id: string }>(env.DB, "SELECT id FROM recommendations WHERE status='pending' ORDER BY created_at");
      if (!recs.length) return reply("No pending recommendations. /more to pull new ones.");
      for (const r of recs) {
        const card = await recommendationCard(env, r.id);
        if (card) await notify(env, card.html, card.keyboard);
      }
      return;
    }
    case "/more": {
      await requestRefill(env, true);
      const s = await freeSlots(env);
      if (!s.free) return reply("Slots are full — decide on the pending ones first (/checkin).");
      return reply(`🎁 Picking ${s.free} new suggestion${s.free > 1 ? "s" : ""} for you…`);
    }
    case "/checkin": {
      const n = await sendCheckin(env);
      if (!n) return reply("Nothing to check in on — no pending suggestions older than 12h and no unconfirmed applications.");
      return;
    }
    case "/apps": {
      const apps = await all<{ id: string; status: string; company: string; title: string | null }>(env.DB,
        `SELECT a.id, a.status, c.name AS company, j.title FROM applications a
         JOIN companies c ON c.id = a.company_id LEFT JOIN jobs j ON j.id = a.job_id ORDER BY a.updated_at DESC LIMIT 40`);
      if (!apps.length) return reply("No applications yet.");
      const groups = new Map<string, string[]>();
      for (const a of apps) {
        const line = `<code>${a.id.slice(0, 6)}</code> ${escapeHtml(a.company)}${a.title ? ` — ${escapeHtml(truncate(a.title, 40))}` : ""}`;
        groups.set(a.status, [...(groups.get(a.status) ?? []), line]);
      }
      return reply([...groups].map(([s, ls]) => `<b>${s}</b>\n${ls.join("\n")}`).join("\n\n") +
        "\n\n<i>/status &lt;id|company&gt; &lt;status&gt; · /addapp &lt;company&gt; | role | status · /rmapp &lt;id|company&gt;</i>");
    }
    case "/status": {
      const p = parseStatus(text);
      if (!p) return reply(`Usage: /status &lt;app-id or company&gt; &lt;${APP_EVENTS.join("|")}&gt; [note]\n` +
        `e.g. <code>/status Adyen interview round 2 on Friday</code>`);
      const r = await resolveApplication(env, p.ref);
      if ("none" in r) return reply(`No application matching <b>${escapeHtml(p.ref)}</b>. See /apps, or add it: <code>/addapp ${escapeHtml(p.ref)} | ${p.status === "note" ? "applied" : p.status}</code>`);
      if ("many" in r) return reply(`Several applications match — use the id:\n${r.many.map(appLine).join("\n")}\n\n<code>/status &lt;id&gt; ${p.status}</code>`);
      await setApplicationStatus(env, r.app.id, p.status, p.note, "telegram");
      return reply(p.status === "note" ? `📝 Note added to ${appLine(r.app)}` : `Updated ${appLine({ ...r.app, status: `<b>${p.status}</b>` })}`);
    }
    case "/addapp": {
      const p = parseAddApp(text);
      if (!p) return reply("Usage: <code>/addapp &lt;company&gt; [| role] [| status] [| note]</code>\n" +
        `e.g. <code>/addapp Mollie | ML Engineer | applied | via referral</code>\nStatus defaults to applied; one of ${APP_STATUSES.join(", ")}.`);
      const res = await addManualApplication(env, { ...p, source: "telegram" });
      const prior = res.prior.length ? `\n⚠️ Also at this company:\n${res.prior.map(appLine).join("\n")}` : "";
      return reply(`${res.duplicate ? "Already tracked — updated" : "➕ Added"} <code>${res.id.slice(0, 6)}</code> <b>${escapeHtml(p.company)}</b>` +
        `${p.role ? ` — ${escapeHtml(p.role)}` : ""} · ${p.status}${res.linkedJob ? " (linked to the posting I'd seen)" : ""}${prior}`);
    }
    case "/rmapp": {
      if (!args) return reply("Usage: <code>/rmapp &lt;app-id or company&gt;</code> — asks before deleting. See /apps for ids.");
      const r = await resolveApplication(env, args);
      if ("none" in r) return reply(`No application matching <b>${escapeHtml(args)}</b>. See /apps.`);
      for (const app of "many" in r ? r.many : [r.app]) { const c = removeCard(app); await notify(env, c.html, c.keyboard); }
      return;
    }
    case "/agent": {
      if (!args) {
        const cfg = await loadAgentConfig(env.DB);
        return reply(`🧠 <b>Talk to the main agent directly</b>\n<code>/agent &lt;anything&gt;</code> — ask about your situation, ` +
          `or tell me how to behave ("from now on…", "when I say X, do Y") and I'll update my own instructions/examples.\n\n` +
          `<pre>${escapeHtml(truncate(configListing(cfg), 3000))}</pre>`);
      }
      // Answered by Claude in this heartbeat; mode 'agent' lets it edit its own instructions (references/chat.md).
      await run(env.DB, "INSERT INTO inbox(bot, text, received_at, status, mode) VALUES ('main', ?, ?, 'pending', 'agent')", truncate(args, 4000), nowIso());
      await typing(env, "main");
      return;
    }
    case "/analyze": {
      if (!args) return reply("📸 Send me a screenshot of the post (several as an album is fine, add a caption with your thoughts), " +
        "or paste its text: <code>/analyze &lt;post text&gt;</code>");
      await enqueue(env, "analyze_post", { text: args }, `analyze:text:${Date.now()}`);
      return reply("🔍 Reading the post and checking each company against your profile…");
    }
    case "/review": {
      const wanted = parseQueue(args);
      if (args && !wanted) return reply("Usage: /review [phd|deadlines|companies]");
      const counts = await reviewCounts(env);
      const queue = wanted ?? QUEUES.find((q) => counts[q] > 0) ?? null;
      await reply(reviewHeader(counts, queue));
      if (queue) await sendReviewBatch(env, queue, counts[queue]);
      return;
    }
    case "/deadlines": {
      const today = localDay(env.TIMEZONE);
      const rows = await upcomingDeadlines(env, 90, { overdueDays: 7 });
      const rolling = await rollingPrograms(env);
      const toReview = await reviewCounts(env);
      const reviewHint = toReview.programs + toReview.deadlines
        ? `\n🗂 ${toReview.programs + toReview.deadlines} more waiting for your OK — /review` : "";
      if (!rows.length && !rolling.length) return reply((reviewHint || "No deadlines yet. The deadline agent fills these in from your watched programs within a day.").trim());
      return reply([`📅 <b>Deadlines</b> (next 90 days)`, ...rows.slice(0, 30).map((d) => deadlineLine(d, today)),
        rolling.length ? `\n🔁 <b>Rolling admissions</b>\n${rolling.map((d) => deadlineLine(d, today)).join("\n")}` : "",
        reviewHint].filter(Boolean).join("\n"));
    }
    case "/alerts": {
      const rows = await all<{ status: string; title: string; company: string; sent_at: string; score: number }>(env.DB,
        `SELECT a.status, j.title, c.name AS company, a.sent_at, a.score FROM alerts a JOIN jobs j ON j.id = a.job_id
         JOIN companies c ON c.id = j.company_id ORDER BY a.sent_at DESC LIMIT 15`);
      if (!rows.length) return reply("No alerts yet. They fire on fresh postings from your alert inbox and tracked companies.");
      const icon: Record<string, string> = { sent: "🔔", applied: "✅", ignored: "❌" };
      return reply(rows.map((r) => `${icon[r.status] ?? ""} ${r.sent_at.slice(5, 16).replace("T", " ")} <b>${escapeHtml(truncate(r.title, 50))}</b> — ${escapeHtml(r.company)} (${r.score?.toFixed(1)})`).join("\n"));
    }
    case "/add": {
      const [url, ...desc] = rest;
      if (!url?.startsWith("http")) return reply("Usage: /add &lt;url&gt; [pasted description]");
      await enqueue(env, "add_job_url", { url, pasted: desc.join(" ") || null });
      return reply("⏳ Reading and scoring it…");
    }
    case "/like": {
      const like = parseLike(text);
      if (!like) return reply("Usage: <code>/like &lt;company name or careers URL&gt; — &lt;why it interests you&gt;</code>\n" +
        "e.g. <code>/like Sereact — robot manipulation with foundation models, small strong team</code>");
      if (!like.reason) return reply(`Why does <b>${escapeHtml(like.target)}</b> interest you? The reason is what I learn from.\n` +
        `<code>/like ${escapeHtml(like.target)} — your reason</code>`);
      await enqueue(env, "like_company", { input: like.target, reason: like.reason });
      return reply(`💚 Got it — adding <b>${escapeHtml(like.target)}</b>, finding its job board and updating my beliefs…`);
    }
    case "/beliefs": return reply(await beliefsMessage(env));
    case "/calendar": {
      const items = await calendarItems(env);
      if (!items.length) return reply("No deadlines yet. The deadline agent fills these in from your watched programs within a day.");
      await sendDocument(env, "chotu-deadlines.ics", toIcs(items),
        `📅 <b>${items.length} deadlines</b> — open the file to add them to your calendar (re-send /calendar for an update).`, "text/calendar");
      return;
    }
    case "/research": {
      if (!args) return reply("Usage: /research &lt;company name or domain&gt;  or  /research &lt;any research request&gt;");
      const isDomain = /^[\w-]+(\.[\w-]+)+$/.test(args);
      // Short = a company name → deep dossier. Longer = an open request → the research agent.
      if (isDomain || args.split(/\s+/).length <= 3) {
        const name = isDomain ? args.split(".")[0]! : args;
        const id = await upsertCompany(env, { name, domain: isDomain ? args : null, source: "manual" });
        await enqueue(env, "research_company", { companyId: id }, `research:${id}:${nowIso().slice(0, 10)}`);
        return reply(`🔎 Researching <b>${escapeHtml(name)}</b> — dossier + outreach draft coming up.`);
      }
      const reportId = await createReport(env, args);
      await enqueue(env, "research_topic", { reportId }, `topic:${reportId}`);
      return reply(`🔬 On it: <i>${escapeHtml(truncate(args, 200))}</i>\nThe report (with visa checks) follows shortly.`);
    }
    case "/prep": {
      const prep = await prepStatus(env);
      return reply(prep.length ? prep.map(prepLine).join("\n") + "\n\nLog with /log &lt;item&gt; &lt;amount&gt; [note]" : "No prep items. Add them in profile/prep.yaml.");
    }
    case "/log": {
      const [item, amount, ...note] = rest;
      if (!item || !amount || isNaN(Number(amount))) return reply("Usage: /log &lt;item&gt; &lt;amount&gt; [note]   e.g. /log leetcode 2 two-sum, lru-cache");
      const it = await logPrep(env, item, Number(amount), note.join(" ") || null);
      const st = (await prepStatus(env)).find((p) => p.id === it.id);
      return reply(st ? prepLine(st) : "Logged.");
    }
    case "/discover": {
      await enqueue(env, "discover", {}, `discover:${Date.now()}`);
      return reply("🧭 Exploring adjacent companies and roles — results coming up.");
    }
    case "/brief": return sendBrief(env, await loadProfile(env));
    case "/stats": {
      const s = await first<Record<string, number>>(env.DB, `SELECT
        (SELECT COUNT(*) FROM companies) AS companies, (SELECT COUNT(*) FROM jobs) AS jobs,
        (SELECT COUNT(*) FROM jobs WHERE stage='scored') AS scored, (SELECT COUNT(*) FROM applications) AS applications,
        (SELECT COUNT(*) FROM alerts) AS alerts, (SELECT COUNT(*) FROM company_research) AS dossiers,
        (SELECT COUNT(*) FROM research_reports) AS reports, (SELECT COUNT(*) FROM emails) AS emails,
        (SELECT COUNT(*) FROM tasks WHERE status='queued') AS queued, (SELECT COUNT(*) FROM tasks WHERE status='failed') AS failed,
        (SELECT COUNT(*) FROM sponsors) AS sponsors`);
      return reply(Object.entries(s ?? {}).map(([k, v]) => `${k}: <b>${v}</b>`).join("\n"));
    }
    default: return reply(HELP);
  }
}

async function handleCallback(env: Env, cb: NonNullable<Update["callback_query"]>, bot: Bot) {
  const chatId = String(cb.message?.chat.id ?? "");
  if (chatId !== env.TELEGRAM_CHAT_ID) return;
  const [action, a, b] = (cb.data ?? "").split(":");
  // Updates can be up to an hour old by the time a heartbeat sees them; Telegram then rejects the answer. Harmless.
  const answer = (text: string) => tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text }, bot).catch(() => null);
  const setKeyboard = (inline_keyboard: unknown[][]) =>
    cb.message && tg(env, "editMessageReplyMarkup", { chat_id: chatId, message_id: cb.message.message_id, reply_markup: { inline_keyboard } }, bot);
  const label = (text: string) => setKeyboard([[{ text, callback_data: "noop" }]]);
  const reasonKeyboard = (prefix: string, id: string) =>
    Object.entries(IGNORE_REASONS).map(([code, text]) => [{ text, callback_data: `${prefix}:${id}:${code}` }]);

  switch (action) {
    // ── Recommendation cards ────────────────────────────────────────────────
    case "apply": {
      const res = await decide(env, a!, "applied");
      if ("already" in res) return answer(`Already ${res.already}`);
      await label("✅ Applying — resume being tailored");
      await answer("Marked as applying ✅");
      const prior = res.priorAtCompany ?? [];
      if (prior.length) {
        await notify(env, `⚠️ You already have ${prior.length} application(s) at this company:\n` +
          prior.map((p) => `• ${escapeHtml(p.title ?? "outreach")} — ${p.status} (${p.created_at.slice(0, 10)})`).join("\n"));
      }
      await refill(env);
      return;
    }
    case "ignore": {
      const res = await decide(env, a!, "ignored");
      if ("already" in res) return answer(`Already ${res.already}`);
      await setKeyboard(reasonKeyboard("why", a!));
      return answer("Skipped — why? (tunes tomorrow's picks)");
    }
    case "why": {
      await decide(env, a!, "ignored", b);
      if (b === "other") {
        await awaitReason(env, "rec", a!);
        await label("❌ Skipped — type your reason as the next message");
        return answer("Type the reason as your next message");
      }
      await label(`❌ Skipped: ${IGNORE_REASONS[b!] ?? b}`);
      await answer("Noted");
      await refill(env);
      return;
    }

    // ── Daily check-in ──────────────────────────────────────────────────────
    case "ck":
    case "ia": {
      const res = await handleCheckin(env, action, a!, b!);
      if (res.keyboard) await setKeyboard(res.keyboard);
      else await label(res.label);
      await answer(res.label);
      if (res.refill && !res.keyboard) await refill(env);
      return;
    }

    // ── Alerts ──────────────────────────────────────────────────────────────
    case "al": {
      if (a === "apply") {
        const res = await decideAlert(env, b!, "applied");
        if ("already" in res) return answer(`Already ${res.already}`);
        await label("✅ Applying — tailored resume coming");
        await answer("Go go go 🏃");
        return;
      }
      const res = await decideAlert(env, b!, "ignored");
      if ("already" in res) return answer(`Already ${res.already}`);
      await setKeyboard(reasonKeyboard("alwhy", b!));
      return answer("Why not? (tunes future alerts)");
    }
    case "alwhy": {
      await decideAlert(env, a!, "ignored", b);
      if (b === "other") {
        await awaitReason(env, "alert", a!);
        await label("❌ Not for me — type your reason as the next message");
        return answer("Type the reason as your next message");
      }
      await label(`❌ Not for me: ${IGNORE_REASONS[b!] ?? b}`);
      return answer("Noted");
    }

    // ── Deadlines ───────────────────────────────────────────────────────────
    case "dl": {
      const status = a === "d" ? "done" : "dismissed";
      await env.DB.prepare("UPDATE deadlines SET status = ?, updated_at = ? WHERE id = ?").bind(status, nowIso(), b).run();
      return answer(status === "done" ? "✅ Marked done" : "🔕 No more reminders for this one");
    }

    // ── Analyze agent: an:r:<analysisId>:<company index> → dossier + outreach ──
    case "an": {
      const [, , analysisId, idx] = (cb.data ?? "").split(":");
      const c = await analyzedCompany(env, analysisId!, Number(idx));
      if (!c) return answer("That analysis is gone");
      const id = await upsertCompany(env, { name: c.name, domain: c.domain, source: "analyze" });
      await enqueue(env, "research_company", { companyId: id }, `research:${id}:${nowIso().slice(0, 10)}`);
      await answer(`🔎 Researching ${c.name}`);
      return notify(env, `🔎 Researching <b>${escapeHtml(c.name)}</b> — dossier + outreach draft coming up.`);
    }

    // ── /review cards: rv:<j|d|c>:<k|x|p>:<id> · rv:more:<queue> ──────────────
    case "rv": {
      const [, type, act, id] = (cb.data ?? "").split(":");
      if (type === "more") {
        const queue = act as Queue;
        await setKeyboard([]);
        await answer("");
        const counts = await reviewCounts(env);
        if (!counts[queue]) return notify(env, reviewHeader(counts, null));
        return sendReviewBatch(env, queue, counts[queue]);
      }
      const text = await applyReview(env, type!, act!, id!);
      await label(text);
      return answer(text.replace(/ —.*$/, ""));
    }

    // ── Remove-application confirmation: rm:<y|n>:<application id> ──────────
    case "rm": {
      if (a !== "y") { await label("Kept ✋"); return answer("Kept"); }
      const gone = await deleteApplication(env, b!);
      if (!gone) { await label("Already removed"); return answer("Already removed"); }
      await label(`🗑 Removed ${gone.company}${gone.title ? ` — ${truncate(gone.title, 30)}` : ""}`);
      return answer("Removed");
    }

    // ── Research & outreach ─────────────────────────────────────────────────
    case "research": {
      await enqueue(env, "research_company", { companyId: a }, `research:${a}:${nowIso().slice(0, 10)}`);
      return answer("🔎 Dossier queued");
    }
    case "outreach": {
      const r = await first<{ outreach: string | null; name: string }>(env.DB,
        `SELECT r.outreach, c.name FROM company_research r JOIN companies c ON c.id = r.company_id
         WHERE r.company_id = ? ORDER BY r.created_at DESC LIMIT 1`, a);
      if (!r?.outreach) return answer("No outreach draft yet");
      await answer("");
      return notify(env, outreachHtml(r.name, JSON.parse(r.outreach) as Outreach), [[{ text: "📤 I sent it", callback_data: `sent:${a}` }]]);
    }
    case "sent": {
      const existing = await first<{ id: string }>(env.DB,
        "SELECT id FROM applications WHERE company_id = ? AND status NOT IN ('rejected','withdrawn') ORDER BY updated_at DESC LIMIT 1", a);
      const appId = existing?.id ?? (await createApplication(env, a!, null, "email-outreach", "telegram"));
      await addApplicationEvent(env, appId, "outreach_sent", null, "telegram");
      await label("📤 Sent — I'll remind you to follow up");
      return answer("Logged as sent");
    }
    case "log": {
      const it = await logPrep(env, a!, Number(b ?? 1), null);
      const st = (await prepStatus(env)).find((p) => p.id === it.id);
      return answer(st ? `${st.title}: ${st.today} ${st.unit} today${st.streak ? ` 🔥${st.streak}` : ""}` : "Logged");
    }
    default:
      return answer("");
  }
}

/**
 * Queue a screenshot for the analyze agent. An album arrives as one message per photo, so each is parked in kv
 * and a single task (keyed by the album id) covers all of them.
 */
async function queueAnalysis(env: Env, reply: (html: string) => Promise<unknown>,
                             messageId: number, fileId: string, caption: string | null, albumId?: string) {
  if (!albumId) {
    await enqueue(env, "analyze_post", { fileIds: [fileId], text: caption }, `analyze:${messageId}`);
    return reply("🔍 Reading the post and checking each company against your profile…");
  }
  await kvSet(env.DB, `album:${albumId}:${String(messageId).padStart(12, "0")}`, JSON.stringify({ fileId, caption }));
  const inAlbum = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM kv WHERE key LIKE ?", `album:${albumId}:%`);
  await enqueue(env, "analyze_post", { albumId }, `analyze:album:${albumId}`);
  if ((inAlbum?.n ?? 1) === 1) return reply("🔍 Got the screenshots — reading them together…");
}

/** Send the next review cards for one queue, then a footer with a "Next" button if more are waiting. */
async function sendReviewBatch(env: Env, queue: Queue, total: number) {
  const cards = await nextCards(env, queue);
  for (const c of cards) await notify(env, c.html, c.keyboard);
  const footer = reviewFooter(queue, total - cards.length);
  if (footer) await notify(env, footer.html, footer.keyboard);
}
