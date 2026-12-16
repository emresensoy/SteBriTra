// Fystack custody wallet of the coffee supplier (sandbox, STELLAR_TESTNET).
// Signing: canonical "method=..&path=..&timestamp=..&body=.." -> HMAC-SHA256 hex -> base64.
// Verified: wallet creation, deposit address, withdrawals with a text memo (the memo field is not in
// Fystack's docs but reaches the chain), USDC opt-in (PUT /wallets/:id/asset/:asset_id creates the
// trustline). Withdrawals wait for approval unless the wallet's auto-approval limit or a policy allows them.
// Not used: Web3 signing (Fystack documents it for EVM and Solana only).

import crypto from "node:crypto";

export interface FystackOptions {
  apiUrl: string; // ends with /api/v1
  apiKey: string;
  apiSecret: string;
  walletId: string;
}

export interface FystackAsset {
  assetId: string;
  symbol: string;
  network: string;
  depositAddress: string;
  optInStatus: string;
}

export class Fystack {
  private lastTs = 0;

  constructor(private o: FystackOptions) {}

  get enabled(): boolean {
    return Boolean(this.o.walletId);
  }

  private async call<T>(
    method: "GET" | "POST" | "PUT",
    sub: string,
    body?: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    // Fystack rejects two requests with the same timestamp and path ("Request signature already used").
    let ts = Math.floor(Date.now() / 1000);
    if (ts <= this.lastTs) {
      await new Promise((r) => setTimeout(r, 1100));
      ts = Math.floor(Date.now() / 1000);
    }
    this.lastTs = ts;
    const path = "/api/v1" + sub;
    const sorted = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(sorted)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
          : v;
    const b = body ? JSON.stringify(sorted(body)) : "";
    const canonical = `method=${method}&path=${path.split("?")[0]}&timestamp=${ts}&body=${b}`;
    const sign = Buffer.from(crypto.createHmac("sha256", this.o.apiSecret).update(canonical).digest("hex")).toString("base64");
    const r = await fetch(this.o.apiUrl.replace(/\/api\/v1$/, "") + path, {
      method,
      body: b || undefined,
      headers: {
        "ACCESS-API-KEY": this.o.apiKey,
        "ACCESS-TIMESTAMP": String(ts),
        "ACCESS-SIGN": sign,
        "Content-Type": "application/json",
        ...extraHeaders,
      },
    });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; data?: T; message?: string };
    if (!r.ok || !j.success) throw new Error(`Fystack ${sub.split("?")[0]}: HTTP ${r.status} ${j.message ?? ""}`.trim());
    return j.data as T;
  }

  async assets(): Promise<FystackAsset[]> {
    const rows = await this.call<
      Array<{ asset_id: string; deposit_address: string; asset_opt_in_status: string; asset?: { symbol?: string; network?: { internal_code?: string } } }>
    >("GET", `/wallets/${this.o.walletId}/assets`);
    return rows.map((r) => ({
      assetId: r.asset_id,
      symbol: r.asset?.symbol ?? "?",
      network: r.asset?.network?.internal_code ?? "?",
      depositAddress: r.deposit_address,
      optInStatus: r.asset_opt_in_status,
    }));
  }

  /** Adds an asset to the wallet. On Stellar this creates the trustline (opt-in). */
  addAsset(assetId: string): Promise<unknown> {
    return this.call("PUT", `/wallets/${this.o.walletId}/asset/${assetId}`);
  }

  /** Requests a withdrawal. It waits in PENDING_APPROVAL unless an auto-approval rule allows it. */
  async withdraw(assetId: string, amount: string, recipient: string, memo?: string, idempotencyKey?: string): Promise<{ id: string; status: string }> {
    const d = await this.call<{ withdrawal: { id: string; status: string } }>(
      "POST",
      `/wallets/${this.o.walletId}/request-withdrawal`,
      { asset_id: assetId, amount, recipient_address: recipient, ...(memo ? { memo } : {}) },
      idempotencyKey ? { "X-Idempotency-Key": idempotencyKey } : {},
    );
    return d.withdrawal;
  }

  async withdrawal(id: string): Promise<{ status: string; txHash: string | null; reason: string | null }> {
    const d = await this.call<{ status: string; failed_reason?: string; transaction?: { tx_hash?: string } }>(
      "GET",
      `/wallets/${this.o.walletId}/withdrawals/${id}`,
    );
    return { status: d.status, txHash: d.transaction?.tx_hash || null, reason: d.failed_reason ?? null };
  }
}
