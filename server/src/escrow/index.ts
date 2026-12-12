// Escrow backend. One backend: Trustless Work single-release escrow (docs/decisions.md D-001).
// The server deploys each escrow through the Trustless Work API and signs only as the fee payer.
// Funding, approval and release are done by the machine wallet contract itself.

import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { sc, type Chain } from "../chain/index.ts";
import { formatUsdc } from "../pricing/index.ts";

export interface EscrowRequest {
  orderKey: string;
  title: string;
  description: string;
  amountStroops: bigint;
}

export interface EscrowBackend {
  readonly name: string;
  deploy(req: EscrowRequest): Promise<{ escrowId: string; txHash: string }>;
  /** Returns an expired order's funds to the machine wallet (dispute already opened by the wallet). */
  refund(escrowId: string, amountStroops: bigint): Promise<string>;
}

export interface TrustlessWorkOptions {
  apiUrl: string;
  apiKey: string;
  platformFee: number;
  machineWallet: string;
  splitter: string;
  platform: string;
  usdcIssuer: string;
  twFeeAddress: string;
}

export class TrustlessWorkEscrow implements EscrowBackend {
  readonly name = "trustless-work";

  constructor(
    private o: TrustlessWorkOptions,
    private chain: Chain,
  ) {}

  private async post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const r = await fetch(this.o.apiUrl + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": this.o.apiKey },
      body: JSON.stringify(body),
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new Error(`Trustless Work ${path}: HTTP ${r.status} ${String(j.message ?? "")}`.trim());
    return j;
  }

  async deploy(req: EscrowRequest): Promise<{ escrowId: string; txHash: string }> {
    const wallet = this.o.machineWallet;
    const operator = this.chain.feePayer.publicKey();
    const build = async (): Promise<string> => {
      const built = await this.post("/deployer/single-release", {
        signer: operator,
        engagementId: req.orderKey,
        title: req.title,
        description: req.description,
        roles: {
          approver: wallet,
          serviceProvider: wallet,
          releaseSigner: wallet,
          receiver: this.o.splitter,
          disputeResolver: operator,
          platformAddress: this.o.platform,
        },
        // Amounts are whole cents (pricing rounds up), so the JSON number is exact.
        amount: Number(formatUsdc(req.amountStroops)),
        platformFee: this.o.platformFee,
        milestones: [{ description: "Delivery confirmed by the machine card" }],
        trustline: { address: this.o.usdcIssuer, symbol: "USDC" },
      });
      const unsigned = built.unsignedTransaction;
      if (typeof unsigned !== "string") throw new Error("Trustless Work deploy: no unsignedTransaction");
      return unsigned;
    };
    // Built, signed and submitted in the fee payer's queue (the build reads its sequence number). Submitted through
    // Trustless Work so its indexer knows the escrow; it returns the escrow address.
    const sent = await this.chain.withSigned(build, (signedXdr) => this.post("/helper/send-transaction", { signedXdr }));
    const escrowId = sent.result.contractId;
    if (typeof escrowId !== "string" || !escrowId.startsWith("C")) throw new Error("Trustless Work deploy: no contractId");
    return { escrowId, txHash: sent.hash };
  }

  async refund(escrowId: string, amountStroops: bigint): Promise<string> {
    // The dispute resolver (fee payer) sends the whole balance back to the wallet.
    const distributions = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: sc.address(this.o.machineWallet), val: nativeToScVal(amountStroops, { type: "i128" }) }),
    ]);
    const r = await this.chain.invoke(
      escrowId,
      "resolve_dispute",
      sc.address(this.chain.feePayer.publicKey()),
      sc.address(this.o.twFeeAddress),
      distributions,
    );
    return r.hash;
  }
}
