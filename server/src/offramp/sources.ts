// Where the USDC of a payout comes from: the account that holds the coffee supplier's share.
// The coffee payee in the wallet contract decides which source pays (see OrderService.payoutCoffeeSupplier).
//
// - AccountSource: a plain Stellar account whose secret the server holds. Signs the provider's transaction.
// - FystackSource: the supplier's Fystack custody wallet. The server cannot sign for it; it asks Fystack
//   for a withdrawal with the same destination, amount and text memo as the provider's transaction.

import { Horizon, Keypair, type Transaction } from "@stellar/stellar-sdk";
import type { Fystack } from "../custody/fystack.ts";
import { OffRampError } from "./index.ts";

/** The one USDC payment that a payout provider asks for. */
export interface PaymentRequest {
  /** Provider-built transaction (source = the payout source's address). */
  tx: Transaction;
  destination: string;
  amount: string;
  memoText: string;
  /** Stable per provider order, so a retried request does not pay twice. */
  reference: string;
}

export interface PayoutSource {
  readonly name: string;
  readonly address: string;
  /** Sends the payment and returns the transaction hash once it is on-chain. */
  send(p: PaymentRequest): Promise<string>;
}

export class AccountSource implements PayoutSource {
  readonly name = "payout account";
  private kp: Keypair;
  constructor(
    secret: string,
    private horizon: Horizon.Server,
  ) {
    this.kp = Keypair.fromSecret(secret);
  }
  get address(): string {
    return this.kp.publicKey();
  }
  async send(p: PaymentRequest): Promise<string> {
    p.tx.sign(this.kp);
    const sent = await this.horizon.submitTransaction(p.tx);
    return sent.hash;
  }
}

export class FystackSource implements PayoutSource {
  readonly name = "Fystack wallet";
  constructor(
    private fystack: Fystack,
    readonly address: string,
    private usdcAssetId: string,
    /** How long to wait for approval and execution. A provider order expires if the payment is late. */
    private timeoutMs = 150_000,
    private pollMs = 5_000,
  ) {}

  async send(p: PaymentRequest): Promise<string> {
    const w = await this.fystack.withdraw(this.usdcAssetId, p.amount, p.destination, p.memoText, p.reference);
    const deadline = Date.now() + this.timeoutMs;
    let last = w.status;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      const s = await this.fystack.withdrawal(w.id);
      last = s.status;
      if (s.status === "SUCCESS" && s.txHash) return s.txHash;
      if (["FAILED", "CANCELLED", "REJECTED"].includes(s.status)) {
        throw new OffRampError(`Fystack withdrawal ${w.id} ${s.status.toLowerCase()}${s.reason ? `: ${s.reason}` : ""}`);
      }
    }
    throw new OffRampError(
      last === "PENDING_APPROVAL"
        ? `Fystack withdrawal ${w.id} is waiting for approval in the Fystack dashboard. If it is approved after the Gaian order expired, the USDC goes to an expired order.`
        : `Fystack withdrawal ${w.id} not finished (${last})`,
    );
  }
}
