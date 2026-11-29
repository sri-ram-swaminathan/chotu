# 🧑‍🍳 Chotu: your 24/7 job-search helper

<p align="center"><img src="docs/images/baymax.jpg" alt="Chotu, your friendly helper" width="480"></p>

## 🌍 Why this exists

Finding an internship or a job in Europe as an international student is hard. 🎓✈️
Visa sponsorship, language requirements and huge numbers of applicants all count against you.

Here is what worked for me, every time I applied:

- ⚡ **Apply first.** Get in as soon as possible after a posting goes live.
- ✍️ **Write personalised cover letters** in your own style and your own words.
- 📄 **Tailor your CV** to the job description so the right parts of your experience stand out.
- 🎯 **Apply to roles that actually match your profile**, not to everything.
- 🔥 **Lead with curiosity and passion.** Go to startups with a problem you can solve and the value you can add.

All of that works, but it takes hours every day. **The goal of this repo is to automate it.** 🤖

## 🙋 Who is "Chotu"?

Back home in India, *chotu* (छोटू, "little one") is what people call the young helper at a restaurant or a chai stall.
Chotu runs around all day, knows where everything is, and makes sure things get done. 🍵

LLMs and agents can now be that helper for your job search, **24/7**. Every day Chotu sends you a short list of
**high-quality job postings on Telegram** 📱, and it keeps you **on track and accountable** for your interview preparation. 💪

## ✨ What Chotu does, in plain words

| | |
|---|---|
| 👀 **Watches** | job boards, company career pages, your job-alert inbox, PhD portals and accelerators |
| 🛂 **Filters** | by visa sponsorship, location, seniority and your dealbreakers (free rules, no AI needed) |
| 🧮 **Scores** | each posting on *fit* (am I a strong applicant?) and *interest* (do I want this?) |
| 🚨 **Alerts** | within minutes when a fresh, high-scoring posting appears, so you can apply first |
| 🎁 **Recommends** | exactly **2 picks a day**, and learns from why you applied or skipped |
| 🕵️ **Researches** | small companies and drafts an outreach email plus a *proof-of-work idea* you can pitch |
| ✍️ **Writes like you** | outreach and cover letters use your own writing samples as a style reference |
| 📄 **Tailors** | your CV from a master CV. It only rewords and reorders, it never invents numbers |
| 📚 **Keeps you honest** | runs a daily check-in ("did you apply?") and a prep tracker (LeetCode, books, courses) |
| 💬 **Chats** | ask *"how many applications did I send last week?"* or *"research CV startups in Berlin"* |

Chotu is a **Claude skill** 🧠. Claude does every judgement call (scoring, research, outreach, CV tailoring, chat) on your
Claude subscription, and a small TypeScript engine handles the rest: job portals, filters, the database, Telegram.
A Claude Code **cloud scheduled task** runs it every hour, 24/7, so your laptop can stay closed. No LLM API keys needed. 💸

## 🗺️ How it works

```mermaid
flowchart LR
    subgraph SRC["📥 Sources"]
        A1["ATS job boards<br/>Greenhouse · Lever · Ashby<br/>Workday · Recruitee · …"]
        A2["Site-wide boards<br/>Arbeitnow · HN Who's Hiring · …"]
        A3["📧 Job-alert emails<br/>Gmail API"]
        A4["Watched pages<br/>PhD · accelerators · startups"]
    end

    subgraph SK["🧠 Claude skill · cloud scheduled task, every hour"]
        subgraph EN["⚙️ Engine (TypeScript, no LLM)"]
            I["Ingest + dedupe"]
            F{"🛂 Hard filters<br/>visa · location · seniority<br/>dealbreakers · keywords"}
            RULES["Rules: 2 slots/day · visa gate<br/>no double-applying · CV guardrails"]
            Q["Task queue + agenda"]
        end
        subgraph CL["🤖 Claude (playbooks in references/)"]
            S["🧮 Scoring<br/>fit × interest + career-ops"]
            V["🛂 Visa evidence"]
            R["🎁 Picks + pitches"]
            RS["🕵️ Research · outreach<br/>proof-of-work ideas"]
            CVT["📄 CV tailoring"]
            O["💬 Chat · email triage<br/>deadlines · discovery"]
        end
    end

    DB[("🗄️ Cloudflare D1<br/>profile · jobs · applications<br/>recommendations · research · prep")]

    subgraph YOU["📱 You"]
        T1["Alert bot<br/>'Fresh posting, apply now?'"]
        T2["Main bot<br/>daily brief · 2 picks · check-in · chat"]
    end

    A1 & A2 & A3 & A4 --> I --> F
    F -- dropped --> X["🗑️ discarded, no model time"]
    F -- passes --> Q --> S & V & R & RS & CVT & O
    S & V & R & RS & CVT & O -- validated JSON --> RULES
    RULES --> T1 & T2
    T2 -- "✅ applied / ❌ why not · free-text chat" --> Q
    EN <--> DB
```

### ⏰ A day with Chotu

```mermaid
sequenceDiagram
    autonumber
    participant J as 📥 Job sources
    participant E as ⚙️ Engine
    participant C as 🤖 Claude
    participant U as 📱 You (Telegram)

    loop every hour, 24/7
        E->>U: collect your messages and button taps
        E->>J: poll due ATS boards, alert emails, watched pages
        E->>E: dedupe + hard filters (visa, location, seniority)
        E->>C: agenda: chat, jobs to score, research, emails
        C->>E: scores, dossiers, answers (validated JSON)
        alt fresh posting, scores Apply or better
            E->>U: 🚨 "New ML Engineer role at X. Apply now?"
        end
    end

    Note over E,U: 11:00 local time
    E->>U: ☀️ Daily brief: prep progress, deadlines, stats
    E->>U: ✅ Check-in: "Did you apply to yesterday's picks?"
    U->>E: ✅ Applied / ⏳ Keep / ❌ Not applying, because…
    C->>E: re-rank candidates using your past reasons
    E->>U: 🎁 Up to 2 new picks
    U->>E: 💬 "/log leetcode 3" · "research drone startups in Delft"
```

## 🚀 Quick start

1. 🍴 Fork or clone this repo and open it in [Claude Code](https://claude.com/claude-code). The skill lives in `.claude/skills/chotu/`.
2. 📝 Replace the example profile in `profile/` with your own: `cv.yaml`, `goals.md`, `constraints.yaml`, `targets.yaml`.
3. 🔑 Create a free Cloudflare D1 database and a Telegram bot (@BotFather), then put their credentials in `.env` (see `.env.example`).
4. ⚙️ Run `node .claude/skills/chotu/run.mjs migrate`, then `sync-profile`, then `telegram-setup`.
5. ⏰ Schedule it: `/schedule` an hourly cloud task with the prompt *"Use the chotu skill: run one heartbeat."*
6. 📱 Send `/start` to your bot, and Chotu starts working. You can also ask Claude Code directly: *"chotu, what's on my agenda?"*

👉 Full step-by-step guide: **[docs/SETUP.md](docs/SETUP.md)** · How the code works: **[docs/LEARN.md](docs/LEARN.md)**

## 🔐 Privacy: keep *your* details private

This public repo contains **no personal data**. The profile files describe a made-up example person ("Alex Example").
When you set up your own copy:

- 🙈 **Secrets never go in git.** Tokens go in `.env` (git-ignored) locally, and in your cloud environment's variables for the schedule.
- 🗂️ `profile/contacts.csv` (LinkedIn export) and `profile/writing/*` (your writing samples) are git-ignored.
- 📄 Your real `cv.yaml`, `goals.md` and `constraints.yaml` contain your name, contact details and visa situation.
  Keep them in a **private** fork, or stop git tracking your local edits with
  `git update-index --skip-worktree profile/cv.yaml profile/goals.md profile/constraints.yaml`.
- 🗄️ Your real profile lives in your D1 database (uploaded with `sync-profile`), so scheduled runs never need it in the repo.
- 🔒 The Telegram bot only answers your own `TELEGRAM_CHAT_ID`.

## 🌐 Make it work for your country

Chotu ships set up for the **🇳🇱 Netherlands**: cities, Dutch-language dealbreakers, the `Europe/Amsterdam` timezone,
and visa checks against the Dutch **IND register of recognised sponsors**. Moving to another country takes a few
minutes with a coding agent such as Claude Code, Cursor or Codex.

**What changes per country**

| | Where | What to change |
|---|---|---|
| 📍 Locations | `profile/constraints.yaml` → `locations` | your target cities and country names |
| 🗣️ Dealbreakers | `profile/constraints.yaml` → `dealbreaker_phrases` | e.g. `"fließend deutsch"` instead of `"fluent in dutch"` |
| 🏢 Companies | `profile/targets.yaml` → `companies`, plus the alert sites at the bottom | local startups and their job boards |
| ⏰ Timezone | the `TIMEZONE` environment variable | when your 11:00 brief arrives |
| 🛂 Sponsor register | `.claude/skills/chotu/engine/sources/ind.ts` | your country's official list, if it has one (e.g. the UK's register of licensed sponsors) |
| 🗺️ Country check | `isNetherlandsLocation` in `engine/pipeline/visa.ts` | which locations the register applies to |
| 🤖 Playbooks | `.claude/skills/chotu/references/visa.md`, `research-company.md`, `discovery.md` | country-specific visa wording and search queries |
| 📚 Prep | `profile/prep.yaml` | e.g. swap the Dutch course for a German one |

If your country has no public sponsor register, Chotu still works: the visa agent falls back to web evidence, and
funded startups are still flagged as worth pitching.

**Paste this into your agent** from the repo root, with the country filled in:

```text
Adapt Chotu from the Netherlands to <COUNTRY> (main cities: <CITIES>).
1. Update profile/constraints.yaml (locations, dealbreaker_phrases), profile/targets.yaml
   (replace Dutch companies with ~20 relevant <COUNTRY> companies, verify their ATS slugs),
   profile/prep.yaml, and the TIMEZONE environment variable so the brief arrives at 11:00 local.
2. Find out whether <COUNTRY> publishes an official register of visa-sponsoring employers.
   If it does, make .claude/skills/chotu/engine/sources/ind.ts import it instead of the IND register.
   If it doesn't, rely on the web-evidence path (engine/agents/visaAgent.ts + references/visa.md).
3. Generalise isNetherlandsLocation in engine/pipeline/visa.ts to the new country, and update the
   Dutch-specific wording in engine/agents/visaAgent.ts and references/visa.md, research-company.md, discovery.md.
4. Keep the existing column names (ind_sponsor etc.) to avoid a migration, run
   `npm test && npm run typecheck` in .claude/skills/chotu, and summarise what you changed.
```

Then run `node .claude/skills/chotu/run.mjs sync-profile` and `… sync-sponsors` again. The next heartbeat picks it up. 🚀

## 🙏 Credits

- Scoring rubric ported from [career-ops](https://github.com/career-ops-hq/career-ops).
- Visa sponsor data from the Dutch IND public register of recognised sponsors.

## 📜 License

MIT, see [LICENSE](LICENSE). Good luck out there, and apply first! 🍀
