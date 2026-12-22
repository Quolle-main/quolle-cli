import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Ctx } from "../index.js";
import { c, info, ok, printJson, table } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, num, required, short, usage } from "./util.js";

const CONSENT = ["signup_form", "customers", "event", "other_opt_in"];

/** quolle lists <ls|add|rm> */
export async function runLists(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/contacts/lists" });
      if (ctx.json) return printJson(res);
      table(
        (res?.lists ?? []).map((l: any) => ({
          id: c.dim(l.id),
          name: l.name,
          contacts: String(l.contactCount ?? 0),
          "double opt-in": l.doubleOptIn ? c.green("on") : c.dim("off"),
          created: fmtDate(l.createdAt),
        })),
        ["id", "name", "contacts", "double opt-in", "created"],
      );
      return;
    }
    case "add":
    case "create": {
      const name = arg(ctx, 1, "quolle lists add <name>");
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/contacts/lists", body: { name } });
      if (ctx.json) return printJson(res);
      ok(`Created list ${c.cyan(res.name)} — id ${c.cyan(res.id)}`);
      return;
    }
    case "rm":
    case "remove":
    case "delete": {
      const id = arg(ctx, 1, "quolle lists rm <id>");
      if (!(await confirm(ctx, `Delete list ${c.cyan(short(id))}? Its contacts stay on your account.`))) return;
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/contacts/lists/${enc(id)}` });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "List deleted.");
      return;
    }
    default:
      usage("quolle lists <ls|add|rm>");
  }
}

/** quolle contacts <ls|add|rm|import> */
export async function runContacts(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list": {
      const listId = arg(ctx, 1, "quolle contacts ls <listId> [--page N] [--limit N]");
      const res = await ctx.client().request<any>({
        path: `/v1/contacts/${enc(listId)}`,
        query: { page: num(ctx, "page"), limit: num(ctx, "limit") },
      });
      if (ctx.json) return printJson(res);
      table(
        (res?.contacts ?? []).map((x: any) => ({
          id: c.dim(short(x.id)),
          email: x.email,
          name: [x.firstName, x.lastName].filter(Boolean).join(" "),
          status: x.unsubscribed ? c.red("unsubscribed") : x.optInStatus === "pending" ? c.yellow("pending") : c.green("subscribed"),
          added: fmtDate(x.createdAt),
        })),
        ["id", "email", "name", "status", "added"],
      );
      const p = res?.pagination;
      if (p) info(c.dim(`\nPage ${p.page} of ${p.pages || 1} · ${p.total} contact(s)`));
      return;
    }
    case "add": {
      const listId = arg(ctx, 1, "quolle contacts add <listId> <email> [--first-name X] [--last-name Y]");
      const email = arg(ctx, 2, "quolle contacts add <listId> <email> [--first-name X] [--last-name Y]");
      const body: Record<string, string> = { email };
      if (flag(ctx, "first-name")) body.firstName = flag(ctx, "first-name")!;
      if (flag(ctx, "last-name")) body.lastName = flag(ctx, "last-name")!;
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/contacts/${enc(listId)}`, body });
      if (ctx.json) return printJson(res);
      if (res?.duplicate) ok(`${c.cyan(email)} is already on this list. Nothing changed.`);
      else ok(`Added ${c.cyan(email)}${res?.optInStatus === "pending" ? c.yellow(" (confirmation email sent)") : ""}`);
      // A likely mistyped address: { code, message, suggestion, confidence }.
      if (res?.warning) info(c.yellow(`! ${res.warning.message ?? `Did you mean ${res.warning.suggestion}?`}`));
      return;
    }
    case "rm":
    case "remove": {
      const listId = arg(ctx, 1, "quolle contacts rm <listId> <contactId>");
      const contactId = arg(ctx, 2, "quolle contacts rm <listId> <contactId>");
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/contacts/${enc(listId)}/${enc(contactId)}` });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "Contact removed from the list.");
      return;
    }
    case "import": {
      const line = `quolle contacts import <listId> <file.csv> --consent <${CONSENT.join("|")}> [--typos skip|fix|keep]`;
      const listId = arg(ctx, 1, line);
      const file = arg(ctx, 2, line);
      const consent = required(ctx, "consent", line);
      if (!CONSENT.includes(consent)) usage(line);
      const form = new FormData();
      form.append("file", new Blob([readFileSync(file)], { type: "text/csv" }), basename(file));
      form.append("consent", consent);
      const typos = flag(ctx, "typos");
      if (typos) form.append("typos", typos);
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/contacts/${enc(listId)}/import`, form });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? `Imported ${res?.imported ?? 0} contact(s)`);
      const extra = [
        ["duplicates", res?.duplicates],
        ["skipped", res?.skipped],
        ["suppressed", res?.suppressed],
        ["no mail server", res?.noMailServer],
        ["typos fixed", res?.typosFixed],
        ["typos skipped", res?.typosSkipped],
      ].filter(([, n]) => n);
      if (extra.length) info(c.dim(`  ${extra.map(([k, n]) => `${n} ${k}`).join(" · ")}`));
      return;
    }
    default:
      usage("quolle contacts <ls|add|rm|import>");
  }
}
