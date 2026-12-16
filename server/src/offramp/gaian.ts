// Gaian sandbox off-ramp: USDC on Stellar testnet to VND on a VietQR.
// Verified flow (docs/verification-log.md): quote -> order -> check XDR -> pay from the payout
// source (payout account signs the XDR, or Fystack sends the same payment) -> verify -> poll until completed.
//
// API notes: HMAC-SHA256 over apiKey + METHOD + path + query + body + timestamp (base64url, "="
// kept); X-Request-ID must be a UUID; body keys sorted, no spaces; verify returns HTTP 200 even on
// failure (check data.status). Gaian charges a fixed fee per payout (about 0.19 USDC in sandbox)
// and needs at least 10,000 VND.
//
// Sandbox outcomes: with `sandboxOutcome` set, every order is placed with the header `x-sandbox-outcome`
// (fail, pending, stuck, timeout, paidbutfailed), so the sandbox plays that result. Only for tests
// (scripts/gaian-outcomes.ts); refused unless the base URL is the sandbox.

import crypto from "node:crypto";
import { Asset, Horizon, Networks, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { OffRampError, type OffRamp, type PayoutResult } from "./index.ts";
import type { PayoutSource } from "./sources.ts";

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
  usdcIssuer: string;
  horizonUrl: string;
  sandboxOutcome?: SandboxOutcome;
}

/** The text memo of a transaction. A decoded XDR gives it as bytes; String() would turn them into "100,102,...". */
export function textMemo(tx: Transaction): string {
  const v = tx.memo.value;
  return typeof v === "string" ? v : Buffer.from(v as Uint8Array).toString("utf8");
}

export const SANDBOX_OUTCOMES = ["fail", "pending", "stuck", "timeout", "paidbutfailed"] as const;
export type SandboxOutcome = (typeof SANDBOX_OUTCOMES)[number];

interface Quote {
  quoteId: string;
  fiatAmount: number;
  settlementAmount: string;
  settlementBaseUsd: string;
}

export class GaianOffRamp implements OffRamp {
  readonly name = "gaian";
  private usdc: Asset;
  private horizon: Horizon.Server;

  constructor(
    private o: GaianOptions,
    private sources: PayoutSource[],
  ) {
    if (o.sandboxOutcome && !new URL(o.baseUrl).hostname.startsWith("sandbox.")) {
      throw new OffRampError("sandbox outcomes are only for the Gaian sandbox");
    }
    this.usdc = new Asset("USDC", o.usdcIssuer);
    this.horizon = new Horizon.Server(o.horizonUrl);
  }

  source(address: string): PayoutSource | undefined {
    return this.sources.find((s) => s.address === address);
  }

  canPayFrom(address: string): boolean {
    return this.source(address) !== undefined;
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, extraHeaders: Record<string, string> = {}): Promise<T> {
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
        ...extraHeaders,
      },
    });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: { message?: string } };
    if (!r.ok || j.success === false) throw new OffRampError(`Gaian ${path}: HTTP ${r.status} ${j.error?.message ?? ""}`.trim());
    return j.data as T;
  }

  private quote(vnd: number, from: string): Promise<Quote> {
    return this.call<Quote>("POST", "/api/v2/quote", {
      qrString: this.o.vietQr,
      amount: vnd,
      chainId: CHAIN_ID_STELLAR,
      settlementCurrency: "USDC",
      userId: this.o.userId,
      fromAddress: from,
    });
  }

  async balanceStroops(address: string): Promise<bigint> {
    const acc = await this.horizon.loadAccount(address);
    const line = acc.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === this.usdc.issuer);
    return line ? BigInt(Math.round(Number(line.balance) * STROOPS)) : 0n;
  }

  /** Largest VND amount (multiple of 1,000) whose settlement fits in `maxStroops`. */
  private async fit(maxStroops: bigint, from: string): Promise<Quote> {
    const max = Number(maxStroops) / STROOPS;
    const probe = await this.quote(MIN_VND * 10, from);
    const usdPerVnd = Number(probe.settlementBaseUsd) / probe.fiatAmount;
    const fixedFee = Number(probe.settlementAmount) - Number(probe.settlementBaseUsd);
    let vnd = Math.floor((max - fixedFee) / usdPerVnd / VND_STEP) * VND_STEP;
    for (let i = 0; i < 4; i++) {
      if (vnd < MIN_VND) throw new OffRampError(`${max.toFixed(2)} USDC is below Gaian's minimum payout (10,000 VND + fee)`);
      const q = await this.quote(vnd, from);
      if (Number(q.settlementAmount) <= max) return q;
      vnd -= VND_STEP;
    }
    throw new OffRampError("could not fit a quote into the available USDC");
  }

  async payout(maxStroops: bigint, from: string): Promise<PayoutResult> {
    const src = this.source(from);
    if (!src) throw new OffRampError(`no payout source for ${from}`);
    const balance = await this.balanceStroops(from);
    const available = maxStroops < balance ? maxStroops : balance;
    const q = await this.fit(available, from);
    const order = await this.call<{
      orderId: string;
      encodedTransaction: string;
      depositAddress: string;
      settlementAmount: string;
    }>("POST", "/api/v2/orders", { quoteId: q.quoteId }, this.o.sandboxOutcome ? { "x-sandbox-outcome": this.o.sandboxOutcome } : {});

    // Never sign blindly: exactly one USDC payment of the quoted amount to the deposit address, with a memo.
    const tx = TransactionBuilder.fromXDR(order.encodedTransaction, Networks.TESTNET) as Transaction;
    const op = tx.operations[0];
    const ok =
      tx.source === from &&
      tx.operations.length === 1 &&
      op?.type === "payment" &&
      op.destination === order.depositAddress &&
      op.asset.getCode() === "USDC" &&
      op.asset.getIssuer() === this.usdc.issuer &&
      Number(op.amount) === Number(order.settlementAmount) &&
      tx.memo.type === "text";
    if (!ok || op?.type !== "payment") throw new OffRampError("Gaian order transaction does not match the quote; not paid");
    const txHash = await src.send({
      tx,
      destination: op.destination,
      amount: op.amount,
      memoText: textMemo(tx),
      reference: order.orderId,
    });

    const base = {
      backend: this.name,
      usdcStroops: BigInt(Math.round(Number(order.settlementAmount) * STROOPS)),
      fiatAmount: q.fiatAmount,
      fiatCurrency: "VND",
      providerOrderId: order.orderId,
      txHash,
    };
    // The USDC has left the payout source: from here on, an error must not lose the transaction hash, or the
    // orders could be paid again. If the verify call fails, the payout stays pending and is re-read later.
    let v: { status: number; statusLabel?: string; message?: string };
    try {
      v = await this.call("POST", `/api/v2/orders/${order.orderId}/verify`, { transactionHash: txHash });
    } catch (e) {
      return { ...base, state: "pending", detail: `paid (tx ${txHash}); verify call failed, status re-read later: ${(e as Error).message}` };
    }
    if (v.status === 2) return { ...base, state: "failed", detail: `verify failed after the USDC was sent: ${v.message ?? ""}` };

    let state: PayoutResult["state"] = "pending";
    for (let i = 0; i < 18 && state === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      state = await this.status(order.orderId);
    }
    return { ...base, state, detail: `Gaian order ${order.orderId} paid from the ${src.name}: ${state}` };
  }

  async status(orderId: string): Promise<PayoutResult["state"]> {
    const o = await this.call<{ status: number }>("GET", `/api/v2/orders/${orderId}`);
    const name = ORDER_STATUS[Number(o.status)] ?? String(o.status);
    if (name === "completed") return "completed";
    if (["failed", "cancelled", "expired"].includes(name)) return "failed";
    return "pending";
  }
}
