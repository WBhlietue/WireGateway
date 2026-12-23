import { hmacSha256Hex, newId } from "./crypto";
import type { DeliveryRow, Env, PaymentRow, PaymentStatus, ProjectRow } from "./types";
import { wire, type WirePaymentIntent } from "./wire";

/** The part of the execution context this code needs (Hono's and workers-types' types differ). */
export type WaitCtx = { waitUntil(p: Promise<unknown>): void };

export const now = () => Math.floor(Date.now() / 1000);

const TERMINAL: PaymentStatus[] = ["succeeded", "canceled", "refunded"];
export const isTerminal = (s: PaymentStatus) => TERMINAL.includes(s);

/** Delay (seconds) before attempt n+1, indexed by attempts already made. 8 attempts over ~45h. */
const RETRY_DELAYS = [60, 300, 1800, 7200, 21600, 43200, 86400];
export const MAX_ATTEMPTS = RETRY_DELAYS.length + 1;

/** The payment object returned by the public API and sent in webhooks. */
export function publicPayment(p: PaymentRow, projectSlug: string) {
  return {
    id: p.id,
    object: "payment",
    project: projectSlug,
    order_id: p.order_id,
    amount: p.amount,
    currency: p.currency,
    description: p.description,
    status: p.status,
    checkout_url: p.checkout_url,
    return_url: p.return_url,
    cancel_url: p.cancel_url,
    metadata: p.metadata ? JSON.parse(p.metadata) : {},
    amount_refunded: p.amount_refunded,
    wire_payment_intent_id: p.wire_payment_intent_id,
    created_at: p.created_at,
    updated_at: p.updated_at,
    paid_at: p.paid_at,
    expires_at: p.expires_at,
  };
}

/** Map a wire.mn PaymentIntent status to the gateway status. */
export function mapWireStatus(s: string, current: PaymentStatus): PaymentStatus {
  if (s === "succeeded") return current === "refunded" ? "refunded" : "succeeded";
  if (s === "canceled" || s === "cancelled") return "canceled";
  // requires_payment_method / requires_action / processing / ...: still waiting.
  // Keep "failed" (set from a payment_failed event) until the buyer retries successfully.
  return current === "failed" ? "failed" : "pending";
}

export async function getProject(env: Env, id: string) {
  return env.DB.prepare("SELECT * FROM wg_projects WHERE id = ?").bind(id).first<ProjectRow>();
}

/**
 * Update a payment and, when its status changed, queue a signed webhook to the project.
 * Returns the fresh row. The status update is conditional on the old status so two
 * concurrent writers cannot both emit the same transition.
 */
export async function applyUpdate(
  env: Env,
  ctx: WaitCtx | undefined,
  payment: PaymentRow,
  patch: Partial<Pick<PaymentRow, "status" | "wire_status" | "wire_charge_id" | "amount_refunded" | "paid_at" | "expires_at">>,
  eventOverride?: string,
): Promise<PaymentRow> {
  const t = now();
  const next = { ...payment, ...patch, updated_at: t, synced_at: t };
  const statusChanged = next.status !== payment.status;
  const res = await env.DB.prepare(
    `UPDATE wg_payments SET status = ?, wire_status = ?, wire_charge_id = ?, amount_refunded = ?, paid_at = ?,
       expires_at = ?, updated_at = ?, synced_at = ? WHERE id = ? AND status = ?`,
  )
    .bind(
      next.status,
      next.wire_status,
      next.wire_charge_id,
      next.amount_refunded,
      next.paid_at,
      next.expires_at,
      next.updated_at,
      next.synced_at,
      payment.id,
      payment.status,
    )
    .run();
  if (!res.meta.changes) {
    // Someone else changed it first; return what is stored now.
    return (await env.DB.prepare("SELECT * FROM wg_payments WHERE id = ?").bind(payment.id).first<PaymentRow>())!;
  }
  const eventType = eventOverride ?? (statusChanged ? `payment.${next.status}` : null);
  if (eventType) await queueEvent(env, ctx, next, eventType);
  return next;
}

/** Create a delivery row for a payment event and try it right away (in the background). */
export async function queueEvent(env: Env, ctx: WaitCtx | undefined, payment: PaymentRow, type: string) {
  const project = await getProject(env, payment.project_id);
  if (!project) return;
  const url = payment.callback_url || project.webhook_url;
  if (!url) return; // project has no webhook configured; the status can still be polled.
  const t = now();
  const event = {
    id: newId("evt"),
    object: "event",
    type,
    created: t,
    project: project.slug,
    data: publicPayment(payment, project.slug),
  };
  const d: DeliveryRow = {
    id: event.id,
    project_id: project.id,
    payment_id: payment.id,
    event_type: type,
    url,
    payload: JSON.stringify(event),
    status: "pending",
    attempts: 0,
    next_attempt_at: t,
    last_status: null,
    last_error: null,
    delivered_at: null,
    created_at: t,
    updated_at: t,
  };
  await env.DB.prepare(
    `INSERT INTO wg_deliveries (id, project_id, payment_id, event_type, url, payload, status, attempts, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
  )
    .bind(d.id, d.project_id, d.payment_id, d.event_type, d.url, d.payload, t, t, t)
    .run();
  const p = attemptDelivery(env, d, project.webhook_secret);
  if (ctx) ctx.waitUntil(p);
  else await p;
}

/** Sign and POST one delivery; record the outcome and schedule the next retry. */
export async function attemptDelivery(env: Env, d: DeliveryRow, secret: string) {
  const ts = now().toString();
  const sig = await hmacSha256Hex(secret, `${ts}.${d.payload}`);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetch(d.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "WireGateway/1.0",
        "X-Gateway-Event-Id": d.id,
        "X-Gateway-Event-Type": d.event_type,
        "X-Gateway-Timestamp": ts,
        "X-Gateway-Signature": `t=${ts},v1=${sig}`,
      },
      body: d.payload,
      signal: AbortSignal.timeout(10000),
    });
    status = res.status;
    if (!res.ok) error = (await res.text().catch(() => "")).slice(0, 300) || `HTTP ${res.status}`;
  } catch (e) {
    error = (e as Error).message.slice(0, 300);
  }
  const attempts = d.attempts + 1;
  const t = now();
  const ok = status !== null && status >= 200 && status < 300;
  const giveUp = !ok && attempts >= MAX_ATTEMPTS;
  await env.DB.prepare(
    `UPDATE wg_deliveries SET status = ?, attempts = ?, next_attempt_at = ?, last_status = ?, last_error = ?,
       delivered_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      ok ? "delivered" : giveUp ? "failed" : "pending",
      attempts,
      ok || giveUp ? null : t + RETRY_DELAYS[attempts - 1],
      status,
      ok ? null : error,
      ok ? t : null,
      t,
      d.id,
    )
    .run();
  return { ok, status, error, attempts };
}

/** Pull the PaymentIntent from wire.mn and apply its status. */
export async function syncPayment(env: Env, ctx: WaitCtx | undefined, p: PaymentRow): Promise<PaymentRow> {
  if (!p.wire_payment_intent_id) return p;
  const pi: WirePaymentIntent = await wire.getPaymentIntent(env, p.wire_payment_intent_id);
  const status = mapWireStatus(pi.status, p.status);
  let charge = p.wire_charge_id ?? pi.charge ?? pi.latest_charge ?? null;
  if (status === "succeeded" && !charge) {
    const list = await wire.listCharges(env, pi.id).catch(() => null);
    charge = list?.data.find((c) => c.status === "succeeded")?.id ?? null;
  }
  if (status === p.status && pi.status === p.wire_status && charge === p.wire_charge_id) {
    await env.DB.prepare("UPDATE wg_payments SET synced_at = ? WHERE id = ?").bind(now(), p.id).run();
    return p;
  }
  return applyUpdate(env, ctx, p, {
    status,
    wire_status: pi.status,
    wire_charge_id: charge,
    paid_at: status === "succeeded" && !p.paid_at ? now() : p.paid_at,
    expires_at: pi.expires_at ?? p.expires_at,
  });
}

/** Cron: retry due deliveries and re-sync pending payments whose webhook may have been missed. */
export async function runScheduled(env: Env, ctx: ExecutionContext) {
  const t = now();
  const due = await env.DB.prepare(
    `SELECT d.*, p.webhook_secret AS secret FROM wg_deliveries d JOIN wg_projects p ON p.id = d.project_id
     WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT 25`,
  )
    .bind(t)
    .all<DeliveryRow & { secret: string }>();
  for (const d of due.results) await attemptDelivery(env, d, d.secret);

  const stale = await env.DB.prepare(
    `SELECT * FROM wg_payments WHERE status IN ('pending', 'failed') AND wire_payment_intent_id IS NOT NULL
       AND created_at > ? AND created_at < ? AND (synced_at IS NULL OR synced_at < ?)
     ORDER BY synced_at LIMIT 10`,
  )
    .bind(t - 2 * 86400, t - 120, t - 300)
    .all<PaymentRow>();
  for (const p of stale.results) {
    await syncPayment(env, ctx, p).catch((e) => console.log("sync failed", p.id, (e as Error).message));
  }
}
