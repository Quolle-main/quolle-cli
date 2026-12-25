import { readFileSync } from "node:fs";
import type { Ctx } from "../index.js";
import { c, info, ok, printJson, table, warn } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, num, usage } from "./util.js";

/** Addresses from the positional args and/or --file (one per line, or comma-separated). */
function addresses(ctx: Ctx, line: string): string[] {
  const out = ctx.args.slice(1);
  const file = flag(ctx, "file");
  if (file) out.push(...readFileSync(file, "utf8").split(/[\s,;]+/));
  const list = [...new Set(out.map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@")))];
  if (!list.length) usage(line);
  return list;
}

/** Calls `send` with the addresses 100 at a time, the most the API takes in one call. */
async function inBatches<T>(list: string[], send: (chunk: string[]) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < list.length; i += 100) out.push(await send(list.slice(i, i + 100)));
  return out;
}

/** quolle suppressions <ls|add|rm> */
export async function runSuppressions(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({
        path: "/v1/suppressions",
        query: { email: flag(ctx, "email"), reason: flag(ctx, "reason"), limit: num(ctx, "limit"), cursor: flag(ctx, "cursor") },
      });
      if (ctx.json) return printJson(res);
      table(
        (res?.data ?? []).map((s: any) => ({
          email: s.email,
          reason: s.reason === "complaint" ? c.red(s.reason) : s.reason,
          removable: s.removable ? "yes" : c.dim("no"),
          since: fmtDate(s.createdAt),
        })),
        ["email", "reason", "removable", "since"],
      );
      if (res?.nextCursor) console.log(c.dim(`\nMore: --cursor ${res.nextCursor}`));
      return;
    }
    case "add": {
      const list = addresses(ctx, "quolle suppressions add <email> [email …] [--file addresses.txt]");
      const client = ctx.client();
      if (list.length === 1) {
        const res = await client.request<any>({ method: "POST", path: "/v1/suppressions", body: { email: list[0] } });
        if (ctx.json) return printJson(res);
        ok(`${c.cyan(list[0])} won't be mailed.`);
        return;
      }
      if (!(await confirm(ctx, `Suppress ${list.length} addresses?`))) return;
      const results = await inBatches(list, (emails) =>
        client.request<any>({ method: "POST", path: "/v1/suppressions/batch", body: { emails } }),
      );
      if (ctx.json) return printJson(results);
      ok(`${results.reduce((n, r) => n + (r?.suppressed ?? 0), 0)} of ${list.length} won't be mailed (the rest were already suppressed).`);
      return;
    }
    case "rm":
    case "remove": {
      const list = addresses(ctx, "quolle suppressions rm <email> [email …] [--file addresses.txt]");
      const client = ctx.client();
      if (list.length === 1) {
        const res = await client.request<any>({ method: "DELETE", path: `/v1/suppressions/${enc(list[0])}` });
        if (ctx.json) return printJson(res);
        ok(`${c.cyan(list[0])} can be mailed again.`);
        return;
      }
      if (!(await confirm(ctx, `Remove ${list.length} addresses from your suppression list?`))) return;
      const results = await inBatches(list, (emails) =>
        client.request<any>({ method: "POST", path: "/v1/suppressions/batch/remove", body: { emails } }),
      );
      if (ctx.json) return printJson(results);
      const removed = results.flatMap((r) => r?.removed ?? []);
      const failed = results.flatMap((r) => r?.failed ?? []);
      ok(`${removed.length} can be mailed again.`);
      if (failed.length) {
        warn(`${failed.length} stayed suppressed:`);
        for (const f of failed) info(`  ${f.email}  ${c.dim(f.error ?? f.code)}`);
      }
      return;
    }
    default:
      usage("quolle suppressions <ls|add|rm>");
  }
}

/** quolle blocklist <ls|add|rm> */
export async function runBlocklist(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/blocklist" });
      if (ctx.json) return printJson(res);
      table((res?.data ?? []).map((b: any) => ({ id: c.dim(b.id), pattern: b.pattern, added: fmtDate(b.createdAt) })), ["id", "pattern", "added"]);
      return;
    }
    case "add": {
      const pattern = arg(ctx, 1, "quolle blocklist add <address-or-domain>");
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/blocklist", body: { pattern } });
      if (ctx.json) return printJson(res);
      ok(`Blocked ${c.cyan(res.pattern ?? pattern)}`);
      return;
    }
    case "rm":
    case "remove": {
      const id = arg(ctx, 1, "quolle blocklist rm <id>");
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/blocklist/${enc(id)}` });
      if (ctx.json) return printJson(res);
      ok("Unblocked.");
      return;
    }
    default:
      usage("quolle blocklist <ls|add|rm>");
  }
}

/** quolle segments ls · quolle topics ls */
export async function runSegments(ctx: Ctx): Promise<void> {
  if (ctx.args[0] && !["ls", "list"].includes(ctx.args[0])) usage("quolle segments ls");
  const res = await ctx.client().request<any>({ path: "/v1/segments" });
  if (ctx.json) return printJson(res);
  table((res?.segments ?? []).map((s: any) => ({ id: c.dim(s.id), name: s.name, contacts: String(s.contacts ?? 0) })), ["id", "name", "contacts"]);
}

export async function runTopics(ctx: Ctx): Promise<void> {
  if (ctx.args[0] && !["ls", "list"].includes(ctx.args[0])) usage("quolle topics ls");
  const res = await ctx.client().request<any>({ path: "/v1/topics", query: { includeArchived: ctx.flags.all ? true : undefined } });
  if (ctx.json) return printJson(res);
  table(
    (res?.topics ?? []).map((t: any) => ({ id: c.dim(t.id), name: t.name, "opted out": String(t.optedOut ?? 0), archived: t.archived ? "yes" : "" })),
    ["id", "name", "opted out", "archived"],
  );
}
