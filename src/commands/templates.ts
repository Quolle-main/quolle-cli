import { readFileSync, writeFileSync } from "node:fs";
import type { Ctx } from "../index.js";
import { c, info, ok, printJson, table } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, required, short, usage } from "./util.js";

const PUSH = "quolle templates push <file.html> --slug <slug> [--name <n>] [--subject <s>] [--text-file <f>] [--layout <slug>] [--draft]";

/** quolle templates <ls|get|push|rm|versions|publish|duplicate> */
export async function runTemplates(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/templates" });
      if (ctx.json) return printJson(res);
      table(
        (res?.templates ?? []).map((t: any) => ({
          id: c.dim(t.id),
          slug: c.cyan(t.slug),
          name: t.name,
          subject: t.subject,
          draft: t.draft ? c.yellow("draft") : "",
          updated: fmtDate(t.updatedAt),
        })),
        ["id", "slug", "name", "subject", "draft", "updated"],
      );
      return;
    }
    case "get":
    case "pull": {
      const ref = arg(ctx, 1, "quolle templates get <id|slug> [--out file.html]");
      const t = await find(ctx, ref);
      if (ctx.json) return printJson(t);
      const out = flag(ctx, "out");
      if (out) {
        writeFileSync(out, t.body ?? "");
        ok(`Wrote ${c.cyan(t.slug)} to ${c.cyan(out)}`);
      } else {
        info(c.dim(`${t.slug} · ${t.subject}\n`));
        process.stdout.write(`${t.body ?? ""}\n`);
      }
      return;
    }
    case "push": {
      // Create the template, or update it when the slug already exists, so a
      // repo of .html files can be synced with one command per file.
      const file = arg(ctx, 1, PUSH);
      const slug = required(ctx, "slug", PUSH);
      const body: Record<string, unknown> = { body: readFileSync(file, "utf8") };
      if (flag(ctx, "name")) body.name = flag(ctx, "name");
      if (flag(ctx, "subject")) body.subject = flag(ctx, "subject");
      if (flag(ctx, "text-file")) body.textBody = readFileSync(flag(ctx, "text-file")!, "utf8");
      if (flag(ctx, "layout")) body.layout = flag(ctx, "layout");
      if (ctx.flags.draft) body.draft = true;
      const client = ctx.client();
      const list = await client.request<any>({ path: "/v1/templates" });
      const existing = (list?.templates ?? []).find((t: any) => t.slug === slug);
      let res: any;
      if (existing) {
        res = await client.request<any>({ method: "PUT", path: `/v1/templates/${enc(existing.id)}`, body });
      } else {
        if (!body.subject) usage(`${PUSH}\n  --subject is needed to create a new template`);
        res = await client.request<any>({
          method: "POST",
          path: "/v1/templates",
          body: { slug, name: body.name ?? slug, ...body },
        });
      }
      if (ctx.json) return printJson(res);
      ok(`${existing ? "Updated" : "Created"} template ${c.cyan(slug)}${existing ? c.dim(" (previous version kept)") : ""}`);
      return;
    }
    case "rm":
    case "remove":
    case "delete": {
      const ref = arg(ctx, 1, "quolle templates rm <id|slug>");
      const t = await find(ctx, ref);
      if (!(await confirm(ctx, `Delete template ${c.cyan(t.slug)}? Sends that use it will fail.`))) return;
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/templates/${enc(t.id)}` });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "Template deleted.");
      return;
    }
    case "publish": {
      const t = await find(ctx, arg(ctx, 1, "quolle templates publish <id|slug>"));
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/templates/${enc(t.id)}/publish` });
      if (ctx.json) return printJson(res);
      ok(t.draft ? `Published ${c.cyan(t.slug)}: it can be sent now.` : `${c.cyan(t.slug)} was already published.`);
      return;
    }
    case "duplicate":
    case "copy": {
      const t = await find(ctx, arg(ctx, 1, "quolle templates duplicate <id|slug> [--slug <new-slug>] [--name <n>]"));
      const body: Record<string, string> = {};
      if (flag(ctx, "slug")) body.slug = flag(ctx, "slug")!;
      if (flag(ctx, "name")) body.name = flag(ctx, "name")!;
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/templates/${enc(t.id)}/duplicate`, body });
      if (ctx.json) return printJson(res);
      const copy = res?.template ?? {};
      ok(`Copied ${c.cyan(t.slug)} to ${c.cyan(copy.slug)} (a draft) — id ${c.cyan(copy.id)}`);
      info(c.dim(`Publish it when it's ready: quolle templates publish ${copy.slug}`));
      return;
    }
    case "versions": {
      const ref = arg(ctx, 1, "quolle templates versions <id|slug>");
      const t = await find(ctx, ref);
      const res = await ctx.client().request<any>({ path: `/v1/templates/${enc(t.id)}/versions` });
      if (ctx.json) return printJson(res);
      table(
        (res?.versions ?? []).map((v: any) => ({
          version: String(v.versionNumber),
          id: c.dim(short(v.id)),
          subject: v.subject,
          saved: fmtDate(v.createdAt),
        })),
        ["version", "id", "subject", "saved"],
      );
      return;
    }
    default:
      usage("quolle templates <ls|get|push|rm|versions|publish|duplicate>");
  }
}

/** A template by id, or by slug. */
async function find(ctx: Ctx, ref: string): Promise<any> {
  const client = ctx.client();
  const list = await client.request<any>({ path: "/v1/templates" });
  const hit = (list?.templates ?? []).find((t: any) => t.slug === ref || t.id === ref);
  if (!hit) usage(`No template with id or slug "${ref}". Run quolle templates ls.`);
  const res = await client.request<any>({ path: `/v1/templates/${enc(hit.id)}` });
  return res?.template ?? hit;
}
