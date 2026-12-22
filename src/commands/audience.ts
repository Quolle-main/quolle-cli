import type { Ctx } from "../index.js";
import { c, ok, printJson, table } from "../output.js";
import { arg, enc, flag, fmtDate, num, usage } from "./util.js";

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
      const email = arg(ctx, 1, "quolle suppressions add <email>");
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/suppressions", body: { email } });
      if (ctx.json) return printJson(res);
      ok(`${c.cyan(email)} won't be mailed.`);
      return;
    }
    case "rm":
    case "remove": {
      const email = arg(ctx, 1, "quolle suppressions rm <email>");
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/suppressions/${enc(email)}` });
      if (ctx.json) return printJson(res);
      ok(`${c.cyan(email)} can be mailed again.`);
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
