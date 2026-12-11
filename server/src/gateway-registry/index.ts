// Maps TTN gateway ids to the Stellar address of the gateway owner and picks the gateway that is
// credited for a packet. Gateways hold no keys; attribution comes from TTN metadata only.

import { StrKey } from "@stellar/stellar-sdk";
import { now, type Db } from "../db.ts";

export interface RxMetadata {
  gateway_ids?: { gateway_id?: string; eui?: string };
  rssi?: number;
  channel_rssi?: number;
  snr?: number;
}

export interface GatewayChoice {
  /** Gateway that received the packet best (registered or not), for display. */
  bestGateway: string | null;
  /** Registered gateway credited with the share, or null (share goes to the fund). */
  creditedGateway: string | null;
  owner: string | null;
}

export class GatewayRegistry {
  constructor(private db: Db) {}

  register(gatewayId: string, owner: string): void {
    if (!/^[a-z0-9](?:[-]?[a-z0-9]){2,}$/.test(gatewayId)) throw new Error("invalid TTN gateway id");
    if (!StrKey.isValidEd25519PublicKey(owner)) throw new Error("owner must be a Stellar G... address");
    this.db
      .prepare(
        "INSERT INTO gateways (gateway_id, owner_address, created_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(gateway_id) DO UPDATE SET owner_address = excluded.owner_address",
      )
      .run(gatewayId, owner, now());
  }

  seed(entries: Array<{ gatewayId: string; owner: string }>): void {
    for (const e of entries) {
      if (!this.ownerOf(e.gatewayId)) this.register(e.gatewayId, e.owner);
    }
  }

  ownerOf(gatewayId: string): string | null {
    const row = this.db.prepare("SELECT owner_address FROM gateways WHERE gateway_id = ?").get(gatewayId) as
      | { owner_address: string }
      | undefined;
    return row?.owner_address ?? null;
  }

  list(): Array<{ gateway_id: string; owner_address: string; created_at: number }> {
    return this.db.prepare("SELECT gateway_id, owner_address, created_at FROM gateways ORDER BY gateway_id").all() as never;
  }

  /** Best signal = highest RSSI, then highest SNR. Only registered gateways are credited. */
  choose(rx: RxMetadata[]): GatewayChoice {
    const ranked = rx
      .filter((m) => m.gateway_ids?.gateway_id)
      .map((m) => ({ id: m.gateway_ids!.gateway_id!, rssi: m.rssi ?? m.channel_rssi ?? -999, snr: m.snr ?? -99 }))
      .sort((a, b) => b.rssi - a.rssi || b.snr - a.snr);
    const best = ranked[0]?.id ?? null;
    for (const g of ranked) {
      const owner = this.ownerOf(g.id);
      if (owner) return { bestGateway: best, creditedGateway: g.id, owner };
    }
    return { bestGateway: best, creditedGateway: null, owner: null };
  }
}
