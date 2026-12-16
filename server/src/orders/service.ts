// Order pipeline: uplink -> checks -> price -> escrow -> wallet -> downlinks -> confirmation ->
// release -> (coffee supplier) payout. Uplinks are processed one at a time.

import crypto from "node:crypto";
import { walletErrorName } from "../chain/index.ts";
import { now, type Db } from "../db.ts";
import type { EscrowBackend } from "../escrow/index.ts";
import type { GatewayChoice, GatewayRegistry } from "../gateway-registry/index.ts";
import type { OffRamp } from "../offramp/index.ts";
import { formatUsdc, priceOrder, PricingError, type Rate } from "../pricing/index.ts";
import {
  AckResult,
  decodeSignedUplink,
  encodeAck,
  encodeOrderNotice,
  encodePaymentNotice,
  isLowS,
  ProtocolError,
  SUPPLIER,
  TYPE_ACCEPT,
  TYPE_ORDER,
  type AcceptMessage,
  type ConfirmMessage,
  type Item,
  type OrderMessage,
} from "../protocol/index.ts";
import type { Uplink } from "../ttn/index.ts";
import type { OrderRow, OrderState, OrderStore } from "./store.ts";
import type { DeviceInfo, WalletPort } from "./wallet.ts";

/** A repeated order uplink gets at most one repeated acknowledgement per order in this time. */
const REACK_INTERVAL_MS = 60_000;
/** A supplier card that is alive (it sent a heartbeat) but has not accepted gets the order notice again after this. */
const RENOTICE_AFTER_MS = 120_000;
/**
 * The payment notice of a released order is sent again on the supplier card's heartbeats (the card does not
 * acknowledge it, and a gateway can drop a downlink, e.g. TTN `COLLISION_PACKET`): at most this many times, at least
 * RENOTICE_AFTER_MS apart, and only this long after the release. The card treats a repeated notice as the same payment.
 */
const PAYMENT_REPEATS = 2;
const PAYMENT_REPEAT_WINDOW_MS = 15 * 60_000;

/** Acknowledgement for an order the card sends again; undefined while the order is still being processed. */
function ackForState(state: OrderState): AckResult | undefined {
  switch (state) {
    case "escrowed":
    case "notified":
      return AckResult.Accepted;
    case "released":
    case "paid_out":
    case "payout_failed":
      return AckResult.Released;
    case "rejected":
      return AckResult.Rejected;
    case "expired":
      return AckResult.Expired;
    default:
      return undefined;
  }
}

export interface Downlinks {
  push(deviceId: string, payload: Buffer): Promise<boolean>;
}

export interface RateSource {
  current(): Rate;
}

export interface ServiceDeps {
  db: Db;
  store: OrderStore;
  registry: GatewayRegistry;
  wallet: WalletPort;
  escrow: EscrowBackend;
  rate: RateSource;
  downlinks: Downlinks;
  offramp: OffRamp;
  /** Address that receives the coffee supplier's share and pays out through the off-ramp. */
  perOrderLimit: bigint;
  orderTimeoutSeconds: number;
  machineDevice: string;
  supplierDevices: Record<number, string>;
  uplinkPort: number;
  /** Tests only: how long a supplier card has to accept before its order notice is sent again (default 2 min). */
  renoticeAfterMs?: number;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

export type UplinkOutcome =
  | { kind: "ignored"; reason: string }
  | { kind: "heartbeat"; device: string }
  | { kind: "rejected"; reason: string }
  | { kind: "order"; orderId: number; state: string }
  | { kind: "confirmation"; orderIds: number[] }
  | { kind: "acceptance"; orderIds: number[] };

/** One gateway share of the splitter's amount (order, acceptance or confirmation packet): same integer maths as contracts/splitter. */
export function gatewayShare(received: bigint): bigint {
  return (received * 100n) / 9700n;
}

/** Supplier share of the splitter's amount: what is left after the three gateway shares. */
export function supplierShare(received: bigint): bigint {
  return received - 3n * gatewayShare(received);
}

/** What a released order paid its supplier (orders released before D-013 paid two gateway shares, not three). */
export function supplierPaid(o: { received_stroops: string | null; supplier_stroops: string | null }): bigint {
  if (o.supplier_stroops !== null) return BigInt(o.supplier_stroops);
  return o.received_stroops === null ? 0n : supplierShare(BigInt(o.received_stroops));
}

export class OrderService {
  private queue: Promise<unknown> = Promise.resolve();
  /** Gateway that heard Card A's latest uplink best; TTN sends Card A's downlinks through it. */
  machineGateway: GatewayChoice | null = null;
  private reacked = new Map<number, number>(); // order id -> time of the last repeated acknowledgement (ms)
  private noticed = new Map<number, number>(); // order id -> time the order notice was last queued (ms)
  private deviceCache?: { at: number; info: DeviceInfo };

  constructor(private d: ServiceDeps) {}

  /** Enqueues an uplink; resolves when it has been processed. */
  submit(u: Uplink): Promise<UplinkOutcome> {
    const run = this.queue.then(() => this.process(u));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async device(fresh = false): Promise<DeviceInfo> {
    if (fresh || !this.deviceCache || Date.now() - this.deviceCache.at > 30_000) {
      this.deviceCache = { at: Date.now(), info: await this.d.wallet.device() };
    }
    return this.deviceCache.info;
  }

  private async process(u: Uplink): Promise<UplinkOutcome> {
    const { log } = this.d;
    if (u.deviceId === this.d.machineDevice && !u.simulated && u.rx.length > 0) this.machineGateway = this.d.registry.choose(u.rx);
    if (u.deviceId !== this.d.machineDevice) {
      const supplierId = Object.entries(this.d.supplierDevices).find(([, dev]) => dev === u.deviceId)?.[0];
      if (supplierId !== undefined && u.fPort === this.d.uplinkPort && u.payload.length > 0) {
        return this.handleAcceptance(u, Number(supplierId));
      }
      // Supplier cards send periodic uplinks so that Class A downlinks can be delivered. A heartbeat also shows the
      // card is alive: an order notice it has not answered (a lost Class C downlink) is sent again.
      if (supplierId !== undefined) {
        await this.renotice(u.deviceId, Number(supplierId));
        await this.repeatPaymentNotices(u.deviceId, Number(supplierId));
      }
      return { kind: "heartbeat", device: u.deviceId };
    }
    if (u.fPort !== this.d.uplinkPort || u.payload.length === 0) return { kind: "ignored", reason: `port ${u.fPort}` };

    let signed;
    try {
      signed = decodeSignedUplink(u.payload);
    } catch (e) {
      log("uplink rejected", { reason: (e as Error).message });
      return { kind: "rejected", reason: (e as ProtocolError).message };
    }
    const dev = await this.device(true);
    if (signed.decoded.deviceId !== dev.deviceId) return { kind: "rejected", reason: "unknown device id" };
    // Off-chain pre-check, so a bad packet costs no escrow deployment. The contract checks again.
    const sigOk = isLowS(signed.signature) && verifyP256(dev.publicKey, signed.message, signed.signature);
    if (!sigOk) {
      log("uplink rejected: bad signature", { counter: signed.decoded.counter });
      return { kind: "rejected", reason: "bad or high-S signature" };
    }
    const gw = this.d.registry.choose(u.rx);
    if (signed.decoded.type === TYPE_ACCEPT) return { kind: "rejected", reason: "acceptance from the machine card" };
    if (signed.decoded.type === TYPE_ORDER) {
      return this.handleOrder(signed.decoded, signed.message, signed.signature, dev, gw, u.simulated);
    }
    return this.handleConfirm(signed.decoded, signed.message, signed.signature, dev, gw, u.simulated);
  }

  // ------------------------------------------------------------ order

  private async handleOrder(
    m: OrderMessage,
    message: Buffer,
    signature: Buffer,
    dev: DeviceInfo,
    gw: { creditedGateway: string | null; bestGateway: string | null; owner: string | null },
    simulated: boolean,
  ): Promise<UplinkOutcome> {
    const { store, log } = this.d;
    const known = store.byRef(m.deviceId, m.counter);
    if (known) {
      // The card sends an order again while it has no acknowledgement (downlinks can be lost):
      // answer with the order's current state.
      const result = ackForState(known.state);
      if (result === undefined) return { kind: "ignored", reason: "duplicate order uplink" };
      const last = this.reacked.get(known.id) ?? 0;
      if (Date.now() - last < REACK_INTERVAL_MS) return { kind: "ignored", reason: "duplicate order uplink" };
      this.reacked.set(known.id, Date.now());
      log("order sent again: acknowledgement repeated", { id: known.id, state: known.state });
      await this.ack(known, result);
      return { kind: "ignored", reason: "duplicate order uplink, acknowledgement repeated" };
    }
    let o = store.create({
      deviceId: m.deviceId,
      orderRef: m.counter,
      supplierId: m.supplierId,
      items: m.items,
      messageHex: message.toString("hex"),
      signatureHex: signature.toString("hex"),
      simulated,
      orderGateway: gw.creditedGateway ?? gw.bestGateway,
      orderGatewayOwner: gw.owner,
    });
    const reject = (reason: string, txHash: string | null = null): UplinkOutcome => {
      o = store.transition(o.id, "rejected", { error: reason }, txHash, reason);
      log("order rejected", { id: o.id, reason });
      void this.ack(o, AckResult.Rejected);
      return { kind: "order", orderId: o.id, state: o.state };
    };
    if (m.counter <= dev.lastCounter) return reject("counter not increasing (replay)");

    // Price
    let amount: bigint;
    try {
      const rate = this.d.rate.current();
      const p = priceOrder(m.supplierId, m.items, rate, this.d.perOrderLimit);
      amount = p.amountStroops;
      o = store.transition(
        o.id,
        "priced",
        { total_try: p.totalTry, usd_per_try: rate.usdPerTry, rate_timestamp: rate.timestamp, amount_stroops: amount.toString() },
        null,
        `${p.totalTry} TRY = ${formatUsdc(amount)} USDC at ${rate.usdPerTry.toFixed(6)} USD/TRY`,
      );
    } catch (e) {
      return reject(e instanceof PricingError ? e.message : `pricing: ${(e as Error).message}`);
    }

    // Escrow + wallet
    try {
      const esc = await this.d.escrow.deploy({
        orderKey: `stebritra-${m.deviceId}-${m.counter}`,
        title: `SteBriTra order ${m.counter}`,
        description: describeItems(m.items),
        amountStroops: amount,
      });
      store.update(o.id, { escrow_id: esc.escrowId });
      store.event(o.id, "escrow_deployed", esc.txHash, `${this.d.escrow.name} escrow ${esc.escrowId}`);
      const hash = await this.d.wallet.placeOrder(message, signature, amount, esc.escrowId);
      o = store.transition(o.id, "escrowed", {}, hash, `${formatUsdc(amount)} USDC locked by the machine wallet`);
    } catch (e) {
      return reject(walletErrorName((e as Error).message));
    }

    // Notify
    await this.ack(o, AckResult.Accepted);
    const supplierDevice = this.d.supplierDevices[m.supplierId];
    if (o.simulated) {
      store.event(o.id, "note", null, "simulated uplink: no downlink sent to the supplier card");
    } else if (supplierDevice && (await this.d.downlinks.push(supplierDevice, encodeOrderNotice(m.counter, amount, m.items)))) {
      this.noticed.set(o.id, Date.now());
      o = store.transition(o.id, "notified", {}, null, `order notice queued for ${supplierDevice}`);
    } else {
      store.event(o.id, "note", null, `order notice to ${supplierDevice ?? "?"} could not be queued`);
    }
    log("order escrowed", { id: o.id, ref: m.counter, amount: formatUsdc(amount) });
    return { kind: "order", orderId: o.id, state: o.state };
  }

  // ------------------------------------------------------------ confirmation

  private async handleConfirm(
    m: ConfirmMessage,
    message: Buffer,
    signature: Buffer,
    dev: DeviceInfo,
    gw: { creditedGateway: string | null; bestGateway: string | null; owner: string | null },
    simulated: boolean,
  ): Promise<UplinkOutcome> {
    const { db, store, log } = this.d;
    if (db.prepare("SELECT 1 FROM confirmations WHERE device_id = ? AND counter = ?").get(m.deviceId, m.counter)) {
      return { kind: "ignored", reason: "duplicate confirmation uplink" };
    }
    if (m.counter <= dev.lastCounter) return { kind: "rejected", reason: "counter not increasing (replay)" };
    const orders: OrderRow[] = [];
    for (const ref of m.orderRefs) {
      const o = store.byRef(m.deviceId, ref);
      if (!o || !["escrowed", "notified"].includes(o.state)) {
        return { kind: "rejected", reason: `order ${ref} is not open` };
      }
      orders.push(o);
    }
    let hash: string;
    try {
      hash = (await this.d.wallet.confirmDelivery(message, signature)).hash;
    } catch (e) {
      const reason = walletErrorName((e as Error).message);
      log("confirmation rejected", { reason });
      return { kind: "rejected", reason };
    }
    const digest = crypto.createHash("sha256").update(message).digest("hex");
    const confirmGateway = gw.creditedGateway ?? gw.bestGateway;
    db.prepare(
      "INSERT INTO confirmations (device_id, counter, hash, gateway, gateway_owner, tx_hash, simulated, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(m.deviceId, m.counter, digest, confirmGateway, gw.owner, hash, simulated ? 1 : 0, now());
    for (const o of orders) {
      store.transition(
        o.id,
        "confirmed",
        { confirm_gateway: confirmGateway, confirm_gateway_owner: gw.owner, confirmation_hash: digest },
        hash,
        `delivery confirmed by card${confirmGateway ? ` via ${confirmGateway}` : ""}`,
      );
    }
    for (const o of orders) await this.release(o.id);
    return { kind: "confirmation", orderIds: orders.map((o) => o.id) };
  }

  // ------------------------------------------------------------ supplier acceptance

  /**
   * A supplier card's signed acceptance of its orders (sent automatically when an order notice
   * arrives). The wallet contract checks the card's SE050 signature and records the acceptance;
   * a supplier with a registered card gets no release without it.
   */
  private async handleAcceptance(u: Uplink, supplierId: number): Promise<UplinkOutcome> {
    const { db, store, log } = this.d;
    let signed;
    try {
      signed = decodeSignedUplink(u.payload);
    } catch (e) {
      log("supplier uplink rejected", { device: u.deviceId, reason: (e as Error).message });
      return { kind: "rejected", reason: (e as ProtocolError).message };
    }
    if (signed.decoded.type !== TYPE_ACCEPT || signed.decoded.supplierId !== supplierId) {
      return { kind: "rejected", reason: "not an acceptance of this supplier's orders" };
    }
    const m: AcceptMessage = signed.decoded;
    const card = await this.d.wallet.supplierDevice(supplierId);
    if (!card) return { kind: "rejected", reason: `supplier ${supplierId} has no registered card` };
    if (m.deviceId !== card.deviceId) return { kind: "rejected", reason: "unknown device id" };
    if (!(isLowS(signed.signature) && verifyP256(card.publicKey, signed.message, signed.signature))) {
      log("supplier uplink rejected: bad signature", { device: u.deviceId, counter: m.counter });
      return { kind: "rejected", reason: "bad or high-S signature" };
    }
    const machine = await this.device();
    const orders: OrderRow[] = [];
    for (const ref of m.orderRefs) {
      const o = store.byRef(machine.deviceId, ref);
      if (!o || o.supplier_id !== supplierId) return { kind: "rejected", reason: `order ${ref} is not an order of supplier ${supplierId}` };
      orders.push(o);
    }
    const accepted = (o: OrderRow) => this.isAccepted(o);
    const open = orders.filter((o) => !accepted(o) && ["escrowed", "notified", "confirmed"].includes(o.state));
    if (open.length > 0) {
      if (m.counter <= card.lastCounter) return { kind: "rejected", reason: "counter not increasing (replay)" };
      let hash: string;
      try {
        hash = await this.d.wallet.acceptOrders(signed.message, signed.signature);
      } catch (e) {
        const reason = walletErrorName((e as Error).message);
        log("supplier acceptance rejected", { device: u.deviceId, reason });
        return { kind: "rejected", reason };
      }
      // The gateway that carried the acceptance earns a share at release, like those of the order and the confirmation.
      const gw = u.simulated ? { creditedGateway: null, bestGateway: null, owner: null } : this.d.registry.choose(u.rx);
      const acceptGateway = gw.creditedGateway ?? gw.bestGateway;
      for (const o of open) {
        store.update(o.id, { accept_gateway: acceptGateway, accept_gateway_owner: gw.owner });
        store.event(o.id, "supplier_accepted", hash, `accepted by the supplier's card ${u.deviceId}${acceptGateway ? ` via ${acceptGateway}` : ""} (SE050 signature checked on-chain)`);
      }
      log("supplier accepted orders", { supplier: supplierId, refs: open.map((o) => o.order_ref), tx: hash });
    }
    // Acknowledge every accepted order (also when the card sent an acceptance again).
    for (const o of orders.filter(accepted)) {
      if (!o.simulated) await this.d.downlinks.push(u.deviceId, encodeAck(o.order_ref, AckResult.SupplierAccepted)).catch(() => false);
    }
    for (const o of open) if (store.get(o.id)?.state === "confirmed") await this.release(o.id);
    return { kind: "acceptance", orderIds: orders.map((o) => o.id) };
  }

  private isAccepted(o: OrderRow): boolean {
    return !!this.d.db.prepare("SELECT 1 FROM order_events WHERE order_id = ? AND state = 'supplier_accepted'").get(o.id);
  }

  /**
   * Sends the order notice again for this supplier's open orders that its registered card has not accepted, at most
   * once per RENOTICE_AFTER_MS per order. Called on the card's heartbeat, so a switched-off card gets no downlinks.
   */
  private async renotice(deviceId: string, supplierId: number): Promise<void> {
    const { db, store, log } = this.d;
    const waiting = store
      .inStates(["escrowed", "notified", "confirmed"])
      .filter((o) => o.supplier_id === supplierId && !o.simulated && o.amount_stroops !== null && !this.isAccepted(o));
    if (waiting.length === 0) return;
    // Without a registered card no acceptance ever comes: the first notice is enough.
    if (!(await this.d.wallet.supplierDevice(supplierId).catch(() => null))) return;
    for (const o of waiting) {
      const last =
        this.noticed.get(o.id) ??
        1000 * ((db.prepare("SELECT max(at) AS at FROM order_events WHERE order_id = ? AND state IN ('notified', 'notice_resent')").get(o.id) as { at: number | null }).at ?? 0);
      if (Date.now() - last < (this.d.renoticeAfterMs ?? RENOTICE_AFTER_MS)) continue;
      const notice = encodeOrderNotice(o.order_ref, BigInt(o.amount_stroops!), JSON.parse(o.items));
      if (!(await this.d.downlinks.push(deviceId, notice).catch(() => false))) continue;
      this.noticed.set(o.id, Date.now());
      store.event(o.id, "notice_resent", null, `order notice sent again to ${deviceId} (no acceptance yet)`);
      log("order notice sent again", { id: o.id, ref: o.order_ref, device: deviceId });
    }
  }

  /** Sends the payment notice of this supplier's recently released orders again (see PAYMENT_REPEATS). */
  private async repeatPaymentNotices(deviceId: string, supplierId: number): Promise<void> {
    const { db, store, log } = this.d;
    const now = Date.now();
    const at = (id: number, states: string): number[] =>
      (db.prepare(`SELECT at FROM order_events WHERE order_id = ? AND state IN (${states}) ORDER BY at`).all(id) as Array<{ at: number }>).map((r) => r.at * 1000);
    for (const o of store.inStates(["released", "paid_out", "payout_failed"])) {
      if (o.supplier_id !== supplierId || o.simulated || o.received_stroops === null) continue;
      const released = at(o.id, "'released'")[0];
      if (released === undefined || now - released > PAYMENT_REPEAT_WINDOW_MS) continue;
      const repeats = at(o.id, "'payment_resent'");
      if (repeats.length >= PAYMENT_REPEATS) continue;
      if (now - (repeats.at(-1) ?? released) < (this.d.renoticeAfterMs ?? RENOTICE_AFTER_MS)) continue;
      const notice = encodePaymentNotice(o.order_ref, supplierPaid(o));
      if (!(await this.d.downlinks.push(deviceId, notice).catch(() => false))) continue;
      store.event(o.id, "payment_resent", null, `payment notice sent again to ${deviceId}`);
      log("payment notice sent again", { id: o.id, ref: o.order_ref, device: deviceId });
    }
  }

  /** Releases a confirmed order. Safe to retry; failures leave the order confirmed. */
  async release(orderId: number): Promise<void> {
    const { store, log } = this.d;
    const o = store.get(orderId);
    if (!o || o.state !== "confirmed") return;
    try {
      const r = await this.d.wallet.release(o.order_ref, o.order_gateway_owner, o.accept_gateway_owner, o.confirm_gateway_owner);
      const rel = store.transition(
        o.id,
        "released",
        { received_stroops: r.received.toString(), supplier_stroops: supplierShare(r.received).toString(), error: null },
        r.hash,
        `splitter received ${formatUsdc(r.received)} USDC; supplier ${formatUsdc(supplierShare(r.received))}`,
      );
      await this.ack(rel, AckResult.Released);
      const dev = this.d.supplierDevices[o.supplier_id];
      if (!rel.simulated && dev) await this.d.downlinks.push(dev, encodePaymentNotice(o.order_ref, supplierShare(r.received)));
      log("order released", { id: o.id, received: formatUsdc(r.received) });
    } catch (e) {
      const reason = walletErrorName((e as Error).message);
      const changed = o.error !== `release: ${reason}`;
      store.update(o.id, { error: `release: ${reason}` });
      if (reason === "NotAcceptedBySupplier") {
        // Released as soon as the supplier card's acceptance arrives.
        if (changed) log("waiting for the supplier card's acceptance", { id: o.id, ref: o.order_ref });
      } else {
        log("release failed", { id: o.id, reason });
      }
    }
  }

  private async ack(o: OrderRow, result: AckResult): Promise<void> {
    if (o.simulated) return;
    await this.d.downlinks.push(this.d.machineDevice, encodeAck(o.order_ref, result)).catch(() => false);
  }

  // ------------------------------------------------------------ payout (coffee supplier)

  /** Pays out the coffee supplier's share of all released, unpaid coffee orders in one Gaian order. */
  async payoutCoffeeSupplier(): Promise<{ payoutId: number; state: string; detail: string }> {
    const { db, store } = this.d;
    const payee = await this.d.wallet.payee(SUPPLIER.COFFEE);
    if (!payee || !this.d.offramp.canPayFrom(payee)) {
      throw new Error(`the server cannot pay out from the coffee payee ${payee ?? "(none)"}`);
    }
    const orders = store.inStates(["released", "payout_failed"]).filter((o) => o.supplier_id === SUPPLIER.COFFEE);
    if (orders.length === 0) throw new Error("no released coffee orders to pay out");
    // Never pay the same orders twice: not while an earlier payout is still running, and not after an earlier
    // payout sent the USDC but failed (the provider holds that USDC; it has to be refunded or settled first).
    for (const id of new Set(orders.map((o) => o.payout_id).filter((x): x is number => x !== null))) {
      const p = db.prepare("SELECT state, tx_hash FROM payouts WHERE id = ?").get(id) as { state: string; tx_hash: string | null } | undefined;
      if (p?.state === "pending") throw new Error(`payout ${id} is still running; wait for its result`);
      if (p?.state === "failed" && p.tx_hash) {
        throw new Error(`payout ${id} sent the USDC (tx ${p.tx_hash}) but failed; settle it with the provider before a new payout`);
      }
    }
    const total = orders.reduce((s, o) => s + supplierPaid(o), 0n);
    const t = now();
    const ins = db
      .prepare("INSERT INTO payouts (backend, usdc_stroops, state, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)")
      .run(this.d.offramp.name, total.toString(), t, t);
    const payoutId = Number(ins.lastInsertRowid);
    let state: string;
    let detail: string;
    try {
      const r = await this.d.offramp.payout(total, payee);
      state = r.state;
      detail = r.detail;
      db.prepare(
        "UPDATE payouts SET usdc_stroops = ?, fiat_amount = ?, fiat_currency = ?, provider_order = ?, tx_hash = ?, state = ?, detail = ?, updated_at = ? WHERE id = ?",
      ).run(r.usdcStroops.toString(), r.fiatAmount, r.fiatCurrency, r.providerOrderId, r.txHash, r.state, r.detail, now(), payoutId);
      for (const o of orders) store.update(o.id, { payout_id: payoutId });
      this.applyPayoutState(payoutId, r.state, r.txHash, r.detail);
    } catch (e) {
      state = "failed";
      detail = (e as Error).message;
      db.prepare("UPDATE payouts SET state = 'failed', detail = ?, updated_at = ? WHERE id = ?").run(detail, now(), payoutId);
      for (const o of orders) {
        store.update(o.id, { payout_id: payoutId });
        if (o.state === "released") store.transition(o.id, "payout_failed", { error: detail }, null, detail);
      }
    }
    return { payoutId, state, detail };
  }

  private applyPayoutState(payoutId: number, state: string, txHash: string | null, detail: string): void {
    const { store } = this.d;
    if (state === "pending") return;
    const orders = this.d.db.prepare("SELECT * FROM orders WHERE payout_id = ?").all(payoutId) as unknown as OrderRow[];
    for (const o of orders) {
      if (!["released", "payout_failed"].includes(o.state)) continue;
      if (state === "completed") store.transition(o.id, "paid_out", { error: null }, txHash, detail);
      else store.transition(o.id, "payout_failed", { error: detail }, txHash, detail);
    }
  }

  // ------------------------------------------------------------ maintenance

  /** Retries releases, expires overdue orders and refreshes pending payouts. */
  async maintain(): Promise<void> {
    const { store, log, db } = this.d;
    for (const o of store.inStates(["confirmed"])) await this.release(o.id);

    for (const o of store.inStates(["escrowed", "notified"])) {
      if (now() < o.created_at + this.d.orderTimeoutSeconds) continue;
      try {
        const h1 = await this.d.wallet.expire(o.order_ref);
        const h2 = await this.d.escrow.refund(o.escrow_id!, BigInt(o.amount_stroops ?? "0"));
        store.transition(o.id, "expired", {}, h2, `not confirmed in time; dispute ${h1}, refunded to the machine wallet`);
        await this.ack(o, AckResult.Expired);
      } catch (e) {
        log("expire failed", { id: o.id, reason: walletErrorName((e as Error).message) });
      }
    }

    const pending = db.prepare("SELECT id, provider_order, tx_hash FROM payouts WHERE state = 'pending' AND provider_order IS NOT NULL").all() as Array<{
      id: number;
      provider_order: string;
      tx_hash: string | null;
    }>;
    for (const p of pending) {
      const state = await this.d.offramp.status(p.provider_order).catch(() => "pending" as const);
      if (state === "pending") continue;
      db.prepare("UPDATE payouts SET state = ?, updated_at = ? WHERE id = ?").run(state, now(), p.id);
      this.applyPayoutState(p.id, state, p.tx_hash, `Gaian order ${p.provider_order}: ${state}`);
    }
  }
}

function describeItems(items: Item[]): string {
  const names: Record<number, string> = { 1: "coffee", 2: "cups", 3: "milk", 4: "water", 5: "cleaning" };
  return items.map((i) => `${names[i.itemId] ?? `item ${i.itemId}`} x${i.quantity}`).join(", ");
}

/** Verifies an r||s P-256 signature over SHA-256(message) with a SEC-1 uncompressed public key. */
export function verifyP256(publicKey: Buffer, message: Buffer, signature: Buffer): boolean {
  if (publicKey.length !== 65 || publicKey[0] !== 4 || signature.length !== 64) return false;
  const key = crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: publicKey.subarray(1, 33).toString("base64url"), y: publicKey.subarray(33).toString("base64url") },
    format: "jwk",
  });
  return crypto.verify("sha256", message, { key, dsaEncoding: "ieee-p1363" }, signature);
}
