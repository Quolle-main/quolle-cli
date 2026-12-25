import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import type { Ctx } from "../index.js";
import { c, fail, info, ok, printJson } from "../output.js";

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** A repeatable flag, each value also comma-separated. */
function list(v: unknown): string[] {
  const vals = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  return vals.flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
}

// Minimal extension → MIME map (the CLI is dependency-free). Unknown → octet-stream.
const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".html": "text/html",
  ".json": "application/json",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ics": "text/calendar",
};

function readAttachment(path: string): { filename: string; content: string; contentType: string } {
  const buf = readFileSync(path);
  const name = basename(path);
  return {
    filename: name,
    content: buf.toString("base64"),
    contentType: MIME[extname(name).toLowerCase()] ?? "application/octet-stream",
  };
}

/** `quolle send` — send one email (transactional by default). */
export async function runSend(ctx: Ctx): Promise<void> {
  const f = ctx.flags;

  const from = str(f.from);
  const toFlag = f.to;
  const to = Array.isArray(toFlag)
    ? toFlag
    : typeof toFlag === "string"
      ? toFlag.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

  if (!from) return usage("--from is required");
  if (to.length === 0) return usage("--to is required (repeat --to or comma-separate)");

  // Body: html string, html from file, or a template slug.
  let html = str(f.html);
  const htmlFile = str(f["html-file"]);
  if (htmlFile) {
    try {
      html = readFileSync(htmlFile, "utf8");
    } catch (err) {
      fail(`Could not read --html-file: ${(err as Error).message}`);
      process.exit(1);
    }
  }
  const template = str(f.template);
  const subject = str(f.subject);
  const text = str(f.text);
  const replyTo = list(f["reply-to"]);
  const cc = list(f.cc);
  const bcc = list(f.bcc);
  const topicId = str(f.topic);
  if (to.length + cc.length + bcc.length > 50) return usage("--to, --cc and --bcc together take at most 50 addresses");

  // Headers: --header "Name: value" (repeatable).
  let headers: Record<string, string> | undefined;
  const headerFlag = f.header;
  if (headerFlag) {
    headers = {};
    for (const h of Array.isArray(headerFlag) ? headerFlag : [headerFlag as string]) {
      const colon = h.indexOf(":");
      if (colon < 1) return usage(`--header must be "Name: value" (got "${h}")`);
      headers[h.slice(0, colon).trim()] = h.slice(colon + 1).trim();
    }
  }
  const scheduledAt = str(f.schedule) ?? str(f["scheduled-at"]);
  const idempotencyKey = str(f["idempotency-key"]);
  const type = str(f.type);
  if (type && type !== "transactional" && type !== "marketing")
    return usage('--type must be "transactional" or "marketing"');

  if (!html && !template) return usage("provide --html, --html-file, or --template");
  if (html && template) return usage("use either --html/--html-file or --template, not both");
  if (html && !subject) return usage("--subject is required when sending html");

  // Template variables: --var key=value (repeatable).
  let variables: Record<string, string> | undefined;
  const varFlag = f.var;
  if (varFlag) {
    const pairs = Array.isArray(varFlag) ? varFlag : [varFlag as string];
    variables = {};
    for (const p of pairs) {
      const eq = p.indexOf("=");
      if (eq === -1) return usage(`--var must be key=value (got "${p}")`);
      variables[p.slice(0, eq)] = p.slice(eq + 1);
    }
  }

  // Attachments: --attach <path> (repeatable). Read + base64-encode each file.
  let attachments: Array<{ filename: string; content: string; contentType: string }> | undefined;
  const attachFlag = f.attach;
  if (attachFlag) {
    const paths = Array.isArray(attachFlag) ? attachFlag : [attachFlag as string];
    try {
      attachments = paths.map(readAttachment);
    } catch (err) {
      fail(`Could not read attachment: ${(err as Error).message}`);
      process.exit(1);
    }
  }

  const payload: Record<string, unknown> = {
    from,
    to: to.length === 1 ? to[0] : to,
  };
  if (subject) payload.subject = subject;
  if (html) payload.html = html;
  if (text) payload.text = text;
  if (template) payload.template = template;
  if (variables) payload.variables = variables;
  if (cc.length) payload.cc = cc.length === 1 ? cc[0] : cc;
  if (bcc.length) payload.bcc = bcc.length === 1 ? bcc[0] : bcc;
  if (replyTo.length) payload.replyTo = replyTo.length === 1 ? replyTo[0] : replyTo;
  if (headers) payload.headers = headers;
  if (topicId) payload.topicId = topicId;
  if (scheduledAt) payload.scheduledAt = scheduledAt;
  if (attachments) payload.attachments = attachments;
  if (type) payload.type = type;

  const client = ctx.client();
  const res = await client.request<any>({
    method: "POST",
    path: "/v1/emails/send",
    body: payload,
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
  });

  if (ctx.json) {
    printJson(res);
    return;
  }
  const id = res?.id ?? res?.email?.id ?? "(unknown id)";
  if (scheduledAt) ok(`Scheduled for ${c.cyan(scheduledAt)} — id ${c.cyan(id)}`);
  else ok(`Queued — id ${c.cyan(id)}`);
  info(c.dim(`Track it:  quolle emails get ${id}`));
}

function usage(msg: string): never {
  fail(msg);
  info("");
  info(`${c.bold("Usage")}: quolle send --from <addr> --to <addr> [--subject <s>] \\`);
  info(`         (--html <h> | --html-file <path> | --template <slug>)`);
  info("");
  info("Options:");
  info("  --from <addr>            Sender, e.g. \"Acme <hi@mail.acme.com>\"  (required)");
  info("  --to <addr>              Recipient; repeat or comma-separate for many  (required)");
  info("  --subject <text>         Subject line (required with --html)");
  info("  --html <markup>          HTML body");
  info("  --html-file <path>       Read the HTML body from a file");
  info("  --text <text>            Plain-text body");
  info("  --template <slug>        Saved template slug (instead of --html)");
  info("  --var key=value          Template variable (repeatable)");
  info("  --cc <addr>              Copy; repeat or comma-separate  (to + cc + bcc: 50 at most)");
  info("  --bcc <addr>             Blind copy; repeat or comma-separate");
  info("  --reply-to <addr>        Reply-To address; comma-separate for up to 10");
  info("  --header \"Name: value\"   Your own email header (repeatable, up to 12)");
  info("  --topic <id>             Skip contacts who opted out of this topic");
  info("  --attach <path>          Attach a file (repeatable; up to 20, 10 MB total)");
  info("  --schedule <iso8601>     Send later, e.g. 2026-12-25T09:00:00Z");
  info("  --type <stream>          transactional (default) or marketing (adds unsubscribe headers)");
  info("  --idempotency-key <key>  Safe-retry key (never sends twice)");
  process.exit(1);
}
