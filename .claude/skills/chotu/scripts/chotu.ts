// Chotu CLI — the interface between Claude and the engine.   node .claude/skills/chotu/run.mjs <command>
// Every command prints JSON (or plain text for human-facing ones) so Claude can read the result.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import YAML from "yaml";
import { loadEnv, SKILL_DIR, type Env } from "../engine/env";
import { all, first, kvGet, run } from "../engine/lib/db";
import { safeSelect } from "../engine/lib/sqlGuard";
import { errMsg, nowIso, truncate } from "../engine/lib/util";
import { agenda, heartbeat, pollTelegram } from "../engine/scheduler";
import { loadProfile, profileDigest, writingSamples } from "../engine/profile/profile";
import { syncProfile } from "../engine/profile/sync";
import { scoreQueue, scoringContext } from "../engine/pipeline/score";
import { failTask, finishTask, listClaudeTasks, showTask, skipScore, submitScores } from "../engine/claude";
import { clearRefill, fillSlots, pickRecommendation, recommendationCandidates } from "../engine/orchestrator/recommend";
import { notify, tg, type Bot } from "../engine/telegram/api";
import { command } from "../engine/telegram/bot";
import { fetchPage } from "../engine/agents/tools";
import { upsertDeadline } from "../engine/agents/deadlineAgent";
import { refreshIndRegister } from "../engine/sources/ind";
import { constraintsDigest } from "../engine/pipeline/constraints";
import { SCHEMA_DOC } from "../engine/schema";
import { factsText } from "../engine/agents/analyzeAgent";
import {
  addExample, addInstruction, configListing, configPrompt, loadAgentConfig, removeExample, removeInstruction,
  saveAgentConfig, updateExample, updateInstruction,
} from "../engine/agents/agentConfig";

const argv = process.argv.slice(2);
const [cmd, sub, ...rest] = argv;

/** --name value / --flag */
function opt(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}
const flag = (name: string) => argv.includes(`--${name}`);

const out = (x: unknown) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));

/** JSON from a file path or "-" (stdin). */
function readJson(src: string | undefined): unknown {
  if (!src) throw new Error("give a JSON file path (or - for stdin)");
  const text = src === "-" ? readFileSync(0, "utf8") : readFileSync(src, "utf8");
  return JSON.parse(text.replace(/^﻿/, ""));
}

const stripHtml = (s: string) => s.replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const repoRoot = () => resolve(SKILL_DIR, "..", "..", "..");

async function migrate(env: Env) {
  await env.DB.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
  const applied = new Set((await all<{ name: string }>(env.DB, "SELECT name FROM d1_migrations")).map((r) => r.name));
  const dir = join(SKILL_DIR, "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const done: string[] = [];
  for (const f of files) {
    if (applied.has(f)) continue;
    await env.DB.exec(readFileSync(join(dir, f), "utf8"));
    await run(env.DB, "INSERT INTO d1_migrations(name) VALUES (?)", f);
    done.push(f);
  }
  return { applied: done, total: files.length };
}

async function pendingMigrations(env: Env) {
  const files = readdirSync(join(SKILL_DIR, "migrations")).filter((f) => f.endsWith(".sql"));
  try {
    const applied = new Set((await all<{ name: string }>(env.DB, "SELECT name FROM d1_migrations")).map((r) => r.name));
    return files.filter((f) => !applied.has(f));
  } catch { return files; }
}

async function doctor(env: Env) {
  const report: Record<string, unknown> = { node: process.version, database: env.DB_KIND };
  try {
    const p = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM profile_files");
    report.database_ok = true;
    report.profile_files = p?.n ?? 0;
    report.pending_migrations = await pendingMigrations(env);
    const profile = await loadProfile(env);
    report.profile_name = profile.cv.basics.name;
    if (profile.cv.basics.name === "Alex Example") report.profile_warning = "The database holds the EXAMPLE profile. Run sync-profile locally with your real profile/ files.";
    report.counts = await first(env.DB, `SELECT (SELECT COUNT(*) FROM companies) AS companies, (SELECT COUNT(*) FROM jobs) AS jobs,
      (SELECT COUNT(*) FROM sponsors) AS sponsors, (SELECT COUNT(*) FROM tasks WHERE status='queued') AS queued_tasks`);
    report.last_heartbeat = await first(env.DB, "SELECT started_at, finished_at, error FROM runs WHERE kind = 'heartbeat' ORDER BY id DESC LIMIT 1");
  } catch (e) { report.database_ok = false; report.database_error = errMsg(e); }
  for (const bot of ["main", "alert"] as Bot[]) {
    if (bot === "alert" && !env.TELEGRAM_ALERT_BOT_TOKEN) { report.telegram_alert = "not configured (alerts go through the main bot)"; continue; }
    if (!env.TELEGRAM_BOT_TOKEN) { report.telegram_main = "TELEGRAM_BOT_TOKEN missing"; continue; }
    try {
      const me = await tg<{ username: string }>(env, "getMe", {}, bot);
      const wh = await tg<{ url: string; pending_update_count: number }>(env, "getWebhookInfo", {}, bot);
      report[`telegram_${bot}`] = { bot: `@${me?.username}`, webhook: wh?.url || "none (polling OK)", pending_updates: wh?.pending_update_count,
        ...(wh?.url ? { fix: "run telegram-setup to switch from the old Worker webhook to polling" } : {}) };
    } catch (e) { report[`telegram_${bot}`] = `error: ${errMsg(e)}`; }
  }
  report.telegram_chat_id = env.TELEGRAM_CHAT_ID ? "set" : "missing — message the bot /start after setup, it replies with your id";
  report.gmail = env.GMAIL_REFRESH_TOKEN ? "configured" : "not configured (job-alert emails won't be read)";
  return report;
}

function readProfileDir(dir: string) {
  const files: Record<string, string> = {};
  (function walk(d: string) {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ya?ml|md|txt|html|csv|tex)$/i.test(name)) files[relative(dir, p).replace(/\\/g, "/")] = readFileSync(p, "utf8");
    }
  })(dir);
  return files;
}

async function main() {
  const env = loadEnv();
  switch (cmd) {
    case "doctor": return out(await doctor(env));
    case "migrate": return out(await migrate(env));
    case "schema": return out(SCHEMA_DOC);

    case "sync-profile": {
      const dir = resolve(sub && !sub.startsWith("--") ? sub : join(repoRoot(), "profile"));
      if (!existsSync(dir)) throw new Error(`no profile folder at ${dir}`);
      const files = readProfileDir(dir);
      const name = (YAML.parse(files["cv.yaml"] ?? "") as { basics?: { name?: string } } | null)?.basics?.name;
      if (name === "Alex Example" && !flag("force")) {
        throw new Error("profile/cv.yaml is still the example (Alex Example). Refusing to overwrite the stored profile. Pass --force to upload it anyway.");
      }
      return out({ uploaded: Object.keys(files), ...(await syncProfile(env, files)) });
    }
    case "sync-sponsors": return out({ sponsors: await refreshIndRegister(env) });

    case "telegram-setup": {
      // Polling (getUpdates) only works when no webhook is set: remove the old Worker's webhook. Updates
      // Telegram is still holding are kept, so nothing you sent is lost.
      const res: Record<string, unknown> = {};
      for (const bot of ["main", "alert"] as Bot[]) {
        if (bot === "alert" && !env.TELEGRAM_ALERT_BOT_TOKEN) continue;
        await tg(env, "deleteWebhook", { drop_pending_updates: false }, bot);
        await tg(env, "setMyCommands", { commands: [
          { command: "recs", description: "pending recommendations" }, { command: "more", description: "fill empty slots" },
          { command: "checkin", description: "did you apply?" }, { command: "apps", description: "applications" },
          { command: "add", description: "add & score a job URL" }, { command: "like", description: "flag a company you like" },
          { command: "research", description: "research a company or topic" }, { command: "deadlines", description: "upcoming deadlines" },
          { command: "review", description: "keep or reject PhDs, deadlines, companies" }, { command: "analyze", description: "which companies in a post are worth it" },
          { command: "addapp", description: "add an application" }, { command: "agent", description: "talk to the main agent" },
          { command: "prep", description: "today's prep" }, { command: "log", description: "log prep progress" },
          { command: "brief", description: "daily brief" }, { command: "help", description: "everything I can do" },
        ] }, bot).catch(() => null);
        res[bot] = "webhook removed — polling enabled";
      }
      return out(res);
    }

    case "heartbeat": return out(await heartbeat(env, { fetch: !flag("no-fetch"), daily: flag("daily") }));
    case "poll": return out(await pollTelegram(env));
    case "agenda": return out(await agenda(env, await loadProfile(env)));

    case "profile": {
      const p = await loadProfile(env);
      const parts = [profileDigest(p, { includeBullets: !flag("brief") })];
      parts.push(`## Hard constraints\n${constraintsDigest(p.constraints)}`);
      if (p.scoring.archetypes.length) parts.push(`## Target archetypes (career-ops North Star)\n${p.scoring.archetypes.map((a) => `- ${a.name}${a.signals.length ? ` (signals: ${a.signals.join(", ")})` : ""}`).join("\n")}`);
      if (p.scoring.culture_screen.require.length) parts.push(`## Culture screen\n${p.scoring.culture_screen.require.map((r) => `- ${r}`).join("\n")}`);
      if (flag("writing")) parts.push(`## Writing samples (match this voice)\n${writingSamples(p) || "(none provided — write plainly and directly)"}`);
      return out(parts.join("\n\n"));
    }

    case "score": {
      if (sub === "next") {
        const p = await loadProfile(env);
        const n = Number(opt("n") ?? p.scoring.claude_scores_per_run);
        return out(await scoringContext(env, await scoreQueue(env, n)));
      }
      if (sub === "submit") {
        const data = readJson(rest[0]);
        return out(await submitScores(env, Array.isArray(data) ? data : [data]));
      }
      if (sub === "skip") { await skipScore(env, rest[0]!, rest.slice(1).join(" ") || "skipped by Claude"); return out({ ok: true }); }
      throw new Error("score next [--n N] | score submit <file> | score skip <jobId> <reason>");
    }

    case "tasks": return out(await listClaudeTasks(env, Number(opt("n") ?? 30)));
    case "task": {
      if (sub === "show") return out(await showTask(env, rest[0]!));
      if (sub === "done") return out(await finishTask(env, rest[0]!, readJson(rest[1])));
      if (sub === "fail") return out(await failTask(env, rest[0]!, rest.slice(1).join(" ") || "failed"));
      throw new Error("task show <id> | task done <id> <file> | task fail <id> <reason>");
    }

    case "recs": {
      const profile = await loadProfile(env);
      if (sub === "candidates") return out(await recommendationCandidates(env, profile));
      if (sub === "pick") return out(await pickRecommendation(env, profile, rest[0]!, opt("pitch") ?? null));
      if (sub === "done") { await clearRefill(env); return out({ ok: true }); }
      if (sub === "auto") return out({ created: await fillSlots(env) });
      throw new Error('recs candidates | recs pick <key> --pitch "…" | recs done | recs auto');
    }

    case "inbox": return out(await all(env.DB, "SELECT id, mode, text, received_at FROM inbox WHERE status = 'pending' ORDER BY id"));

    case "facts": return out(await factsText(env, [sub, ...rest].filter((x): x is string => !!x)));

    case "agent-config": {
      // The user's standing instructions + worked examples for the chat agent (kv 'agent:config', set via /agent).
      const cfg = await loadAgentConfig(env.DB);
      const at = nowIso();
      const id = Number(rest[0]);
      let msg: string;
      switch (sub) {
        case undefined: case "show": return out(configListing(cfg));
        case "prompt": return out(configPrompt(cfg) || "(no instructions or examples set)");
        case "add-instruction": msg = addInstruction(cfg, rest.join(" "), at); break;
        case "update-instruction": msg = updateInstruction(cfg, id, rest.slice(1).join(" "), at); break;
        case "remove-instruction": msg = removeInstruction(cfg, id); break;
        case "add-example": msg = addExample(cfg, opt("user") ?? "", opt("ideal") ?? "", at); break;
        case "update-example": msg = updateExample(cfg, id, opt("user"), opt("ideal"), at); break;
        case "remove-example": msg = removeExample(cfg, id); break;
        default: throw new Error("agent-config [show|prompt|add-instruction <text>|update-instruction <id> <text>|remove-instruction <id>|add-example --user … --ideal …|update-example <id> [--user …] [--ideal …]|remove-example <id>]");
      }
      if (/^(Added|Updated|Removed)/.test(msg)) await saveAgentConfig(env.DB, cfg);
      return out(msg);
    }
    case "chat-history": return out(await all(env.DB,
      "SELECT text AS you, answer AS chotu, received_at FROM inbox WHERE status = 'answered' ORDER BY id DESC LIMIT ?", Number(opt("n") ?? 10)));
    case "reply": {
      // reply <inboxId> <html…>   or   reply <inboxId> --file answer.html
      const id = sub!;
      const html = opt("file") ? readFileSync(opt("file")!, "utf8") : rest.join(" ");
      if (!html.trim()) throw new Error("empty reply");
      await notify(env, html);
      await run(env.DB, "UPDATE inbox SET status = 'answered', answer = ?, answered_at = ? WHERE id = ? OR (? = 'all' AND status = 'pending')",
        truncate(html, 4000), nowIso(), Number(id) || -1, id);
      await run(env.DB, "INSERT INTO chat_messages(role, content, at) VALUES ('assistant', ?, ?)", truncate(html, 2000), nowIso());
      return out({ sent: true });
    }
    case "send": {
      const html = opt("file") ? readFileSync(opt("file")!, "utf8") : [sub, ...rest].filter((a) => a && a !== "--alert").join(" ");
      return out({ message_id: await notify(env, html, undefined, env.TELEGRAM_CHAT_ID, flag("alert") ? "alert" : "main") });
    }

    case "sql": {
      const q = safeSelect([sub, ...rest].join(" "));
      return out(await all(env.DB, `SELECT * FROM (${q}) LIMIT ${Number(opt("limit") ?? 100)}`));
    }

    case "cmd": {
      // Run a Telegram command from the terminal; its reply is printed here (cards/briefs still go to Telegram).
      // The leading slash is optional (`cmd stats`): Git Bash on Windows rewrites "/stats" into a file path.
      const raw = [sub, ...rest].join(" ").trim();
      if (!raw) throw new Error('cmd <command> [args], e.g. cmd stats · cmd "like Sereact — small robotics team"');
      const text = raw.startsWith("/") ? raw : `/${raw}`;
      await command(env, text, async (html) => { out(stripHtml(html)); return null; });
      return;
    }

    case "fetch": {
      const page = await fetchPage(sub!, Number(opt("chars") ?? 12000));
      return out(page ?? { error: "could not fetch (not HTML, login wall, or blocked)" });
    }

    case "deadline": {
      if (sub !== "add") throw new Error("deadline add --org X --title Y --kind accelerator|phd|hackathon|event|job|personal --date YYYY-MM-DD [--evidence …] [--url …]");
      const ok = await upsertDeadline(env, {
        org: opt("org")!, title: opt("title")!, kind: opt("kind") ?? "personal", date: opt("date") ?? null,
        evidence: opt("evidence") ?? "added via chat", sourceUrl: opt("url") ?? null,
        confidence: opt("evidence") ? "verified" : "unverified", review: "approved",
      });
      return out({ ok });
    }

    case "kv": return out({ [sub!]: await kvGet(env.DB, sub!) });

    default:
      out(`Chotu — commands (see SKILL.md and references/cli.md):
  doctor | migrate | schema | sync-profile [dir] | sync-sponsors | telegram-setup
  heartbeat [--no-fetch] [--daily] | poll | agenda
  profile [--brief] [--writing]
  score next [--n N] | score submit <file> | score skip <jobId> <reason>
  tasks | task show <id> | task done <id> <file> | task fail <id> <reason>
  recs candidates | recs pick <key> --pitch "…" | recs done | recs auto
  facts <company>… | agent-config [show|prompt|add-instruction …]
  inbox | chat-history | reply <inboxId|all> <html> | send <html> [--alert]
  sql "<SELECT …>" | cmd "/command args" | fetch <url> | deadline add … | kv <key>`);
  }
}

main().catch((e) => {
  console.error(`chotu: ${errMsg(e)}`);
  process.exit(1);
});
