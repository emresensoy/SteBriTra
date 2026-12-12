// SQLite storage (node:sqlite, built into Node.js 24).

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS gateways (
  gateway_id    TEXT PRIMARY KEY,
  owner_address TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id             INTEGER NOT NULL,
  order_ref             INTEGER NOT NULL,
  supplier_id           INTEGER NOT NULL,
  items                 TEXT NOT NULL,
  message_hex           TEXT NOT NULL,
  signature_hex         TEXT NOT NULL,
  simulated             INTEGER NOT NULL DEFAULT 0,
  total_try             REAL,
  usd_per_try           REAL,
  rate_timestamp        INTEGER,
  amount_stroops        TEXT,
  escrow_id             TEXT,
  state                 TEXT NOT NULL,
  order_gateway         TEXT,
  order_gateway_owner   TEXT,
  accept_gateway        TEXT,
  accept_gateway_owner  TEXT,
  confirm_gateway       TEXT,
  confirm_gateway_owner TEXT,
  confirmation_hash     TEXT,
  received_stroops      TEXT,
  supplier_stroops      TEXT,
  payout_id             INTEGER,
  error                 TEXT,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  UNIQUE (device_id, order_ref)
);

CREATE TABLE IF NOT EXISTS order_events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id  INTEGER NOT NULL REFERENCES orders(id),
  state     TEXT NOT NULL,
  tx_hash   TEXT,
  detail    TEXT,
  at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS confirmations (
  device_id   INTEGER NOT NULL,
  counter     INTEGER NOT NULL,
  hash        TEXT NOT NULL,
  gateway     TEXT,
  gateway_owner TEXT,
  tx_hash     TEXT,
  simulated   INTEGER NOT NULL DEFAULT 0,
  at          INTEGER NOT NULL,
  PRIMARY KEY (device_id, counter)
);

CREATE TABLE IF NOT EXISTS paid_sales (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  amount_stroops  TEXT NOT NULL,
  payer           TEXT NOT NULL,
  tx_hash         TEXT NOT NULL UNIQUE,
  state           TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- Server settings kept across restarts. payments_from_ledger: payments in earlier ledgers are not sales (set at
-- zero day, so the watcher's look-back after the restart does not count the last hour's sales again).
CREATE TABLE IF NOT EXISTS settings (
  key             TEXT PRIMARY KEY,
  value           TEXT NOT NULL
);

-- Split of each paid sale: one machine wallet split_sale call per sale (D-008).
CREATE TABLE IF NOT EXISTS sale_splits (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id         INTEGER NOT NULL UNIQUE REFERENCES paid_sales(id),
  gateway_id      TEXT,
  gateway_owner   TEXT,
  state           TEXT NOT NULL,
  tx_hash         TEXT,
  error           TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payouts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  backend         TEXT NOT NULL,
  usdc_stroops    TEXT,
  fiat_amount     INTEGER,
  fiat_currency   TEXT,
  provider_order  TEXT,
  tx_hash         TEXT,
  state           TEXT NOT NULL,
  detail          TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
`;

export type Db = DatabaseSync;

export function openDb(file: string): Db {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  // Columns added after the first deployment (CREATE TABLE IF NOT EXISTS leaves an existing table as it is).
  const orderColumns = new Set((db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>).map((c) => c.name));
  for (const c of ["accept_gateway", "accept_gateway_owner", "supplier_stroops"]) {
    if (!orderColumns.has(c)) db.exec(`ALTER TABLE orders ADD COLUMN ${c} TEXT`);
  }
  if (!orderColumns.has("supplier_stroops")) {
    // Orders released before the acceptance gateway share (D-013) paid two gateway shares.
    db.exec(`UPDATE orders SET supplier_stroops = CAST(CAST(received_stroops AS INTEGER) - 2 * (CAST(received_stroops AS INTEGER) * 100 / 9700) AS TEXT)
             WHERE received_stroops IS NOT NULL`);
  }
  return db;
}

export const now = (): number => Math.floor(Date.now() / 1000);
