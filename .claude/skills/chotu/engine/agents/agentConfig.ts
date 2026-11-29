// The main agent's editable layer: extra INSTRUCTIONS (appended to the orchestrator's system prompt) and
// worked EXAMPLES (few-shot "when the user says X, do Y"). Both live in kv 'agent:config' so you can change
// how Chotu behaves from Telegram (/agent …) without a redeploy. The built-in prompt in orchestrator.ts stays
// the base; these lines are layered on top and win where they conflict (except the JSON reply format).
import { kvGet, kvSet } from "../lib/db.ts";

export interface Instruction { id: number; text: string; at: string }
export interface Example { id: number; user: string; ideal: string; at: string }
export interface AgentConfig { instructions: Instruction[]; examples: Example[]; nextId: number }

const KEY = "agent:config";
export const LIMITS = { instructions: 30, examples: 15, text: 600 } as const;
const empty = (): AgentConfig => ({ instructions: [], examples: [], nextId: 1 });

export async function loadAgentConfig(db: D1Database): Promise<AgentConfig> {
  const raw = await kvGet(db, KEY);
  if (!raw) return empty();
  try { return { ...empty(), ...(JSON.parse(raw) as AgentConfig) }; } catch { return empty(); }
}

export const saveAgentConfig = (db: D1Database, cfg: AgentConfig) => kvSet(db, KEY, JSON.stringify(cfg));

const clip = (s: string) => s.trim().slice(0, LIMITS.text);

// ── Pure edits (tested) — each returns a message describing what happened ───
export function addInstruction(cfg: AgentConfig, text: string, at: string): string {
  if (!text.trim()) return "Instruction text is empty.";
  if (cfg.instructions.length >= LIMITS.instructions) return `Already ${LIMITS.instructions} instructions — remove or merge some first.`;
  const id = cfg.nextId++;
  cfg.instructions.push({ id, text: clip(text), at });
  return `Added instruction #${id}.`;
}

export function updateInstruction(cfg: AgentConfig, id: number, text: string, at: string): string {
  const it = cfg.instructions.find((i) => i.id === id);
  if (!it) return `No instruction #${id}.`;
  it.text = clip(text); it.at = at;
  return `Updated instruction #${id}.`;
}

export function removeInstruction(cfg: AgentConfig, id: number): string {
  const n = cfg.instructions.length;
  cfg.instructions = cfg.instructions.filter((i) => i.id !== id);
  return cfg.instructions.length < n ? `Removed instruction #${id}.` : `No instruction #${id}.`;
}

export function addExample(cfg: AgentConfig, user: string, ideal: string, at: string): string {
  if (!user.trim() || !ideal.trim()) return "An example needs both the user message and the ideal behaviour.";
  if (cfg.examples.length >= LIMITS.examples) return `Already ${LIMITS.examples} examples — remove some first.`;
  const id = cfg.nextId++;
  cfg.examples.push({ id, user: clip(user), ideal: clip(ideal), at });
  return `Added example #${id}.`;
}

export function updateExample(cfg: AgentConfig, id: number, user: string | undefined, ideal: string | undefined, at: string): string {
  const ex = cfg.examples.find((e) => e.id === id);
  if (!ex) return `No example #${id}.`;
  if (user) ex.user = clip(user);
  if (ideal) ex.ideal = clip(ideal);
  ex.at = at;
  return `Updated example #${id}.`;
}

export function removeExample(cfg: AgentConfig, id: number): string {
  const n = cfg.examples.length;
  cfg.examples = cfg.examples.filter((e) => e.id !== id);
  return cfg.examples.length < n ? `Removed example #${id}.` : `No example #${id}.`;
}

/** The block appended to the orchestrator's system prompt ("" when nothing is configured). */
export function configPrompt(cfg: AgentConfig): string {
  const parts: string[] = [];
  if (cfg.instructions.length) {
    parts.push(`USER INSTRUCTIONS (set by the user; follow them — they override the defaults above, but never the JSON reply format)\n` +
      cfg.instructions.map((i) => `- ${i.text}`).join("\n"));
  }
  if (cfg.examples.length) {
    parts.push(`EXAMPLES (how the user wants you to handle these situations)\n` +
      cfg.examples.map((e) => `USER: ${e.user}\nIDEAL: ${e.ideal}`).join("\n\n"));
  }
  return parts.join("\n\n");
}

/** Numbered listing (plain text) for /agent and the show tool. */
export function configListing(cfg: AgentConfig): string {
  const ins = cfg.instructions.map((i) => `#${i.id} ${i.text}`).join("\n") || "(none)";
  const ex = cfg.examples.map((e) => `#${e.id} USER: ${e.user}\n    IDEAL: ${e.ideal}`).join("\n") || "(none)";
  return `INSTRUCTIONS\n${ins}\n\nEXAMPLES\n${ex}`;
}
