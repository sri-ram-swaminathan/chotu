// The engine's modules were written for Cloudflare Workers, where these are ambient types.
// They now come from lib/d1.ts (same API, Node implementation).
import type * as D1 from "./lib/d1";

declare global {
  type D1Database = D1.D1Database;
  type D1PreparedStatement = D1.D1PreparedStatement;
  type D1Result<T = Record<string, unknown>> = D1.D1Result<T>;
}

export {};
