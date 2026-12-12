// Watches USDC (SAC) transfer events to one address on Soroban RPC and reports each payment.

import { Address, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";

export interface Payment {
  amount: bigint;
  from: string;
  txHash: string;
  /** Ledger of the transfer. */
  ledger: number;
}

export class TransferWatcher {
  private cursor: string | undefined;
  private filters: rpc.Api.EventFilter[];

  constructor(
    private server: rpc.Server,
    usdcContractId: string,
    to: string,
    private onPayment: (p: Payment) => Promise<void>,
    /** Ledgers to look back at start-up (about 5 s each), so a restart does not miss a payment. */
    private lookback = 720,
  ) {
    // SAC transfer event topics: "transfer", from, to, asset name. Value: amount (i128), or a map with amount.
    this.filters = [
      {
        type: "contract",
        contractIds: [usdcContractId],
        topics: [[nativeToScVal("transfer", { type: "symbol" }).toXDR("base64"), "*", Address.fromString(to).toScVal().toXDR("base64"), "*"]],
      },
    ];
  }

  async tick(): Promise<void> {
    let res: rpc.Api.GetEventsResponse;
    if (this.cursor) {
      res = await this.server.getEvents({ cursor: this.cursor, filters: this.filters, limit: 100 });
    } else {
      const latest = (await this.server.getLatestLedger()).sequence;
      res = await this.server.getEvents({ startLedger: Math.max(1, latest - this.lookback), filters: this.filters, limit: 100 });
    }
    for (const e of res.events) {
      const v = scValToNative(e.value) as unknown;
      const amount = typeof v === "bigint" ? v : typeof v === "object" && v !== null && "amount" in v ? BigInt((v as { amount: bigint }).amount) : null;
      if (amount === null || amount <= 0n) continue;
      await this.onPayment({ amount, from: String(scValToNative(e.topic[1]!)), txHash: e.txHash, ledger: e.ledger });
    }
    this.cursor = res.cursor;
  }
}
