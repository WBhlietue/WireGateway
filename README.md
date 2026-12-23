# WireGateway

A Cloudflare Worker that is the single [wire.mn](https://wire.mn) payment gateway for all of our projects.

- Projects create payments with their own API key and get a wire.mn hosted checkout URL.
- wire.mn webhooks land on the gateway (`/webhooks/wire`), are verified (`WirePayment-Signature`, HMAC-SHA256), deduped, and applied.
- The gateway then POSTs a signed webhook (HMAC-SHA256 with the project's own secret) to the project, with retries.
- A small admin panel at `/admin` manages projects, keys, secrets, webhook URLs and shows payments.

Live: <https://wiretlg.atlas88.space> · Panel: <https://wiretlg.atlas88.space/admin> · Docs: <https://wiretlg.atlas88.space/docs> ([docs/API.md](docs/API.md))

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Routes, cron entry |
| `src/api.ts` | Public project API `/api/v1/payments` |
| `src/wireWebhook.ts` | Incoming wire.mn webhooks |
| `src/payments.ts` | Status changes, outgoing webhook delivery + retries, wire.mn re-sync |
| `src/admin.ts`, `src/pages.ts` | Admin login, admin JSON API, panel HTML/JS |
| `src/wire.ts` | wire.mn REST client |
| `migrations/` | D1 schema (tables prefixed `wg_`) |
| `scripts/register-wire-webhook.mjs` | Registers the gateway webhook at wire.mn and stores its secret |

## Setup

```bash
npm install
npx wrangler d1 migrations apply atlas-apps --remote
npx wrangler secret put WIRE_API_KEY        # wire.mn sk_live_...
npx wrangler secret put ADMIN_PASSWORD      # panel password
WIRE_API_KEY=sk_live_... node scripts/register-wire-webhook.mjs   # sets WIRE_WEBHOOK_SECRET
npx wrangler deploy
```

Then verify the webhook endpoint in the wire.mn dashboard (wire.mn sends a signed `endpoint.verification` ping; the gateway answers 200).

The D1 database `atlas-apps` is shared with other apps (the account is at the free-plan database limit); every gateway table is prefixed `wg_`.
