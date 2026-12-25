import type { Ctx } from "../index.js";
import { c, ok, printJson, table } from "../output.js";
import { arg, enc, fmtDate, usage } from "./util.js";

/** quolle keys <ls|rename>. Needs a full-access key. */
export async function runKeys(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/keys" });
      if (ctx.json) return printJson(res);
      table(
        (res?.keys ?? []).map((k: any) => ({
          id: c.dim(k.id),
          name: k.name,
          key: c.dim(k.preview ?? ""),
          scope: k.scope ?? "full",
          "last used": fmtDate(k.lastUsedAt),
          created: fmtDate(k.createdAt),
        })),
        ["id", "name", "key", "scope", "last used", "created"],
      );
      return;
    }
    case "rename": {
      const line = "quolle keys rename <id> <new name>";
      const id = arg(ctx, 1, line);
      const name = ctx.args.slice(2).join(" ").trim();
      if (!name) usage(line);
      const res = await ctx.client().request<any>({ method: "PATCH", path: `/v1/keys/${enc(id)}`, body: { name } });
      if (ctx.json) return printJson(res);
      ok(`Renamed to ${c.cyan(res?.name ?? name)}. The key itself is unchanged.`);
      return;
    }
    default:
      usage("quolle keys <ls|rename>");
  }
}
