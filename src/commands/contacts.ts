import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Ctx } from "../index.js";
import { c, info, ok, printJson, table } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, num, required, row, short, usage } from "./util.js";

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

function contactStatus(x: any): string {
  return x.unsubscribed ? c.red("unsubscribed") : x.optInStatus === "pending" ? c.yellow("pending") : c.green("subscribed");
}

function contactTable(res: any): void {
  table(
    (res?.contacts ?? []).map((x: any) => ({
      id: c.dim(short(x.id)),
      email: x.email,
      name: [x.firstName, x.lastName].filter(Boolean).join(" "),
      status: contactStatus(x),
      added: fmtDate(x.createdAt),
    })),
    ["id", "email", "name", "status", "added"],
  );
  const last = res?.contacts?.[res.contacts.length - 1];
  if (res?.has_more && last) info(c.dim(`\nMore: --after ${last.id}`));
}

/** A flag value parsed as JSON where it can be (numbers, true/false, null), else the text. */
function value(raw: string): unknown {
  if (/^(-?\d+(\.\d+)?|true|false|null)$/.test(raw)) return JSON.parse(raw);
  return raw;
}

function repeated(ctx: Ctx, name: string): string[] {
  const v = ctx.flags[name];
  return Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
}

/** quolle contacts <ls|add|rm|import|all|get|new|update|delete|join|leave|segments|fields|imports> */
export async function runContacts(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list": {
      const listId = arg(ctx, 1, "quolle contacts ls <listId> [--page N | --after <id>] [--limit N]");
      const res = await ctx.client().request<any>({
        path: `/v1/contacts/${enc(listId)}`,
        query: { page: num(ctx, "page"), limit: num(ctx, "limit"), after: flag(ctx, "after"), before: flag(ctx, "before") },
      });
      if (ctx.json) return printJson(res);
      contactTable(res);
      const p = res?.pagination;
      if (p) info(c.dim(`\nPage ${p.page} of ${p.pages || 1} · ${p.total} contact(s)`));
      return;
    }
    case "all": {
      const subscribed = ctx.flags.subscribed === true ? false : ctx.flags.unsubscribed === true ? true : undefined;
      const res = await ctx.client().request<any>({
        path: "/v1/contacts",
        query: {
          email: flag(ctx, "email"),
          listId: flag(ctx, "list"),
          unsubscribed: subscribed,
          limit: num(ctx, "limit"),
          after: flag(ctx, "after"),
          before: flag(ctx, "before"),
        },
      });
      if (ctx.json) return printJson(res);
      contactTable(res);
      return;
    }
    case "get":
    case "show": {
      const ref = arg(ctx, 1, "quolle contacts get <id|email>");
      const res = await ctx.client().request<any>({ path: `/v1/contacts/${enc(ref)}` });
      if (ctx.json) return printJson(res);
      const x = res.contact;
      info(`${c.bold(x.email)} ${c.dim(x.id)}`);
      row("Name", [x.firstName, x.lastName].filter(Boolean).join(" ") || "—");
      if (x.phone) row("Phone", x.phone);
      row("Status", contactStatus(x));
      row("Lists", (x.lists ?? []).map((l: any) => l.name).join(", ") || c.dim("none"));
      if (x.optedOutOfTopics?.length) row("Opted out", `${x.optedOutOfTopics.length} topic(s)`);
      for (const [k, v] of Object.entries(x.metadata ?? {})) row(k, typeof v === "string" ? v : JSON.stringify(v));
      row("Added", fmtDate(x.createdAt));
      return;
    }
    case "new":
    case "create": {
      const line = "quolle contacts new <email> [--first-name X] [--last-name Y] [--phone P] [--lists id1,id2] [--set key=value]";
      const email = arg(ctx, 1, line);
      const body: Record<string, unknown> = { email };
      if (flag(ctx, "first-name")) body.firstName = flag(ctx, "first-name");
      if (flag(ctx, "last-name")) body.lastName = flag(ctx, "last-name");
      if (flag(ctx, "phone")) body.phone = flag(ctx, "phone");
      const lists = (flag(ctx, "lists") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (lists.length) body.listIds = lists;
      const meta = metadataFrom(ctx, line);
      if (meta) body.metadata = meta;
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/contacts", body });
      if (ctx.json) return printJson(res);
      if (res?.duplicate) ok(`${c.cyan(email)} is already in your account. Nothing changed.`);
      else ok(`Added ${c.cyan(email)}${lists.length ? ` to ${lists.length} list(s)` : ""} — id ${c.cyan(res.id)}`);
      if (res?.warning) info(c.yellow(`! ${res.warning.message ?? `Did you mean ${res.warning.suggestion}?`}`));
      return;
    }
    case "update":
    case "set": {
      const line = "quolle contacts update <id|email> [--first-name X] [--last-name Y] [--phone P] [--set key=value] [--unset key] [--unsubscribe]";
      const ref = arg(ctx, 1, line);
      const body: Record<string, unknown> = {};
      for (const [f, k] of [["first-name", "firstName"], ["last-name", "lastName"], ["phone", "phone"]] as const) {
        const v = flag(ctx, f);
        if (v !== undefined) body[k] = v === "" ? null : v;
      }
      const meta = metadataFrom(ctx, line) ?? {};
      for (const k of repeated(ctx, "unset")) meta[k] = null;
      if (Object.keys(meta).length) body.metadata = meta;
      if (ctx.flags.unsubscribe === true) body.unsubscribed = true;
      if (!Object.keys(body).length) usage(line);
      const res = await ctx.client().request<any>({ method: "PATCH", path: `/v1/contacts/${enc(ref)}`, body });
      if (ctx.json) return printJson(res);
      ok(`Updated ${c.cyan(res.contact?.email ?? ref)}`);
      return;
    }
    case "delete": {
      const ref = arg(ctx, 1, "quolle contacts delete <id|email> [--yes]");
      if (!(await confirm(ctx, `Delete ${c.cyan(ref)} from your account and every list?`))) return;
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/contacts/${enc(ref)}` });
      if (ctx.json) return printJson(res);
      ok("Contact deleted. If the address was suppressed, it stays suppressed.");
      return;
    }
    case "join": {
      const ref = arg(ctx, 1, "quolle contacts join <id|email> <listId>");
      const listId = arg(ctx, 2, "quolle contacts join <id|email> <listId>");
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/contacts/${enc(ref)}/lists/${enc(listId)}` });
      if (ctx.json) return printJson(res);
      ok(res?.added ? "Added to the list." : "Already on that list. Nothing changed.");
      return;
    }
    case "leave": {
      const ref = arg(ctx, 1, "quolle contacts leave <id|email> <listId>");
      const listId = arg(ctx, 2, "quolle contacts leave <id|email> <listId>");
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/contacts/${enc(ref)}/lists/${enc(listId)}` });
      if (ctx.json) return printJson(res);
      ok(res?.removed ? "Taken off the list. The contact stays in your account." : "Wasn't on that list. Nothing changed.");
      return;
    }
    case "segments": {
      const ref = arg(ctx, 1, "quolle contacts segments <id|email>");
      const res = await ctx.client().request<any>({ path: `/v1/contacts/${enc(ref)}/segments` });
      if (ctx.json) return printJson(res);
      if (!res?.segments?.length) info(c.dim("Matches none of your segments."));
      else table(res.segments.map((s: any) => ({ id: c.dim(s.id), name: s.name })), ["id", "name"]);
      return;
    }
    case "fields":
      return runFields(ctx);
    case "imports":
      return runImports(ctx);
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
      usage("quolle contacts <ls|add|rm|import|all|get|new|update|delete|join|leave|segments|fields|imports>");
  }
}

/** --set key=value (repeatable) as a metadata object, or undefined. */
function metadataFrom(ctx: Ctx, line: string): Record<string, unknown> | undefined {
  const pairs = repeated(ctx, "set");
  if (!pairs.length) return undefined;
  const out: Record<string, unknown> = {};
  for (const p of pairs) {
    const eq = p.indexOf("=");
    if (eq < 1) usage(`${line}\n  --set must be key=value (got "${p}")`);
    out[p.slice(0, eq)] = value(p.slice(eq + 1));
  }
  return out;
}

const FIELD_TYPES = ["string", "number", "boolean", "date"];

/** quolle contacts fields <ls|add|describe|rm> */
async function runFields(ctx: Ctx): Promise<void> {
  const sub = ctx.args[1];
  switch (sub) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/contacts/properties" });
      if (ctx.json) return printJson(res);
      if (!res?.properties?.length) {
        info(c.dim("No typed fields yet. Fields you haven't declared are stored as given."));
        return;
      }
      table(
        res.properties.map((p: any) => ({ id: c.dim(p.id), key: c.cyan(p.key), type: p.type, description: p.description ?? "" })),
        ["id", "key", "type", "description"],
      );
      return;
    }
    case "add": {
      const line = `quolle contacts fields add <key> --type <${FIELD_TYPES.join("|")}> [--description <text>]`;
      const key = arg(ctx, 2, line);
      const type = required(ctx, "type", line);
      if (!FIELD_TYPES.includes(type)) usage(line);
      const body: Record<string, string> = { key, type };
      if (flag(ctx, "description")) body.description = flag(ctx, "description")!;
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/contacts/properties", body });
      if (ctx.json) return printJson(res);
      ok(`Declared ${c.cyan(key)} as ${type}. Values sent through the API must match it.`);
      return;
    }
    case "describe": {
      const line = "quolle contacts fields describe <id> <text>   (an empty text clears it)";
      const id = arg(ctx, 2, line);
      const text = ctx.args[3] ?? flag(ctx, "description");
      if (text === undefined) usage(line);
      const res = await ctx.client().request<any>({
        method: "PATCH",
        path: `/v1/contacts/properties/${enc(id)}`,
        body: { description: text || null },
      });
      if (ctx.json) return printJson(res);
      ok("Description saved.");
      return;
    }
    case "rm":
    case "remove": {
      const id = arg(ctx, 2, "quolle contacts fields rm <id> [--yes]");
      if (!(await confirm(ctx, "Remove this field's type? Contacts keep their values."))) return;
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/contacts/properties/${enc(id)}` });
      if (ctx.json) return printJson(res);
      ok("Field removed. Its values are kept, without a type.");
      return;
    }
    default:
      usage("quolle contacts fields <ls|add|describe|rm>");
  }
}

/** quolle contacts imports <ls|get> */
async function runImports(ctx: Ctx): Promise<void> {
  const sub = ctx.args[1];
  if (sub === "get") {
    const id = arg(ctx, 2, "quolle contacts imports get <id>");
    const res = await ctx.client().request<any>({ path: `/v1/contacts/imports/${enc(id)}` });
    if (ctx.json) return printJson(res);
    const i = res.import;
    info(`${c.bold("Import")} ${c.dim(i.id)}`);
    row("Status", i.status === "failed" ? c.red(i.status) : c.green(i.status));
    row("List", i.listId ?? "—");
    row("Imported", String(i.imported));
    row("Updated", String(i.updated));
    row("Duplicates", String(i.duplicates));
    row("Skipped", String(i.skipped));
    row("When", fmtDate(i.createdAt));
    if (i.summary?.message) info(c.dim(`  ${i.summary.message}`));
    return;
  }
  if (sub && sub !== "ls" && sub !== "list") usage("quolle contacts imports <ls|get> [--limit N] [--after <id>]");
  const res = await ctx.client().request<any>({
    path: "/v1/contacts/imports",
    query: { limit: num(ctx, "limit"), after: flag(ctx, "after"), before: flag(ctx, "before") },
  });
  if (ctx.json) return printJson(res);
  table(
    (res?.imports ?? []).map((i: any) => ({
      id: c.dim(i.id),
      status: i.status === "failed" ? c.red(i.status) : i.status,
      imported: String(i.imported),
      updated: String(i.updated),
      skipped: String(i.skipped),
      when: fmtDate(i.createdAt),
    })),
    ["id", "status", "imported", "updated", "skipped", "when"],
  );
  const last = res?.imports?.[res.imports.length - 1];
  if (res?.has_more && last) info(c.dim(`\nMore: --after ${last.id}`));
}
