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
  confirm_gateway       TEXT,
  confirm_gateway_owner TEXT,
  confirmation_hash     TEXT,
  received_stroops      TEXT,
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

-- Shares of each paid sale, paid out of the machine wallet after the sale (D-008).
CREATE TABLE IF NOT EXISTS sale_splits (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id         INTEGER NOT NULL REFERENCES paid_sales(id),
  receiver        TEXT NOT NULL,
  address         TEXT NOT NULL,
  gateway_id      TEXT,
  amount_stroops  TEXT NOT NULL,
  state           TEXT NOT NULL,
  tx_hash         TEXT,
  error           TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (sale_id, receiver)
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
  return db;
}

export const now = (): number => Math.floor(Date.now() / 1000);
