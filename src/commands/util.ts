import { readFileSync } from "node:fs";
import type { Ctx } from "../index.js";
import { c, fail, info } from "../output.js";
import { question } from "../prompt.js";

export const enc = encodeURIComponent;

export function short(id: string | undefined): string {
  if (!id) return "";
  return id.length > 10 ? id.slice(0, 8) : id;
}

export function fmtDate(d?: string | null): string {
  if (!d) return "—";
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? d : dt.toISOString().replace("T", " ").slice(0, 16);
}

export function truncate(s: string | null | undefined, n: number): string {
  if (!s) return "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** A string flag, or undefined. */
export function flag(ctx: Ctx, name: string): string | undefined {
  const v = ctx.flags[name];
  return typeof v === "string" ? v : undefined;
}

/** A numeric flag, or undefined. */
export function num(ctx: Ctx, name: string): number | undefined {
  const v = flag(ctx, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) usage(`--${name} must be a number`);
  return n;
}

/** Positional argument `i` (after the subcommand), or exit with the usage line. */
export function arg(ctx: Ctx, i: number, usageLine: string): string {
  const v = ctx.args[i];
  if (!v) usage(usageLine);
  return v;
}

/** A required string flag, or exit with the usage line. */
export function required(ctx: Ctx, name: string, usageLine: string): string {
  const v = flag(ctx, name);
  if (!v) usage(usageLine);
  return v as string;
}

/** --html or --html-file. */
export function htmlFrom(ctx: Ctx, usageLine: string): string {
  const file = flag(ctx, "html-file");
  if (file) return readFileSync(file, "utf8");
  return required(ctx, "html", usageLine);
}

export function usage(line: string): never {
  fail(line.startsWith("Usage") ? line : `Usage: ${line}`);
  process.exit(1);
}

/** Ask before doing something that can't be undone, unless --yes was passed. */
export async function confirm(ctx: Ctx, prompt: string): Promise<boolean> {
  if (ctx.flags.yes || ctx.flags.y) return true;
  if (!process.stdin.isTTY) {
    fail(`${prompt} Pass --yes to confirm when not running interactively.`);
    process.exit(1);
  }
  const ans = await question(`${prompt} [y/N] `);
  if (/^y(es)?$/i.test(ans)) return true;
  info("Aborted.");
  return false;
}

export function row(label: string, value: string): void {
  info(`  ${c.dim(label.padEnd(12))} ${value}`);
}
