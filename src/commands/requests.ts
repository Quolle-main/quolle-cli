import type { Ctx } from "../index.js";
import { c, info, printJson, table } from "../output.js";
import { arg, enc, flag, fmtDate, num, row, truncate, usage } from "./util.js";

function statusText(s: number): string {
  const t = String(s);
  return s >= 500 ? c.red(t) : s >= 400 ? c.yellow(t) : c.green(t);
}

/** quolle requests <ls|get>: requests made with your API keys in the last 30 days. */
export async function runRequests(ctx: Ctx): Promise<void> {
  const sub = ctx.args[0];
  if (sub === "get") {
    const id = arg(ctx, 1, "quolle requests get <id>");
    const res = await ctx.client().request<any>({ path: `/v1/request-logs/${enc(id)}` });
    if (ctx.json) return printJson(res);
    const r = res.log;
    info(`${c.bold(`${r.method} ${r.path}`)} ${c.dim(r.id)}`);
    row("Status", statusText(r.status));
    row("Time", `${r.durationMs} ms`);
    row("When", fmtDate(r.createdAt));
    if (r.apiKeyId) row("Key", r.apiKeyId);
    if (r.ip) row("IP", r.ip);
    if (r.userAgent) row("Client", r.userAgent);
    if (r.errorCode || r.errorMessage) row("Error", c.red([r.errorCode, r.errorMessage].filter(Boolean).join(": ")));
    return;
  }
  if (sub && sub !== "ls" && sub !== "list") {
    usage("quolle requests [ls] [--status 4xx|422] [--method POST] [--key <keyId>] [--limit N] [--after <id>]");
  }
  const res = await ctx.client().request<any>({
    path: "/v1/request-logs",
    query: {
      status: flag(ctx, "status"),
      method: flag(ctx, "method")?.toUpperCase(),
      apiKeyId: flag(ctx, "key"),
      limit: num(ctx, "limit"),
      after: flag(ctx, "after"),
      before: flag(ctx, "before"),
    },
  });
  if (ctx.json) return printJson(res);
  table(
    (res?.data ?? []).map((r: any) => ({
      id: c.dim(r.id),
      when: fmtDate(r.createdAt),
      request: truncate(`${r.method} ${r.path}`, 44),
      status: statusText(r.status),
      ms: String(r.durationMs),
      error: truncate(r.errorCode ?? "", 24),
    })),
    ["id", "when", "request", "status", "ms", "error"],
  );
  const last = res?.data?.[res.data.length - 1];
  if (res?.has_more && last) info(c.dim(`\nMore: --after ${last.id}`));
}
