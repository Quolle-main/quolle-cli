import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Ctx } from "../index.js";
import { c, info, ok, printJson, statusColor, table, warn } from "../output.js";
import { arg, confirm, enc, flag, fmtDate, htmlFrom, required, row, short, truncate, usage } from "./util.js";
import { money } from "./commerce.js";

const SEND = "quolle campaigns send --list <id> --from <addr> (--subject <s> (--html <h> | --html-file <f>) | --template <id>) [--segment <id>] [--topic <id>] [--offer <id>] [--name <n>] [--reply-to <addr>] [--schedule <iso>] [--yes]";

/**
 * The message, from flags, or from a saved template (--template) for whatever
 * --subject / --html don't give. Returns the template id it came from, if any.
 */
async function message(ctx: Ctx, line: string): Promise<{ body: Record<string, unknown>; templateId?: string }> {
  let tpl: any = null;
  const templateId = flag(ctx, "template");
  if (templateId) {
    tpl = await ctx.client().request<any>({ path: `/v1/broadcasts/from-template/${enc(templateId)}` });
    if (tpl?.draft) warn(`Template "${tpl.name}" is marked as a draft.`);
    const unknown: string[] = tpl?.unknownFields ?? [];
    if (unknown.length) {
      warn(`${unknown.map((f) => `{{${f}}}`).join(", ")} ${unknown.length === 1 ? "isn't" : "aren't"} on your contacts: replace or remove before sending.`);
    }
  }
  const ownHtml = flag(ctx, "html") !== undefined || flag(ctx, "html-file") !== undefined;
  const body: Record<string, unknown> = {
    listId: required(ctx, "list", line),
    from: required(ctx, "from", line),
    subject: flag(ctx, "subject") ?? tpl?.subject ?? required(ctx, "subject", line),
    html: ownHtml || !tpl ? htmlFrom(ctx, line) : tpl.html,
  };
  for (const [f, k] of [["name", "name"], ["reply-to", "replyTo"], ["topic", "topicId"], ["segment", "segmentId"], ["offer", "offerId"]] as const) {
    const v = flag(ctx, f);
    if (v) body[k] = v;
  }
  if (body.offerId && !/\{\{\s*offerCode\s*\}\}/.test(String(body.html))) {
    warn("The message has no {{offerCode}}: recipients get a code but won't see it.");
  }
  return { body, templateId: tpl?.templateId };
}

const DRAFT_FIELDS = "[--name <n>] [--list <id>] [--from <addr>] [--subject <s>] [--html <h> | --html-file <f>] [--reply-to <addr>] [--topic <id>] [--segment <id>] [--offer <id>] [--template <id|slug>]";

/** A draft's fields from flags. `--clear segment,topic,…` sets those to null. */
function draftBody(ctx: Ctx): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const map = [
    ["name", "name"], ["list", "listId"], ["from", "from"], ["subject", "subject"], ["reply-to", "replyTo"],
    ["topic", "topicId"], ["segment", "segmentId"], ["template", "templateId"], ["offer", "offerId"],
  ] as const;
  for (const [f, k] of map) {
    const v = flag(ctx, f);
    if (v !== undefined) body[k] = v;
  }
  if (flag(ctx, "html") !== undefined || flag(ctx, "html-file") !== undefined) body.html = htmlFrom(ctx, DRAFT_FIELDS);
  const clearable: Record<string, string> = { name: "name", list: "listId", "reply-to": "replyTo", topic: "topicId", segment: "segmentId", template: "templateId", offer: "offerId" };
  for (const f of (flag(ctx, "clear") ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!clearable[f]) usage(`--clear takes ${Object.keys(clearable).join(", ")}`);
    body[clearable[f]] = null;
  }
  return body;
}

/** "held", "scheduled", … with why it's held or waiting, for the table. */
function statusWithHold(b: any): string {
  const s = statusColor(String(b.status ?? ""));
  if (!b.hold) return s;
  if (b.status === "held") return `${s} ${c.dim(b.hold.resumable ? "(you can resume)" : "(by Quolle)")}`;
  return `${s} ${c.dim("(waiting)")}`;
}

/** quolle campaigns <ls|get|send|test|preview|cancel|resume|export|links|report|usage|draft|edit|send-draft|duplicate|delete> */
export async function runCampaigns(ctx: Ctx): Promise<void> {
  switch (ctx.args[0]) {
    case "ls":
    case "list":
    case undefined: {
      const res = await ctx.client().request<any>({
        path: "/v1/broadcasts",
        query: { limit: flag(ctx, "limit"), after: flag(ctx, "after"), before: flag(ctx, "before") },
      });
      if (ctx.json) return printJson(res);
      table(
        (res?.broadcasts ?? []).map((b: any) => ({
          id: c.dim(b.id),
          name: truncate(b.name ?? (b.subject || (b.status === "draft" ? "Untitled draft" : "")), 32),
          status: statusWithHold(b),
          recipients: String(b.recipients ?? 0),
          delivered: String(b.delivered ?? 0),
          opened: String(b.opened ?? 0),
          when: fmtDate(b.sentAt ?? b.scheduledAt ?? b.createdAt),
        })),
        ["id", "name", "status", "recipients", "delivered", "opened", "when"],
      );
      const last = res?.broadcasts?.[res.broadcasts.length - 1];
      if (res?.has_more && last) info(c.dim(`\nMore: --after ${last.id}`));
      return;
    }
    case "get":
    case "show": {
      const id = arg(ctx, 1, "quolle campaigns get <id>");
      const res = await ctx.client().request<any>({ path: `/v1/broadcasts/${enc(id)}` });
      if (ctx.json) return printJson(res);
      info(`${c.bold("Campaign")} ${c.dim(res.id)}`);
      row("Name", res.name ?? "—");
      row("Subject", res.subject ?? "—");
      row("From", res.from ?? "—");
      row("Status", statusColor(String(res.status ?? "—")));
      row("Scheduled", fmtDate(res.scheduledAt));
      row("Sent", fmtDate(res.sentAt));
      if (res.sourceTemplate) {
        row("Template", `${res.sourceTemplate.name ?? c.dim("(deleted)")}${res.sourceTemplate.version ? ` v${res.sourceTemplate.version}` : ""}`);
      }
      if (res.hold) {
        row(res.status === "held" ? "Held" : "Waiting", res.hold.message ?? res.hold.code);
        if (res.status === "held") {
          info(
            c.dim(
              res.hold.resumable
                ? `  Once that's sorted: quolle campaigns resume ${res.id}`
                : "  Quolle stopped it: contact support@quolle.com to resume, or cancel it."
            )
          );
        }
      }
      if (res.draft) {
        row("List", res.draft.listId ?? c.dim("not set"));
        if (res.draft.segmentId) row("Segment", res.draft.segmentId);
        if (res.draft.topicId) row("Topic", res.draft.topicId);
        if (res.draft.offerId) row("Offer", res.offer?.name ?? res.draft.offerId);
        row("HTML", res.draft.html ? `${res.draft.html.length} characters` : c.dim("not set"));
        info(c.dim(`  Send it: quolle campaigns send-draft ${res.id}`));
        return;
      }
      for (const [k, v] of Object.entries(res.stats ?? {})) {
        if (typeof v === "number" || typeof v === "string") row(k, String(v));
      }
      if (res.offer) row("Offer", `${res.offer.name}${res.offer.description ? c.dim(` · ${res.offer.description}`) : ""}`);
      if (res.revenue) {
        const r = res.revenue;
        const earned = r.revenue?.length ? r.revenue.map((x: any) => money(x.amount, x.currency)).join(" + ") : "nothing yet";
        row("Revenue", `${earned}${c.dim(` · ${r.purchases} order${r.purchases === 1 ? "" : "s"}, ${r.buyers} buyer${r.buyers === 1 ? "" : "s"}, ${r.conversionRate}% of delivered`)}`);
        if (r.purchases) info(c.dim(`  ${r.byCode} by code, ${r.byClick} by a click in the ${r.windowDays} days before${r.refunded ? `, ${r.refunded} refunded` : ""}. quolle purchases ls --campaign ${res.id}`));
      }
      return;
    }
    case "draft": {
      // Every field optional: fill the rest in later with `campaigns edit`.
      const res = await ctx.client().request<any>({
        method: "POST",
        path: "/v1/broadcasts/drafts",
        body: draftBody(ctx),
        headers: { "Idempotency-Key": flag(ctx, "idempotency-key") ?? `cli-${randomUUID()}` },
      });
      if (ctx.json) return printJson(res);
      ok(`Saved draft ${c.cyan(res.draft.id)}`);
      info(c.dim(`Change it with quolle campaigns edit ${res.draft.id} …, send it with quolle campaigns send-draft ${res.draft.id}`));
      return;
    }
    case "edit": {
      const id = arg(ctx, 1, `quolle campaigns edit <id> ${DRAFT_FIELDS} [--clear segment,topic,…]`);
      const body = draftBody(ctx);
      if (!Object.keys(body).length) usage(`quolle campaigns edit <id> ${DRAFT_FIELDS} [--clear segment,topic,…]`);
      const res = await ctx.client().request<any>({ method: "PATCH", path: `/v1/broadcasts/${enc(id)}`, body });
      if (ctx.json) return printJson(res);
      ok(`Updated draft ${c.cyan(short(id))}: ${Object.keys(body).join(", ")}`);
      return;
    }
    case "send-draft": {
      const id = arg(ctx, 1, "quolle campaigns send-draft <id> [--schedule <iso>] [--yes]");
      const client = ctx.client();
      const cur = await client.request<any>({ path: `/v1/broadcasts/${enc(id)}` });
      const d = cur?.draft;
      if (cur?.status !== "draft" || !d) usage(`Campaign ${short(id)} is ${cur?.status ?? "not found"}, not a draft.`);
      const missing = [!d.listId && "--list", !d.fromAddress && "--from", !d.subject && "--subject", !d.html && "--html"].filter(Boolean);
      if (missing.length) usage(`The draft has no ${missing.join(", ")} yet. Add it with quolle campaigns edit ${short(id)} ${missing.join(" … ")} …`);
      const audience = await client.request<any>({
        method: "POST",
        path: "/v1/broadcasts/preview",
        body: { listId: d.listId, ...(d.topicId ? { topicId: d.topicId } : {}), ...(d.segmentId ? { segmentId: d.segmentId } : {}) },
      });
      const schedule = flag(ctx, "schedule");
      if (!(await confirm(ctx, `Send "${d.subject}" to ${audience.recipientCount} people ${schedule ? `at ${schedule}` : "now"}?`))) return;
      // The API runs the same checks as campaigns send, and refuses with what's wrong.
      const res = await client.request<any>({
        method: "POST",
        path: `/v1/broadcasts/${enc(id)}/send`,
        body: schedule ? { scheduledAt: schedule } : {},
        headers: { "Idempotency-Key": flag(ctx, "idempotency-key") ?? `cli-${randomUUID()}` },
      });
      if (ctx.json) return printJson(res);
      if (res.status === "scheduled") ok(`Scheduled ${c.cyan(res.id)} for ${res.scheduledAt} (about ${res.estimatedRecipients} recipients)`);
      else ok(`Sending ${c.cyan(res.id)} to ${res.recipientCount} recipients`);
      return;
    }
    case "duplicate":
    case "copy": {
      const id = arg(ctx, 1, "quolle campaigns duplicate <id>");
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/broadcasts/${enc(id)}/duplicate` });
      if (ctx.json) return printJson(res);
      ok(`Copied to a new draft — id ${c.cyan(res.draft.id)}`);
      return;
    }
    case "delete":
    case "rm": {
      const id = arg(ctx, 1, "quolle campaigns delete <draft-id> [--yes]");
      if (!(await confirm(ctx, `Delete draft ${c.cyan(short(id))}?`))) return;
      const res = await ctx.client().request<any>({ method: "DELETE", path: `/v1/broadcasts/${enc(id)}` });
      if (ctx.json) return printJson(res);
      ok("Draft deleted.");
      return;
    }
    case "preview": {
      const line = "quolle campaigns preview --list <id> [--segment <id>] [--topic <id>]";
      const body: Record<string, unknown> = { listId: required(ctx, "list", line) };
      if (flag(ctx, "segment")) body.segmentId = flag(ctx, "segment");
      if (flag(ctx, "topic")) body.topicId = flag(ctx, "topic");
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/broadcasts/preview", body });
      if (ctx.json) return printJson(res);
      ok(`Would reach ${c.bold(String(res.recipientCount))} people`);
      if (res.sample?.length) info(c.dim(`  e.g. ${res.sample.join(", ")}`));
      if (res.note) info(c.dim(`  ${res.note}`));
      return;
    }
    case "test": {
      const line = `${SEND.replace("campaigns send", "campaigns test")} --to <addr>`;
      const body = { ...(await message(ctx, line)).body, to: required(ctx, "to", line) };
      const res = await ctx.client().request<any>({ method: "POST", path: "/v1/broadcasts/test", body });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "Test sent.");
      return;
    }
    case "send": {
      const { body, templateId } = await message(ctx, SEND);
      const schedule = flag(ctx, "schedule");
      if (schedule) body.scheduledAt = schedule;
      const client = ctx.client();

      // Check it, and say how many it reaches, before anything goes out.
      const check = await client.request<any>({ method: "POST", path: "/v1/broadcasts/preflight", body });
      for (const issue of check?.issues ?? []) {
        const mark = issue.severity === "blocking" ? c.red("✗") : c.yellow("!");
        info(`${mark} ${issue.message}${issue.fix ? c.dim(` — ${issue.fix}`) : ""}`);
      }
      if (check && check.ok === false) usage("Fix the blocking issues above, then send again.");
      const audience = await client.request<any>({
        method: "POST",
        path: "/v1/broadcasts/preview",
        body: { listId: body.listId, ...(body.topicId ? { topicId: body.topicId } : {}), ...(body.segmentId ? { segmentId: body.segmentId } : {}) },
      });
      const when = schedule ? `at ${schedule}` : "now";
      if (!(await confirm(ctx, `Send "${body.subject}" to ${audience.recipientCount} people ${when}?`))) return;

      // One key per invocation: a retried request can't send the campaign twice.
      const res = await client.request<any>({
        method: "POST",
        path: "/v1/broadcasts",
        // Which template it came from, recorded for its report; checked and
        // previewed without it, since that changes nothing about the message.
        body: templateId ? { ...body, templateId } : body,
        headers: { "Idempotency-Key": flag(ctx, "idempotency-key") ?? `cli-${randomUUID()}` },
      });
      if (ctx.json) return printJson(res);
      if (res.status === "scheduled") ok(`Scheduled ${c.cyan(res.id)} for ${res.scheduledAt} (about ${res.estimatedRecipients} recipients)`);
      else ok(`Sending ${c.cyan(res.id)} to ${res.recipientCount} recipients`);
      return;
    }
    case "cancel": {
      const id = arg(ctx, 1, "quolle campaigns cancel <id>");
      if (!(await confirm(ctx, `Cancel campaign ${c.cyan(short(id))}?`))) return;
      const res = await ctx.client().request<any>({ method: "POST", path: `/v1/broadcasts/${enc(id)}/cancel` });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "Campaign cancelled.");
      return;
    }
    case "resume": {
      const id = arg(ctx, 1, "quolle campaigns resume <id> [--yes]");
      const client = ctx.client();
      const cur = await client.request<any>({ path: `/v1/broadcasts/${enc(id)}` });
      if (cur?.status !== "held") usage(`Campaign ${short(id)} is ${cur?.status ?? "not found"}, not held.`);
      if (cur.hold && !cur.hold.resumable) {
        usage(`Quolle stopped this campaign${cur.hold.message ? `: ${cur.hold.message}` : ""}. Contact support@quolle.com to resume it, or cancel it.`);
      }
      if (!(await confirm(ctx, `Resume ${c.cyan(short(id))} and send the rest of it?`))) return;
      // The API checks the plan, limits and domain again, and says what's
      // still in the way if one stands.
      const res = await client.request<any>({ method: "POST", path: `/v1/broadcasts/${enc(id)}/resume` });
      if (ctx.json) return printJson(res);
      ok(res?.message ?? "Campaign resumed.");
      return;
    }
    case "links": {
      const id = arg(ctx, 1, "quolle campaigns links <id>");
      const res = await ctx.client().request<any>({ path: `/v1/broadcasts/${enc(id)}/links` });
      if (ctx.json) return printJson(res);
      if (!res?.links?.length) {
        info(c.dim("No clicks recorded per link for this campaign."));
        return;
      }
      table(
        res.links.map((l: any) => ({
          link: truncate(l.label ?? "—", 32),
          url: truncate(String(l.url).replace(/^https?:\/\//, ""), 40),
          people: String(l.people),
          clicks: String(l.clicks),
        })),
        ["link", "url", "people", "clicks"],
      );
      return;
    }
    case "report": {
      const id = arg(ctx, 1, "quolle campaigns report <id> [--format pdf|xlsx] [--tz <IANA zone>] [--out file]");
      const format = flag(ctx, "format") ?? "pdf";
      if (format !== "pdf" && format !== "xlsx") usage("--format is pdf or xlsx");
      const tz = flag(ctx, "tz") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const bytes = await ctx.client().request<Uint8Array>({
        path: `/v1/broadcasts/${enc(id)}/report`,
        query: { format, tz },
        responseType: "bytes",
      });
      const out = flag(ctx, "out") ?? `campaign-${short(id)}-report.${format}`;
      writeFileSync(out, bytes);
      ok(`Wrote the report to ${c.cyan(out)} (${Math.max(1, Math.round(bytes.length / 1024))} KB)`);
      return;
    }
    case "export": {
      const id = arg(ctx, 1, "quolle campaigns export <id> [--filter not_opened|clicked|bounced|…] [--out file.csv]");
      const csv = await ctx.client().request<string>({
        path: `/v1/broadcasts/${enc(id)}/recipients/export`,
        query: { filter: flag(ctx, "filter") },
        responseType: "text",
      });
      const out = flag(ctx, "out");
      if (!out) {
        process.stdout.write(csv);
        return;
      }
      writeFileSync(out, csv);
      ok(`Wrote ${Math.max(0, csv.trim().split("\n").length - 1)} recipient(s) to ${c.cyan(out)}`);
      return;
    }
    case "usage": {
      const res = await ctx.client().request<any>({ path: "/v1/broadcasts/plan/usage" });
      if (ctx.json) return printJson(res);
      row("Plan", res.plan?.name ?? c.dim("none"));
      row("Contacts", `${res.contacts}${res.contactLimit ? ` / ${res.contactLimit}` : ""}`);
      row("Sent", `${res.sentThisMonth}${res.monthlySendLimit ? ` / ${res.monthlySendLimit}` : ""} this period`);
      if (res.paused) warn(`Campaign sending is paused: ${res.pausedReason ?? ""}`);
      return;
    }
    default:
      usage("quolle campaigns <ls|get|preview|test|send|cancel|resume|export|links|report|usage|draft|edit|send-draft|duplicate|delete>");
  }
}
