import { Hono, type Context } from "hono";
import { newId, sha256Hex } from "./crypto";
import { isTerminal, now, publicPayment, syncPayment, applyUpdate } from "./payments";
import type { Env, PaymentRow, ProjectRow } from "./types";
import { wire, WireError } from "./wire";

type Ctx = { Bindings: Env; Variables: { project: ProjectRow } };

export const api = new Hono<Ctx>();

export function apiError(c: Context, status: number, code: string, message: string, param?: string) {
  return c.json({ error: { code, message, ...(param ? { param } : {}) } }, status as any);
}

function wireFailure(c: Context, e: unknown) {
  if (e instanceof WireError) {
    const status = e.status >= 500 || e.status === 401 || e.status === 403 ? 502 : e.status;
    return c.json({ error: { code: "wire_" + e.code.replace(/^wire_/, ""), message: e.message, wire_status: e.status } }, status as any);
  }
  console.log("unexpected", (e as Error).stack);
  return apiError(c, 500, "internal_error", "Unexpected error");
}

api.use("*", async (c, next) => {
  const auth = c.req.header("Authorization") || "";
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  if (!m) return apiError(c, 401, "unauthorized", "Missing Authorization: Bearer <api key>");
  const project = await c.env.DB.prepare("SELECT * FROM wg_projects WHERE api_key_hash = ?")
    .bind(await sha256Hex(m[1]))
    .first<ProjectRow>();
  if (!project) return apiError(c, 401, "unauthorized", "Invalid API key");
  if (!project.active) return apiError(c, 403, "project_disabled", "This project is disabled");
  c.set("project", project);
  await next();
});

function isUrl(v: unknown, httpsOnly: boolean): v is string {
  if (typeof v !== "string" || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return httpsOnly ? u.protocol === "https:" : u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

api.post("/payments", async (c) => {
  const project = c.get("project");
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return apiError(c, 400, "invalid_json", "Body must be JSON");
  }
  if (!body || typeof body !== "object") return apiError(c, 400, "invalid_json", "Body must be a JSON object");
  const { amount, description, order_id, callback_url, return_url, cancel_url, metadata, expires_in } = body;
  if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000_000)
    return apiError(c, 400, "invalid_amount", "amount must be an integer number of MNT between 1 and 1000000000", "amount");
  if (description != null && (typeof description !== "string" || description.length > 200))
    return apiError(c, 400, "invalid_description", "description must be a string of at most 200 characters", "description");
  if (order_id != null && (typeof order_id !== "string" || !order_id || order_id.length > 128))
    return apiError(c, 400, "invalid_order_id", "order_id must be a non-empty string of at most 128 characters", "order_id");
  if (callback_url != null && !isUrl(callback_url, true))
    return apiError(c, 400, "invalid_callback_url", "callback_url must be an absolute https URL", "callback_url");
  if (return_url != null && !isUrl(return_url, false))
    return apiError(c, 400, "invalid_return_url", "return_url must be an absolute http(s) URL", "return_url");
  if (cancel_url != null && !isUrl(cancel_url, false))
    return apiError(c, 400, "invalid_cancel_url", "cancel_url must be an absolute http(s) URL", "cancel_url");
  if (expires_in != null && (!Number.isInteger(expires_in) || expires_in < 300 || expires_in > 86400))
    return apiError(c, 400, "invalid_expires_in", "expires_in must be an integer between 300 and 86400 seconds", "expires_in");
  const meta: Record<string, string> = {};
  if (metadata != null) {
    if (typeof metadata !== "object" || Array.isArray(metadata) || Object.keys(metadata).length > 20)
      return apiError(c, 400, "invalid_metadata", "metadata must be an object with at most 20 string values", "metadata");
    for (const [k, v] of Object.entries(metadata)) {
      if (typeof v !== "string" || k.length > 40 || v.length > 500)
        return apiError(c, 400, "invalid_metadata", "metadata keys must be <= 40 chars and values strings <= 500 chars", "metadata");
      meta[k] = v;
    }
  }
  const idemKey = c.req.header("Idempotency-Key")?.slice(0, 200) || null;
  if (idemKey) {
    const existing = await c.env.DB.prepare("SELECT * FROM wg_payments WHERE project_id = ? AND idempotency_key = ?")
      .bind(project.id, idemKey)
      .first<PaymentRow>();
    if (existing) {
      if (existing.amount !== amount)
        return apiError(c, 409, "idempotency_conflict", "This Idempotency-Key was already used with a different amount");
      return c.json(publicPayment(existing, project.slug));
    }
  }

  const id = newId("pay");
  const t = now();
  // Reserve the row first so a concurrent request with the same Idempotency-Key fails on the unique index.
  try {
    await c.env.DB.prepare(
      `INSERT INTO wg_payments (id, project_id, order_id, idempotency_key, amount, currency, description, status,
         callback_url, return_url, cancel_url, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'MNT', ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, project.id, order_id ?? null, idemKey, amount, description ?? null, callback_url ?? null,
        return_url ?? null, cancel_url ?? null, JSON.stringify(meta), t, t)
      .run();
  } catch (e) {
    if (idemKey && /UNIQUE/i.test((e as Error).message))
      return apiError(c, 409, "idempotency_in_progress", "A request with this Idempotency-Key is in progress; retry shortly");
    throw e;
  }

  try {
    const pi = await wire.createPaymentIntent(
      c.env,
      {
        amount,
        ...(description ? { description } : {}),
        metadata: { gateway_payment_id: id, project: project.slug, ...(order_id ? { order_id } : {}) },
        // wire.mn requires 5 min..24 h from its own clock; keep a margin at both ends for clock skew.
        ...(expires_in ? { expires_at: now() + Math.min(Math.max(expires_in, 330), 86370) } : {}),
      },
      `wg-${id}-pi`,
    );
    const cs = await wire.createCheckoutSession(
      c.env,
      {
        payment_intent: pi.id,
        ...(return_url ? { success_url: return_url } : {}),
        ...(cancel_url || return_url ? { cancel_url: cancel_url || return_url } : {}),
      },
      `wg-${id}-cs`,
    );
    await c.env.DB.prepare(
      `UPDATE wg_payments SET wire_payment_intent_id = ?, wire_checkout_id = ?, checkout_url = ?, wire_status = ?,
         expires_at = ?, synced_at = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(pi.id, cs.id, cs.url, pi.status, pi.expires_at ?? null, now(), now(), id)
      .run();
  } catch (e) {
    // Nothing usable was created for the buyer; free the Idempotency-Key so the project can retry.
    await c.env.DB.prepare("DELETE FROM wg_payments WHERE id = ?").bind(id).run();
    return wireFailure(c, e);
  }
  const row = (await c.env.DB.prepare("SELECT * FROM wg_payments WHERE id = ?").bind(id).first<PaymentRow>())!;
  return c.json(publicPayment(row, project.slug), 201);
});

api.get("/payments", async (c) => {
  const project = c.get("project");
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") || "20", 10) || 20, 1), 100);
  const where = ["project_id = ?"];
  const args: unknown[] = [project.id];
  const status = c.req.query("status");
  if (status) (where.push("status = ?"), args.push(status));
  const orderId = c.req.query("order_id");
  if (orderId) (where.push("order_id = ?"), args.push(orderId));
  const after = c.req.query("starting_after");
  if (after) {
    const ref = await c.env.DB.prepare("SELECT created_at FROM wg_payments WHERE id = ? AND project_id = ?")
      .bind(after, project.id)
      .first<{ created_at: number }>();
    if (!ref) return apiError(c, 400, "invalid_cursor", "starting_after is not a payment of this project", "starting_after");
    where.push("(created_at < ? OR (created_at = ? AND id < ?))");
    args.push(ref.created_at, ref.created_at, after);
  }
  const rows = await c.env.DB.prepare(
    `SELECT * FROM wg_payments WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(...args, limit + 1)
    .all<PaymentRow>();
  const data = rows.results.slice(0, limit).map((p) => publicPayment(p, project.slug));
  return c.json({ object: "list", data, has_more: rows.results.length > limit });
});

async function loadOwn(c: Context<Ctx>) {
  return c.env.DB.prepare("SELECT * FROM wg_payments WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), c.get("project").id)
    .first<PaymentRow>();
}

api.get("/payments/:id", async (c) => {
  let p = await loadOwn(c);
  if (!p) return apiError(c, 404, "not_found", "Payment not found");
  // Read-through: a non-final payment is refreshed from wire.mn at most every 10 s.
  if (!isTerminal(p.status) && (!p.synced_at || now() - p.synced_at >= 10)) {
    try {
      p = await syncPayment(c.env, c.executionCtx, p);
    } catch (e) {
      console.log("sync on read failed", p.id, (e as Error).message);
    }
  }
  return c.json(publicPayment(p, c.get("project").slug));
});

api.post("/payments/:id/cancel", async (c) => {
  const p = await loadOwn(c);
  if (!p) return apiError(c, 404, "not_found", "Payment not found");
  if (p.status === "canceled") return c.json(publicPayment(p, c.get("project").slug));
  if (isTerminal(p.status)) return apiError(c, 400, "payment_not_cancelable", `Payment is ${p.status}`);
  try {
    const pi = await wire.cancelPaymentIntent(c.env, p.wire_payment_intent_id!, `wg-${p.id}-cancel`);
    const row = await applyUpdate(c.env, c.executionCtx, p, { status: "canceled", wire_status: pi.status });
    return c.json(publicPayment(row, c.get("project").slug));
  } catch (e) {
    return wireFailure(c, e);
  }
});
