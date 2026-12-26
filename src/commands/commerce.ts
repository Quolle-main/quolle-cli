import { readFileSync } from "node:fs";
import type { Ctx } from "../index.js";
import { c, info, ok, printJson, table, warn } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, required, row, short, truncate, usage } from "./util.js";

/** "₦15,000.50": an amount in its currency, for people. */
export function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-NG", { style: "currency", currency }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString("en-US")}`;
  }
}

/** Codes from a file: one per line, or separated by commas, a "code" header skipped. */
export function codesFrom(file: string): string[] {
  const text = file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8");
  const codes = text
    .split(/[\r\n,]+/)
    .map((s) => s.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  if (codes.length && /^codes?$/i.test(codes[0])) codes.shift();
  return [...new Set(codes)];
}

const UPLOAD_BATCH = 10_000;

/** Upload codes in batches the API takes; adds up what happened. */
async function upload(ctx: Ctx, id: string, codes: string[]) {
  const total = { added: 0, duplicates: 0, invalid: [] as string[] };
  let offer: any = null;
  for (let i = 0; i < codes.length; i += UPLOAD_BATCH) {
    const res = await ctx.client().request<any>({
      method: "POST",
      path: `/v1/offers/${enc(id)}/codes`,
      body: { codes: codes.slice(i, i + UPLOAD_BATCH) },
    });
    total.added += res.upload?.added ?? 0;
    total.duplicates += res.upload?.duplicates ?? 0;
    total.invalid.push(...(res.upload?.invalid ?? []));
    offer = res.offer;
  }
  return { upload: total, offer };
}

function reportUpload(u: { added: number; duplicates: number; invalid: string[] }): void {
  ok(`Added ${u.added.toLocaleString("en-US")} code${u.added === 1 ? "" : "s"}`);
  if (u.duplicates) warn(`${u.duplicates.toLocaleString("en-US")} were already in your account and were skipped.`);
  if (u.invalid.length) warn(`Not usable (3–64 letters, digits, - or _): ${u.invalid.slice(0, 10).join(", ")}${u.invalid.length > 10 ? " …" : ""}`);
}

function left(o: any): string {
  return o.codes?.available == null ? "unlimited" : String(o.codes.available);
}

const NEW = "quolle offers new --name <n> --kind generated|uploaded [--description <d>] [--prefix <p>] [--expires <iso>] [--codes-file <f>]";
const EDIT = "quolle offers edit <id> [--name <n>] [--description <d>] [--expires <iso>] [--clear description,expires]";

/** quolle offers <ls|get|new|edit|withdraw|upload|codes|check|redeem> */
export async function runOffers(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({ path: "/v1/offers", query: { includeArchived: ctx.flags.all ? true : undefined } });
      if (ctx.json) return printJson(res);
      table(
        (res?.data ?? []).map((o: any) => ({
          id: c.dim(o.id),
          name: truncate(o.name, 32),
          kind: o.kind === "generated" ? "Quolle codes" : "your codes",
          given: String(o.codes?.assigned ?? 0),
          used: String(o.codes?.redeemed ?? 0),
          left: left(o),
          expires: o.archived ? c.red("withdrawn") : fmtDate(o.expiresAt),
        })),
        ["id", "name", "kind", "given", "used", "left", "expires"],
      );
      return;
    }
    case "get":
    case "show": {
      const id = arg(ctx, 1, "quolle offers get <id>");
      const res = await ctx.client().request<any>({ path: `/v1/offers/${enc(id)}` });
      if (ctx.json) return printJson(res);
      const o = res.offer;
      info(`${c.bold("Offer")} ${c.dim(o.id)}`);
      row("Name", o.name);
      if (o.description) row("Gets them", o.description);
      row("Codes", o.kind === "generated" ? `made by Quolle${o.prefix ? ` (${o.prefix}-…)` : ""}` : "your own, one each");
      row("Expires", fmtDate(o.expiresAt));
      if (o.archived) row("Status", c.red("withdrawn: its codes no longer work"));
      row("Given", String(o.codes?.assigned ?? 0));
      row("Used", String(o.codes?.redeemed ?? 0));
      row("Left", left(o));
      info(c.dim(`  Use it in a campaign: --offer ${o.id}, and put {{offerCode}} in the message.`));
      return;
    }
    case "new":
    case "create": {
      const kind = required(ctx, "kind", NEW);
      if (!["generated", "uploaded"].includes(kind)) usage(NEW);
      const file = flag(ctx, "codes-file");
      if (file && kind !== "uploaded") usage("--codes-file is for --kind uploaded");
      const codes = file ? codesFrom(file) : [];
      const body: Record<string, unknown> = { name: required(ctx, "name", NEW), kind };
      for (const [f, k] of [["description", "description"], ["prefix", "prefix"], ["expires", "expiresAt"]] as const) {
        const v = flag(ctx, f);
        if (v) body[k] = v;
      }
      if (codes.length) body.codes = codes.slice(0, UPLOAD_BATCH);
      const client = ctx.client();
      const res = await client.request<any>({ method: "POST", path: "/v1/offers", body });
      // A file over the API's per-call limit: the rest go up in batches.
      const rest = codes.length > UPLOAD_BATCH ? await upload(ctx, res.offer.id, codes.slice(UPLOAD_BATCH)) : null;
      if (ctx.json) return printJson(rest ? { ...res, offer: rest.offer, more: rest.upload } : res);
      ok(`Created offer ${c.cyan(res.offer.id)} "${res.offer.name}"`);
      if (res.upload) {
        const u = { ...res.upload };
        if (rest) {
          u.added += rest.upload.added;
          u.duplicates += rest.upload.duplicates;
          u.invalid = [...u.invalid, ...rest.upload.invalid];
        }
        reportUpload(u);
      }
      if (kind === "uploaded" && !codes.length) info(c.dim(`  Add codes: quolle offers upload ${res.offer.id} codes.txt`));
      info(c.dim(`  Use it in a campaign: --offer ${res.offer.id}, and put {{offerCode}} in the message.`));
      return;
    }
    case "edit": {
      const id = arg(ctx, 1, EDIT);
      const body: Record<string, unknown> = {};
      for (const [f, k] of [["name", "name"], ["description", "description"], ["expires", "expiresAt"]] as const) {
        const v = flag(ctx, f);
        if (v !== undefined) body[k] = v;
      }
      const clearable: Record<string, string> = { description: "description", expires: "expiresAt" };
      for (const f of (flag(ctx, "clear") ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!clearable[f]) usage(`--clear takes ${Object.keys(clearable).join(", ")}`);
        body[clearable[f]] = null;
      }
      if (!Object.keys(body).length) usage(EDIT);
      const res = await ctx.client().request<any>({ method: "PATCH", path: `/v1/offers/${enc(id)}`, body });
      if (ctx.json) return printJson(res);
      ok(`Updated offer ${c.cyan(short(id))}: ${Object.keys(body).join(", ")}`);
      return;
    }
    case "withdraw":
    case "archive": {
      const id = arg(ctx, 1, "quolle offers withdraw <id> [--yes]");
      if (!(await confirm(ctx, `Withdraw offer ${c.cyan(short(id))}? Its codes stop working at checkout.`))) return;
      const res = await ctx.client().request<any>({ method: "PATCH", path: `/v1/offers/${enc(id)}`, body: { archived: true } });
      if (ctx.json) return printJson(res);
      ok("Offer withdrawn.");
      return;
    }
    case "restore": {
      const id = arg(ctx, 1, "quolle offers restore <id>");
      const res = await ctx.client().request<any>({ method: "PATCH", path: `/v1/offers/${enc(id)}`, body: { archived: false } });
      if (ctx.json) return printJson(res);
      ok("Offer restored: its codes work again.");
      return;
    }
    case "upload": {
      const line = "quolle offers upload <id> <codes-file | ->   (one code per line, or comma-separated)";
      const id = arg(ctx, 1, line);
      const codes = codesFrom(arg(ctx, 2, line));
      if (!codes.length) usage("No codes in that file.");
      const res = await upload(ctx, id, codes);
      if (ctx.json) return printJson(res);
      reportUpload(res.upload);
      if (res.offer) info(c.dim(`  ${left(res.offer)} left to give out.`));
      return;
    }
    case "codes": {
      const id = arg(ctx, 1, "quolle offers codes <id> [--status all|available|assigned|redeemed] [--limit n] [--after id]");
      const res = await ctx.client().request<any>({
        path: `/v1/offers/${enc(id)}/codes`,
        query: { status: flag(ctx, "status"), limit: flag(ctx, "limit"), after: flag(ctx, "after"), before: flag(ctx, "before") },
      });
      if (ctx.json) return printJson(res);
      table(
        (res?.data ?? []).map((k: any) => ({
          code: k.code,
          "given to": k.email ?? c.dim("not given yet"),
          given: fmtDate(k.assignedAt),
          used: k.redeemedAt ? `${fmtDate(k.redeemedAt)}${k.orderId ? c.dim(` order ${k.orderId}`) : ""}` : "—",
        })),
        ["code", "given to", "given", "used"],
      );
      const last = res?.data?.[res.data.length - 1];
      if (res?.has_more && last) info(c.dim(`\nMore: --after ${last.id}`));
      return;
    }
    case "check": {
      const code = arg(ctx, 1, "quolle offers check <code>");
      const res = await ctx.client().request<any>({ path: `/v1/offers/codes/${enc(code.trim())}` });
      if (ctx.json) return printJson(res);
      const k = res.code;
      if (k.valid) ok(`${k.code} is valid: ${k.offer.name}${k.offer.description ? ` (${k.offer.description})` : ""}`);
      else {
        const why = { redeemed: `already used${k.orderId ? ` on order ${k.orderId}` : ""}`, expired: "the offer has expired", archived: "the offer was withdrawn" } as Record<string, string>;
        warn(`${k.code} can't be used: ${why[k.reason] ?? k.reason}`);
      }
      if (k.email) row("Given to", k.email);
      if (k.offer.expiresAt) row("Expires", fmtDate(k.offer.expiresAt));
      if (!k.valid) process.exitCode = 1;
      return;
    }
    case "redeem": {
      const code = arg(ctx, 1, "quolle offers redeem <code> [--order <id>] [--yes]");
      if (!(await confirm(ctx, `Mark ${code.trim()} as used? It can't be used again.`))) return;
      const order = flag(ctx, "order");
      const res = await ctx.client().request<any>({
        method: "POST",
        path: `/v1/offers/codes/${enc(code.trim())}/redeem`,
        body: order ? { orderId: order } : {},
      });
      if (ctx.json) return printJson(res);
      ok(`${res.code.code} marked used${res.code.orderId ? ` (order ${res.code.orderId})` : ""}.`);
      return;
    }
    default:
      usage("quolle offers [ls|get|new|edit|withdraw|restore|upload|codes|check|redeem]");
  }
}

const ADD = "quolle purchases add --order <id> --amount <n> (--email <addr> | --contact <id>) [--currency NGN] [--code <c>] [--at <iso>]";

/** quolle purchases <ls|get|add|refund> */
export async function runPurchases(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({
        path: "/v1/purchases",
        query: {
          campaignId: flag(ctx, "campaign"),
          email: flag(ctx, "email"),
          limit: flag(ctx, "limit"),
          after: flag(ctx, "after"),
          before: flag(ctx, "before"),
        },
      });
      if (ctx.json) return printJson(res);
      table(
        (res?.data ?? []).map((p: any) => ({
          order: p.orderId,
          buyer: truncate(p.email, 28),
          amount: p.refundedAt ? `${c.dim(money(p.amount, p.currency))} ${c.red("refunded")}` : money(p.amount, p.currency),
          campaign: p.campaignId ? `${short(p.campaignId)} ${c.dim(`by ${p.attributedBy}`)}` : c.dim("—"),
          when: fmtDate(p.occurredAt),
        })),
        ["order", "buyer", "amount", "campaign", "when"],
      );
      const last = res?.data?.[res.data.length - 1];
      if (res?.has_more && last) info(c.dim(`\nMore: --after ${last.id}`));
      return;
    }
    case "get":
    case "show": {
      const id = arg(ctx, 1, "quolle purchases get <order-id>");
      const res = await ctx.client().request<any>({ path: `/v1/purchases/${enc(id)}` });
      if (ctx.json) return printJson(res);
      const p = res.purchase;
      info(`${c.bold("Order")} ${p.orderId}`);
      row("Buyer", p.email);
      row("Amount", money(p.amount, p.currency));
      row("Paid", fmtDate(p.occurredAt));
      row("From", p.source);
      if (p.couponCode) row("Code", p.couponCode);
      row("Campaign", p.campaignId ? `${p.campaignId} ${c.dim(p.attributedBy === "code" ? "(its code was used)" : "(clicked within 7 days)")}` : c.dim("none"));
      if (p.refundedAt) row("Refunded", fmtDate(p.refundedAt));
      return;
    }
    case "add":
    case "report": {
      const raw = required(ctx, "amount", ADD);
      const amount = Number(raw.replace(/[,_\s]/g, ""));
      if (!Number.isFinite(amount) || amount < 0) usage(`--amount must be a number, e.g. 15000 or 15000.50`);
      const body: Record<string, unknown> = { orderId: required(ctx, "order", ADD), amount };
      for (const [f, k] of [["email", "email"], ["contact", "contactId"], ["currency", "currency"], ["code", "code"], ["at", "occurredAt"]] as const) {
        const v = flag(ctx, f);
        if (v) body[k] = v;
      }
      if (!body.email && !body.contactId) usage(ADD);
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/purchases", body });
      if (ctx.json) return printJson(res);
      const p = res.purchase;
      if (res.duplicate) {
        info(`Order ${p.orderId} was already recorded. Nothing changed.`);
        return;
      }
      ok(`Recorded order ${p.orderId}: ${money(p.amount, p.currency)}`);
      if (p.campaignId) info(c.dim(`  Credited to campaign ${p.campaignId} (${p.attributedBy === "code" ? "its code was used" : "clicked within 7 days"})`));
      else info(c.dim("  No campaign credited: no Quolle code, and no campaign click in the last 7 days."));
      return;
    }
    case "refund": {
      const id = arg(ctx, 1, "quolle purchases refund <order-id> [--yes]");
      if (!(await confirm(ctx, `Mark order ${id} refunded? It comes off the campaign's revenue.`))) return;
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/purchases/${enc(id)}/refund` });
      if (ctx.json) return printJson(res);
      ok(`Order ${res.purchase.orderId} marked refunded.`);
      return;
    }
    default:
      usage("quolle purchases [ls|get|add|refund]");
  }
}
