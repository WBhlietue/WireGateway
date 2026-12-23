# WireGateway API

WireGateway sits between your projects and [wire.mn](https://wire.mn). A project asks the gateway for a payment, sends the buyer to the returned `checkout_url` (wire.mn's hosted payment page: QR code, bank apps), and receives a signed webhook when the payment status changes.

```
your project ──POST /api/v1/payments──▶ WireGateway ──▶ api.wire.mn
     ▲                                     │   ▲
     │   signed webhook (X-Gateway-*)      │   │ signed webhook (WirePayment-Signature)
     └─────────────────────────────────────┘   └── wire.mn
```

- Base URL: `https://wiretlg.atlas88.space`
- All amounts are **whole tögrög (MNT) as integers**: `15000` means 15,000 ₮. No fractions, do not multiply by 100.
- All timestamps are **Unix seconds** (UTC).
- Request and response bodies are JSON (`Content-Type: application/json`).

## 1. Get your credentials

An admin creates your project in the panel at `https://wiretlg.atlas88.space/admin`:

1. Log in, fill **New project** (slug, name, webhook URL) and press **Create**.
2. The panel shows the project's **API key** (`wg_live_…`) and **webhook secret** (`wgsec_…`) once. Copy both into your project's server-side secrets.
3. The API key is stored hashed. If it is lost, press **Rotate API key** (the old key stops working at once).
4. The webhook secret can be shown again with **Reveal**, or replaced with **Rotate secret**.
5. Set or change the **Webhook URL** any time on the project page; **Send test ping** sends a signed `ping` event to it.

Keep both values on your server. Never put the API key in browser or mobile code.

## 2. Authentication

Every `/api/v1` request carries the project's API key:

```
Authorization: Bearer wg_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

A missing or wrong key answers `401 unauthorized`; a disabled project answers `403 project_disabled`. A project only ever sees its own payments.

## 3. Endpoints

| Method | Path | What it does |
|---|---|---|
| `POST` | `/api/v1/payments` | Create a payment and get its `checkout_url` |
| `GET` | `/api/v1/payments/{id}` | Get one payment (refreshed from wire.mn when not final) |
| `GET` | `/api/v1/payments` | List your payments, newest first |
| `POST` | `/api/v1/payments/{id}/cancel` | Cancel an unpaid payment |

### 3.1 Create a payment

`POST /api/v1/payments`

| Field | Type | Required | Notes |
|---|---|---|---|
| `amount` | integer | yes | MNT, 1 … 1,000,000,000 |
| `description` | string | no | ≤ 200 chars, shown on wire.mn |
| `order_id` | string | no | Your own order id, ≤ 128 chars. Returned in every response and webhook |
| `return_url` | string | no | http(s) URL the buyer is sent to after paying. Without it wire.mn shows its own "payment complete" page |
| `cancel_url` | string | no | http(s) URL the buyer is sent to on cancel (defaults to `return_url`) |
| `callback_url` | string | no | https URL that receives **this payment's** webhooks instead of the project's webhook URL |
| `metadata` | object | no | Up to 20 string values (key ≤ 40, value ≤ 500 chars) |
| `expires_in` | integer | no | Seconds until an unpaid payment is canceled, 300 … 86400 (wire.mn default: 3600) |

Header `Idempotency-Key` (optional, recommended): a stable value per order, e.g. `order-1001`. Sending the same key again returns the same payment instead of creating a second one (a different `amount` with the same key answers `409 idempotency_conflict`).

Response `201 Created` (or `200` on an idempotent replay): a [payment object](#4-the-payment-object). Redirect the buyer to `checkout_url`.

```bash
curl https://wiretlg.atlas88.space/api/v1/payments \
  -H "Authorization: Bearer $GATEWAY_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1001" \
  -d '{
    "amount": 15000,
    "description": "Order #1001",
    "order_id": "1001",
    "return_url": "https://shop.example/orders/1001"
  }'
```

```js
const res = await fetch("https://wiretlg.atlas88.space/api/v1/payments", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${env.GATEWAY_API_KEY}`,
    "Content-Type": "application/json",
    "Idempotency-Key": `order-${order.id}`,
  },
  body: JSON.stringify({
    amount: order.total,          // whole MNT
    description: `Order #${order.id}`,
    order_id: String(order.id),
    return_url: `https://shop.example/orders/${order.id}`,
  }),
});
const payment = await res.json();
if (!res.ok) throw new Error(payment.error?.message);
// save payment.id with the order, then redirect the buyer:
return Response.redirect(payment.checkout_url, 303);
```

### 3.2 Get a payment

`GET /api/v1/payments/{id}`

Returns the payment object. While the payment is not final (`pending` or `failed`) the gateway re-reads it from wire.mn (at most every 10 s), so polling this endpoint is a valid fallback when a webhook was missed. Fulfil an order only when `status` is `succeeded`.

```bash
curl https://wiretlg.atlas88.space/api/v1/payments/pay_3f2a9c0d1e4b5a6c7d8e9f01 \
  -H "Authorization: Bearer $GATEWAY_API_KEY"
```

```js
const r = await fetch(`https://wiretlg.atlas88.space/api/v1/payments/${paymentId}`, {
  headers: { Authorization: `Bearer ${env.GATEWAY_API_KEY}` },
});
const payment = await r.json();
if (payment.status === "succeeded") { /* fulfil */ }
```

### 3.3 List payments

`GET /api/v1/payments?limit=20&status=succeeded&order_id=1001&starting_after=pay_…`

| Query | Notes |
|---|---|
| `limit` | 1 … 100, default 20 |
| `status` | `pending`, `succeeded`, `failed`, `canceled`, `refunded` |
| `order_id` | exact match |
| `starting_after` | a payment id: returns the page after it (cursor) |

Response:

```json
{ "object": "list", "data": [ { "id": "pay_…", "object": "payment", "...": "..." } ], "has_more": false }
```

Page with `starting_after` = the last `id` of the previous page while `has_more` is `true`.

```bash
curl "https://wiretlg.atlas88.space/api/v1/payments?limit=50&status=succeeded" \
  -H "Authorization: Bearer $GATEWAY_API_KEY"
```

### 3.4 Cancel a payment

`POST /api/v1/payments/{id}/cancel` (empty body `{}`)

Cancels an unpaid payment at wire.mn and returns the payment with `status: "canceled"`. A `payment.canceled` webhook follows. A paid or refunded payment answers `400 payment_not_cancelable`.

```bash
curl -X POST https://wiretlg.atlas88.space/api/v1/payments/pay_3f2a9c0d1e4b5a6c7d8e9f01/cancel \
  -H "Authorization: Bearer $GATEWAY_API_KEY" -H "Content-Type: application/json" -d '{}'
```

## 4. The payment object

```json
{
  "id": "pay_3f2a9c0d1e4b5a6c7d8e9f01",
  "object": "payment",
  "project": "shop",
  "order_id": "1001",
  "amount": 15000,
  "currency": "MNT",
  "description": "Order #1001",
  "status": "pending",
  "checkout_url": "https://pay.wire.mn/c/cs_w6qz3k2mx5tn4vbr7cyj2hpa5k",
  "return_url": "https://shop.example/orders/1001",
  "cancel_url": null,
  "metadata": {},
  "amount_refunded": 0,
  "wire_payment_intent_id": "pi_k3vq7m2xw5nbt4rj6yhc2dpa7e",
  "created_at": 1791774000,
  "updated_at": 1791774000,
  "paid_at": null,
  "expires_at": 1791777600
}
```

### Statuses

| `status` | Meaning | Final? |
|---|---|---|
| `pending` | Waiting for the buyer to pay | no |
| `failed` | The operator reported a failed attempt. The buyer may still retry on the same checkout page, so it can still become `succeeded` | no |
| `succeeded` | Paid. Fulfil the order | yes (can become `refunded`) |
| `canceled` | Canceled, or expired unpaid | yes |
| `refunded` | Fully refunded (`amount_refunded` = `amount`) | yes |

## 5. Webhooks to your project

When a payment's status changes, the gateway POSTs an event to the project's **webhook URL** (or the payment's `callback_url`, when set at creation).

### Events

| `type` | When |
|---|---|
| `payment.succeeded` | The buyer paid. Fulfil the order |
| `payment.failed` | A payment attempt failed (the buyer may retry) |
| `payment.canceled` | Canceled or expired unpaid |
| `payment.refunded` | A full or partial refund completed (see `data.amount_refunded`; `status` is `refunded` only when fully refunded) |
| `ping` | Sent by **Send test ping** in the panel; `data` is `{}` |

### Request

```
POST /your/webhook/path HTTP/1.1
Content-Type: application/json
User-Agent: WireGateway/1.0
X-Gateway-Event-Id: evt_9c1d2e3f4a5b6c7d8e9f0a1b
X-Gateway-Event-Type: payment.succeeded
X-Gateway-Timestamp: 1791774042
X-Gateway-Signature: t=1791774042,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd

{
  "id": "evt_9c1d2e3f4a5b6c7d8e9f0a1b",
  "object": "event",
  "type": "payment.succeeded",
  "created": 1791774041,
  "project": "shop",
  "data": { "id": "pay_3f2a9c0d1e4b5a6c7d8e9f01", "object": "payment", "status": "succeeded", "amount": 15000, "order_id": "1001", "...": "the full payment object (section 4)" }
}
```

### Verify the signature

```
v1 = hex( HMAC_SHA256( key = webhook_secret, message = X-Gateway-Timestamp + "." + raw_body ) )
```

1. Read the **raw** request body (do not parse and re-serialize it first).
2. Take `t` and `v1` from `X-Gateway-Signature` (`t` equals `X-Gateway-Timestamp`).
3. Compute the HMAC above with your project's webhook secret (`wgsec_…`, the whole string is the key).
4. Compare with `v1` in constant time. Reject when different.
5. Reject when `|now - t| > 300` seconds (replay protection).
6. Answer `2xx` quickly. Do heavy work after answering.

Node / Cloudflare Workers (Web Crypto):

```js
async function verifyGatewayWebhook(request, secret) {
  const raw = await request.text();
  const header = request.headers.get("X-Gateway-Signature") || "";
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2)));
  const t = Number(parts.t);
  if (!t || !parts.v1 || Math.abs(Date.now() / 1000 - t) > 300) throw new Error("bad signature");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  let diff = expected.length ^ parts.v1.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (parts.v1.charCodeAt(i) || 0);
  if (diff !== 0) throw new Error("bad signature");
  return JSON.parse(raw);
}

// usage
const event = await verifyGatewayWebhook(request, env.GATEWAY_WEBHOOK_SECRET);
if (event.type === "payment.succeeded") await markOrderPaid(event.data.order_id, event.data.id);
return new Response("ok");
```

Node.js (`crypto` module, Express with raw body):

```js
import crypto from "node:crypto";
app.post("/webhooks/payment", express.raw({ type: "application/json" }), (req, res) => {
  const raw = req.body.toString("utf8");
  const { t, v1 } = Object.fromEntries(String(req.get("X-Gateway-Signature")).split(",").map((p) => p.split("=")));
  const expected = crypto.createHmac("sha256", process.env.GATEWAY_WEBHOOK_SECRET).update(`${t}.${raw}`).digest("hex");
  const ok = v1 && v1.length === expected.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected))
    && Math.abs(Date.now() / 1000 - Number(t)) <= 300;
  if (!ok) return res.status(400).send("bad signature");
  const event = JSON.parse(raw);
  // ... handle event.type, dedupe on event.id
  res.sendStatus(200);
});
```

### Delivery and retries

- Any `2xx` answer within 10 s counts as delivered. Anything else (other status, timeout, network error) is retried.
- Retries: after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h (8 attempts in total, about 45 h). Then the delivery is marked `failed`; an admin can press **Resend** on the payment in the panel.
- Each retry has the same body and `X-Gateway-Event-Id`, with a fresh timestamp and signature.
- **Be idempotent**: the same event can arrive more than once. Dedupe on the event `id` (or on payment `id` + `status`).
- Events can arrive out of order. When in doubt, read `GET /api/v1/payments/{id}`: it is the source of truth.

## 6. Errors

Errors use HTTP status codes and a JSON body:

```json
{ "error": { "code": "invalid_amount", "message": "amount must be an integer number of MNT between 1 and 1000000000", "param": "amount" } }
```

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `invalid_json` | Body is not a JSON object |
| 400 | `invalid_amount`, `invalid_description`, `invalid_order_id`, `invalid_return_url`, `invalid_cancel_url`, `invalid_callback_url`, `invalid_metadata`, `invalid_expires_in`, `invalid_cursor` | A field failed validation (`param` names it) |
| 400 | `payment_not_cancelable` | Cancel on a paid / refunded payment |
| 401 | `unauthorized` | Missing or invalid API key |
| 403 | `project_disabled` | The project was disabled by an admin |
| 404 | `not_found` | No such payment for this project, or no such route |
| 409 | `idempotency_conflict` | `Idempotency-Key` reused with a different amount |
| 409 | `idempotency_in_progress` | The same `Idempotency-Key` is being processed; retry in a moment |
| 4xx / 502 | `wire_<code>` | wire.mn refused or failed the request; `message` is wire.mn's message and `wire_status` its HTTP status (e.g. `wire_connector_required`, `wire_unreachable`). 5xx, 401 and 403 from wire.mn are reported as `502` |
| 500 | `internal_error` | Unexpected gateway error; safe to retry with the same `Idempotency-Key` |

## 7. Notes for operators

- wire.mn sends its events to `https://wiretlg.atlas88.space/webhooks/wire`, signed with `WirePayment-Signature`. The gateway verifies them (HMAC-SHA256, 300 s tolerance), dedupes on the wire.mn event id, double-checks `payment_intent.succeeded` against the wire.mn API, then notifies the project.
- A cron job runs every minute: it retries due webhook deliveries and re-checks pending payments with wire.mn, so a missed wire.mn webhook still reaches your project within minutes.
