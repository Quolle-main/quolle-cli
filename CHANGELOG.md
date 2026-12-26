# Changelog

All notable changes to this package. Versions follow [Semantic Versioning](https://semver.org).

## 1.4.0 — 2026-12-26

### Added
- `quolle offers ls|get|new|edit|withdraw|restore|upload|codes|check|redeem`: coupon offers that give every campaign recipient their own code. `new --codes-file` and `upload` read one code per line or comma-separated, and send files over 10,000 codes in batches. `check` exits 1 when a code can't be used.
- `quolle purchases ls|get|add|refund`: record orders and see which campaign earned each.
- `--offer <id>` on `campaigns send`, `test`, `draft` and `edit` (`--clear offer` removes it), with a warning when the message has no `{{offerCode}}`. `campaigns get` shows the offer and the revenue.

## 1.3.0 — 2026-12-25

### Added
- `quolle send`: `--cc` and `--bcc` (repeatable), several `--reply-to` addresses (comma-separated, up to 10), `--header "Name: value"` (repeatable, up to 12) and `--topic`.
- `quolle emails reschedule <id> <iso8601>`, `quolle emails attachments <id>` and `quolle emails share <id> [--hours N]`.
- Campaign drafts: `quolle campaigns draft`, `edit` (with `--clear` to empty fields), `send-draft` (counts the audience and asks first; says what an incomplete draft is missing), `duplicate` and `delete`. `get` shows a draft's saved content; `ls` pages with `--limit` and `--after`.
- Account-wide contacts, by id or email address: `quolle contacts all`, `get`, `new`, `update` (`--set`, `--unset`, `--unsubscribe`), `delete`, `join`, `leave` and `segments`. `quolle contacts fields` (typed fields) and `quolle contacts imports` (CSV import history). `contacts ls` takes `--after`.
- `quolle keys ls` and `quolle keys rename <id> <name>`.
- `quolle requests [--status 4xx] [--method POST] [--key <id>]` and `quolle requests get <id>`: requests made with your API keys in the last 30 days.
- `quolle templates publish` and `quolle templates duplicate`; `templates ls` marks drafts.
- `quolle suppressions add` and `rm` take several addresses, or `--file`, 100 per request.
- `quolle domains records <id> --check`: each record's DNS status and the value found.

## 1.2.0 — 2026-12-24

### Added
- `quolle campaigns resume <id>`: send the rest of a held campaign your account stopped part-way (an unpaid or lapsed plan, a plan limit, a sending domain that stopped verifying). Asks first; `--yes` in scripts. A campaign Quolle held says to contact support instead.
- `ls` and `get` show why a campaign is held, or why a due scheduled one is waiting.
- `quolle campaigns links <id>`: which links readers clicked. `quolle campaigns report <id> [--format pdf|xlsx] [--tz zone] [--out file]`: download the report, in your time zone by default.
- `quolle campaigns send|test --template <id>`: take the subject and HTML from a saved template (your own `--subject`/`--html` win), warn about merge tags no contact has, and record the template on the campaign.

## 1.1.1 — 2026-12-22

### Fixed
- `quolle contacts add` printed `[object Object]` for a likely mistyped address; it now prints the suggestion ("Did you mean bo@gmail.com?"). For an address already on the list it says so and that nothing changed, instead of "now also on this list".

## 1.1.0 — 2026-12-22

The CLI now covers contacts, campaigns, automations and templates, not just sending and domains.

### Added
- `quolle lists` (`ls`, `add`, `rm`) and `quolle contacts` (`ls`, `add`, `rm`, and `import` for CSV files with the required `--consent`).
- `quolle campaigns`: `ls`, `get`, `preview`, `test`, `send`, `cancel`, `export` (CSV to stdout or `--out`), `usage`. `send` runs the pre-send check, shows how many people it reaches and asks before mailing; each run uses its own idempotency key.
- `quolle automations`: `ls`, `get`, `enable` (asks first), `disable`, `runs`.
- `quolle templates`: `ls`, `get` (`--out` to save the HTML), `push` (create, or update by slug), `rm`, `versions`.
- `quolle suppressions` (`ls`, `add`, `rm`), `quolle blocklist` (`ls`, `add`, `rm`), `quolle segments ls`, `quolle topics ls`.
- `--yes` skips confirmations; without a terminal, a command that needs one stops and asks for `--yes` instead of hanging.
- Tests: every command against a local stand-in for the API, run in CI and before each publish.

These need a full-access API key; a sending-only key gets `restricted_api_key`.

## 1.0.1 — 2026-10-29

- Published from GitHub Actions through npm Trusted Publishing, with a provenance attestation linking this version to the commit and workflow that built it. No code changes.

## 1.0.0 — 2026-10-29

First public release, as `@quolle/cli` (the command is still `quolle`).

- `quolle send`, `quolle emails`, `quolle domains`, and `login` / `logout` / `whoami` / `config` for storing a key.
- Rate limits are retried; quota limits (`daily_quota_exceeded`, `warmup_limit_exceeded`) and long `Retry-After`s are reported at once.
- Requires Node.js 20+.
