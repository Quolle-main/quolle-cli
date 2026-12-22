import type { Ctx } from "../index.js";
import { c, info, ok, printJson, statusColor, table } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, num, row, short, usage } from "./util.js";

/** quolle automations <ls|get|enable|disable|runs> */
export async function runAutomations(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/automations" });
      if (ctx.json) return printJson(res);
      table(
        (res?.automations ?? []).map((a: any) => ({
          id: c.dim(a.id),
          name: a.name,
          status: statusColor(String(a.status ?? "")),
          running: String(a.runs?.running ?? 0),
          completed: String(a.runs?.completed ?? 0),
          failed: a.runs?.failed ? c.red(String(a.runs.failed)) : "0",
        })),
        ["id", "name", "status", "running", "completed", "failed"],
      );
      return;
    }
    case "get":
    case "show": {
      const id = arg(ctx, 1, "quolle automations get <id>");
      const res = await ctx.client().request<any>({ path: `/v1/automations/${enc(id)}` });
      if (ctx.json) return printJson(res);
      info(`${c.bold("Automation")} ${c.dim(res.id)}`);
      row("Name", res.name);
      row("Status", statusColor(String(res.status)));
      row("Version", String(res.version));
      info(c.dim("\n  Steps"));
      for (const s of res.steps ?? []) info(`   ${c.cyan(s.key)}  ${s.type}${s.config?.template ? c.dim(`  template ${s.config.template}`) : ""}`);
      return;
    }
    case "enable": {
      const id = arg(ctx, 1, "quolle automations enable <id>");
      if (!(await confirm(ctx, `Turn on automation ${c.cyan(short(id))}? It starts emailing contacts as they qualify.`))) return;
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/automations/${enc(id)}/enable` });
      if (ctx.json) return printJson(res);
      ok(`${res.name} is ${statusColor(String(res.status))}`);
      if (res.event) info(c.dim(`  Starts when you send the event "${res.event}".`));
      return;
    }
    case "disable": {
      const id = arg(ctx, 1, "quolle automations disable <id>");
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/automations/${enc(id)}/disable` });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "Disabled.");
      return;
    }
    case "runs": {
      const id = arg(ctx, 1, "quolle automations runs <id> [--status running|completed|failed] [--limit N]");
      const res = await ctx.client().request<any>({
        path: `/v1/automations/${enc(id)}/runs`,
        query: { status: flag(ctx, "status"), limit: num(ctx, "limit") },
      });
      if (ctx.json) return printJson(res);
      table(
        (res?.runs ?? []).map((r: any) => ({
          contact: r.contactEmail ?? c.dim(short(r.contactId)),
          status: statusColor(String(r.status)),
          step: r.currentStepKey ?? c.dim("—"),
          started: fmtDate(r.startedAt),
          error: r.lastError ? c.red(String(r.lastError).slice(0, 40)) : "",
        })),
        ["contact", "status", "step", "started", "error"],
      );
      return;
    }
    default:
      usage("quolle automations <ls|get|enable|disable|runs>");
  }
}
