# 🛠️ Chotu: setup & usage

Back to the [README](../README.md) · How it works inside: [LEARN.md](LEARN.md)

Chotu is a Claude skill: [`.claude/skills/chotu/`](../.claude/skills/chotu/SKILL.md). The complete setup guide
lives with the skill, so Claude can follow it too:

- **Setup** (secrets, database, Telegram, the hourly schedule): [references/setup.md](../.claude/skills/chotu/references/setup.md)
- **Every command**: [references/cli.md](../.claude/skills/chotu/references/cli.md)
- **How each agent works** (scoring, research, outreach, visa, CVs, email, deadlines…): [references/](../.claude/skills/chotu/references/)

## Using it

**On Telegram** (main bot): just talk to it, e.g. *"How many applications did I make last week?"* or *"Research
computer vision companies in defence & aerospace in Poland, top 3 for my profile"*. Shortcuts:

| Command | |
|---|---|
| `/recs` · `/more` · `/checkin` | pending recommendations · fill empty slots · did you apply? |
| `/apps` · `/status <id> <event> [note]` | application tracker |
| `/add <url> [description]` | add and score a job |
| `/like <company or URL> — <why>` · `/beliefs` | flag a company you like · what Chotu has learned about you |
| `/research <company or request>` · `/discover` | dossier + outreach, open research, new companies |
| `/deadlines` · `/calendar` | upcoming deadlines · all of them as an .ics file |
| `/prep` · `/log <item> <amount> [note]` | prep tracker |
| `/brief` · `/stats` · `/help` | |

Messages are picked up by the next hourly heartbeat. **In Claude Code** (this repo), ask directly, e.g. *"chotu:
run a heartbeat"*, *"tailor my CV for the Picnic role"*, *"what did I skip last week and why?"*. Claude uses
the same skill, without waiting for the hour.

## Tuning

| File | Controls |
|---|---|
| `profile/constraints.yaml` | visa, locations, seniority, excluded kinds (internships), dealbreakers, personal deadlines |
| `profile/scoring.yaml` | keyword funnel, fit/interest weights, career-ops bands, alerts, `claude_scores_per_run` |
| `profile/targets.yaml` | companies + their ATS, site-wide boards, watched pages and programs |
| `profile/goals.md`, `cv.yaml`, `writing/` | what you want, your master CV, your voice |

After editing: `node .claude/skills/chotu/run.mjs sync-profile <your profile folder>`.
