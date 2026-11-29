// The Claude side of the task queue. Each Claude task type has:
//   guide    — the reference file in the skill that says how to do it and what JSON to return
//   context  — what Claude needs (printed by `task show <id>`)
//   apply    — validate Claude's JSON and run the effects, incl. the Telegram message (`task done <id> <file>`)
// Everything an LLM used to do inside the Worker now flows through here or through `score` / `recs`.
import type { Env } from "./env";
import { all, first, kvGet, run } from "./lib/db";
import { escapeHtml, nowIso, truncate } from "./lib/util";
import { CODE_TASKS, runTasks, type TaskType } from "./pipeline/tasks";
import { applyScore } from "./pipeline/score";
import { careerOpsLine } from "./pipeline/careerOps";
import { loadProfile, type Profile } from "./profile/profile";
import { notify, sendDocument } from "./telegram/api";
import { codeHandlers } from "./scheduler";
import { applyResearch, researchContext } from "./agents/companyResearch";
import { applyEmail, emailContext } from "./agents/emailAgent";
import { applyTopic, reportHtml, topicContext } from "./agents/researchAgent";
import { applyDiscovery, discoveryContext } from "./agents/discovery";
import { applyVisa, visaContext } from "./agents/visaAgent";
import { applyDeadlineHunt, huntContext, type Program } from "./agents/deadlineAgent";
import { addJobContext, applyAddJob, applyWatchExtract, type WatchExtractPayload } from "./sources/watch";
import { applyBeliefs, beliefsContext } from "./orchestrator/interests";
import { applyTailor, tailorContext } from "./orchestrator/resume";
import { analyzeContext, applyAnalysis } from "./agents/analyzeAgent";

type Spec = {
  guide: string;
  context(env: Env, profile: Profile, payload: any): Promise<unknown>;
  apply(env: Env, profile: Profile, payload: any, result: unknown): Promise<string>;
};

export const CLAUDE_TASK_SPECS: Record<string, Spec> = {
  process_email: {
    guide: "references/email.md",
    context: (env, _p, { emailId }) => emailContext(env, emailId),
    async apply(env, profile, { emailId }, result) {
      const notes = await applyEmail(env, profile, emailId, result);
      for (const n of notes) await notify(env, n.text);
      return `email processed, ${notes.length} notification(s) sent`;
    },
  },

  research_company: {
    guide: "references/research-company.md",
    context: (env, _p, payload) => researchContext(env, payload),
    async apply(env, _p, { companyId }, result) {
      const r = await applyResearch(env, companyId, result);
      const d = r.dossier;
      const lines = [
        `🏢 <b>Dossier: ${escapeHtml(r.company.name)}</b>`,
        escapeHtml(d.one_liner),
        `Stage: ${escapeHtml(d.stage)} · ${escapeHtml(d.headcount_estimate)} people · ${escapeHtml(d.hq)}`,
        `🛂 Visa: ${d.visa_assessment.verdict} — ${escapeHtml(truncate(d.visa_assessment.reasoning, 160))}`,
        `Fit ${d.fit_for_me.score}/10 · Interest ${d.interest_for_me.score}/10`,
        d.people.length ? `👤 ${d.people.slice(0, 3).map((p) => `${escapeHtml(p.name)} (${escapeHtml(p.role)})`).join(", ")}` : "",
        r.contacts.length ? `🤝 You know: ${r.contacts.map((c) => escapeHtml(`${c.first_name} ${c.last_name}`)).join(", ")}` : "",
        d.proof_of_work_ideas[0] ? `🛠 ${escapeHtml(d.proof_of_work_ideas[0].title)}` : "",
        d.red_flags.length ? `🚩 ${escapeHtml(d.red_flags.slice(0, 2).join("; "))}` : "",
      ].filter(Boolean);
      await notify(env, lines.join("\n"), r.outreach ? [[{ text: "✉️ Show outreach draft", callback_data: `outreach:${companyId}` }]] : undefined);
      return `dossier ${r.id} stored and sent`;
    },
  },

  research_topic: {
    guide: "references/research-topic.md",
    context: (env, profile, { reportId }) => topicContext(env, profile, reportId),
    async apply(env, profile, { reportId }, result) {
      const { request, report } = await applyTopic(env, profile, reportId, result);
      const { html, keyboard } = reportHtml(request, report);
      await notify(env, html, keyboard.length ? keyboard : undefined);
      const dropped = (report.candidates ?? []).filter((c) => c.blockers?.length).map((c) => c.name);
      return `report sent${dropped.length ? `; blocked by constraints: ${dropped.join(", ")}` : ""}`;
    },
  },

  tailor_resume: {
    guide: "references/resume.md",
    context: (env, profile, { applicationId }) => tailorContext(env, profile, applicationId),
    async apply(env, profile, { applicationId }, result) {
      const res = await applyTailor(env, profile, applicationId, result);
      const app = await first<{ company: string; title: string | null }>(env.DB,
        "SELECT c.name AS company, j.title FROM applications a JOIN companies c ON c.id = a.company_id LEFT JOIN jobs j ON j.id = a.job_id WHERE a.id = ?", applicationId);
      const slug = (app?.company ?? "cv").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const guard = res.warnings.length ? `\n🛡 Guardrails fixed ${res.warnings.length} issue(s): ${escapeHtml(res.warnings.slice(0, 3).join("; "))}` : "";
      const head = `📄 <b>Tailored CV</b> — ${escapeHtml(app?.title ?? "outreach")} @ ${escapeHtml(app?.company ?? "")}`;
      if (res.tex) await sendDocument(env, `cv-${slug}.tex`, res.tex, `${head}\nOverleaf → New project → Upload project → this file → PDF.${guard}`, "application/x-tex");
      await sendDocument(env, `cv-${slug}.html`, res.html, res.tex ? "HTML preview (open → print → Save as PDF)" : `${head}\nOpen → print → Save as PDF.${guard}`, "text/html");
      return `resume ${res.id} rendered and sent (${res.warnings.length} guardrail fixes)`;
    },
  },

  add_job_url: {
    guide: "references/watch-and-add.md",
    context: (_env, _p, payload) => addJobContext(payload),
    async apply(env, profile, payload, result) {
      const r = await applyAddJob(env, profile, payload, result);
      if (r.blocked) {
        await notify(env, `➕ <b>${escapeHtml(r.title)}</b> — ${escapeHtml(r.company)}\n🔴 Posting rules out visa sponsorship.`);
        return "added; blocked by a no-sponsorship clause";
      }
      return `added as job ${r.jobId} — now score it (\`score next\` lists it first); the score is sent to Telegram automatically`;
    },
  },

  watch_extract: {
    guide: "references/watch-and-add.md",
    async context(_env, _p, p: WatchExtractPayload) {
      return { url: p.url, kind: p.kind, first_read: p.initial, page_url: p.pageUrl, text: p.text };
    },
    apply: (env, profile, payload, result) => applyWatchExtract(env, profile, payload, result),
  },

  discover: {
    guide: "references/discovery.md",
    context: (env) => discoveryContext(env),
    async apply(env, _p, _payload, result) {
      const r = await applyDiscovery(env, result);
      const h = r.hypotheses;
      await notify(env, `🧭 <b>Discovery</b>: ${r.found} companies found, ${r.added} new, ${r.queued} queued for research.\n` +
        (h.observations.length ? `What I noticed: ${escapeHtml(h.observations.slice(0, 2).join(" · "))}\n` : "") +
        (h.adjacent_roles.length ? `Adjacent roles to consider: ${escapeHtml(h.adjacent_roles.join(", "))}` : ""));
      return `discovery: ${r.found} found, ${r.added} new, ${r.queued} research tasks`;
    },
  },

  visa_check: {
    guide: "references/visa.md",
    context: (env, _p, payload) => visaContext(env, payload),
    async apply(env, _p, { companyId }, result) {
      const v = await applyVisa(env, companyId, result);
      return `visa verdict stored: ${v.status}`;
    },
  },

  hunt_deadlines: {
    guide: "references/deadlines.md",
    async context(env, _p, program: Program) { return huntContext(env, program); },
    async apply(env, _p, program: Program, result) {
      const r = await applyDeadlineHunt(env, program, result);
      return `${r.program}: ${r.found} deadline(s) stored`;
    },
  },

  analyze_post: {
    guide: "references/analyze.md",
    context: (env, _p, payload) => analyzeContext(env, payload),
    async apply(env, _p, payload, result) {
      const { id, message } = await applyAnalysis(env, payload, result);
      await notify(env, message.html, message.keyboard.length ? message.keyboard : undefined);
      return `post analysis ${id} stored and sent`;
    },
  },

  update_beliefs: {
    guide: "references/beliefs.md",
    context: (env) => beliefsContext(env),
    async apply(env, _p, _payload, result) {
      const doc = await applyBeliefs(env, result);
      await notify(env, `🧠 <b>Updated beliefs</b>\n${escapeHtml(doc)}`);
      return "beliefs updated and sent";
    },
  },
};

interface TaskRow { id: string; type: TaskType; payload: string; status: string; attempts: number; created_at: string; last_error: string | null }

export async function listClaudeTasks(env: Env, limit = 30) {
  const types = Object.keys(CLAUDE_TASK_SPECS);
  return all<{ id: string; type: string; status: string; created_at: string; attempts: number; summary: string }>(env.DB,
    `SELECT id, type, status, created_at, attempts, substr(payload, 1, 160) AS summary FROM tasks
     WHERE status IN ('queued','running') AND run_after <= ? AND type IN (${types.map(() => "?").join(",")})
     ORDER BY priority DESC, created_at LIMIT ?`, nowIso(), ...types, limit);
}

async function getTask(env: Env, id: string): Promise<TaskRow> {
  const t = await first<TaskRow>(env.DB, "SELECT id, type, payload, status, attempts, created_at, last_error FROM tasks WHERE id = ? OR id LIKE ? LIMIT 2", id, `${id}%`);
  if (!t) throw new Error(`task ${id} not found`);
  if (!CLAUDE_TASK_SPECS[t.type]) throw new Error(`task ${t.id} is a ${t.type} task (done by code, not Claude)`);
  return t;
}

/** `task show`: claim the task and print what Claude needs. */
export async function showTask(env: Env, id: string) {
  const t = await getTask(env, id);
  if (t.status === "done") throw new Error(`task ${t.id} is already done`);
  const profile = await loadProfile(env);
  const spec = CLAUDE_TASK_SPECS[t.type]!;
  const context = await spec.context(env, profile, JSON.parse(t.payload));
  await run(env.DB, "UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ?", nowIso(), t.id);
  return { task_id: t.id, type: t.type, guide: spec.guide, attempts: t.attempts, context };
}

/** `task done`: apply Claude's result, mark the task done, then let any code task that was waiting on it run. */
export async function finishTask(env: Env, id: string, result: unknown) {
  const t = await getTask(env, id);
  if (t.status === "done") throw new Error(`task ${t.id} is already done`);
  const profile = await loadProfile(env);
  const message = await CLAUDE_TASK_SPECS[t.type]!.apply(env, profile, JSON.parse(t.payload), result);
  await run(env.DB, "UPDATE tasks SET status = 'done', last_error = NULL, updated_at = ? WHERE id = ?", nowIso(), t.id);
  // Alerts may have been waiting on this (a visa verdict): let them go out now rather than next heartbeat.
  const followUp = await runTasks(env, codeHandlers(profile), 20, { types: ["alert_job"] });
  return { task_id: t.id, type: t.type, result: message, code_tasks: followUp };
}

/** `task fail`: give up on a task (bad input, page unreachable…) with a reason. */
export async function failTask(env: Env, id: string, reason: string) {
  const t = await getTask(env, id);
  await run(env.DB, "UPDATE tasks SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?", truncate(reason, 1000), nowIso(), t.id);
  if (t.type === "research_topic") {
    const { reportId } = JSON.parse(t.payload) as { reportId: string };
    await run(env.DB, "UPDATE research_reports SET status='failed', report=?, finished_at=? WHERE id=?", JSON.stringify({ error: reason }), nowIso(), reportId);
  }
  return { task_id: t.id, status: "failed" };
}

/** `score submit`: store a batch of scores, send /add replies, then run the alerts that were waiting on them. */
export async function submitScores(env: Env, results: unknown[]) {
  const profile = await loadProfile(env);
  const out: unknown[] = [];
  for (const r of results) {
    try {
      const s = await applyScore(env, profile, r);
      out.push(s);
      const pending = await kvGet(env.DB, `notify_on_score:${s.jobId}`);
      if (pending) {
        await run(env.DB, "DELETE FROM kv WHERE key = ?", `notify_on_score:${s.jobId}`);
        const meta = JSON.parse(pending) as { title: string; company: string };
        const row = await first<{ fit: number; interest: number; summary: string; co_global: number | null; co_band: string | null; co_decision: string | null; co_archetype: string | null; co_legitimacy: string | null }>(env.DB,
          "SELECT fit, interest, summary, co_global, co_band, co_decision, co_archetype, co_legitimacy FROM scores WHERE job_id = ?", s.jobId);
        const co = row?.co_global != null ? `\n📊 career-ops ${escapeHtml(careerOpsLine(row))}` : "";
        await notify(env, `➕ <b>${escapeHtml(meta.title)}</b> — ${escapeHtml(meta.company)}\n` +
          (s.blocked ? "🔴 Posting rules out visa sponsorship." : `Fit ${row?.fit}/10 · Interest ${row?.interest}/10${co}\n${escapeHtml(row?.summary ?? "")}`) +
          `\nIt's in the pool; /more if you have a free slot.`);
      }
    } catch (e) {
      out.push({ job_id: (r as { job_id?: string })?.job_id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const alerts = await runTasks(env, codeHandlers(profile), 20, { types: ["alert_job"] });
  return { scored: out, alerts };
}

/** `score skip`: park a job Claude can't score (no usable description, broken posting). */
export async function skipScore(env: Env, jobId: string, reason: string) {
  await run(env.DB, "UPDATE jobs SET stage='score_failed', filter_reason=? WHERE id=?", truncate(reason, 300), jobId);
}
