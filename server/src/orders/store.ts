// Order state machine and persistence. States: ARCHITECTURE.md section 8.

import { now, type Db } from "../db.ts";
import type { Item } from "../protocol/index.ts";

export const STATES = [
  "requested",
  "priced",
  "escrowed",
  "notified",
  "confirmed",
  "released",
  "paid_out",
  "rejected",
  "expired",
  "payout_failed",
] as const;
export type OrderState = (typeof STATES)[number];

const NEXT: Record<OrderState, OrderState[]> = {
  requested: ["priced", "rejected"],
  priced: ["escrowed", "rejected"],
  escrowed: ["notified", "confirmed", "expired"],
  notified: ["confirmed", "expired"],
  confirmed: ["released"],
  released: ["paid_out", "payout_failed"],
  payout_failed: ["paid_out", "payout_failed"],
  paid_out: [],
  rejected: [],
  expired: [],
};

export interface OrderRow {
  id: number;
  device_id: number;
  order_ref: number;
  supplier_id: number;
  items: string;
  message_hex: string;
  signature_hex: string;
  simulated: number;
  total_try: number | null;
  usd_per_try: number | null;
  rate_timestamp: number | null;
  amount_stroops: string | null;
  escrow_id: string | null;
  state: OrderState;
  order_gateway: string | null;
  order_gateway_owner: string | null;
  /** The gateway that carried the supplier card's acceptance, and its registered owner. */
  accept_gateway: string | null;
  accept_gateway_owner: string | null;
  confirm_gateway: string | null;
  confirm_gateway_owner: string | null;
  confirmation_hash: string | null;
  received_stroops: string | null;
  /** What the splitter paid the supplier (set at release). */
  supplier_stroops: string | null;
  payout_id: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface OrderEvent {
  id: number;
  order_id: number;
  state: string;
  tx_hash: string | null;
  detail: string | null;
  at: number;
}

export class TransitionError extends Error {}

type Patch = Partial<Omit<OrderRow, "id" | "state" | "created_at" | "updated_at">>;

export class OrderStore {
  constructor(private db: Db) {}

  create(o: {
    deviceId: number;
    orderRef: number;
    supplierId: number;
    items: Item[];
    messageHex: string;
    signatureHex: string;
    simulated: boolean;
    orderGateway: string | null;
    orderGatewayOwner: string | null;
  }): OrderRow {
    const t = now();
    const r = this.db
      .prepare(
        `INSERT INTO orders (device_id, order_ref, supplier_id, items, message_hex, signature_hex, simulated, state,
           order_gateway, order_gateway_owner, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?)`,
      )
      .run(
        o.deviceId,
        o.orderRef,
        o.supplierId,
        JSON.stringify(o.items),
        o.messageHex,
        o.signatureHex,
        o.simulated ? 1 : 0,
        o.orderGateway,
        o.orderGatewayOwner,
        t,
        t,
      );
    const id = Number(r.lastInsertRowid);
    this.event(id, "requested", null, o.orderGateway ? `order packet via ${o.orderGateway}` : null);
    return this.get(id)!;
  }

  get(id: number): OrderRow | undefined {
    return this.db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as OrderRow | undefined;
  }

  byRef(deviceId: number, orderRef: number): OrderRow | undefined {
    return this.db.prepare("SELECT * FROM orders WHERE device_id = ? AND order_ref = ?").get(deviceId, orderRef) as
      | OrderRow
      | undefined;
  }

  list(limit = 100): OrderRow[] {
    return this.db.prepare("SELECT * FROM orders ORDER BY id DESC LIMIT ?").all(limit) as unknown as OrderRow[];
  }

  inStates(states: OrderState[]): OrderRow[] {
    const q = `SELECT * FROM orders WHERE state IN (${states.map(() => "?").join(",")}) ORDER BY id`;
    return this.db.prepare(q).all(...states) as unknown as OrderRow[];
  }

  events(orderId: number): OrderEvent[] {
    return this.db.prepare("SELECT * FROM order_events WHERE order_id = ? ORDER BY id").all(orderId) as unknown as OrderEvent[];
  }

  /** Updates fields without a state change. */
  update(id: number, patch: Patch): void {
    const keys = Object.keys(patch);
    if (keys.length === 0) return;
    const sets = keys.map((k) => `${k} = ?`).join(", ");
    this.db
      .prepare(`UPDATE orders SET ${sets}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => (patch as Record<string, string | number | null>)[k] ?? null), now(), id);
  }

  transition(id: number, to: OrderState, patch: Patch = {}, txHash: string | null = null, detail: string | null = null): OrderRow {
    const o = this.get(id);
    if (!o) throw new TransitionError(`order ${id} not found`);
    if (!NEXT[o.state].includes(to)) throw new TransitionError(`order ${id}: ${o.state} -> ${to} not allowed`);
    this.db
      .prepare(`UPDATE orders SET state = ?, updated_at = ? WHERE id = ? AND state = ?`)
      .run(to, now(), id, o.state);
    this.update(id, patch);
    this.event(id, to, txHash, detail);
    return this.get(id)!;
  }

  event(orderId: number, state: string, txHash: string | null, detail: string | null): void {
    this.db
      .prepare("INSERT INTO order_events (order_id, state, tx_hash, detail, at) VALUES (?, ?, ?, ?, ?)")
      .run(orderId, state, txHash, detail, now());
  }
}
