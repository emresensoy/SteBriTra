// QR sales: the machine's display shows a QR code with its device id and a one-time token. The
// customer's phone sends both here; the server passes the token to Card A in a sale request downlink
// (Class C, arrives in seconds). The card accepts each token once and then shows a new one.
//
// The customer payment is simulated: no money moves for a sale. A sale request can only cause one
// sale on the card; orders are still built and signed by the card and limited by the wallet contract.

import { encodeSaleRequest } from "../protocol/index.ts";

export interface QrSalesOptions {
  downlinks: { push(deviceId: string, payload: Buffer): Promise<boolean> };
  machineDevice: string;
  /** Device id registered in the machine wallet (the one the card prints in its QR code). */
  registeredDeviceId: () => Promise<number | null>;
  /** Minimum time between two sale requests, for any customer. */
  minIntervalMs: number;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
}

export type BuyResult = { ok: true; payment: "simulated" } | { ok: false; status: number; error: string };

const TOKEN = /^[0-9A-F]{8}$/;

export class QrSales {
  private used = new Set<string>();
  private last = -Infinity;

  constructor(private o: QrSalesOptions) {}

  private now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }

  async buy(deviceId: unknown, token: unknown): Promise<BuyResult> {
    const t = typeof token === "string" ? token.toUpperCase() : "";
    if (!Number.isInteger(deviceId) || !TOKEN.test(t)) return { ok: false, status: 400, error: "invalid QR code" };
    const registered = await this.o.registeredDeviceId().catch(() => null);
    if (registered === null || deviceId !== registered) return { ok: false, status: 404, error: "unknown machine" };
    if (this.used.has(t)) return { ok: false, status: 409, error: "this QR code was already used; scan the new one on the machine" };
    const wait = this.last + this.o.minIntervalMs - this.now();
    if (wait > 0) return { ok: false, status: 429, error: `the machine is busy; try again in ${Math.ceil(wait / 1000)} s` };

    this.last = this.now();
    this.used.add(t);
    if (this.used.size > 1000) this.used.delete(this.used.values().next().value!);
    const pushed = await this.o.downlinks.push(this.o.machineDevice, encodeSaleRequest(parseInt(t, 16))).catch(() => false);
    if (!pushed) {
      this.used.delete(t);
      this.o.log("qr sale: downlink refused", { token: t });
      return { ok: false, status: 502, error: "the network did not accept the message for the machine; try again" };
    }
    this.o.log("qr sale requested", { deviceId, token: t });
    return { ok: true, payment: "simulated" };
  }
}
