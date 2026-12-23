import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { hmacSha256Hex, newId, randomHex, safeEqual, sha256Hex } from "./crypto";
import { attemptDelivery, getProject, now, publicPayment, syncPayment } from "./payments";
import type { DeliveryRow, Env, PaymentRow, ProjectRow } from "./types";
import { wire } from "./wire";

const COOKIE = "wg_admin";
const SESSION_TTL = 12 * 3600;

type Ctx = { Bindings: Env };

/** Session token = `<expiry>.<hmac(ADMIN_PASSWORD, "wg-admin:" + expiry)>`; changing the password logs everyone out. */
async function sessionToken(env: Env, exp: number) {
  return `${exp}.${await hmacSha256Hex(env.ADMIN_PASSWORD!, `wg-admin:${exp}`)}`;
}

export async function isAdmin(c: Context<Ctx>): Promise<boolean> {
  if (!c.env.ADMIN_PASSWORD) return false;
  const v = getCookie(c, COOKIE);
  if (!v) return false;
  const exp = Number(v.split(".")[0]);
  if (!Number.isFinite(exp) || exp < now()) return false;
  return safeEqual(v, await sessionToken(c.env, exp));
}

export function newApiKey() {
  return `wg_live_${randomHex(24)}`;
}
export function newWebhookSecret() {
  return `wgsec_${randomHex(24)}`;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;

function validWebhookUrl(v: unknown): v is string | null {
  if (v === null || v === "") return true;
  if (typeof v !== "string" || v.length > 2048) return false;
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
}

export const admin = new Hono<Ctx>();

admin.post("/login", async (c) => {
  const form = await c.req.parseBody();
  const pw = typeof form.password === "string" ? form.password : "";
  if (!c.env.ADMIN_PASSWORD) return c.text("ADMIN_PASSWORD is not configured", 500);
  // Compare digests so the comparison is constant-time regardless of length.
  const ok = safeEqual(await sha256Hex(pw), await sha256Hex(c.env.ADMIN_PASSWORD));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    return c.redirect("/admin?error=1", 303);
  }
  const exp = now() + SESSION_TTL;
  setCookie(c, COOKIE, await sessionToken(c.env, exp), {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: SESSION_TTL,
  });
  return c.redirect("/admin", 303);
});

admin.post("/logout", (c) => {
  deleteCookie(c, COOKIE, { path: "/", secure: true });
  return c.redirect("/admin", 303);
});

// ---- JSON API for the panel (session cookie + same-site only) ----
const j = new Hono<Ctx>();

j.use("*", async (c, next) => {
  if (!(await isAdmin(c))) return c.json({ error: { code: "unauthorized", message: "Log in first" } }, 401);
  // CSRF: the cookie is SameSite=Strict, and mutating calls must also be JSON (not sendable by a plain form).
  if (c.req.method !== "GET" && !(c.req.header("Content-Type") || "").includes("application/json"))
    return c.json({ error: { code: "bad_request", message: "JSON required" } }, 400);
  await next();
});

function projectView(p: ProjectRow & { payments?: number; paid_total?: number }) {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    api_key_prefix: p.api_key_prefix,
    webhook_url: p.webhook_url,
    active: !!p.active,
    created_at: p.created_at,
    updated_at: p.updated_at,
    payments: p.payments ?? 0,
    paid_total: p.paid_total ?? 0,
  };
}

j.get("/projects", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM wg_payments x WHERE x.project_id = p.id) AS payments,
       (SELECT COALESCE(SUM(amount), 0) FROM wg_payments x WHERE x.project_id = p.id AND x.status IN ('succeeded','refunded')) AS paid_total
     FROM wg_projects p ORDER BY p.created_at`,
  ).all<ProjectRow & { payments: number; paid_total: number }>();
  return c.json({ data: rows.results.map(projectView) });
});

j.post("/projects", async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const slug = String(b.slug || "").trim().toLowerCase();
  if (!SLUG.test(slug)) return c.json({ error: { code: "invalid_slug", message: "slug: 2-40 chars, a-z 0-9 -" } }, 400);
  const name = String(b.name || slug).trim().slice(0, 100);
  if (!validWebhookUrl(b.webhook_url ?? null))
    return c.json({ error: { code: "invalid_webhook_url", message: "webhook_url must be an https URL" } }, 400);
  const apiKey = newApiKey();
  const secret = newWebhookSecret();
  const t = now();
  const id = newId("prj", 8);
  try {
    await c.env.DB.prepare(
      `INSERT INTO wg_projects (id, slug, name, api_key_hash, api_key_prefix, webhook_secret, webhook_url, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
      .bind(id, slug, name, await sha256Hex(apiKey), apiKey.slice(0, 14), secret, b.webhook_url || null, t, t)
      .run();
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message))
      return c.json({ error: { code: "slug_taken", message: "A project with this slug exists" } }, 409);
    throw e;
  }
  const p = (await getProject(c.env, id))!;
  return c.json({ project: projectView(p), api_key: apiKey, webhook_secret: secret }, 201);
});

j.patch("/projects/:id", async (c) => {
  const p = await getProject(c.env, c.req.param("id"));
  if (!p) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  if ("webhook_url" in b && !validWebhookUrl(b.webhook_url))
    return c.json({ error: { code: "invalid_webhook_url", message: "webhook_url must be an https URL" } }, 400);
  const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 100) : p.name;
  const url = "webhook_url" in b ? b.webhook_url || null : p.webhook_url;
  const active = "active" in b ? (b.active ? 1 : 0) : p.active;
  await c.env.DB.prepare("UPDATE wg_projects SET name = ?, webhook_url = ?, active = ?, updated_at = ? WHERE id = ?")
    .bind(name, url, active, now(), p.id)
    .run();
  return c.json({ project: projectView((await getProject(c.env, p.id))!) });
});

j.post("/projects/:id/rotate-key", async (c) => {
  const p = await getProject(c.env, c.req.param("id"));
  if (!p) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
  const key = newApiKey();
  await c.env.DB.prepare("UPDATE wg_projects SET api_key_hash = ?, api_key_prefix = ?, updated_at = ? WHERE id = ?")
    .bind(await sha256Hex(key), key.slice(0, 14), now(), p.id)
    .run();
  return c.json({ api_key: key });
});

j.post("/projects/:id/rotate-secret", async (c) => {
  const p = await getProject(c.env, c.req.param("id"));
  if (!p) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
  const secret = newWebhookSecret();
  await c.env.DB.prepare("UPDATE wg_projects SET webhook_secret = ?, updated_at = ? WHERE id = ?").bind(secret, now(), p.id).run();
  return c.json({ webhook_secret: secret });
});

j.get("/projects/:id/secret", async (c) => {
  const p = await getProject(c.env, c.req.param("id"));
  if (!p) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
  return c.json({ webhook_secret: p.webhook_secret });
});

/** Send a signed `ping` event to the project's webhook URL and return the result. */
j.post("/projects/:id/test-webhook", async (c) => {
  const p = await getProject(c.env, c.req.param("id"));
  if (!p) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
  if (!p.webhook_url) return c.json({ error: { code: "no_webhook_url", message: "Set a webhook URL first" } }, 400);
  const t = now();
  const id = newId("evt");
  const payload = JSON.stringify({ id, object: "event", type: "ping", created: t, project: p.slug, data: {} });
  const d: DeliveryRow = {
    id, project_id: p.id, payment_id: null, event_type: "ping", url: p.webhook_url, payload, status: "pending",
    attempts: 7, // a ping is tried once: attempts=7 makes the first failure final
    next_attempt_at: t, last_status: null, last_error: null, delivered_at: null, created_at: t, updated_at: t,
  };
  await c.env.DB.prepare(
    `INSERT INTO wg_deliveries (id, project_id, payment_id, event_type, url, payload, status, attempts, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, NULL, 'ping', ?, ?, 'pending', 7, ?, ?, ?)`,
  )
    .bind(id, p.id, p.webhook_url, payload, t, t, t)
    .run();
  const r = await attemptDelivery(c.env, d, p.webhook_secret);
  return c.json({ ok: r.ok, status: r.status, error: r.error });
});

j.get("/payments", async (c) => {
  const where: string[] = [];
  const args: unknown[] = [];
  const project = c.req.query("project_id");
  if (project) (where.push("x.project_id = ?"), args.push(project));
  const status = c.req.query("status");
  if (status) (where.push("x.status = ?"), args.push(status));
  const q = c.req.query("q");
  if (q) (where.push("(x.id = ? OR x.order_id = ? OR x.wire_payment_intent_id = ?)"), args.push(q, q, q));
  const limit = Math.min(parseInt(c.req.query("limit") || "50", 10) || 50, 200);
  const offset = Math.max(parseInt(c.req.query("offset") || "0", 10) || 0, 0);
  const rows = await c.env.DB.prepare(
    `SELECT x.*, p.slug AS project_slug FROM wg_payments x JOIN wg_projects p ON p.id = x.project_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY x.created_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...args, limit + 1, offset)
    .all<PaymentRow & { project_slug: string }>();
  return c.json({
    data: rows.results.slice(0, limit).map((r) => ({ ...publicPayment(r, r.project_slug), wire_status: r.wire_status })),
    has_more: rows.results.length > limit,
  });
});

j.get("/payments/:id", async (c) => {
  const p = await c.env.DB.prepare(
    "SELECT x.*, p.slug AS project_slug FROM wg_payments x JOIN wg_projects p ON p.id = x.project_id WHERE x.id = ?",
  )
    .bind(c.req.param("id"))
    .first<PaymentRow & { project_slug: string }>();
  if (!p) return c.json({ error: { code: "not_found", message: "Payment not found" } }, 404);
  const deliveries = await c.env.DB.prepare(
    `SELECT id, event_type, url, status, attempts, next_attempt_at, last_status, last_error, delivered_at, created_at
     FROM wg_deliveries WHERE payment_id = ? ORDER BY created_at`,
  )
    .bind(p.id)
    .all();
  return c.json({
    payment: { ...publicPayment(p, p.project_slug), wire_status: p.wire_status, wire_charge_id: p.wire_charge_id, callback_url: p.callback_url },
    deliveries: deliveries.results,
  });
});

j.post("/payments/:id/sync", async (c) => {
  const p = await c.env.DB.prepare("SELECT * FROM wg_payments WHERE id = ?").bind(c.req.param("id")).first<PaymentRow>();
  if (!p) return c.json({ error: { code: "not_found", message: "Payment not found" } }, 404);
  try {
    const row = await syncPayment(c.env, c.executionCtx, p);
    return c.json({ status: row.status, wire_status: row.wire_status });
  } catch (e) {
    return c.json({ error: { code: "sync_failed", message: (e as Error).message } }, 502);
  }
});

j.post("/deliveries/:id/retry", async (c) => {
  const d = await c.env.DB.prepare(
    "SELECT d.*, p.webhook_secret AS secret FROM wg_deliveries d JOIN wg_projects p ON p.id = d.project_id WHERE d.id = ?",
  )
    .bind(c.req.param("id"))
    .first<DeliveryRow & { secret: string }>();
  if (!d) return c.json({ error: { code: "not_found", message: "Delivery not found" } }, 404);
  // A manual retry is one extra attempt; a failure keeps the delivery failed.
  const r = await attemptDelivery(c.env, d.status === "pending" ? d : { ...d, attempts: Math.max(d.attempts, 7) }, d.secret);
  return c.json(r);
});

j.get("/status", async (c) => {
  let endpoints: unknown = null;
  let wireError: string | null = null;
  try {
    endpoints = (await wire.listWebhookEndpoints(c.env)).data;
  } catch (e) {
    wireError = (e as Error).message;
  }
  return c.json({
    wire_api_key_set: !!c.env.WIRE_API_KEY,
    wire_webhook_secret_set: !!c.env.WIRE_WEBHOOK_SECRET,
    wire_webhook_url: `${c.env.PUBLIC_BASE_URL}/webhooks/wire`,
    wire_webhook_endpoints: endpoints,
    wire_error: wireError,
  });
});

// Mounted last: Hono copies a sub-app's routes when route() is called.
admin.route("/api", j);
