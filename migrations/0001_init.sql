-- WireGateway schema. All tables are prefixed wg_ (shared D1 database).

CREATE TABLE IF NOT EXISTS wg_projects (
  id             TEXT PRIMARY KEY,
  slug           TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  api_key_hash   TEXT NOT NULL UNIQUE,
  api_key_prefix TEXT NOT NULL,
  webhook_secret TEXT NOT NULL,
  webhook_url    TEXT,
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wg_payments (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL REFERENCES wg_projects(id),
  order_id               TEXT,
  idempotency_key        TEXT,
  amount                 INTEGER NOT NULL,
  currency               TEXT NOT NULL DEFAULT 'MNT',
  description            TEXT,
  status                 TEXT NOT NULL,
  wire_status            TEXT,
  wire_payment_intent_id TEXT UNIQUE,
  wire_checkout_id       TEXT,
  wire_charge_id         TEXT,
  checkout_url           TEXT,
  callback_url           TEXT,
  return_url             TEXT,
  cancel_url             TEXT,
  metadata               TEXT,
  amount_refunded        INTEGER NOT NULL DEFAULT 0,
  expires_at             INTEGER,
  paid_at                INTEGER,
  synced_at              INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  UNIQUE (project_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS wg_payments_project_created ON wg_payments (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS wg_payments_order ON wg_payments (project_id, order_id);
CREATE INDEX IF NOT EXISTS wg_payments_status ON wg_payments (status, created_at);
CREATE INDEX IF NOT EXISTS wg_payments_charge ON wg_payments (wire_charge_id);

-- wire.mn events already processed (dedupe on event id).
CREATE TABLE IF NOT EXISTS wg_wire_events (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  payment_id  TEXT,
  received_at INTEGER NOT NULL,
  payload     TEXT NOT NULL
);

-- Outgoing webhooks to projects.
CREATE TABLE IF NOT EXISTS wg_deliveries (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL,
  payment_id      TEXT,
  event_type      TEXT NOT NULL,
  url             TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  last_status     INTEGER,
  last_error      TEXT,
  delivered_at    INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wg_deliveries_due ON wg_deliveries (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS wg_deliveries_payment ON wg_deliveries (payment_id, created_at);
