// Off-ramp: USDC to local currency for the coffee supplier. Backends: gaian (sandbox), mock.
// A payout sends USDC (up to `maxStroops`) from the coffee payee's account to the supplier's VietQR in VND.

export interface PayoutResult {
  backend: string;
  /** USDC actually sent, 7 decimals. */
  usdcStroops: bigint;
  fiatAmount: number;
  fiatCurrency: string;
  providerOrderId: string;
  txHash: string | null;
  /** "completed" or "failed"; "pending" if the provider has not finished yet. */
  state: "completed" | "failed" | "pending";
  detail: string;
}

export interface OffRamp {
  readonly name: string;
  /** Pays out at most `maxStroops` from the account `from` (the coffee payee). */
  payout(maxStroops: bigint, from: string): Promise<PayoutResult>;
  /** True if this backend can pay from `address`. */
  canPayFrom(address: string): boolean;
  /** Re-reads a pending payout. */
  status(providerOrderId: string): Promise<PayoutResult["state"]>;
}

export class OffRampError extends Error {}

/**
 * Mock backend: does not move money. Every result says so. Selected only by OFFRAMP_BACKEND=mock.
 */
export class MockOffRamp implements OffRamp {
  readonly name = "mock";
  canPayFrom(): boolean {
    return true;
  }
  async payout(maxStroops: bigint): Promise<PayoutResult> {
    return {
      backend: this.name,
      usdcStroops: maxStroops,
      fiatAmount: 0,
      fiatCurrency: "VND",
      providerOrderId: `mock-${Date.now()}`,
      txHash: null,
      state: "completed",
      detail: "MOCK payout: no money moved",
    };
  }
  async status(): Promise<PayoutResult["state"]> {
    return "completed";
  }
}
