#!/usr/bin/env node
// Entry point for every Chotu command:   node .claude/skills/chotu/run.mjs <command> [args]
// Installs the skill's dependencies on first use (fresh clones, cloud sandboxes), then runs the
// TypeScript CLI (scripts/chotu.ts) through tsx. Plain JS on purpose: it must work before `npm install`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const tsxCli = join(dir, "node_modules", "tsx", "dist", "cli.mjs");

if (!existsSync(tsxCli)) {
  process.stderr.write("chotu: installing dependencies (first run)…\n");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = existsSync(join(dir, "package-lock.json")) ? ["ci"] : ["install"];
  const r = spawnSync(npm, [...args, "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const r = spawnSync(process.execPath, [tsxCli, join(dir, "scripts", "chotu.ts"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
