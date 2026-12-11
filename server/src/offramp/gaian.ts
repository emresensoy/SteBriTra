// Gaian sandbox off-ramp: USDC on Stellar testnet to VND on a VietQR.
// Verified flow (docs/verification-log.md): quote -> order -> check XDR -> sign with payout
// account -> submit -> verify -> poll until completed.
//
// API notes: HMAC-SHA256 over apiKey + METHOD + path + query + body + timestamp (base64url, "="
// kept); X-Request-ID must be a UUID; body keys sorted, no spaces; verify returns HTTP 200 even on
// failure (check data.status). Gaian charges a fixed fee per payout (about 0.19 USDC in sandbox)
// and needs at least 10,000 VND.

import crypto from "node:crypto";
import { Asset, Horizon, Keypair, Networks, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { OffRampError, type OffRamp, type PayoutResult } from "./index.ts";

const CHAIN_ID_STELLAR = 148;
const MIN_VND = 10_000;
const VND_STEP = 1_000;
const STROOPS = 10_000_000;

const ORDER_STATUS: Record<number, string> = {
  1: "awaiting_deposit",
  2: "payment_received",
  3: "queued",
  4: "processing",
  10: "completed",
  20: "failed",
  21: "cancelled",
  22: "expired",
};

export interface GaianOptions {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  userId: string;
  vietQr: string;
  payoutSecret: string;
  usdcIssuer: string;
  horizonUrl: string;
}

interface Quote {
  quoteId: string;
  fiatAmount: number;
  settlementAmount: string;
  settlementBaseUsd: string;
}

export class GaianOffRamp implements OffRamp {
  readonly name = "gaian";
  private payout_: Keypair;
  private usdc: Asset;
  private horizon: Horizon.Server;

  constructor(private o: GaianOptions) {
    this.payout_ = Keypair.fromSecret(o.payoutSecret);
    this.usdc = new Asset("USDC", o.usdcIssuer);
    this.horizon = new Horizon.Server(o.horizonUrl);
  }

  get payoutAddress(): string {
    return this.payout_.publicKey();
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<T> {
    const ts = Math.floor(Date.now() / 1000).toString();
    const b = body ? JSON.stringify(Object.fromEntries(Object.keys(body).sort().map((k) => [k, body[k]]))) : "";
    const sig = crypto
      .createHmac("sha256", this.o.apiSecret)
      .update(this.o.apiKey + method + path + b + ts)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    const r = await fetch(this.o.baseUrl + path, {
      method,
      body: b || undefined,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "stebritra-server/0.1",
        "X-Request-ID": crypto.randomUUID(),
        "X-Gaian-Key": this.o.apiKey,
        "X-Gaian-Signature": sig,
        "X-Gaian-Timestamp": ts,
      },
    });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: { message?: string } };
    if (!r.ok || j.success === false) throw new OffRampError(`Gaian ${path}: HTTP ${r.status} ${j.error?.message ?? ""}`.trim());
    return j.data as T;
  }

  private quote(vnd: number): Promise<Quote> {
    return this.call<Quote>("POST", "/api/v2/quote", {
      qrString: this.o.vietQr,
      amount: vnd,
      chainId: CHAIN_ID_STELLAR,
      settlementCurrency: "USDC",
      userId: this.o.userId,
      fromAddress: this.payout_.publicKey(),
    });
  }

  async balanceStroops(): Promise<bigint> {
    const acc = await this.horizon.loadAccount(this.payout_.publicKey());
    const line = acc.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === this.usdc.issuer);
    return line ? BigInt(Math.round(Number(line.balance) * STROOPS)) : 0n;
  }

  /** Largest VND amount (multiple of 1,000) whose settlement fits in `maxStroops`. */
  private async fit(maxStroops: bigint): Promise<Quote> {
    const max = Number(maxStroops) / STROOPS;
    const probe = await this.quote(MIN_VND * 10);
    const usdPerVnd = Number(probe.settlementBaseUsd) / probe.fiatAmount;
    const fixedFee = Number(probe.settlementAmount) - Number(probe.settlementBaseUsd);
    let vnd = Math.floor((max - fixedFee) / usdPerVnd / VND_STEP) * VND_STEP;
    for (let i = 0; i < 4; i++) {
      if (vnd < MIN_VND) throw new OffRampError(`${max.toFixed(2)} USDC is below Gaian's minimum payout (10,000 VND + fee)`);
      const q = await this.quote(vnd);
      if (Number(q.settlementAmount) <= max) return q;
      vnd -= VND_STEP;
    }
    throw new OffRampError("could not fit a quote into the available USDC");
  }

  async payout(maxStroops: bigint): Promise<PayoutResult> {
    const balance = await this.balanceStroops();
    const available = maxStroops < balance ? maxStroops : balance;
    const q = await this.fit(available);
    const order = await this.call<{
      orderId: string;
      encodedTransaction: string;
      depositAddress: string;
      settlementAmount: string;
      memo: string;
    }>("POST", "/api/v2/orders", { quoteId: q.quoteId });

    // Never sign blindly: exactly one USDC payment of the quoted amount to the deposit address, with a memo.
    const tx = TransactionBuilder.fromXDR(order.encodedTransaction, Networks.TESTNET) as Transaction;
    const op = tx.operations[0];
    const ok =
      tx.source === this.payout_.publicKey() &&
      tx.operations.length === 1 &&
      op?.type === "payment" &&
      op.destination === order.depositAddress &&
      op.asset.getCode() === "USDC" &&
      op.asset.getIssuer() === this.usdc.issuer &&
      Number(op.amount) === Number(order.settlementAmount) &&
      tx.memo.type !== "none";
    if (!ok) throw new OffRampError("Gaian order transaction does not match the quote; not signed");
    tx.sign(this.payout_);
    const sent = await this.horizon.submitTransaction(tx);

    const v = await this.call<{ status: number; statusLabel?: string; message?: string }>(
      "POST",
      `/api/v2/orders/${order.orderId}/verify`,
      { transactionHash: sent.hash },
    );
    const base = {
      backend: this.name,
      usdcStroops: BigInt(Math.round(Number(order.settlementAmount) * STROOPS)),
      fiatAmount: q.fiatAmount,
      fiatCurrency: "VND",
      providerOrderId: order.orderId,
      txHash: sent.hash,
    };
    if (v.status === 2) return { ...base, state: "failed", detail: `verify failed: ${v.message ?? ""}` };

    let state: PayoutResult["state"] = "pending";
    for (let i = 0; i < 18 && state === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      state = await this.status(order.orderId);
    }
    return { ...base, state, detail: `Gaian order ${order.orderId}: ${state}` };
  }

  async status(orderId: string): Promise<PayoutResult["state"]> {
    const o = await this.call<{ status: number }>("GET", `/api/v2/orders/${orderId}`);
    const name = ORDER_STATUS[Number(o.status)] ?? String(o.status);
    if (name === "completed") return "completed";
    if (["failed", "cancelled", "expired"].includes(name)) return "failed";
    return "pending";
  }
}
