#!/usr/bin/env node
import { Client, QuolleCliError, VERSION } from "./client.js";
import { resolveAuth } from "./config.js";
import { c, fail } from "./output.js";
import { runConfig, runLogin, runLogout, runWhoami } from "./commands/config.js";
import { runSend } from "./commands/send.js";
import { runEmails } from "./commands/emails.js";
import { runDomains } from "./commands/domains.js";
import { runContacts, runLists } from "./commands/contacts.js";
import { runCampaigns } from "./commands/campaigns.js";
import { runAutomations } from "./commands/automations.js";
import { runTemplates } from "./commands/templates.js";
import { runBlocklist, runSegments, runSuppressions, runTopics } from "./commands/audience.js";
import { runKeys } from "./commands/keys.js";
import { runRequests } from "./commands/requests.js";
import { runOffers, runPurchases } from "./commands/commerce.js";

export interface Flags {
  [key: string]: string | string[] | boolean | undefined;
}

export interface Ctx {
  args: string[]; // positional args after the command/subcommand
  flags: Flags;
  json: boolean;
  /** Build an authenticated client, or exit with a helpful message if no key. */
  client(): Client;
  baseUrl: string;
}

const HELP = `${c.bold("quolle")} — command-line interface for the Quolle email API

${c.bold("USAGE")}
  quolle <command> [options]

${c.bold("COMMANDS")}
  send                    Send a transactional email
  emails get <id>         Show a single email's status
  emails cancel <id>      Cancel a scheduled email
  emails reschedule <id> <iso8601>
                          Move a scheduled email to another time
  emails attachments <id> What an email carried
  emails share <id>       A view-only link to the email as sent (--hours 1-168)
  emails list             List recent emails
  domains list            List sending domains
  domains add <domain>    Add a sending domain
  domains records <id>    Show the DNS records for a domain (--check: look them up now)
  domains verify <id>     Re-check a domain's DNS/verification status
  domains rm <id>         Remove a domain
  lists [ls|add|rm]       Contact lists
  contacts ls <listId>    Contacts on a list (also: add, rm, import)
  contacts all            Every contact in your account (--email, --list, --after)
  contacts [get|new|update|delete|join|leave|segments] <id|email>
                          One contact, by id or address
  contacts fields [ls|add|describe|rm]
                          Typed contact fields
  contacts imports [ls|get]
                          CSV imports and what came of them
  contacts import <listId> <file.csv> --consent <how>
                          Import a CSV (consent: signup_form, customers, event, other_opt_in)
  campaigns [ls|get|preview|test|send|cancel|resume|export|links|report|usage]
                          Campaigns; send previews and asks before mailing
  campaigns [draft|edit|send-draft|duplicate|delete]
                          Save a campaign as a draft, change it, send it later
  offers [ls|get|new|edit|withdraw|restore|upload|codes|check|redeem]
                          Coupon offers: a code for every campaign recipient
  purchases [ls|get|add|refund]
                          Orders, and which campaign earned each
  automations [ls|get|enable|disable|runs]
  templates [ls|get|push|rm|versions|publish|duplicate]
                          push creates or updates a template from an .html file
  suppressions [ls|add|rm]
                          add and rm take several addresses, or --file
  keys [ls|rename]        API keys
  requests [ls|get]       Requests made with your API keys (last 30 days)
  blocklist [ls|add|rm]
  segments ls · topics ls
  login                   Save your API key (${c.dim("qle_…")})
  logout                  Remove the saved API key
  whoami                  Show the account the current key belongs to
  config <get|set|path>   Manage stored settings

${c.bold("GLOBAL OPTIONS")}
  --api-key <key>   Override the API key for this command
  --base-url <url>  Override the API base URL (default https://api.quolle.com)
  --json            Print raw JSON instead of formatted output
  --yes             Skip the confirmation before sending, deleting or enabling
  -h, --help        Show help
  -v, --version     Show version

${c.bold("EXAMPLES")}
  quolle login
  quolle send --from "Acme <hi@mail.acme.com>" --to you@example.com \\
    --subject "Hello" --html "<h1>Hi</h1>"
  quolle send --from hi@mail.acme.com --to you@example.com \\
    --subject "Digest" --html-file ./email.html --schedule 2026-12-25T09:00:00Z
  quolle emails list --status delivered --limit 10
  quolle domains add mail.acme.com
  quolle contacts import <listId> customers.csv --consent customers
  quolle templates push welcome.html --slug welcome --subject "Welcome, {{name}}"
  quolle campaigns send --list <listId> --from news@mail.acme.com \\
    --subject "December news" --html-file ./news.html --schedule 2026-12-28T09:00:00Z
  quolle campaigns export <id> --filter not_opened --out resend.csv
  quolle offers new --name "Christmas gift" --kind generated --prefix XMAS
  quolle purchases add --order 1001 --amount 15000 --email ada@example.com --code XMAS-7KQ2MP4D

Set ${c.dim("QUOLLE_API_KEY")} in the environment to use the CLI in CI without ${c.dim("login")}.
`;

/** Parse argv into positional args and flags. Repeatable flags become arrays. */
function parseArgs(argv: string[]): { positional: string[]; flags: Flags } {
  const positional: string[] = [];
  const flags: Flags = {};
  const repeatable = new Set(["to", "cc", "bcc", "var", "attach", "header", "set", "unset"]);
  const booleans = new Set([
    "json", "help", "h", "version", "v", "yes", "y", "draft", "all",
    "check", "unsubscribe", "unsubscribed", "subscribed",
  ]);

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith("--") || /^-[a-z]$/i.test(tok)) {
      let key = tok.replace(/^--?/, "");
      let value: string | undefined;
      const eq = key.indexOf("=");
      if (eq !== -1) {
        value = key.slice(eq + 1);
        key = key.slice(0, eq);
      }
      if (booleans.has(key)) {
        flags[key] = true;
        continue;
      }
      if (value === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          value = next;
          i++;
        } else {
          flags[key] = true;
          continue;
        }
      }
      if (repeatable.has(key)) {
        const cur = flags[key];
        flags[key] = Array.isArray(cur) ? [...cur, value] : cur ? [cur as string, value] : [value];
      } else {
        flags[key] = value;
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));

  if (flags.version || flags.v) {
    console.log(VERSION);
    return;
  }

  const command = positional[0];
  const rest = positional.slice(1);

  if (!command || flags.help || flags.h) {
    if (!command) {
      console.log(HELP);
      return;
    }
  }

  const json = flags.json === true;
  const baseUrlFlag = typeof flags["base-url"] === "string" ? (flags["base-url"] as string) : undefined;
  const apiKeyFlag = typeof flags["api-key"] === "string" ? (flags["api-key"] as string) : undefined;
  const resolved = resolveAuth({ apiKey: apiKeyFlag, baseUrl: baseUrlFlag });

  const ctx: Ctx = {
    args: rest,
    flags,
    json,
    baseUrl: resolved.baseUrl,
    client() {
      if (!resolved.apiKey) {
        fail(
          `No API key found. Run ${c.cyan("quolle login")}, set ${c.dim("QUOLLE_API_KEY")}, or pass ${c.dim("--api-key")}.`,
        );
        process.exit(1);
      }
      return new Client(resolved.apiKey, resolved.baseUrl);
    },
  };

  try {
    switch (command) {
      case "send":
        await runSend(ctx);
        break;
      case "emails":
        await runEmails(ctx);
        break;
      case "domains":
        await runDomains(ctx);
        break;
      case "lists":
        await runLists(ctx);
        break;
      case "contacts":
        await runContacts(ctx);
        break;
      case "campaigns":
        await runCampaigns(ctx);
        break;
      case "automations":
        await runAutomations(ctx);
        break;
      case "templates":
        await runTemplates(ctx);
        break;
      case "suppressions":
        await runSuppressions(ctx);
        break;
      case "blocklist":
        await runBlocklist(ctx);
        break;
      case "segments":
        await runSegments(ctx);
        break;
      case "topics":
        await runTopics(ctx);
        break;
      case "offers":
        await runOffers(ctx);
        break;
      case "purchases":
        await runPurchases(ctx);
        break;
      case "keys":
        await runKeys(ctx);
        break;
      case "requests":
        await runRequests(ctx);
        break;
      case "login":
        await runLogin(ctx);
        break;
      case "logout":
        await runLogout();
        break;
      case "whoami":
        await runWhoami(ctx);
        break;
      case "config":
        await runConfig(ctx);
        break;
      case "help":
        console.log(HELP);
        break;
      default:
        fail(`Unknown command: ${command}`);
        console.log(`Run ${c.cyan("quolle --help")} to see available commands.`);
        process.exit(1);
    }
  } catch (err) {
    if (err instanceof QuolleCliError) {
      fail(err.message);
      if (json) console.error(JSON.stringify(err.data, null, 2));
      else if (err.statusCode)
        console.error(c.dim(`(HTTP ${err.statusCode}${err.code ? ` · ${err.code}` : ""})`));
      process.exit(1);
    }
    fail((err as Error).message);
    process.exit(1);
  }
}

main();
