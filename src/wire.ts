import type { Env } from "./types";

export class WireError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: unknown,
  ) {
    super(message);
  }
}

export interface WirePaymentIntent {
  id: string;
  object: "payment_intent";
  amount: number;
  currency: string;
  status: string;
  description?: string | null;
  metadata?: Record<string, string>;
  expires_at?: number | null;
  charge?: string | null;
  latest_charge?: string | null;
  created: number;
}

export interface WireCheckoutSession {
  id: string;
  object: "checkout_session";
  payment_intent: string;
  status: string;
  url: string;
}

async function call<T>(env: Env, method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  if (!env.WIRE_API_KEY) throw new WireError(500, "wire_not_configured", "WIRE_API_KEY is not set", null);
  const headers: Record<string, string> = { Authorization: `Bearer ${env.WIRE_API_KEY}`, Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const base = (env.WIRE_BASE_URL || "https://api.wire.mn").replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new WireError(502, "wire_unreachable", `wire.mn request failed: ${(e as Error).message}`, null);
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const err = json?.error ?? {};
    throw new WireError(res.status, err.code || err.type || "wire_error", err.message || `wire.mn HTTP ${res.status}`, json ?? text);
  }
  return json as T;
}

export const wire = {
  createPaymentIntent: (
    env: Env,
    p: { amount: number; description?: string; metadata?: Record<string, string>; expires_at?: number },
    idem: string,
  ) => call<WirePaymentIntent>(env, "POST", "/v1/payment_intents", { currency: "MNT", ...p }, idem),
  getPaymentIntent: (env: Env, id: string) =>
    call<WirePaymentIntent>(env, "GET", `/v1/payment_intents/${encodeURIComponent(id)}`),
  cancelPaymentIntent: (env: Env, id: string, idem: string) =>
    call<WirePaymentIntent>(env, "POST", `/v1/payment_intents/${encodeURIComponent(id)}/cancel`, {}, idem),
  createCheckoutSession: (
    env: Env,
    p: { payment_intent: string; success_url?: string; cancel_url?: string },
    idem: string,
  ) => call<WireCheckoutSession>(env, "POST", "/v1/checkout/sessions", p, idem),
  listCharges: (env: Env, paymentIntent: string) =>
    call<{ data: Array<{ id: string; status: string; amount_refunded?: number }> }>(
      env,
      "GET",
      `/v1/charges?payment_intent=${encodeURIComponent(paymentIntent)}&limit=10`,
    ),
  listWebhookEndpoints: (env: Env) =>
    call<{ data: Array<{ id: string; url: string; status: string; enabled_events: string[] }> }>(
      env,
      "GET",
      "/v1/webhook_endpoints",
    ),
};
