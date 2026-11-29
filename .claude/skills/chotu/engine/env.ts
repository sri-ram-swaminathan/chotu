// Everything the engine can see: the database handle plus settings and secrets.
// Read from the process environment. For local runs a `.env` (or the old `.dev.vars`) file in the
// current directory or the repo root is loaded too; real environment variables always win.
//
// Database selection:
//   CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN + CHOTU_D1_DATABASE_ID  → your Cloudflare D1 (production)
//   CHOTU_DB=path/to/chotu.sqlite                                         → a local SQLite file (testing)
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, type D1Database } from "./lib/d1";

export interface Env {
  DB: D1Database;
  DB_KIND: "d1" | "local";

  TIMEZONE: string;                    // when the 11:00 brief arrives (IANA name)
  RECOMMENDATION_SLOTS: string;        // the "2 a day" rule
  TICK_BATCH_SIZE: string;             // budget units of deterministic tasks per heartbeat
  DAILY_LOCAL_HOUR: string;            // brief + check-in + recommendations after this local hour

  TELEGRAM_BOT_TOKEN?: string;         // main assistant bot
  TELEGRAM_ALERT_BOT_TOKEN?: string;   // optional second bot for instant job alerts
  TELEGRAM_CHAT_ID?: string;

  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REFRESH_TOKEN?: string;
}

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.replace(/\s+#.*$/, "").match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/** cwd first, then the repo that contains the skill (…/.claude/skills/chotu → repo root). */
function fileVars(): Record<string, string> {
  const repoRoot = resolve(SKILL_DIR, "..", "..", "..");
  const dirs = [...new Set([process.cwd(), repoRoot])];
  const vars: Record<string, string> = {};
  for (const d of dirs.reverse()) for (const f of [".dev.vars", ".env"]) Object.assign(vars, parseEnvFile(join(d, f)));
  return vars;
}

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;
  const v: Record<string, string | undefined> = { ...fileVars(), ...process.env };
  const { db, kind } = openDatabase(v);
  cached = {
    DB: db,
    DB_KIND: kind,
    TIMEZONE: v.TIMEZONE || "Europe/Amsterdam",
    RECOMMENDATION_SLOTS: v.RECOMMENDATION_SLOTS || "2",
    TICK_BATCH_SIZE: v.TICK_BATCH_SIZE || "40",
    DAILY_LOCAL_HOUR: v.DAILY_LOCAL_HOUR || "11",
    TELEGRAM_BOT_TOKEN: v.TELEGRAM_BOT_TOKEN || undefined,
    TELEGRAM_ALERT_BOT_TOKEN: v.TELEGRAM_ALERT_BOT_TOKEN || undefined,
    TELEGRAM_CHAT_ID: v.TELEGRAM_CHAT_ID || undefined,
    GMAIL_CLIENT_ID: v.GMAIL_CLIENT_ID || undefined,
    GMAIL_CLIENT_SECRET: v.GMAIL_CLIENT_SECRET || undefined,
    GMAIL_REFRESH_TOKEN: v.GMAIL_REFRESH_TOKEN || undefined,
  };
  return cached;
}
