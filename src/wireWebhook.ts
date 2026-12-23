import type { Context } from "hono";
import { verifyWireSignature } from "./crypto";
import { applyUpdate, now, syncPayment, type WaitCtx } from "./payments";
import type { Env, PaymentRow } from "./types";

/** POST /webhooks/wire — events from wire.mn. */
export async function handleWireWebhook(c: Context<{ Bindings: Env }>) {
  const raw = await c.req.text();
  const secret = c.env.WIRE_WEBHOOK_SECRET;
  // 500 (not 4xx) so wire.mn retries once the secret is configured.
  if (!secret) return c.json({ error: { code: "not_configured", message: "Webhook secret not configured" } }, 500);
  const check = await verifyWireSignature(c.req.header("WirePayment-Signature") ?? null, raw, secret);
  if (!check.ok) return c.json({ error: { code: "invalid_signature", message: check.reason } }, 400);

  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return c.json({ error: { code: "invalid_json", message: "Body is not JSON" } }, 400);
  }
  if (event?.type === "endpoint.verification") return c.json({ received: true });
  if (typeof event?.id !== "string" || typeof event?.type !== "string")
    return c.json({ error: { code: "invalid_event", message: "Missing id/type" } }, 400);

  const db = c.env.DB;
  // Dedupe on the wire event id: the first insert wins, repeats are acknowledged and ignored.
  const ins = await db
    .prepare("INSERT INTO wg_wire_events (id, type, received_at, payload) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .bind(event.id, event.type, now(), raw)
    .run();
  if (!ins.meta.changes) return c.json({ received: true, duplicate: true });

  try {
    const paymentId = await processEvent(c.env, c.executionCtx, event);
    if (paymentId) await db.prepare("UPDATE wg_wire_events SET payment_id = ? WHERE id = ?").bind(paymentId, event.id).run();
  } catch (e) {
    // Let wire.mn retry: forget the event so the retry is processed again.
    await db.prepare("DELETE FROM wg_wire_events WHERE id = ?").bind(event.id).run();
    console.log("wire event failed", event.id, (e as Error).message);
    return c.json({ error: { code: "processing_failed", message: "Temporary failure" } }, 500);
  }
  return c.json({ received: true });
}

async function processEvent(env: Env, ctx: WaitCtx, event: any): Promise<string | null> {
  const data = event.data ?? {};
  const db = env.DB;
  if (event.type.startsWith("payment_intent.")) {
    const p = await db.prepare("SELECT * FROM wg_payments WHERE wire_payment_intent_id = ?").bind(data.id).first<PaymentRow>();
    if (!p) return null; // not created through this gateway
    if (event.type === "payment_intent.succeeded") {
      if (p.status === "succeeded" || p.status === "refunded") return p.id;
      // Double-check with wire.mn before telling the project it is paid.
      const fresh = await syncPayment(env, ctx, p).catch(() => p);
      if (fresh.status !== "succeeded" && fresh.status !== "refunded") {
        // wire.mn read disagrees with the signed event; trust the signed event.
        await applyUpdate(env, ctx, fresh, {
          status: "succeeded",
          wire_status: "succeeded",
          wire_charge_id: data.charge ?? fresh.wire_charge_id,
          paid_at: now(),
        });
      }
    } else if (event.type === "payment_intent.payment_failed") {
      if (p.status === "pending") await applyUpdate(env, ctx, p, { status: "failed", wire_status: data.status ?? p.wire_status });
    } else if (event.type === "payment_intent.canceled") {
      if (p.status === "pending" || p.status === "failed")
        await applyUpdate(env, ctx, p, { status: "canceled", wire_status: data.status ?? "canceled" });
    }
    return p.id;
  }
  if (event.type === "charge.refunded") {
    const p = await db.prepare("SELECT * FROM wg_payments WHERE wire_charge_id = ?").bind(data.charge).first<PaymentRow>();
    if (!p) return null;
    const refunded = Number.isInteger(data.refunded_total) ? data.refunded_total : p.amount_refunded + (data.amount || 0);
    await applyUpdate(
      env,
      ctx,
      p,
      { amount_refunded: refunded, status: refunded >= p.amount ? "refunded" : p.status },
      "payment.refunded",
    );
    return p.id;
  }
  return null;
}
