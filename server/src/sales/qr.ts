// Paid sales. The machine's display shows the machine wallet address as a QR code and the price.
// A customer scans it with a wallet (tested: Freighter mobile) and pays the price in USDC. The
// server watches USDC transfer events to the machine wallet; every payment of exactly SALE_PRICE is
// one sale: it is stored, and the server sends a sale request downlink to Card A (Class C) with the
// sale id. Other amounts (for example an operator top-up) are logged and are not sales.
//
// A sale request can cause one sale and nothing else; orders are still built and signed by the card.
//
// Split of each sale (D-008): right after the sale request the server calls the machine wallet's
// `split_sale`, which pays fixed shares (3 % platform, 2 % gateway owner) and keeps the rest. The
// gateway is the one that serves Card A (it heard Card A's latest uplink best; TTN sends the sale
// request through it); unknown or unregistered: the contract pays the fund. The contract splits only
// money that came in, once per sale price.

import type { Db } from "../db.ts";
import { now } from "../db.ts";
import { encodeSaleRequest } from "../protocol/index.ts";
import { formatUsdc } from "../pricing/index.ts";

/**
 * 2 USDC (7 decimals): one cup of coffee, priced at 100 TRY (about 2 USDC at the rate of 2026-12-11; the
 * price is fixed in USDC because the QR code carries no amount). The card shows the same price
 * (firmware CONFIG_STEBRITRA_PRICE_TEXT).
 */
export const SALE_PRICE = 20_000_000n;
const MAX_SPLIT_ATTEMPTS = 5;

export type SaleState = "paid" | "sent";

export interface SaleRow {
  id: number;
  amount_stroops: string;
  payer: string;
  tx_hash: string;
  state: SaleState;
  created_at: number;
  updated_at: number;
}

export interface SaleSplitOptions {
  /** Calls the machine wallet's split_sale (`null`: the fund gets the gateway share); returns the tx hash. */
  splitSale(gatewayOwner: string | null): Promise<string>;
  servingGateway(): { creditedGateway: string | null; owner: string | null } | null;
}

export interface SplitRow {
  id: number;
  sale_id: number;
  gateway_id: string | null;
  gateway_owner: string | null;
  state: "pending" | "done" | "failed";
  tx_hash: string | null;
  error: string | null;
  attempts: number;
}

export interface PaidSalesOptions {
  db: Db;
  downlinks: { push(deviceId: string, payload: Buffer): Promise<boolean> };
  machineDevice: string;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  /** Without it, sales are not split. */
  split?: SaleSplitOptions;
}

export class PaidSales {
  constructor(private o: PaidSalesOptions) {}

  list(limit = 50): SaleRow[] {
    return this.o.db.prepare("SELECT * FROM paid_sales ORDER BY id DESC LIMIT ?").all(limit) as unknown as SaleRow[];
  }

  /** A USDC transfer to the machine wallet (events can be seen twice; the tx hash makes it once). */
  async onPayment(p: { amount: bigint; from: string; txHash: string; ledger?: number }): Promise<void> {
    // Before the last zero day (the watcher looks back an hour after a restart): already counted, not a sale now.
    const floor = this.o.db.prepare("SELECT value FROM settings WHERE key = 'payments_from_ledger'").get() as { value: string } | undefined;
    if (floor && p.ledger !== undefined && p.ledger < Number(floor.value)) return;
    if (p.amount !== SALE_PRICE) {
      this.o.log("payment to the machine wallet is not a sale (amount differs from the price)", { amount: formatUsdc(p.amount), from: p.from, tx: p.txHash });
      return;
    }
    // Checked first: an insert that hits the conflict would still use up an AUTOINCREMENT id (the watcher
    // sees the last hour's payments again after a restart), leaving gaps in the sale numbers.
    if (this.o.db.prepare("SELECT 1 FROM paid_sales WHERE tx_hash = ?").get(p.txHash)) return;
    const ts = now();
    const r = this.o.db
      .prepare("INSERT INTO paid_sales (amount_stroops, payer, tx_hash, state, created_at, updated_at) VALUES (?, ?, ?, 'paid', ?, ?) ON CONFLICT(tx_hash) DO NOTHING RETURNING id")
      .get(p.amount.toString(), p.from, p.txHash, ts, ts) as { id: number } | undefined;
    if (!r) return; // seen before
    this.o.log("sale paid", { id: r.id, from: p.from, tx: p.txHash });
    this.planSplit(r.id);
    await this.sendPaid();
    await this.settleSplits();
  }

  split(saleId: number): SplitRow | undefined {
    return this.o.db.prepare("SELECT * FROM sale_splits WHERE sale_id = ?").get(saleId) as unknown as SplitRow | undefined;
  }

  /** Records which gateway owner gets the sale's gateway share; settleSplits pays it. */
  private planSplit(saleId: number): void {
    if (!this.o.split) return;
    const gw = this.o.split.servingGateway();
    const ts = now();
    this.o.db
      .prepare(
        "INSERT INTO sale_splits (sale_id, gateway_id, gateway_owner, state, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?) ON CONFLICT(sale_id) DO NOTHING",
      )
      .run(saleId, gw?.owner ? gw.creditedGateway : null, gw?.owner ?? null, ts, ts);
  }

  /** Splits pending sales, oldest first; a failed split is tried again up to MAX_SPLIT_ATTEMPTS times. */
  async settleSplits(): Promise<void> {
    const sp = this.o.split;
    if (!sp) return;
    const pending = this.o.db.prepare("SELECT * FROM sale_splits WHERE state = 'pending' ORDER BY id").all() as unknown as SplitRow[];
    for (const r of pending) {
      try {
        const hash = await sp.splitSale(r.gateway_owner);
        this.o.db.prepare("UPDATE sale_splits SET state = 'done', tx_hash = ?, error = NULL, updated_at = ? WHERE id = ?").run(hash, now(), r.id);
        this.o.log("sale split", { sale: r.sale_id, gateway: r.gateway_id, owner: r.gateway_owner ?? "fund", tx: hash });
      } catch (e) {
        const attempts = r.attempts + 1;
        const state = attempts >= MAX_SPLIT_ATTEMPTS ? "failed" : "pending";
        this.o.db.prepare("UPDATE sale_splits SET attempts = ?, state = ?, error = ?, updated_at = ? WHERE id = ?").run(attempts, state, (e as Error).message, now(), r.id);
        this.o.log("sale split failed", { sale: r.sale_id, attempts, state, error: (e as Error).message });
        return; // keep the order of sales
      }
    }
  }

  /** Sends the sale request for paid sales, oldest first (also retries after a refused downlink). */
  async sendPaid(): Promise<void> {
    const paid = this.o.db.prepare("SELECT * FROM paid_sales WHERE state = 'paid' ORDER BY id").all() as unknown as SaleRow[];
    for (const s of paid) {
      const ok = await this.o.downlinks.push(this.o.machineDevice, encodeSaleRequest(s.id)).catch(() => false);
      if (!ok) {
        this.o.log("sale request downlink refused; will retry", { id: s.id });
        return;
      }
      this.o.db.prepare("UPDATE paid_sales SET state = 'sent', updated_at = ? WHERE id = ?").run(now(), s.id);
      this.o.log("sale request sent to the machine", { id: s.id });
    }
  }
}
