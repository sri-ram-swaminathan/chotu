# Setup: Chotu as a Claude skill

Nothing to deploy. Chotu runs where Claude runs: hourly in a **Claude Code cloud scheduled task** (24/7,
nothing on your laptop), and in any Claude Code session you open in this repo. All LLM work is done by Claude
on your subscription, so you need no Gemini, Groq, OpenRouter, Tavily or Anthropic API keys.

## 1. Secrets (environment variables)

| Variable | What | Where |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | your Cloudflare account id | dash.cloudflare.com → right sidebar on Workers & Pages |
| `CLOUDFLARE_API_TOKEN` | API token with **Account → D1 → Edit** | dash.cloudflare.com/profile/api-tokens → Create custom token |
| `CHOTU_D1_DATABASE_ID` | the existing `chotu` D1 database id | `npx wrangler d1 list`, or the D1 page in the dashboard |
| `TELEGRAM_BOT_TOKEN` | main bot (@BotFather) | existing bot |
| `TELEGRAM_ALERT_BOT_TOKEN` | optional alert bot | existing bot |
| `TELEGRAM_CHAT_ID` | your chat id | message the bot `/start` → it replies with it |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | optional: read the job-alert inbox | Google Cloud OAuth client + refresh token with `gmail.readonly` |
| `TIMEZONE` | optional, default `Europe/Amsterdam` | |
| `DAILY_LOCAL_HOUR` | optional, default `11` (brief + check-in + recommendations) | |

The database stays your existing Cloudflare D1, with all your jobs, applications, profile and history. Only
the Worker goes away. For a throwaway local test database instead, set `CHOTU_DB=./chotu.sqlite`.

**Locally:** put them in `.env` at the repo root (git-ignored). **Cloud:** add them to the cloud
environment's environment variables (claude.ai/code → your environment → settings) and set the environment's
**network access to full**: it has to reach job portals, Telegram, Gmail and api.cloudflare.com.

## 2. One-time steps (locally, in this repo)

```bash
node .claude/skills/chotu/run.mjs doctor          # checks database, migrations, profile, Telegram, Gmail
node .claude/skills/chotu/run.mjs migrate         # applies 0008 (the chat inbox) to your D1
node .claude/skills/chotu/run.mjs telegram-setup  # removes the old Worker webhook → polling
```

- **Retire the Worker** so the two don't process the same queue. `npx wrangler delete chotu` deletes the
  Worker but **not** the D1 database. Do this before `telegram-setup`, or the old setup could re-register its
  webhook.
- **Profile:** your real profile is already in D1 (`profile_files`). If you edit it, keep the real files in a
  private copy of `profile/` and run `node .claude/skills/chotu/run.mjs sync-profile <path-to-real-profile>`. The
  public repo's `profile/` is the Alex Example template, and `sync-profile` refuses to upload it without `--force`.

## 3. The 24/7 schedule

Create a cloud scheduled task (in Claude Code: `/schedule`) on this GitHub repo:

- **Cron:** `0 * * * *` (hourly, the minimum interval). The 11:00 brief is local time; the engine handles DST.
- **Prompt:** `Use the chotu skill: run one heartbeat and work through the agenda as SKILL.md describes.`
- **Tools:** Bash, Read, Write, Edit, Glob, Grep, WebSearch, WebFetch.

Each run clones the repo, installs the skill's dependencies on first use, and works the agenda. Telegram keeps
messages for 24 h, so nothing is lost between runs; replies arrive within the hour.

## What changed from the Worker

| Before (Worker) | Now (skill) |
|---|---|
| free LLM pool (Gemini/Groq/OpenRouter/Workers AI), quota juggling | Claude does every judgement call |
| Tavily search agent | Claude's own web search and fetch |
| LangGraph agents | the same steps, written as `references/*.md` playbooks + validated JSON submits |
| cron every 5 min | heartbeat every hour (your portals were already polled once a day) |
| Telegram webhook, instant | Telegram polling, replies within the hour (instant when you're in a session) |
| web dashboard, calendar web page/feed, signed CV links | `/stats`, `/calendar` sends an .ics file, CVs are sent as .tex/.html files |
| Cloudflare Email Routing | Gmail API polling (unchanged option B) |
