// QR sales with a wallet payment.
//
// The machine's display shows a QR code with its device id and a one-time token. The customer page
// asks for a quote: the price (SALE_PRICE) plus a few stroops that make the amount unique among the
// open quotes. The customer pays that exact USDC amount from a wallet to the machine wallet contract.
// The server watches USDC transfer events to the machine wallet; the payment whose amount matches an
// open quote marks it paid, and the server sends the token to Card A in a sale request downlink
// (Class C). The card records one sale only if the token is the one on its display.
//
// Mobile wallets cannot always attach a memo to a payment to a contract address, so the amount is the
// reference. A sale request can cause one sale and nothing else; orders are still built and signed by
// the card.

import type { Db } from "../db.ts";
import { now } from "../db.ts";
import { encodeSaleRequest } from "../protocol/index.ts";
import { formatUsdc } from "../pricing/index.ts";

export const SALE_PRICE = 10_000_000n; // 1 USDC (7 decimals)
const MAX_EXTRA = 99_999; // unique part: up to 0.0099999 USDC
const QUOTE_TTL_S = 30 * 60;
const MAX_OPEN = 50;

export type SaleState = "awaiting_payment" | "paid" | "sent" | "expired";

export interface SaleRow {
  id: number;
  device_id: number;
  token: string;
  amount_stroops: string;
  state: SaleState;
  payer: string | null;
  tx_hash: string | null;
  created_at: number;
  updated_at: number;
}

export interface QrSalesOptions {
  db: Db;
  downlinks: { push(deviceId: string, payload: Buffer): Promise<boolean> };
  machineDevice: string;
  /** Device id registered in the machine wallet (the one the card prints in its QR code). */
  registeredDeviceId: () => Promise<number | null>;
  /** Where the customer pays: the machine wallet contract. */
  destination: string;
  usdcIssuer: string;
  explorer: string;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  random?: () => number;
}

export type Result<T> = ({ ok: true } & T) | { ok: false; status: number; error: string };

const TOKEN = /^[0-9A-F]{8}$/;

export class QrSales {
  constructor(private o: QrSalesOptions) {}

  view(r: SaleRow) {
    return {
      id: r.id,
      deviceId: r.device_id,
      state: r.state,
      amountUsdc: formatUsdc(BigInt(r.amount_stroops)),
      asset: { code: "USDC", issuer: this.o.usdcIssuer },
      destination: this.o.destination,
      network: "testnet",
      expiresAt: r.created_at + QUOTE_TTL_S,
      payer: r.payer,
      txHash: r.tx_hash,
      txUrl: r.tx_hash ? `${this.o.explorer}/tx/${r.tx_hash}` : null,
    };
  }

  get(id: number): SaleRow | undefined {
    return this.o.db.prepare("SELECT * FROM sales WHERE id = ?").get(id) as SaleRow | undefined;
  }

  /** Quote for the QR code: the same token always returns the same sale (one sale per token). */
  async quote(deviceId: unknown, token: unknown): Promise<Result<{ sale: ReturnType<QrSales["view"]> }>> {
    const t = typeof token === "string" ? token.toUpperCase() : "";
    if (!Number.isInteger(deviceId) || !TOKEN.test(t)) return { ok: false, status: 400, error: "invalid QR code" };
    const registered = await this.o.registeredDeviceId().catch(() => null);
    if (registered === null || deviceId !== registered) return { ok: false, status: 404, error: "unknown machine" };
    this.expire();
    const existing = this.o.db.prepare("SELECT * FROM sales WHERE token = ?").get(t) as SaleRow | undefined;
    if (existing) {
      if (existing.state === "expired") return { ok: false, status: 410, error: "this QR code has expired; scan the machine again" };
      return { ok: true, sale: this.view(existing) };
    }
    const open = this.open();
    if (open.length >= MAX_OPEN) return { ok: false, status: 429, error: "too many open payments; try again later" };
    const taken = new Set(open.map((r) => r.amount_stroops));
    let amount: bigint;
    do amount = SALE_PRICE + BigInt(1 + Math.floor((this.o.random ?? Math.random)() * MAX_EXTRA));
    while (taken.has(amount.toString()));
    const ts = now();
    const r = this.o.db
      .prepare("INSERT INTO sales (device_id, token, amount_stroops, state, created_at, updated_at) VALUES (?, ?, ?, 'awaiting_payment', ?, ?) RETURNING *")
      .get(deviceId, t, amount.toString(), ts, ts) as unknown as SaleRow;
    this.o.log("sale quoted", { id: r.id, amount: formatUsdc(amount) });
    return { ok: true, sale: this.view(r) };
  }

  private open(): SaleRow[] {
    return this.o.db.prepare("SELECT * FROM sales WHERE state = 'awaiting_payment'").all() as unknown as SaleRow[];
  }

  private expire(): void {
    this.o.db.prepare("UPDATE sales SET state = 'expired', updated_at = ? WHERE state = 'awaiting_payment' AND created_at < ?").run(now(), now() - QUOTE_TTL_S);
  }

  private setState(id: number, state: SaleState): void {
    this.o.db.prepare("UPDATE sales SET state = ?, updated_at = ? WHERE id = ?").run(state, now(), id);
  }

  /** A USDC transfer to the machine wallet. Matches it to an open quote by the exact amount. */
  async onPayment(p: { amount: bigint; from: string; txHash: string }): Promise<void> {
    if (this.o.db.prepare("SELECT 1 FROM sales WHERE tx_hash = ?").get(p.txHash)) return; // seen before
    this.expire();
    const sale = this.open().find((r) => BigInt(r.amount_stroops) === p.amount);
    if (!sale) {
      // Not a customer payment (for example a top-up of the machine wallet) or a wrong amount.
      this.o.log("payment to the machine wallet not matched to a sale", { amount: formatUsdc(p.amount), from: p.from, tx: p.txHash });
      return;
    }
    this.o.db.prepare("UPDATE sales SET state = 'paid', payer = ?, tx_hash = ?, updated_at = ? WHERE id = ?").run(p.from, p.txHash, now(), sale.id);
    this.o.log("sale paid", { id: sale.id, amount: formatUsdc(p.amount), tx: p.txHash });
    await this.sendPaid();
  }

  /** Sends the sale request for paid sales (also retries after a refused downlink). */
  async sendPaid(): Promise<void> {
    const paid = this.o.db.prepare("SELECT * FROM sales WHERE state = 'paid' ORDER BY id").all() as unknown as SaleRow[];
    for (const s of paid) {
      const ok = await this.o.downlinks.push(this.o.machineDevice, encodeSaleRequest(parseInt(s.token, 16))).catch(() => false);
      if (!ok) {
        this.o.log("sale request downlink refused; will retry", { id: s.id });
        return;
      }
      this.setState(s.id, "sent");
      this.o.log("sale request sent to the machine", { id: s.id });
    }
  }
}
