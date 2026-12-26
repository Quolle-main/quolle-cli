# Quolle CLI

Official command-line interface for the [Quolle](https://quolle.com) email API.
Send transactional email, manage sending domains, and inspect your logs without
leaving the terminal.

## Install

```bash
npm install -g @quolle/cli
```

Or run it without installing:

```bash
npx @quolle/cli --help
```

Requires Node.js 20+.

## Authenticate

Save your API key once — it's stored in `~/.quolle/config.json` (mode `600`):

```bash
quolle login          # paste your qle_… key when prompted
quolle whoami         # confirm which account the key belongs to
```

In CI, skip `login` and set the key in the environment instead:

```bash
export QUOLLE_API_KEY=qle_live_...
quolle send --from hi@mail.acme.com --to you@example.com --subject Hi --html "<p>Hi</p>"
```

Resolution order for the key and base URL: `--api-key` / `--base-url` flags →
`QUOLLE_API_KEY` / `QUOLLE_BASE_URL` env vars → stored config → default
(`https://api.quolle.com`).

## Send email

```bash
# Simplest
quolle send \
  --from "Acme <hi@mail.acme.com>" \
  --to customer@example.com \
  --subject "Welcome!" \
  --html "<h1>Thanks for signing up</h1>"

# Body from a file, multiple recipients
quolle send --from hi@mail.acme.com \
  --to a@example.com --to b@example.com \
  --subject "Announcement" --html-file ./newsletter.html

# Template with variables
quolle send --from hi@mail.acme.com --to customer@example.com \
  --template welcome-email --var firstName=Amaka --var planName=Starter

# Schedule for later + safe retries
quolle send --from hi@mail.acme.com --to customer@example.com \
  --subject "Your weekly digest" --html-file ./digest.html \
  --schedule 2026-12-25T09:00:00Z --idempotency-key digest_2026_w52

# Attach files (repeatable; up to 20, 10 MB total)
quolle send --from hi@mail.acme.com --to customer@example.com \
  --subject "Your invoice" --html "<p>Attached.</p>" \
  --attach ./invoice.pdf --attach ./terms.pdf

# Copies, several reply-to addresses, your own headers, a topic
quolle send --from hi@mail.acme.com --to customer@example.com \
  --cc accounts@example.com --bcc audit@acme.com \
  --reply-to support@acme.com,billing@acme.com \
  --header "X-Entity-Ref-ID: order-1042" --topic <topicId> \
  --subject "Your order" --html-file ./order.html
```

| Option | Description |
|---|---|
| `--from` | Sender address; supports `Name <addr>`. **Required.** |
| `--to` | Recipient; repeat or comma-separate for many. **Required.** |
| `--subject` | Subject line (required with `--html`). |
| `--html` / `--html-file` | HTML body, inline or from a file. |
| `--text` | Plain-text body. |
| `--template` | Saved template slug (instead of `--html`). |
| `--var key=value` | Template variable (repeatable). |
| `--cc` / `--bcc` | Copies; repeat or comma-separate. `--to`, `--cc` and `--bcc` together take at most 50. |
| `--reply-to` | Reply-To address; comma-separate for up to 10. |
| `--header "Name: value"` | One of your own email headers (repeatable, up to 12). |
| `--topic` | Skip contacts who opted out of this topic. |
| `--schedule` | ISO 8601 time to send later. |
| `--idempotency-key` | Safe-retry key — never sends twice. |

## Inspect email

```bash
quolle emails list --status delivered --limit 20
quolle emails list --recipient customer@example.com
quolle emails get em_abc123
quolle emails cancel em_abc123        # only while status == scheduled
quolle emails reschedule em_abc123 2027-01-05T09:00:00Z   # move it instead
quolle emails attachments em_abc123   # names, types and sizes it carried
quolle emails share em_abc123 --hours 24   # a view-only link (1-168 hours)
```

## Manage domains

```bash
quolle domains list
quolle domains add mail.acme.com      # prints the DNS records to add
quolle domains records dm_abc123      # show them again anytime
quolle domains records dm_abc123 --check   # look each one up now: ok, missing or wrong
quolle domains verify dm_abc123       # re-check DNS + verification status
quolle domains rm dm_abc123
```

## Contacts and lists

These, and everything below, need a full-access API key.

```bash
quolle lists ls
quolle lists add "Newsletter"
quolle contacts ls <listId> --page 2 --limit 100
quolle contacts add <listId> ada@example.com --first-name Ada
quolle contacts rm <listId> <contactId>

# Import a CSV. --consent says how these people agreed to hear from you, and is
# required: bought, rented or scraped lists can't be imported.
quolle contacts import <listId> customers.csv --consent customers --typos fix
#   consent: signup_form | customers | event | other_opt_in
#   typos:   skip (default) | fix (gamil.com -> gmail.com) | keep
quolle contacts imports               # each import and what came of it
quolle contacts imports get <importId>
```

A contact belongs to your account, once per address; lists group them. These commands take a contact's id or its email address:

```bash
quolle contacts all --email example.com --limit 100     # every contact; then --after <last id>
quolle contacts all --list <listId> --unsubscribed
quolle contacts get ada@example.com                     # its lists, fields and topic opt-outs
quolle contacts new grace@example.com --lists <listId>,<listId> --set plan=pro
quolle contacts update ada@example.com --set plan=team --unset trial --phone ""   # "" clears a field
quolle contacts update ada@example.com --unsubscribe
quolle contacts join ada@example.com <listId>
quolle contacts leave ada@example.com <listId>          # stays in your account
quolle contacts segments ada@example.com                # segments it matches now
quolle contacts delete ada@example.com                  # off every list; asks first

# Typed fields: once declared, values sent through the API must match the type
quolle contacts fields
quolle contacts fields add renewsOn --type date --description "Next renewal"
quolle contacts fields describe <fieldId> "Date the plan renews"
quolle contacts fields rm <fieldId>                     # contacts keep their values
```

## Campaigns

```bash
quolle campaigns ls
quolle campaigns preview --list <listId> --segment <segmentId>       # how many it would reach
quolle campaigns test --list <listId> --from news@mail.acme.com \
  --subject "December news" --html-file news.html --to me@acme.com
quolle campaigns send --list <listId> --from news@mail.acme.com \
  --subject "December news" --html-file news.html --schedule 2026-12-28T09:00:00Z
quolle campaigns send --list <listId> --from news@mail.acme.com --template <templateId>   # subject and HTML from a saved template
quolle campaigns get <id>
quolle campaigns links <id>                                            # what people clicked
quolle campaigns report <id> --format xlsx --out december.xlsx         # PDF by default, in your time zone
quolle campaigns export <id> --filter not_opened --out resend.csv
quolle campaigns cancel <id>
quolle campaigns resume <id>                                           # a held campaign your account stopped
quolle campaigns usage
```

### Drafts

```bash
quolle campaigns draft --name "February promo" --list <listId>   # every field optional
quolle campaigns edit <id> --from news@mail.acme.com --subject "February offers" --html-file feb.html
quolle campaigns edit <id> --clear segment,topic                # set fields back to empty
quolle campaigns get <id>                                       # what's saved so far
quolle campaigns send-draft <id> --schedule 2027-02-01T09:00:00Z   # counts the audience and asks first
quolle campaigns duplicate <id>                                 # any campaign, as a new draft
quolle campaigns delete <id>                                    # drafts only
```

`send-draft` says what the draft is still missing before it sends anything. `campaigns ls` pages with `--limit` and `--after`.

`send` runs the API's pre-send check first (an unverified From domain stops it), shows how many people the campaign will reach, and asks before mailing them. In a script, pass `--yes`; each run uses its own idempotency key, so a retried request can't send the campaign twice.

A campaign stopped part-way through is **held**, and `ls` and `get` say why. If your account stopped it (an unpaid or lapsed marketing plan, a plan limit, a sending domain that stopped verifying), deal with that and run `quolle campaigns resume <id>`: the API checks again and sends the rest, or says what's still in the way. A campaign Quolle held (spam complaints, bounces, a failed test batch) needs support to resume; `cancel` skips the rest.

## Offers and purchases

Give everyone in a campaign their own coupon code, record orders, and see what each campaign earned.

```bash
# Quolle makes a unique code per recipient (XMAS-7KQ2MP4D), or hand out your own
quolle offers new --name "Christmas gift" --kind generated --prefix XMAS \
  --description "15% off your next order" --expires 2026-12-31T23:59:59+01:00
quolle offers new --name "Free delivery" --kind uploaded --codes-file codes.txt
quolle offers upload <offerId> more-codes.csv      # one per line or comma-separated
quolle offers ls                                    # given, used and left for each
quolle offers codes <offerId> --status available

# Send it: each email shows the recipient's code where the message has {{offerCode}}
quolle campaigns send --list <listId> --from news@mail.acme.com --subject "A gift for you" \
  --html "<p>Your code: {{offerCode}}</p>" --offer <offerId>

# At a till or in a script
quolle offers check XMAS-7KQ2MP4D                   # exits 1 when it can't be used
quolle offers redeem XMAS-7KQ2MP4D --order 1001

# Orders: credited to the campaign whose code was used, else the last campaign clicked in the 7 days before
quolle purchases add --order 1001 --amount 15000 --email ada@example.com --code XMAS-7KQ2MP4D
quolle purchases ls --campaign <campaignId>
quolle purchases refund 1001
quolle campaigns get <campaignId>                   # shows the offer and revenue
```

`quolle offers withdraw <id>` stops an offer's codes working; `restore` brings them back.

## Automations and templates

```bash
quolle automations ls
quolle automations get <id>
quolle automations enable <id>        # asks first; turns the automation on
quolle automations disable <id>       # runs in progress finish
quolle automations runs <id> --status running

quolle templates ls
quolle templates push welcome.html --slug welcome --subject "Welcome, {{name}}"   # creates or updates
quolle templates get welcome --out welcome.html
quolle templates versions welcome
quolle templates rm welcome
quolle templates duplicate welcome --slug welcome-v2   # a draft copy to change safely
quolle templates publish welcome-v2                    # drafts can't be sent until published
```

`templates push` creates the template, or updates it (keeping the previous version) if the slug already exists, so a folder of `.html` files can be kept in sync from CI.

## Suppressions, blocklist, segments, topics

```bash
quolle suppressions ls --reason bounce
quolle suppressions add bounced@example.com
quolle suppressions rm bounced@example.com
quolle suppressions add a@example.com b@example.com    # several at once, or --file addresses.txt
quolle suppressions rm --file addresses.txt            # says which stayed, and why
quolle blocklist add competitor.example
quolle segments ls
quolle topics ls --all
```

## API keys and request logs

```bash
quolle keys ls
quolle keys rename <keyId> "web app (old)"              # the key itself is unchanged
quolle requests --status 4xx --limit 50                 # requests made with your keys, last 30 days
quolle requests --method POST --key <keyId> --after <id>
quolle requests get <requestId>                         # the error code and message returned
```

## Config

```bash
quolle config get                     # show stored settings (key is masked)
quolle config set base-url https://api.quolle.com
quolle config path                    # print the config file location
quolle logout                         # remove the stored key
```

## Global flags

| Flag | Description |
|---|---|
| `--json` | Print raw JSON instead of formatted output (great for scripting with `jq`). |
| `--api-key <key>` | Override the API key for one command. |
| `--base-url <url>` | Override the API base URL. |
| `--yes` | Skip the confirmation before sending a campaign, enabling an automation or deleting something. Needed when not running in a terminal. |
| `-h, --help` | Show help. |
| `-v, --version` | Show version. |

Set `NO_COLOR=1` to disable colored output.

## Scripting

Every command supports `--json`, so the CLI composes with `jq`:

```bash
quolle emails list --status bounced --json | jq -r '.data[].to'
quolle domains list --json | jq -r '.domains[] | select(.status!="verified") | .domain'
```

Commands exit non-zero on failure, so they're safe to use in shell scripts and CI.

## License

MIT
