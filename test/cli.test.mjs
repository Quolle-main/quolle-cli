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
