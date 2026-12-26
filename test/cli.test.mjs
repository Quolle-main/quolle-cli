// Runs the real `quolle` binary against a local stand-in for the API and
// checks the request each command makes and what it prints.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = new URL("../dist/index.js", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "quolle-cli-"));
let server, base;
let seen = [];
let routes = {};

before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const type = req.headers["content-type"] ?? "";
      seen.push({
        line: `${req.method} ${req.url}`,
        type,
        auth: req.headers.authorization,
        idem: req.headers["idempotency-key"],
        raw,
        body: type.startsWith("application/json") && raw.length ? JSON.parse(raw) : undefined,
      });
      const key = `${req.method} ${req.url.split("?")[0]}`;
      const [status, contentType, body] = routes[key] ?? [200, "application/json", "{}"];
      res.writeHead(status, { "content-type": contentType });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function quolle(...args) {
  seen = [];
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [BIN, ...args, "--base-url", base],
      { env: { ...process.env, QUOLLE_API_KEY: "qle_test", NO_COLOR: "1", HOME: dir }, cwd: dir },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
    );
  });
}

test("lists and contacts", async () => {
  routes = {
    "GET /v1/contacts/lists": [200, "application/json", { lists: [{ id: "l1", name: "Newsletter", contactCount: 3, doubleOptIn: true }] }],
    "POST /v1/contacts/l1": [201, "application/json", { id: "c1", email: "ada@acme.com", optInStatus: "pending" }],
    "GET /v1/contacts/l1": [200, "application/json", { contacts: [{ id: "c1", email: "ada@acme.com", optInStatus: "confirmed" }], pagination: { total: 1, page: 2, limit: 50, pages: 2 } }],
  };
  let r = await quolle("lists", "ls");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Newsletter\s+3\s+on/);

  r = await quolle("contacts", "add", "l1", "ada@acme.com", "--first-name", "Ada");
  assert.deepEqual(seen[0].body, { email: "ada@acme.com", firstName: "Ada" });
  assert.match(r.stdout, /Added ada@acme.com \(confirmation email sent\)/);

  r = await quolle("contacts", "ls", "l1", "--page", "2", "--limit", "50");
  assert.equal(seen[0].line, "GET /v1/contacts/l1?page=2&limit=50");
  assert.match(r.stdout, /Page 2 of 2 · 1 contact/);
});

test("contacts add reports a duplicate and a typo warning in words", async () => {
  routes = { "POST /v1/contacts/l1": [200, "application/json", { duplicate: true, contact: { id: "c1", email: "ada@acme.com" } }] };
  let r = await quolle("contacts", "add", "l1", "ada@acme.com");
  assert.match(r.stdout, /ada@acme.com is already on this list. Nothing changed./);
  routes = { "POST /v1/contacts/l1": [201, "application/json", { id: "c2", email: "bo@gamil.com", warning: { code: "possible_typo", message: "Did you mean bo@gmail.com?", suggestion: "bo@gmail.com", confidence: "certain" } }] };
  r = await quolle("contacts", "add", "l1", "bo@gamil.com");
  assert.match(r.stdout, /Added bo@gamil.com/);
  assert.match(r.stdout, /! Did you mean bo@gmail.com\?/);
  assert.doesNotMatch(r.stdout, /object Object/);
});

test("contacts import uploads the CSV as multipart, with consent", async () => {
  const csv = "email,first_name\na@acme.com,Ada\n";
  writeFileSync(join(dir, "customers.csv"), csv);
  routes = { "POST /v1/contacts/l1/import": [200, "application/json", { imported: 1, duplicates: 2, message: "Imported 1 contacts" }] };
  const r = await quolle("contacts", "import", "l1", join(dir, "customers.csv"), "--consent", "customers", "--typos", "fix");
  assert.equal(r.code, 0, r.stderr);
  const req = seen[0];
  assert.equal(req.line, "POST /v1/contacts/l1/import");
  assert.match(req.type, /^multipart\/form-data; boundary=/);
  // Parsed by the platform's own multipart parser, as a server would.
  const form = await new Response(req.raw, { headers: { "content-type": req.type } }).formData();
  assert.equal(form.get("consent"), "customers");
  assert.equal(form.get("typos"), "fix");
  assert.equal(form.get("file").name, "customers.csv");
  assert.equal(await form.get("file").text(), csv);
  assert.match(r.stdout, /Imported 1 contacts/);
  assert.match(r.stdout, /2 duplicates/);
});

test("contacts import refuses a missing or unknown consent before uploading", async () => {
  const r = await quolle("contacts", "import", "l1", join(dir, "customers.csv"), "--consent", "bought");
  assert.notEqual(r.code, 0);
  assert.equal(seen.length, 0);
  assert.match(r.stderr, /--consent <signup_form\|customers\|event\|other_opt_in>/);
});

test("campaigns send checks, counts, and needs a yes before mailing", async () => {
  writeFileSync(join(dir, "news.html"), "<p>News</p>");
  routes = {
    "POST /v1/broadcasts/preflight": [200, "application/json", { ok: true, issues: [{ severity: "warning", message: "No plain-text part", fix: "Add one" }] }],
    "POST /v1/broadcasts/preview": [200, "application/json", { recipientCount: 1234, sample: [] }],
    "POST /v1/broadcasts": [200, "application/json", { id: "b1", status: "scheduled", scheduledAt: "2027-01-05T09:00:00Z", estimatedRecipients: 1234 }],
  };
  const args = ["campaigns", "send", "--list", "l1", "--from", "news@mail.acme.com", "--subject", "News", "--html-file", join(dir, "news.html"), "--segment", "s1", "--schedule", "2027-01-05T09:00:00Z"];

  // Not interactive and no --yes: stops after the checks, sends nothing.
  let r = await quolle(...args);
  assert.notEqual(r.code, 0);
  assert.deepEqual(seen.map((s) => s.line), ["POST /v1/broadcasts/preflight", "POST /v1/broadcasts/preview"]);
  assert.match(r.stderr, /Send "News" to 1234 people at 2027-01-05T09:00:00Z\? Pass --yes/);

  r = await quolle(...args, "--yes");
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen.map((s) => s.line), ["POST /v1/broadcasts/preflight", "POST /v1/broadcasts/preview", "POST /v1/broadcasts"]);
  assert.deepEqual(seen[1].body, { listId: "l1", segmentId: "s1" });
  assert.deepEqual(seen[2].body, {
    listId: "l1", from: "news@mail.acme.com", subject: "News", html: "<p>News</p>", segmentId: "s1", scheduledAt: "2027-01-05T09:00:00Z",
  });
  assert.match(seen[2].idem, /^cli-[0-9a-f-]{36}$/);
  assert.match(r.stdout, /No plain-text part/);
  assert.match(r.stdout, /Scheduled b1/);
});

test("campaigns send stops on a blocking preflight issue", async () => {
  routes = { "POST /v1/broadcasts/preflight": [200, "application/json", { ok: false, issues: [{ severity: "blocking", message: "From domain not verified", fix: "Verify it" }] }] };
  const r = await quolle("campaigns", "send", "--list", "l1", "--from", "x@y.com", "--subject", "S", "--html", "<p/>", "--yes");
  assert.notEqual(r.code, 0);
  assert.deepEqual(seen.map((s) => s.line), ["POST /v1/broadcasts/preflight"]);
  assert.match(r.stdout, /From domain not verified/);
});

test("campaigns export writes the CSV", async () => {
  routes = { "GET /v1/broadcasts/b1/recipients/export": [200, "text/csv", "email,status\na@acme.com,delivered\nb@acme.com,delivered\n"] };
  const out = join(dir, "resend.csv");
  const r = await quolle("campaigns", "export", "b1", "--filter", "not_opened", "--out", out);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen[0].line, "GET /v1/broadcasts/b1/recipients/export?filter=not_opened");
  assert.equal(readFileSync(out, "utf8"), "email,status\na@acme.com,delivered\nb@acme.com,delivered\n");
  assert.match(r.stdout, /Wrote 2 recipient\(s\)/);
});

test("templates push creates a new slug and updates an existing one", async () => {
  writeFileSync(join(dir, "welcome.html"), "<p>Hi {{name}}</p>");
  routes = {
    "GET /v1/templates": [200, "application/json", { templates: [] }],
    "POST /v1/templates": [201, "application/json", { template: { id: "tp1", slug: "welcome" } }],
  };
  let r = await quolle("templates", "push", join(dir, "welcome.html"), "--slug", "welcome", "--subject", "Welcome, {{name}}");
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen[1].body, { slug: "welcome", name: "welcome", body: "<p>Hi {{name}}</p>", subject: "Welcome, {{name}}" });
  assert.match(r.stdout, /Created template welcome/);

  routes = {
    "GET /v1/templates": [200, "application/json", { templates: [{ id: "tp1", slug: "welcome" }] }],
    "PUT /v1/templates/tp1": [200, "application/json", { template: { id: "tp1", slug: "welcome" } }],
  };
  r = await quolle("templates", "push", join(dir, "welcome.html"), "--slug", "welcome", "--draft");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen[1].line, "PUT /v1/templates/tp1");
  assert.deepEqual(seen[1].body, { body: "<p>Hi {{name}}</p>", draft: true });
  assert.match(r.stdout, /Updated template welcome \(previous version kept\)/);
});

test("automations enable needs a yes; disable and runs don't", async () => {
  routes = {
    "POST /v1/automations/a1/enable": [200, "application/json", { name: "Welcome", status: "active", event: "user.signed_up" }],
    "POST /v1/automations/a1/disable": [200, "application/json", { message: "Disabled." }],
    "GET /v1/automations/a1/runs": [200, "application/json", { runs: [{ contactEmail: "a@acme.com", status: "running", currentStepKey: "wait" }] }],
  };
  let r = await quolle("automations", "enable", "a1");
  assert.notEqual(r.code, 0);
  assert.equal(seen.length, 0);
  r = await quolle("automations", "enable", "a1", "--yes");
  assert.match(r.stdout, /Starts when you send the event "user.signed_up"/);
  r = await quolle("automations", "disable", "a1");
  assert.equal(r.code, 0);
  r = await quolle("automations", "runs", "a1", "--status", "running");
  assert.equal(seen[0].line, "GET /v1/automations/a1/runs?status=running");
  assert.match(r.stdout, /a@acme.com\s+running\s+wait/);
});

test("suppressions, blocklist, segments and topics", async () => {
  routes = {
    "GET /v1/suppressions": [200, "application/json", { data: [{ email: "x@acme.com", reason: "bounce", removable: true }], nextCursor: "cur1" }],
    "GET /v1/topics": [200, "application/json", { topics: [{ id: "t1", name: "Offers", optedOut: 4 }] }],
  };
  let r = await quolle("suppressions", "ls", "--reason", "bounce");
  assert.equal(seen[0].line, "GET /v1/suppressions?reason=bounce");
  assert.match(r.stdout, /More: --cursor cur1/);
  await quolle("suppressions", "rm", "x+tag@acme.com");
  assert.equal(seen[0].line, "DELETE /v1/suppressions/x%2Btag%40acme.com");
  await quolle("blocklist", "add", "spamtrap.example");
  assert.deepEqual(seen[0].body, { pattern: "spamtrap.example" });
  await quolle("segments", "ls");
  assert.equal(seen[0].line, "GET /v1/segments");
  r = await quolle("topics", "ls", "--all");
  assert.equal(seen[0].line, "GET /v1/topics?includeArchived=true");
  assert.match(r.stdout, /Offers\s+4/);
});

test("API errors keep their code", async () => {
  routes = { "GET /v1/broadcasts/plan/usage": [403, "application/json", { code: "restricted_api_key", error: "This API key can only send email." }] };
  const r = await quolle("campaigns", "usage");
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /This API key can only send email/);
  assert.match(r.stderr, /HTTP 403 · restricted_api_key/);
});

test("campaigns resume sends the rest of a held campaign, after a yes", async () => {
  routes = {
    "GET /v1/broadcasts/b1": [200, "application/json", { id: "b1", status: "held", hold: { code: "subscription_past_due", message: "Unpaid", resumable: true } }],
    "POST /v1/broadcasts/b1/resume": [200, "application/json", { message: "Campaign resumed. 45,000 recipient(s) left to send.", remaining: 45000 }],
  };
  let r = await quolle("campaigns", "resume", "b1");
  assert.notEqual(r.code, 0);
  assert.deepEqual(seen.map((s) => s.line), ["GET /v1/broadcasts/b1"]);

  r = await quolle("campaigns", "resume", "b1", "--yes");
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen.map((s) => s.line), ["GET /v1/broadcasts/b1", "POST /v1/broadcasts/b1/resume"]);
  assert.match(r.stdout, /45,000 recipient\(s\) left to send/);
});

test("campaigns resume says what's still in the way, and points a Quolle hold to support", async () => {
  routes = {
    "GET /v1/broadcasts/b1": [200, "application/json", { id: "b1", status: "held", hold: { code: "subscription_past_due", message: "Unpaid", resumable: true } }],
    "POST /v1/broadcasts/b1/resume": [402, "application/json", { error: "Your Campaigns renewal payment didn't go through", code: "subscription_past_due" }],
  };
  let r = await quolle("campaigns", "resume", "b1", "--yes");
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /renewal payment didn't go through/);

  routes = { "GET /v1/broadcasts/b2": [200, "application/json", { id: "b2", status: "held", hold: { code: "account_paused", message: "Auto-paused: bounce rate 6.10%", resumable: false } }] };
  r = await quolle("campaigns", "resume", "b2", "--yes");
  assert.notEqual(r.code, 0);
  assert.deepEqual(seen.map((s) => s.line), ["GET /v1/broadcasts/b2"]);
  assert.match(r.stderr, /support@quolle\.com/);
});

test("campaigns ls and get say why a campaign is held or waiting", async () => {
  routes = {
    "GET /v1/broadcasts": [200, "application/json", { broadcasts: [
      { id: "b1", subject: "Jan", status: "held", hold: { code: "plan_limit_exceeded", message: "Limit", resumable: true } },
      { id: "b2", subject: "Feb", status: "scheduled", hold: { code: "subscription_past_due", message: "Unpaid", resumable: false } },
      { id: "b3", subject: "Mar", status: "held", hold: { code: "account_paused", message: "Bounces", resumable: false } },
    ] }],
    "GET /v1/broadcasts/b1": [200, "application/json", { id: "b1", subject: "Jan", status: "held", hold: { code: "plan_limit_exceeded", message: "Monthly limit reached", resumable: true }, sourceTemplate: { id: "t1", name: "Welcome", version: 3 } }],
  };
  let r = await quolle("campaigns", "ls");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /held \(you can resume\)/);
  assert.match(r.stdout, /scheduled \(waiting\)/);
  assert.match(r.stdout, /held \(by Quolle\)/);
  r = await quolle("campaigns", "get", "b1");
  assert.match(r.stdout, /Held\s+Monthly limit reached/);
  assert.match(r.stdout, /quolle campaigns resume b1/);
  assert.match(r.stdout, /Template\s+Welcome v3/);
});

test("campaigns report writes the file's bytes, in the given time zone", async () => {
  const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0x10]);
  routes = { "GET /v1/broadcasts/b1/report": [200, "application/pdf", pdf.toString("latin1")] };
  // The stand-in server writes strings as UTF-8; send the raw bytes instead.
  const write = server.listeners("request")[0];
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (req.url.startsWith("/v1/broadcasts/b1/report")) {
      seen.push({ line: `${req.method} ${req.url}` });
      res.writeHead(200, { "content-type": "application/pdf" });
      return res.end(pdf);
    }
    return write(req, res);
  });
  try {
    const out = join(dir, "report.xlsx");
    const r = await quolle("campaigns", "report", "b1", "--format", "xlsx", "--tz", "Europe/London", "--out", out);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(seen[0].line, "GET /v1/broadcasts/b1/report?format=xlsx&tz=Europe%2FLondon");
    assert.deepEqual(readFileSync(out), pdf);
  } finally {
    server.removeAllListeners("request");
    server.on("request", write);
  }
});

test("campaigns send --template takes the template's subject and HTML, and records it", async () => {
  routes = {
    "GET /v1/broadcasts/from-template/t1": [200, "application/json", { templateId: "t1", name: "Welcome", version: 3, draft: false, subject: "Welcome!", html: "<p>Hi {{firstName}}</p>", unknownFields: ["code"] }],
    "POST /v1/broadcasts/preflight": [200, "application/json", { ok: true, issues: [] }],
    "POST /v1/broadcasts/preview": [200, "application/json", { recipientCount: 10, sample: [] }],
    "POST /v1/broadcasts": [200, "application/json", { id: "b9", status: "sending", recipientCount: 10 }],
  };
  const r = await quolle("campaigns", "send", "--list", "l1", "--from", "news@mail.acme.com", "--template", "t1", "--yes");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen[0].line, "GET /v1/broadcasts/from-template/t1");
  assert.deepEqual(seen[1].body, { listId: "l1", from: "news@mail.acme.com", subject: "Welcome!", html: "<p>Hi {{firstName}}</p>" });
  assert.equal(seen[3].body.templateId, "t1");
  assert.match(r.stderr + r.stdout, /\{\{code\}\} isn't on your contacts/);
});

test("campaigns links lists what people clicked", async () => {
  routes = { "GET /v1/broadcasts/b1/links": [200, "application/json", { links: [{ url: "https://acme.com/loans", label: "Apply for a loan", people: 12, clicks: 15 }], people: 12, clicks: 15, since: null }] };
  const r = await quolle("campaigns", "links", "b1");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Apply for a loan/);
  assert.match(r.stdout, /acme\.com\/loans/);
});

test("send takes cc, bcc, several reply-to addresses, headers and a topic", async () => {
  routes = { "POST /v1/emails/send": [200, "application/json", { id: "e1" }] };
  const r = await quolle(
    "send", "--from", "hi@mail.acme.com", "--to", "ada@acme.com", "--subject", "Hi", "--html", "<p>Hi</p>",
    "--cc", "a@acme.com", "--cc", "b@acme.com", "--bcc", "audit@acme.com",
    "--reply-to", "s@acme.com,t@acme.com", "--header", "X-Ref: order-1", "--topic", "t1",
  );
  assert.equal(r.code, 0, r.stderr);
  const b = seen[0].body;
  assert.deepEqual(b.cc, ["a@acme.com", "b@acme.com"]);
  assert.equal(b.bcc, "audit@acme.com");
  assert.deepEqual(b.replyTo, ["s@acme.com", "t@acme.com"]);
  assert.deepEqual(b.headers, { "X-Ref": "order-1" });
  assert.equal(b.topicId, "t1");

  const bad = await quolle("send", "--from", "hi@mail.acme.com", "--to", "a@acme.com", "--subject", "x", "--html", "x", "--header", "nocolon");
  assert.notEqual(bad.code, 0);
  assert.equal(seen.length, 0);
});

test("emails reschedule, attachments and share", async () => {
  routes = {
    "PATCH /v1/emails/e1": [200, "application/json", { id: "e1", scheduledAt: "2027-01-05T09:00:00.000Z", status: "scheduled" }],
    "GET /v1/emails/e1/attachments": [200, "application/json", { emailId: "e1", attachments: [{ filename: "invoice.pdf", contentType: "application/pdf", size: 20480 }] }],
    "POST /v1/emails/e1/share": [200, "application/json", { url: "https://app.quolle.com/s/abc", expiresAt: "2027-01-01T00:00:00.000Z" }],
  };
  let r = await quolle("emails", "reschedule", "e1", "2027-01-05T09:00:00Z");
  assert.deepEqual(seen[0].body, { scheduledAt: "2027-01-05T09:00:00Z" });
  assert.match(r.stdout, /Moved e1 to 2027-01-05 09:00/);
  r = await quolle("emails", "attachments", "e1");
  assert.match(r.stdout, /invoice\.pdf\s+application\/pdf\s+20 KB/);
  r = await quolle("emails", "share", "e1", "--hours", "4");
  assert.deepEqual(seen[0].body, { expiresInHours: 4 });
  assert.match(r.stdout, /https:\/\/app\.quolle\.com\/s\/abc/);
  r = await quolle("emails", "share", "e1");
  assert.deepEqual(seen[0].body, {});
  r = await quolle("emails", "share", "e1", "--hours", "500");
  assert.notEqual(r.code, 0);
  assert.equal(seen.length, 0);
});

test("campaign drafts: save, edit, send after a yes, duplicate, delete", async () => {
  routes = {
    "POST /v1/broadcasts/drafts": [201, "application/json", { draft: { id: "d1" } }],
    "PATCH /v1/broadcasts/d1": [200, "application/json", { draft: { id: "d1" } }],
    "GET /v1/broadcasts/d1": [200, "application/json", { id: "d1", status: "draft", draft: { listId: "l1", fromAddress: "news@mail.acme.com", subject: "Feb", html: "<p>x</p>", segmentId: "s1" } }],
    "POST /v1/broadcasts/preview": [200, "application/json", { recipientCount: 120 }],
    "POST /v1/broadcasts/d1/send": [200, "application/json", { id: "d1", status: "sending", recipientCount: 120 }],
    "POST /v1/broadcasts/b9/duplicate": [201, "application/json", { draft: { id: "d2" } }],
    "DELETE /v1/broadcasts/d2": [200, "application/json", { id: "d2", deleted: true }],
  };
  let r = await quolle("campaigns", "draft", "--name", "February", "--list", "l1");
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen[0].body, { name: "February", listId: "l1" });
  assert.ok(seen[0].idem?.startsWith("cli-"));
  assert.match(r.stdout, /Saved draft d1/);

  r = await quolle("campaigns", "edit", "d1", "--subject", "Feb", "--clear", "segment,topic");
  assert.deepEqual(seen[0].body, { subject: "Feb", segmentId: null, topicId: null });

  r = await quolle("campaigns", "send-draft", "d1");
  assert.notEqual(r.code, 0);
  assert.deepEqual(seen.map((s) => s.line), ["GET /v1/broadcasts/d1", "POST /v1/broadcasts/preview"]);
  assert.deepEqual(seen[1].body, { listId: "l1", segmentId: "s1" });

  r = await quolle("campaigns", "send-draft", "d1", "--yes", "--schedule", "2027-01-05T09:00:00Z");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen[2].line, "POST /v1/broadcasts/d1/send");
  assert.deepEqual(seen[2].body, { scheduledAt: "2027-01-05T09:00:00Z" });
  assert.ok(seen[2].idem);

  r = await quolle("campaigns", "duplicate", "b9");
  assert.match(r.stdout, /new draft — id d2/);
  r = await quolle("campaigns", "delete", "d2", "--yes");
  assert.equal(seen[0].line, "DELETE /v1/broadcasts/d2");
});

test("campaigns send-draft names what an incomplete draft is missing, without sending", async () => {
  routes = { "GET /v1/broadcasts/d1": [200, "application/json", { id: "d1", status: "draft", draft: { listId: null, fromAddress: "a@b.com", subject: "", html: "" } }] };
  const r = await quolle("campaigns", "send-draft", "d1", "--yes");
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /no --list, --subject, --html yet/);
  assert.deepEqual(seen.map((s) => s.line), ["GET /v1/broadcasts/d1"]);
});

test("account-wide contacts by id or address", async () => {
  routes = {
    "GET /v1/contacts": [200, "application/json", { contacts: [{ id: "c1", email: "ada@acme.com" }], has_more: true }],
    "GET /v1/contacts/ada%40acme.com": [200, "application/json", { contact: { id: "c1", email: "ada@acme.com", firstName: "Ada", lists: [{ id: "l1", name: "Newsletter" }], optedOutOfTopics: [], metadata: { plan: "pro" } } }],
    "POST /v1/contacts": [201, "application/json", { id: "c2", email: "bo@acme.com" }],
    "PATCH /v1/contacts/c1": [200, "application/json", { contact: { id: "c1", email: "ada@acme.com" } }],
    "POST /v1/contacts/c1/lists/l2": [200, "application/json", { contactId: "c1", listId: "l2", added: true }],
    "DELETE /v1/contacts/c1/lists/l2": [200, "application/json", { contactId: "c1", listId: "l2", removed: true }],
    "GET /v1/contacts/c1/segments": [200, "application/json", { segments: [{ id: "s1", name: "Pro" }] }],
    "DELETE /v1/contacts/c1": [200, "application/json", { id: "c1", deleted: true }],
  };
  let r = await quolle("contacts", "all", "--email", "acme", "--subscribed", "--limit", "50");
  assert.equal(seen[0].line, "GET /v1/contacts?email=acme&unsubscribed=false&limit=50");
  assert.match(r.stdout, /More: --after c1/);
  r = await quolle("contacts", "get", "ada@acme.com");
  assert.match(r.stdout, /Lists\s+Newsletter/);
  assert.match(r.stdout, /plan\s+pro/);
  r = await quolle("contacts", "new", "bo@acme.com", "--lists", "l1,l2", "--set", "plan=pro", "--set", "seats=3");
  assert.deepEqual(seen[0].body, { email: "bo@acme.com", listIds: ["l1", "l2"], metadata: { plan: "pro", seats: 3 } });
  r = await quolle("contacts", "update", "c1", "--phone", "", "--set", "plan=team", "--unset", "trial", "--unsubscribe");
  assert.deepEqual(seen[0].body, { phone: null, metadata: { plan: "team", trial: null }, unsubscribed: true });
  r = await quolle("contacts", "join", "c1", "l2");
  assert.match(r.stdout, /Added to the list/);
  r = await quolle("contacts", "leave", "c1", "l2");
  assert.match(r.stdout, /stays in your account/);
  r = await quolle("contacts", "segments", "c1");
  assert.match(r.stdout, /Pro/);
  r = await quolle("contacts", "delete", "c1");
  assert.notEqual(r.code, 0);
  assert.equal(seen.length, 0);
  r = await quolle("contacts", "delete", "c1", "--yes");
  assert.equal(seen[0].line, "DELETE /v1/contacts/c1");
});

test("contact fields and imports", async () => {
  routes = {
    "GET /v1/contacts/properties": [200, "application/json", { properties: [{ id: "p1", key: "plan", type: "string", description: null }] }],
    "POST /v1/contacts/properties": [201, "application/json", { property: { id: "p2" } }],
    "PATCH /v1/contacts/properties/p1": [200, "application/json", { property: { id: "p1" } }],
    "DELETE /v1/contacts/properties/p1": [200, "application/json", { id: "p1", deleted: true }],
    "GET /v1/contacts/imports": [200, "application/json", { imports: [{ id: "i1", status: "completed", imported: 40, updated: 2, skipped: 1, createdAt: "2026-12-20T10:00:00Z" }], has_more: false }],
    "GET /v1/contacts/imports/i1": [200, "application/json", { import: { id: "i1", status: "completed", listId: "l1", imported: 40, updated: 2, duplicates: 0, skipped: 1, summary: { message: "40 imported" } } }],
  };
  let r = await quolle("contacts", "fields");
  assert.match(r.stdout, /plan\s+string/);
  r = await quolle("contacts", "fields", "add", "renewsOn", "--type", "date", "--description", "Next renewal");
  assert.deepEqual(seen[0].body, { key: "renewsOn", type: "date", description: "Next renewal" });
  r = await quolle("contacts", "fields", "add", "x", "--type", "text");
  assert.notEqual(r.code, 0);
  r = await quolle("contacts", "fields", "describe", "p1", "");
  assert.deepEqual(seen[0].body, { description: null });
  r = await quolle("contacts", "fields", "rm", "p1", "--yes");
  assert.equal(seen[0].line, "DELETE /v1/contacts/properties/p1");
  r = await quolle("contacts", "imports", "--limit", "5");
  assert.equal(seen[0].line, "GET /v1/contacts/imports?limit=5");
  assert.match(r.stdout, /completed\s+40\s+2\s+1/);
  r = await quolle("contacts", "imports", "get", "i1");
  assert.match(r.stdout, /40 imported/);
});

test("keys, requests, template publish and duplicate, bulk suppressions, domain DNS check", async () => {
  routes = {
    "GET /v1/keys": [200, "application/json", { keys: [{ id: "k1", name: "web", preview: "qle_ab…", scope: "sending" }] }],
    "PATCH /v1/keys/k1": [200, "application/json", { id: "k1", name: "web app (old)" }],
    "GET /v1/request-logs": [200, "application/json", { data: [{ id: "r1", method: "POST", path: "/v1/emails/send", status: 422, durationMs: 12, errorCode: "validation_error", createdAt: "2026-12-24T10:00:00Z" }], has_more: true }],
    "GET /v1/request-logs/r1": [200, "application/json", { log: { id: "r1", method: "POST", path: "/v1/emails/send", status: 422, durationMs: 12, errorCode: "validation_error", errorMessage: "subject is required", createdAt: "2026-12-24T10:00:00Z" } }],
    "GET /v1/templates": [200, "application/json", { templates: [{ id: "t1", slug: "welcome", draft: true }] }],
    "GET /v1/templates/t1": [200, "application/json", { template: { id: "t1", slug: "welcome", draft: true } }],
    "POST /v1/templates/t1/publish": [200, "application/json", { template: { id: "t1" } }],
    "POST /v1/templates/t1/duplicate": [201, "application/json", { template: { id: "t2", slug: "welcome-copy" } }],
    "POST /v1/suppressions/batch": [201, "application/json", { suppressed: 2, data: [] }],
    "POST /v1/suppressions/batch/remove": [200, "application/json", { removed: ["a@x.com"], failed: [{ email: "b@x.com", code: "complaint", error: "They marked your mail as spam" }] }],
    "GET /v1/domains/d1/records": [200, "application/json", { dnsRecords: [{ type: "TXT", name: "x", value: "v=spf1", status: "wrong", found: ["v=spf1 -all"] }], allPublished: false }],
  };
  let r = await quolle("keys", "rename", "k1", "web", "app", "(old)");
  assert.deepEqual(seen[0].body, { name: "web app (old)" });
  r = await quolle("requests", "--status", "4xx", "--method", "post", "--key", "k1");
  assert.equal(seen[0].line, "GET /v1/request-logs?status=4xx&method=POST&apiKeyId=k1");
  assert.match(r.stdout, /POST \/v1\/emails\/send\s+422/);
  assert.match(r.stdout, /More: --after r1/);
  r = await quolle("requests", "get", "r1");
  assert.match(r.stdout, /validation_error: subject is required/);
  r = await quolle("templates", "publish", "welcome");
  assert.equal(seen.at(-1).line, "POST /v1/templates/t1/publish");
  r = await quolle("templates", "duplicate", "welcome");
  assert.deepEqual(seen.at(-1).body, {});
  assert.match(r.stdout, /welcome-copy/);

  writeFileSync(join(dir, "addrs.txt"), "a@x.com\nb@x.com\nA@x.com\n");
  r = await quolle("suppressions", "add", "--file", "addrs.txt", "--yes");
  assert.deepEqual(seen[0].body, { emails: ["a@x.com", "b@x.com"] });
  r = await quolle("suppressions", "rm", "a@x.com", "b@x.com", "--yes");
  assert.equal(seen[0].line, "POST /v1/suppressions/batch/remove");
  assert.match(r.stderr + r.stdout, /b@x.com\s+They marked your mail as spam/);

  r = await quolle("domains", "records", "d1", "--check");
  assert.equal(seen[0].line, "GET /v1/domains/d1/records?check=true");
  assert.match(r.stdout, /wrong\s+v=spf1 -all/);
});

test("offers: list, create with a codes file, upload, check, redeem after a yes, withdraw", async () => {
  const offer = { id: "of_1", name: "Free delivery", description: null, kind: "uploaded", prefix: null, expiresAt: null, archived: false, codes: { total: 3, assigned: 1, redeemed: 1, available: 2 } };
  routes = {
    "GET /v1/offers": [200, "application/json", { data: [offer, { ...offer, id: "of_2", name: "Xmas", kind: "generated", codes: { total: 0, assigned: 0, redeemed: 0, available: null } }] }],
    "POST /v1/offers": [201, "application/json", { offer, upload: { added: 2, duplicates: 1, invalid: [] } }],
    "POST /v1/offers/of_1/codes": [200, "application/json", { upload: { added: 1, duplicates: 0, invalid: ["!"] }, offer }],
    "GET /v1/offers/codes/SHIP-1": [200, "application/json", { code: { code: "SHIP-1", valid: false, reason: "redeemed", orderId: "1001", email: "ada@acme.com", offer: { id: "of_1", name: "Free delivery", description: null, expiresAt: null } } }],
    "POST /v1/offers/codes/SHIP-2/redeem": [200, "application/json", { code: { code: "SHIP-2", valid: false, reason: "redeemed", orderId: "1002", offer: {} } }],
    "PATCH /v1/offers/of_1": [200, "application/json", { offer: { ...offer, archived: true } }],
  };
  let r = await quolle("offers", "ls", "--all");
  assert.equal(seen[0].line, "GET /v1/offers?includeArchived=true");
  assert.match(r.stdout, /Free delivery\s+your codes\s+1\s+1\s+2/);
  assert.match(r.stdout, /Xmas\s+Quolle codes\s+0\s+0\s+unlimited/);

  writeFileSync(join(dir, "codes.csv"), "code\nSHIP-1\nSHIP-2\r\nSHIP-2\n\nSHIP-3\n");
  r = await quolle("offers", "new", "--name", "Free delivery", "--kind", "uploaded", "--codes-file", "codes.csv", "--expires", "2026-12-31T23:59:59Z");
  assert.deepEqual(seen[0].body, { name: "Free delivery", kind: "uploaded", expiresAt: "2026-12-31T23:59:59Z", codes: ["SHIP-1", "SHIP-2", "SHIP-3"] });
  assert.match(r.stdout, /Created offer of_1/);
  assert.match(r.stdout, /Added 2 codes/);
  assert.match(r.stderr, /1 were already in your account/);

  r = await quolle("offers", "new", "--name", "X", "--kind", "generated", "--codes-file", "codes.csv");
  assert.equal(r.code, 1);
  assert.equal(seen.length, 0);

  writeFileSync(join(dir, "more.txt"), "SHIP-4, !");
  r = await quolle("offers", "upload", "of_1", "more.txt");
  assert.deepEqual(seen[0].body, { codes: ["SHIP-4", "!"] });
  assert.match(r.stdout, /Added 1 code\b/);
  assert.match(r.stderr, /Not usable.*!/);

  r = await quolle("offers", "check", "SHIP-1");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /SHIP-1 can't be used: already used on order 1001/);

  r = await quolle("offers", "redeem", "SHIP-2", "--order", "1002");
  assert.equal(r.code, 1);
  assert.equal(seen.length, 0, "not without --yes when not interactive");
  r = await quolle("offers", "redeem", "SHIP-2", "--order", "1002", "--yes");
  assert.deepEqual(seen[0].body, { orderId: "1002" });
  assert.match(r.stdout, /SHIP-2 marked used \(order 1002\)/);

  r = await quolle("offers", "withdraw", "of_1", "--yes");
  assert.deepEqual(seen[0].body, { archived: true });
  assert.match(r.stdout, /Offer withdrawn/);

  r = await quolle("offers", "edit", "of_1", "--name", "Free shipping", "--clear", "expires");
  assert.deepEqual(seen[0].body, { name: "Free shipping", expiresAt: null });
});

test("purchases: add, a repeat, list, refund after a yes", async () => {
  const p = { id: "p1", orderId: "1001", email: "ada@acme.com", amount: 15000, currency: "NGN", source: "api", occurredAt: "2026-12-26T10:00:00Z", refundedAt: null, campaignId: "bc_1234567890", attributedBy: "code" };
  routes = {
    "POST /v1/purchases": [201, "application/json", { purchase: p, duplicate: false }],
    "GET /v1/purchases": [200, "application/json", { data: [p], has_more: true }],
    "POST /v1/purchases/1001/refund": [200, "application/json", { purchase: { ...p, refundedAt: "2026-12-26T11:00:00Z" } }],
  };
  let r = await quolle("purchases", "add", "--order", "1001", "--amount", "15,000", "--email", "ada@acme.com", "--code", "XMAS-7KQ2MP4D");
  assert.deepEqual(seen[0].body, { orderId: "1001", amount: 15000, email: "ada@acme.com", code: "XMAS-7KQ2MP4D" });
  assert.match(r.stdout, /Recorded order 1001: ₦15,000\.00/);
  assert.match(r.stdout, /Credited to campaign bc_1234567890 \(its code was used\)/);

  routes["POST /v1/purchases"] = [200, "application/json", { purchase: p, duplicate: true }];
  r = await quolle("purchases", "add", "--order", "1001", "--amount", "15000", "--email", "ada@acme.com");
  assert.match(r.stdout, /already recorded\. Nothing changed/);

  r = await quolle("purchases", "add", "--order", "1001", "--amount", "15000");
  assert.equal(r.code, 1, "needs a buyer");

  r = await quolle("purchases", "ls", "--campaign", "bc_1", "--limit", "5");
  assert.equal(seen[0].line, "GET /v1/purchases?campaignId=bc_1&limit=5");
  assert.match(r.stdout, /1001\s+ada@acme.com\s+₦15,000\.00\s+bc_12345 by code/);
  assert.match(r.stdout, /More: --after p1/);

  r = await quolle("purchases", "refund", "1001", "--yes");
  assert.equal(seen[0].line, "POST /v1/purchases/1001/refund");
  assert.match(r.stdout, /Order 1001 marked refunded/);
});

test("campaigns take an offer and show what they earned", async () => {
  routes = {
    "POST /v1/broadcasts/preflight": [200, "application/json", { ok: true, issues: [] }],
    "POST /v1/broadcasts/preview": [200, "application/json", { recipientCount: 2 }],
    "POST /v1/broadcasts": [201, "application/json", { id: "bc_1", status: "sending", recipientCount: 2 }],
    "GET /v1/broadcasts/bc_1": [200, "application/json", {
      id: "bc_1", subject: "Gift", status: "sent", stats: { delivered: 2 },
      offer: { id: "of_1", name: "Xmas", description: "15% off", kind: "generated" },
      revenue: { purchases: 1, buyers: 1, revenue: [{ currency: "NGN", amount: 15000 }], byCode: 1, byClick: 0, refunded: 0, conversionRate: 50, windowDays: 7 },
    }],
  };
  let r = await quolle("campaigns", "send", "--list", "l1", "--from", "a@acme.com", "--subject", "Gift", "--html", "<p>Hi</p>", "--offer", "of_1", "--yes");
  assert.match(r.stderr, /no \{\{offerCode\}\}/);
  assert.equal(seen.at(-1).body.offerId, "of_1");

  r = await quolle("campaigns", "send", "--list", "l1", "--from", "a@acme.com", "--subject", "Gift", "--html", "<p>{{ offerCode }}</p>", "--offer", "of_1", "--yes");
  assert.doesNotMatch(r.stderr, /offerCode/);

  r = await quolle("campaigns", "get", "bc_1");
  assert.match(r.stdout, /Offer\s+Xmas · 15% off/);
  assert.match(r.stdout, /Revenue\s+₦15,000\.00 · 1 order, 1 buyer, 50% of delivered/);

  r = await quolle("campaigns", "edit", "bc_1", "--clear", "offer");
  assert.deepEqual(seen[0].body, { offerId: null });
});
