# Learning Chotu: TypeScript, agents as a Claude skill, RAG and "built to scale"

Chotu is a **Claude skill** (`.claude/skills/chotu/`). Deterministic work is TypeScript in `engine/`, and
every judgement call is Claude following a playbook in `references/`. The earlier version (a Cloudflare
Worker with LangGraph agents and a pool of free LLMs) is in git history before this change, which is a good
before/after study.

Read the code in this order (paths relative to `.claude/skills/chotu/`). Each file starts with a comment
explaining *why* it exists.

| # | File | What you learn |
|---|---|---|
| 1 | `engine/lib/util.ts` | TypeScript basics: functions, types, regex, pure functions |
| 2 | `migrations/0001_init.sql` | Data modelling: every table, every UNIQUE constraint and why |
| 3 | `engine/lib/d1.ts`, `engine/lib/db.ts` | One small DB interface over two backends (D1 over HTTP, local SQLite); bound parameters |
| 4 | `engine/pipeline/visa.ts` + `test/logic.test.ts` | Deterministic rules + unit tests |
| 5 | `engine/sources/ats.ts`, `boards.ts` | Calling external APIs, normalizing messy data into one shape |
| 6 | `engine/pipeline/ingest.ts` | The cheap stage of the funnel; batching |
| 7 | `engine/pipeline/score.ts` + `references/scoring.md` | Split a "smart" step into context → judgement → validated apply |
| 8 | `engine/pipeline/tasks.ts` | Durable queue, retries, and `NeedsClaude`: code tasks that wait for a judgement |
| 9 | `engine/scheduler.ts` | The heartbeat: everything deterministic, then an agenda for the model |
| 10 | `engine/claude.ts` | One registry: per task type, its context, its playbook and its effects |
| 11 | `engine/orchestrator/recommend.ts` | Business rules as code: the model chooses, the code enforces 2 slots, exclusions and the visa gate |
| 12 | `engine/agents/alertAgent.ts`, `visaAgent.ts` | Layered checks: cheapest evidence first; waiting on judgement without blocking everything |
| 13 | `engine/orchestrator/resume.ts` | Guardrails on model output (invented numbers are reverted) |
| 14 | `engine/telegram/bot.ts` | Commands, buttons, polling instead of webhooks |
| 15 | `SKILL.md`, `references/*.md` | Writing instructions for an agent: procedure, rules, output contract |

---

## 1. TypeScript in 10 minutes (with examples from this repo)

TypeScript is JavaScript plus **types**: labels that the compiler (`npm run typecheck` in the skill folder) checks before your code ever runs.

```ts
// Variables: const (can't reassign) and let (can). Avoid var.
const slots = 2;
let budget = 300;

// Functions declare parameter and return types.
function truncate(s: string, max: number): string { ... }
// Arrow functions are the same thing, shorter:
const uid = (): string => crypto.randomUUID();

// Interfaces describe the shape of an object.
interface RawJob { company: string; title: string; url: string; location?: string | null }
//                                                              ^ ? = optional, | = "or"

// Union of string literals: the compiler rejects any other value.
type VisaVerdict = "confirmed" | "likely" | "unknown" | "blocked";

// Generics: a type parameter. all<T>() returns T[], so callers get typed rows.
async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]>

// async/await: anything doing I/O (network, database) returns a Promise; `await` waits for it.
const res = await fetch(url);
const data = (await res.json()) as { jobs: RawJob[] };   // `as` = "trust me, it's this shape"
```

**zod** fills the gap that `as` leaves open. Types disappear at runtime, so data from outside (Claude's JSON, HTTP responses, YAML) has to be **validated**:
```ts
const ScoreSchema = z.object({ fit: z.number().min(0).max(10), summary: z.string() });
type Score = z.infer<typeof ScoreSchema>;      // derive the TS type from the schema: one source of truth
const parsed = ScoreSchema.safeParse(jsonFromLLM);   // { success: true, data } | { success: false, error }
```

Other things you'll see: `?.` (optional chaining: `a?.b` is undefined if `a` is), `??` (fallback for null/undefined), `...` (spread: copy an object or array's contents), and template strings `` `Hello ${name}` ``.

---

## 2. Agents as a skill: who does what

The question every agent framework answers is **what runs next, and who decides?** Chotu splits it cleanly:

- **Code decides the flow and enforces invariants.** The heartbeat (`scheduler.ts`) always runs the same
  steps: poll Telegram, fetch sources, triage, run code tasks, run the daily/weekly routines. Hard rules (max 2
  pending recommendations, no double-applying, a visa block means it's never shown, CV numbers must exist in
  the source) are plain code, so they hold however the model behaves.
- **The model makes judgements.** Is this job a fit? What should I search? Which of these 8 candidates
  today? What does this email mean? Each judgement has a **contract**: `task show` gives the context,
  `references/<x>.md` gives the procedure and the JSON shape, and `task done` validates the JSON (zod) before
  anything changes.
- **Waiting without blocking.** An alert needs a score and maybe a visa verdict. The code task throws
  `NeedsClaude`, stays queued without using up a retry, and runs again once Claude has submitted that work.

```
heartbeat ─► agenda ─► Claude: score / tasks / recs / chat ─► submit JSON ─► code validates + applies ─► Telegram
     ▲                                                                                                    │
     └──────────────────────────── every hour (cloud scheduled task) ◄────────────────────────────────────┘
```

**What changed from LangGraph.** The old graphs (email router, research agent loop, discovery pipeline, ReAct
chat orchestrator) encoded *how to think* as nodes and edges, because small free models needed that
scaffolding. A strong model with real web search can follow a written procedure instead. The graph's
**deterministic** nodes survived as code (contacts lookup, constraint checks, the visa register); its
**LLM** nodes became playbooks. Compare `git show a9b4233:src/agents/companyResearch.ts` with today's
`companyResearch.ts` + `references/research-company.md`.

**Design rule used throughout:** models make *judgements*; code enforces *invariants*. There's no reason to ask
a model something SQL answers exactly.

---

## 3. Why there's no vector database (yet)

RAG = Retrieve relevant context, then Generate with it. Ask what needs retrieving:

| Data | Size | Retrieval used | Why |
|---|---|---|---|
| Your profile | ~5k tokens | **None**: the whole digest goes in the prompt | It fits comfortably; retrieval could only drop relevant facts |
| Jobs | thousands | **SQL filters + keyword score**, then the LLM on the top N | Cheap, explainable, deterministic |
| Job search box | thousands | **SQLite FTS5 / BM25** (`jobs_fts` table) | Real full-text ranking with zero infrastructure |
| Company notes | per run | **None**: notes go straight into the prompt | Already scoped to one company |

**When embeddings earn their place** (e.g. Cloudflare Vectorize, or a local embedding model):
1. **Semantic dedupe**: the same role worded differently on three sites.
2. **Semantic ranking**: "MLOps" should match your "deployment pipeline" project even with zero keyword overlap.
3. **Discovery**: "companies similar to the ones I applied to."

**Measure before you build:**
1. Export ~40 jobs and label them good, ok or bad yourself.
2. Rank them three ways: keyword score, embedding cosine similarity to your profile, and *hybrid* (Reciprocal Rank Fusion: `score = Σ 1/(60 + rank_i)`).
3. Compute precision@10 for each.

If hybrid beats keyword by a meaningful margin, add Vectorize. This is how retrieval decisions get made in industry, and it's a strong interview story.

---

## 4. What "built to scale" means in this codebase

| Principle | Where | Why it matters |
|---|---|---|
| **Idempotency** | UNIQUE on `postings.url`, `jobs.dedupe_key`, `emails.message_id`, `tasks.dedupe_key` | Re-running anything is harmless, so retries are safe |
| **Durable queue + retries with backoff** | `pipeline/tasks.ts` | One failing site or a 429 doesn't break the run; nothing is lost |
| **Cost-aware funnel** | ingest (free) → keyword rank (free) → Claude (capped per heartbeat) | 1,300 postings cost no model time before ranking |
| **Batching** | `ingestJobs`, `lib/d1.ts` | Each D1 query is an HTTPS round trip: 300 jobs ≈ 10 batched requests, not 900 |
| **Validate all untrusted input** | zod on every JSON Claude submits, profile YAML | Bad data fails loudly at the boundary instead of corrupting state |
| **Append-only event log** | `application_events` | Full history; status is derived, never lost |
| **Observability** | `runs`, `tasks` tables, `doctor` | You can see what happened and what failed |
| **Schema migrations** | `migrations/` | Database changes are versioned code, not hand edits |
| **Stateless compute** | every scheduled run starts from a fresh sandbox | All state lives in D1, so a run can die anywhere and the next one carries on |
| **Multi-tenant ready (next step)** | — | Add `user_id` to every table and this becomes a product |

---

## 5. Exercises, roughly in order of difficulty

1. Add a new ATS (SmartRecruiters) in `sources/ats.ts` and a unit test for its parser.
2. Use ignore reasons: if you ignore 3+ jobs for "location: X", suggest adding X to `exclude_regions`.
3. Add a "follow-up draft" button that writes a follow-up email for applications stuck at `applied` for 7+ days.
4. Run the BM25-vs-embeddings experiment from §3.
5. Add an approval step for outreach: send the draft with ✅/✏️ buttons and only mark it ready once approved.
6. Add `user_id` everywhere and support a second user.
