// Registers https://<gateway>/webhooks/wire as the wire.mn project's webhook endpoint and stores the
// returned signing secret (whsec_..., shown once by wire.mn) as the WIRE_WEBHOOK_SECRET worker secret.
// The secret is piped straight into `wrangler secret put` and never printed.
//
// Usage (PowerShell):  $env:WIRE_API_KEY = "sk_live_..."; node scripts/register-wire-webhook.mjs
// Usage (bash):        WIRE_API_KEY=sk_live_... node scripts/register-wire-webhook.mjs
import { spawnSync } from "node:child_process";

const key = process.env.WIRE_API_KEY;
const url = process.env.GATEWAY_WEBHOOK_URL || "https://wiretlg.atlas88.space/webhooks/wire";
const base = process.env.WIRE_BASE_URL || "https://api.wire.mn";
if (!key) {
  console.error("Set WIRE_API_KEY first.");
  process.exit(1);
}
const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

const list = await fetch(`${base}/v1/webhook_endpoints`, { headers }).then((r) => r.json());
const existing = list?.data?.[0];
if (existing) {
  console.log(`wire.mn already has endpoint ${existing.id} -> ${existing.url} (${existing.status}).`);
  console.log("Its secret is only shown at creation. Delete it first (DELETE /v1/webhook_endpoints/{id}) to get a new one.");
  process.exit(2);
}

const res = await fetch(`${base}/v1/webhook_endpoints`, {
  method: "POST",
  headers: { ...headers, "Idempotency-Key": `wiregateway-endpoint-${Date.now()}` },
  body: JSON.stringify({ url, enabled_events: ["*"] }),
});
const body = await res.json().catch(() => null);
if (!res.ok || !body?.secret) {
  console.error(`wire.mn answered HTTP ${res.status}: ${JSON.stringify(body?.error ?? body)}`);
  process.exit(1);
}
console.log(`Created wire.mn endpoint ${body.id} -> ${body.url} (status ${body.status}).`);

const put = spawnSync("npx", ["wrangler", "secret", "put", "WIRE_WEBHOOK_SECRET"], {
  input: body.secret,
  stdio: ["pipe", "inherit", "inherit"],
  shell: process.platform === "win32",
});
if (put.status !== 0) {
  console.error("wrangler secret put failed. The endpoint exists; delete it and run again.");
  process.exit(1);
}
console.log("Stored WIRE_WEBHOOK_SECRET. Now verify the endpoint in the wire.mn dashboard (Webhook page) so it starts receiving events.");
