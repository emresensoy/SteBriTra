// Paid sales. The machine's display shows the machine wallet address as a QR code and the price.
// A customer scans it with a wallet (tested: Freighter mobile) and pays the price in USDC. The
// server watches USDC transfer events to the machine wallet; every payment of exactly SALE_PRICE is
// one sale: it is stored, and the server sends a sale request downlink to Card A (Class C) with the
// sale id. Other amounts (for example an operator top-up) are logged and are not sales.
//
// A sale request can cause one sale and nothing else; orders are still built and signed by the card.
//
// Split of each sale (D-008): 3 % to the platform and 2 % to the owner of the gateway that serves Card A
// (the one that heard its latest uplink best; TTN sends the sale request through it), or to the network
// fund when that gateway is unknown or not registered. The rest stays in the machine wallet. The shares
// are paid by the machine wallet's admin (`withdraw`) right after the sale request.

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
export const SALE_PLATFORM_BPS = 300n;
export const SALE_GATEWAY_BPS = 200n;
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
  /** Pays `amount` stroops of USDC out of the machine wallet; returns the transaction hash. */
  withdraw(to: string, amount: bigint): Promise<string>;
  platform: string;
  fund: string;
  servingGateway(): { creditedGateway: string | null; owner: string | null } | null;
}

export interface SplitRow {
  id: number;
  sale_id: number;
  receiver: string;
  address: string;
  gateway_id: string | null;
  amount_stroops: string;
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
    this.planSplit(r.id, p.amount);
    await this.sendPaid();
    await this.settleSplits();
  }

  splits(saleId: number): SplitRow[] {
    return this.o.db.prepare("SELECT * FROM sale_splits WHERE sale_id = ? ORDER BY id").all(saleId) as unknown as SplitRow[];
  }

  /** Records the shares of a sale; they are paid by settleSplits. */
  private planSplit(saleId: number, amount: bigint): void {
    const sp = this.o.split;
    if (!sp) return;
    const gw = sp.servingGateway();
    const shares = [
      { receiver: "platform", address: sp.platform, gateway: null as string | null, amount: (amount * SALE_PLATFORM_BPS) / 10_000n },
      gw?.owner
        ? { receiver: "gateway", address: gw.owner, gateway: gw.creditedGateway, amount: (amount * SALE_GATEWAY_BPS) / 10_000n }
        : { receiver: "fund", address: sp.fund, gateway: null, amount: (amount * SALE_GATEWAY_BPS) / 10_000n },
    ];
    const ts = now();
    for (const sh of shares) {
      this.o.db
        .prepare(
          "INSERT INTO sale_splits (sale_id, receiver, address, gateway_id, amount_stroops, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT(sale_id, receiver) DO NOTHING",
        )
        .run(saleId, sh.receiver, sh.address, sh.gateway, sh.amount.toString(), ts, ts);
    }
  }

  /** Pays pending shares, oldest first; a failed payment is tried again up to MAX_SPLIT_ATTEMPTS times. */
  async settleSplits(): Promise<void> {
    const sp = this.o.split;
    if (!sp) return;
    const pending = this.o.db.prepare("SELECT * FROM sale_splits WHERE state = 'pending' ORDER BY id").all() as unknown as SplitRow[];
    for (const r of pending) {
      try {
        const hash = await sp.withdraw(r.address, BigInt(r.amount_stroops));
        this.o.db.prepare("UPDATE sale_splits SET state = 'done', tx_hash = ?, error = NULL, updated_at = ? WHERE id = ?").run(hash, now(), r.id);
        this.o.log("sale share paid", { sale: r.sale_id, receiver: r.receiver, gateway: r.gateway_id, amount: formatUsdc(BigInt(r.amount_stroops)), tx: hash });
      } catch (e) {
        const attempts = r.attempts + 1;
        const state = attempts >= MAX_SPLIT_ATTEMPTS ? "failed" : "pending";
        this.o.db.prepare("UPDATE sale_splits SET attempts = ?, state = ?, error = ?, updated_at = ? WHERE id = ?").run(attempts, state, (e as Error).message, now(), r.id);
        this.o.log("sale share failed", { sale: r.sale_id, receiver: r.receiver, attempts, state, error: (e as Error).message });
        return; // keep the order of payments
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
