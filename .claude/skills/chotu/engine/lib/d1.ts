// The database, outside Cloudflare Workers.
//
// The engine was written against the D1 binding API (prepare → bind → all/first/run, and batch).
// This file provides that same small API over two backends, so none of the SQL had to change:
//
//   D1Http   — your Cloudflare D1 database through the REST API (production; survives between runs,
//              which matters because every scheduled Claude run starts from a fresh sandbox)
//   LocalDb  — a SQLite file via node:sqlite (tests, offline experiments)
import { DatabaseSync } from "node:sqlite";

export interface D1Meta { changes: number; last_row_id: number; duration?: number }
export interface D1Result<T = Record<string, unknown>> { results: T[]; success: boolean; meta: D1Meta }

export interface D1PreparedStatement {
  readonly sql: string;
  readonly params: unknown[];
  bind(...params: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(stmts: D1PreparedStatement[]): Promise<D1Result[]>;
  /** Run a script of several statements without parameters (migrations). */
  exec(sql: string): Promise<void>;
}

type Exec = (sql: string, params: unknown[]) => Promise<D1Result>;

/** SQLite has no booleans/undefined: normalise what JS code passes in. */
const norm = (p: unknown): unknown => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p);

class Stmt implements D1PreparedStatement {
  constructor(private readonly exec: Exec, readonly sql: string, readonly params: unknown[] = []) {}
  bind(...params: unknown[]) { return new Stmt(this.exec, this.sql, params.map(norm)); }
  async all<T>() { return (await this.exec(this.sql, this.params)) as D1Result<T>; }
  async first<T>() { return ((await this.exec(this.sql, this.params)).results[0] as T | undefined) ?? null; }
  run() { return this.exec(this.sql, this.params); }
}

// ── Local SQLite ─────────────────────────────────────────────────────────────
class LocalDb implements D1Database {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  }
  private run1: Exec = async (sql, params) => {
    const s = this.db.prepare(sql);
    if (/^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
      const rows = s.all(...(params as never[])) as Record<string, unknown>[];
      return { results: rows.map((r) => ({ ...r })), success: true, meta: { changes: 0, last_row_id: 0 } };
    }
    const r = s.run(...(params as never[]));
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  prepare(sql: string) { return new Stmt(this.run1, sql); }
  async batch(stmts: D1PreparedStatement[]) {
    this.db.exec("BEGIN");
    try {
      const out: D1Result[] = [];
      for (const s of stmts) out.push(await this.run1(s.sql, s.params));
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async exec(sql: string) { this.db.exec(sql); }
}

// ── Cloudflare D1 over HTTP ──────────────────────────────────────────────────
// POST /accounts/{account}/d1/database/{db}/query   body {sql, params} or {batch: [{sql, params}, …]}
interface ApiResponse { success: boolean; errors?: { code?: number; message: string }[]; result?: D1Result[] }

/** SQLite literal for a bound value (used only for the multi-statement fallback). */
function literal(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "bigint") return v.toString();
  return `'${String(v).replace(/\u0000/g, "").replace(/'/g, "''")}'`;
}

/** Replace ?, ?NNN placeholders outside string literals with literals. */
export function inlineParams(sql: string, params: unknown[]): string {
  let out = "";
  let next = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "'" || ch === '"') {
      const end = sql.indexOf(ch, i + 1);
      const stop = end < 0 ? sql.length : end;
      out += sql.slice(i, stop + 1);
      i = stop;
      continue;
    }
    if (ch === "?") {
      const m = sql.slice(i + 1).match(/^\d+/);
      if (m) { out += literal(params[Number(m[0]) - 1]); i += m[0].length; }
      else out += literal(params[next++]);
      continue;
    }
    out += ch;
  }
  return out;
}

class D1Http implements D1Database {
  private batchMode: "native" | "inline" | null = null;
  constructor(private account: string, private token: string, private dbId: string) {}

  private async call(body: unknown): Promise<D1Result[]> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.account}/d1/database/${this.dbId}/query`;
    let lastErr = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) { lastErr = String(e); continue; }
      if (res.status === 429 || res.status >= 500) { lastErr = `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`; continue; }
      const data = (await res.json().catch(() => ({ success: false, errors: [{ message: `HTTP ${res.status}` }] }))) as ApiResponse;
      if (!data.success) throw new Error(`D1: ${(data.errors ?? []).map((e) => e.message).join("; ") || `HTTP ${res.status}`}`);
      return data.result ?? [];
    }
    throw new Error(`D1 unreachable after retries: ${lastErr}`);
  }

  private one: Exec = async (sql, params) => {
    const [r] = await this.call({ sql, params });
    return { results: r?.results ?? [], success: true, meta: { changes: r?.meta?.changes ?? 0, last_row_id: r?.meta?.last_row_id ?? 0 } };
  };

  prepare(sql: string) { return new Stmt(this.one, sql); }

  async batch(stmts: D1PreparedStatement[]): Promise<D1Result[]> {
    const out: D1Result[] = [];
    // Keep each request well under the API's body limits (job descriptions can be long).
    let chunk: D1PreparedStatement[] = [];
    let size = 0;
    const flush = async () => {
      if (!chunk.length) return;
      out.push(...(await this.sendBatch(chunk)));
      chunk = []; size = 0;
    };
    for (const s of stmts) {
      const n = s.sql.length + JSON.stringify(s.params).length;
      if (size + n > 400_000) await flush();
      chunk.push(s); size += n;
    }
    await flush();
    return out;
  }

  private async sendBatch(stmts: D1PreparedStatement[]): Promise<D1Result[]> {
    if (this.batchMode !== "inline") {
      try {
        const r = await this.call({ batch: stmts.map((s) => ({ sql: s.sql, params: s.params })) });
        this.batchMode = "native";
        return r;
      } catch (e) {
        if (this.batchMode === "native") throw e; // the format works, so this is a real SQL error
        this.batchMode = "inline";              // API without batch support → one multi-statement script
      }
    }
    const script = stmts.map((s) => inlineParams(s.sql, s.params).trim().replace(/;+$/, "")).join(";\n");
    return this.call({ sql: script });
  }

  async exec(sql: string) { await this.call({ sql }); }
}

export function openDatabase(v: Record<string, string | undefined>): { db: D1Database; kind: "d1" | "local" } {
  if (v.CHOTU_DB) return { db: new LocalDb(v.CHOTU_DB), kind: "local" };
  const account = v.CLOUDFLARE_ACCOUNT_ID, token = v.CLOUDFLARE_API_TOKEN, id = v.CHOTU_D1_DATABASE_ID;
  if (account && token && id) return { db: new D1Http(account, token, id), kind: "d1" };
  // No database configured: commands that touch the DB fail with a clear message (doctor explains the setup).
  const missing: D1Database = {
    prepare() { throw new Error(NO_DB); },
    batch() { throw new Error(NO_DB); },
    exec() { throw new Error(NO_DB); },
  };
  return { db: missing, kind: "d1" };
}

export const NO_DB = "No database configured. Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and CHOTU_D1_DATABASE_ID " +
  "(your existing Chotu D1), or CHOTU_DB=./chotu.sqlite for a local test database. Run `doctor` for details.";
