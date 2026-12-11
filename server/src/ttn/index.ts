// The Things Network: uplink webhook parsing and downlink push (Class A: delivered after the
// device's next uplink).

import crypto from "node:crypto";
import type { RxMetadata } from "../gateway-registry/index.ts";

export interface Uplink {
  deviceId: string;
  fPort: number | null;
  fCnt: number | null;
  payload: Buffer;
  rx: RxMetadata[];
  receivedAt: string;
  /** True when the uplink came from tools/simulate, not from TTN. */
  simulated: boolean;
}

export const SIMULATED_HEADER = "x-stebritra-simulated";

/** Constant-time check of the webhook secret sent by TTN as "Authorization: Bearer <secret>". */
export function webhookAuthorized(header: string | undefined, secret: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface TtnUplinkBody {
  end_device_ids?: { device_id?: string };
  received_at?: string;
  uplink_message?: {
    f_port?: number;
    f_cnt?: number;
    frm_payload?: string;
    rx_metadata?: RxMetadata[];
  };
}

/** Returns null for messages that are not data uplinks (join accepts, acks, ...). */
export function parseUplink(body: unknown, simulated: boolean): Uplink | null {
  const b = body as TtnUplinkBody;
  const up = b?.uplink_message;
  const deviceId = b?.end_device_ids?.device_id;
  if (!up || !deviceId) return null;
  return {
    deviceId,
    fPort: up.f_port ?? null,
    fCnt: up.f_cnt ?? null,
    payload: Buffer.from(up.frm_payload ?? "", "base64"),
    rx: up.rx_metadata ?? [],
    receivedAt: b.received_at ?? new Date().toISOString(),
    simulated,
  };
}

export interface DownlinkOptions {
  host: string;
  appId: string;
  apiKey: string;
  fPort: number;
}

export class TtnDownlink {
  constructor(private o: DownlinkOptions) {}

  /** Queues a downlink (push). Returns false if TTN refused it; downlinks are best effort. */
  async push(deviceId: string, payload: Buffer): Promise<boolean> {
    const url = `https://${this.o.host}/api/v3/as/applications/${this.o.appId}/devices/${deviceId}/down/push`;
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.o.apiKey}`, "Content-Type": "application/json", "User-Agent": "stebritra-server/0.1" },
      body: JSON.stringify({ downlinks: [{ f_port: this.o.fPort, frm_payload: payload.toString("base64"), priority: "NORMAL" }] }),
    });
    return r.ok;
  }
}
