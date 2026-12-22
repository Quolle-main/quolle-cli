# Changelog

All notable changes to this package. Versions follow [Semantic Versioning](https://semver.org).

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
