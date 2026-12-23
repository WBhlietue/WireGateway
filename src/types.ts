export interface Env {
  DB: D1Database;
  WIRE_BASE_URL: string;
  PUBLIC_BASE_URL: string;
  WIRE_API_KEY?: string;
  WIRE_WEBHOOK_SECRET?: string;
  ADMIN_PASSWORD?: string;
}

export interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  api_key_hash: string;
  api_key_prefix: string;
  webhook_secret: string;
  webhook_url: string | null;
  active: number;
  created_at: number;
  updated_at: number;
}

export interface PaymentRow {
  id: string;
  project_id: string;
  order_id: string | null;
  idempotency_key: string | null;
  amount: number;
  currency: string;
  description: string | null;
  status: PaymentStatus;
  wire_status: string | null;
  wire_payment_intent_id: string | null;
  wire_checkout_id: string | null;
  wire_charge_id: string | null;
  checkout_url: string | null;
  callback_url: string | null;
  return_url: string | null;
  cancel_url: string | null;
  metadata: string | null;
  amount_refunded: number;
  expires_at: number | null;
  paid_at: number | null;
  synced_at: number | null;
  created_at: number;
  updated_at: number;
}

export type PaymentStatus = "pending" | "succeeded" | "failed" | "canceled" | "refunded";

export interface DeliveryRow {
  id: string;
  project_id: string;
  payment_id: string | null;
  event_type: string;
  url: string;
  payload: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  next_attempt_at: number | null;
  last_status: number | null;
  last_error: string | null;
  delivered_at: number | null;
  created_at: number;
  updated_at: number;
}
