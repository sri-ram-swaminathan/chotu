# CLI reference

`chotu` = `node .claude/skills/chotu/run.mjs` (run from the repo root). JSON goes in via a file path, or `-` for stdin.

## Setup and health
| Command | Does |
|---|---|
| `doctor` | database, migrations, stored profile, Telegram bots and webhooks, Gmail |
| `migrate` | applies pending `migrations/*.sql` (tracked in `d1_migrations`, compatible with wrangler) |
| `sync-profile [dir]` | uploads a profile folder (validated first). Refuses the example profile without `--force`. **Local only.** |
| `sync-sponsors` | refreshes the IND sponsor register now (the weekly run does this anyway) |
| `telegram-setup` | removes webhooks so polling works, and sets the bot command menu |
| `schema` | database tables, for writing `sql` |

## The loop
| Command | Does |
|---|---|
| `heartbeat [--no-fetch] [--daily]` | polls Telegram, fetches sources, runs code tasks, runs the daily/weekly routines when due → `{stats, agenda}`. `--no-fetch` skips source polling; `--daily` forces the daily routine. |
| `agenda` | just the agenda |
| `poll` | just poll Telegram |

## Claude's work
| Command | Does |
|---|---|
| `profile [--brief] [--writing]` | candidate digest, constraints, archetypes, culture screen (+ writing samples) |
| `score next [--n N]` | jobs to score, with descriptions |
| `score submit <file>` | stores the scores (array), sends /add verdicts, fires waiting alerts |
| `score skip <jobId> <reason>` | parks an unscoreable job |
| `tasks` | queued Claude tasks |
| `task show <id>` | claims a task, prints its context and guide (id prefixes work) |
| `task done <id> <file>` | validates and applies the result, sends the Telegram message |
| `task fail <id> <reason>` | gives up on a task |
| `recs candidates` | the pool for the next free recommendation slot |
| `recs pick <key> --pitch "…"` | creates and sends one recommendation (all rules enforced) |
| `recs done` | closes the refill request |
| `recs auto` | fallback: fills the slots by plain score order |

## Talking to the user
| Command | Does |
|---|---|
| `inbox` / `chat-history [--n N]` | pending messages (`mode` chat or agent) / past exchanges |
| `facts <company>…` | what Chotu knows about companies (applied, /review verdict, IND, tracked, researched) |
| `agent-config [show\|prompt\|add-instruction …\|update-instruction <id> …\|remove-instruction <id>\|add-example --user … --ideal …\|update-example <id> …\|remove-example <id>]` | the user's standing instructions/examples for chat (`/agent`) |
| `reply <id\|all> "<html>"` (or `--file f`) | answers in Telegram and marks the message answered |
| `send "<html>" [--alert]` | a proactive message (main bot, or the alert bot) |
| `cmd <command> [args]` | runs any Telegram command (`cmd stats`, `cmd "research X"`, `cmd "status ab12 interview"`) and prints its reply. Cards and briefs still go to Telegram. |

## Data and helpers
| Command | Does |
|---|---|
| `sql "<SELECT …>" [--limit N]` | read-only query (one SELECT/WITH) |
| `fetch <url> [--chars N]` | page → readable text |
| `deadline add --org … --title … --kind … --date YYYY-MM-DD [--evidence …] [--url …]` | add a deadline |
| `kv <key>` | read a stored value (e.g. `beliefs`) |

Telegram commands the user can send: /recs /more /checkin /apps /status /addapp /rmapp /agent /alerts /deadlines
/review /analyze /add /like /beliefs /calendar /research /prep /log /discover /brief /stats /help, plus screenshots
(→ `analyze_post`).
