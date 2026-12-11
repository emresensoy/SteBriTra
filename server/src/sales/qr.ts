// Paid sales. The machine's display shows the machine wallet address as a QR code and the price.
// A customer scans it with a wallet (tested: Freighter mobile) and pays the price in USDC. The
// server watches USDC transfer events to the machine wallet; every payment of exactly SALE_PRICE is
// one sale: it is stored, and the server sends a sale request downlink to Card A (Class C) with the
// sale id. Other amounts (for example an operator top-up) are logged and are not sales.
//
// A sale request can cause one sale and nothing else; orders are still built and signed by the card.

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

export interface PaidSalesOptions {
  db: Db;
  downlinks: { push(deviceId: string, payload: Buffer): Promise<boolean> };
  machineDevice: string;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

export class PaidSales {
  constructor(private o: PaidSalesOptions) {}

  list(limit = 50): SaleRow[] {
    return this.o.db.prepare("SELECT * FROM paid_sales ORDER BY id DESC LIMIT ?").all(limit) as unknown as SaleRow[];
  }

  /** A USDC transfer to the machine wallet (events can be seen twice; the tx hash makes it once). */
  async onPayment(p: { amount: bigint; from: string; txHash: string }): Promise<void> {
    if (p.amount !== SALE_PRICE) {
      this.o.log("payment to the machine wallet is not a sale (amount differs from the price)", { amount: formatUsdc(p.amount), from: p.from, tx: p.txHash });
      return;
    }
    const ts = now();
    const r = this.o.db
      .prepare("INSERT INTO paid_sales (amount_stroops, payer, tx_hash, state, created_at, updated_at) VALUES (?, ?, ?, 'paid', ?, ?) ON CONFLICT(tx_hash) DO NOTHING RETURNING id")
      .get(p.amount.toString(), p.from, p.txHash, ts, ts) as { id: number } | undefined;
    if (!r) return; // seen before
    this.o.log("sale paid", { id: r.id, from: p.from, tx: p.txHash });
    await this.sendPaid();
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
