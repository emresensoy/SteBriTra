import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { openDb } from "../src/db.ts";
import { GatewayRegistry } from "../src/gateway-registry/index.ts";
import type { EscrowBackend } from "../src/escrow/index.ts";
import { MockOffRamp, type OffRamp, type PayoutResult } from "../src/offramp/index.ts";
import { OrderService, supplierPaid, supplierShare, verifyP256 } from "../src/orders/service.ts";
import { OrderStore, TransitionError } from "../src/orders/store.ts";
import type { WalletPort } from "../src/orders/wallet.ts";
import { formatUsdc, priceOrder, PricingError } from "../src/pricing/index.ts";
import {
  decodeMessage,
  decodeSignedUplink,
  encodeAccept,
  encodeConfirm,
  encodeOrder,
  isLowS,
  normalizeLowS,
  ProtocolError,
  TYPE_ACCEPT,
  TYPE_CONFIRM,
  TYPE_ORDER,
} from "../src/protocol/index.ts";
import { parseUplink, webhookAuthorized, type Uplink } from "../src/ttn/index.ts";

const RATE = { usdPerTry: 0.01954, timestamp: Math.floor(Date.now() / 1000), source: "test" };
const LIMIT = 50_000_000n;
const G1 = "GDCL4BAP7PTNRZXDRAOZTSJSPD7AL4U7BYPHAOPUWFGZ72PNE4K4XHOP";
const G2 = "GDIGFYMQTU6CPXUGO7VEH5GERRUA4YN4FN6G7ZVA5L4QKOE34OAFZDM2";

// ---------------------------------------------------------------- card simulator

function makeCard(deviceId = 0xa0) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  let counter = 0;
  const sign = (m: Buffer) => normalizeLowS(crypto.sign("sha256", m, { key: privateKey, dsaEncoding: "ieee-p1363" }));
  return {
    pub,
    deviceId,
    order(supplierId: number, items: Array<[number, number]>) {
      const m = encodeOrder({ deviceId, counter: ++counter, supplierId, items: items.map(([itemId, quantity]) => ({ itemId, quantity })) });
      return { counter, payload: Buffer.concat([m, sign(m)]) };
    },
    confirm(orderRefs: number[]) {
      const m = encodeConfirm({ deviceId, counter: ++counter, orderRefs });
      return { counter, payload: Buffer.concat([m, sign(m)]) };
    },
    accept(supplierId: number, orderRefs: number[]) {
      const m = encodeAccept({ deviceId, counter: ++counter, supplierId, orderRefs });
      return { counter, payload: Buffer.concat([m, sign(m)]) };
    },
  };
}

const uplink = (payload: Buffer, gateway = "gw-a", rssi = -80): Uplink => ({
  deviceId: "card-a",
  fPort: 1,
  fCnt: 1,
  payload,
  rx: [
    { gateway_ids: { gateway_id: gateway }, rssi, snr: 7 },
    { gateway_ids: { gateway_id: "gw-unregistered" }, rssi: -60, snr: 9 },
  ],
  receivedAt: new Date().toISOString(),
  simulated: false,
});

// ---------------------------------------------------------------- protocol

describe("protocol", () => {
  it("round-trips order and confirmation", () => {
    const o = decodeMessage(encodeOrder({ deviceId: 7, counter: 42, supplierId: 2, items: [{ itemId: 2, quantity: 1 }, { itemId: 3, quantity: 1 }] }));
    assert.equal(o.type, TYPE_ORDER);
    assert.deepEqual(o, { type: TYPE_ORDER, deviceId: 7, counter: 42, supplierId: 2, items: [{ itemId: 2, quantity: 1 }, { itemId: 3, quantity: 1 }] });
    const c = decodeMessage(encodeConfirm({ deviceId: 7, counter: 43, orderRefs: [41, 42] }));
    assert.deepEqual(c, { type: TYPE_CONFIRM, deviceId: 7, counter: 43, orderRefs: [41, 42] });
  });

  it("matches the documented sizes", () => {
    assert.equal(encodeOrder({ deviceId: 1, counter: 1, supplierId: 1, items: [{ itemId: 1, quantity: 1 }] }).length + 64, 78);
    assert.equal(encodeConfirm({ deviceId: 1, counter: 1, orderRefs: [1, 2, 3, 4] }).length + 64, 91);
  });

  it("rejects malformed messages", () => {
    assert.throws(() => decodeMessage(Buffer.from([1, 1])), ProtocolError);
    assert.throws(() => decodeMessage(Buffer.from([2, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1, 1])), ProtocolError);
    const zeroQty = encodeOrder({ deviceId: 1, counter: 1, supplierId: 1, items: [{ itemId: 1, quantity: 1 }] });
    zeroQty[13] = 0;
    assert.throws(() => decodeMessage(zeroQty), ProtocolError);
    assert.throws(() => decodeSignedUplink(Buffer.alloc(64)), ProtocolError);
  });

  it("normalises signatures to low S and verifies them", () => {
    const card = makeCard();
    const { payload } = card.order(1, [[1, 1]]);
    const { message, signature } = decodeSignedUplink(payload);
    assert.ok(isLowS(signature));
    assert.ok(verifyP256(card.pub, message, signature));
    const tampered = Buffer.from(message);
    tampered[13] = 9;
    assert.ok(!verifyP256(card.pub, tampered, signature));
  });
});

// ---------------------------------------------------------------- pricing

describe("pricing", () => {
  it("converts TRY to USDC and rounds up to cents", () => {
    const p = priceOrder(1, [{ itemId: 1, quantity: 1 }], RATE, LIMIT);
    assert.equal(p.totalTry, 150);
    // 150 * 0.01954 = 2.931 -> 2.94
    assert.equal(formatUsdc(p.amountStroops), "2.9400000");
    const cupsMilk = priceOrder(2, [{ itemId: 2, quantity: 1 }, { itemId: 3, quantity: 1 }], RATE, LIMIT);
    assert.equal(cupsMilk.totalTry, 90);
  });

  it("rejects wrong supplier, unknown item and orders above the limit", () => {
    assert.throws(() => priceOrder(2, [{ itemId: 1, quantity: 1 }], RATE, LIMIT), PricingError);
    assert.throws(() => priceOrder(1, [{ itemId: 99, quantity: 1 }], RATE, LIMIT), PricingError);
    assert.throws(() => priceOrder(2, [{ itemId: 3, quantity: 5 }], RATE, LIMIT), PricingError); // 300 TRY > 5 USDC
  });

  it("computes the supplier share like the splitter", () => {
    // three gateway shares since D-013 (order, acceptance, confirmation)
    assert.equal(supplierShare(9_670_000n), 9_370_930n);
    assert.equal(supplierShare(8_703_000n), 8_433_837n);
    // an order released before D-013 keeps what it paid (two gateway shares)
    assert.equal(supplierPaid({ received_stroops: "28333100", supplier_stroops: "27748914" }), 27_748_914n);
    assert.equal(supplierPaid({ received_stroops: "9670000", supplier_stroops: null }), 9_370_930n);
  });
});

// ---------------------------------------------------------------- gateways, store, ttn

describe("gateway registry", () => {
  it("credits the best registered gateway, otherwise nobody", () => {
    const reg = new GatewayRegistry(openDb(":memory:"));
    reg.register("gw-a", G1);
    reg.register("gw-b", G2);
    const c = reg.choose([
      { gateway_ids: { gateway_id: "gw-x" }, rssi: -50, snr: 9 },
      { gateway_ids: { gateway_id: "gw-a" }, rssi: -90, snr: 5 },
      { gateway_ids: { gateway_id: "gw-b" }, rssi: -70, snr: 2 },
    ]);
    assert.deepEqual(c, { bestGateway: "gw-x", creditedGateway: "gw-b", owner: G2 });
    assert.deepEqual(reg.choose([{ gateway_ids: { gateway_id: "gw-x" }, rssi: -50 }]), { bestGateway: "gw-x", creditedGateway: null, owner: null });
    assert.throws(() => reg.register("gw-c", "not-an-address"));
  });
});

describe("order store", () => {
  it("allows only life-cycle transitions", () => {
    const store = new OrderStore(openDb(":memory:"));
    const o = store.create({ deviceId: 1, orderRef: 1, supplierId: 1, items: [], messageHex: "", signatureHex: "", simulated: true, orderGateway: null, orderGatewayOwner: null });
    assert.throws(() => store.transition(o.id, "released"), TransitionError);
    store.transition(o.id, "priced");
    store.transition(o.id, "escrowed");
    store.transition(o.id, "confirmed");
    assert.equal(store.transition(o.id, "released").state, "released");
    assert.deepEqual(store.events(o.id).map((e) => e.state), ["requested", "priced", "escrowed", "confirmed", "released"]);
  });
});

describe("ttn", () => {
  it("parses uplinks and checks the webhook secret", () => {
    const u = parseUplink(
      { end_device_ids: { device_id: "card-a" }, uplink_message: { f_port: 1, f_cnt: 3, frm_payload: "AQI=", rx_metadata: [{ gateway_ids: { gateway_id: "g" }, rssi: -70 }] } },
      false,
    );
    assert.equal(u?.payload.toString("hex"), "0102");
    assert.equal(parseUplink({ end_device_ids: { device_id: "card-a" }, join_accept: {} }, false), null);
    assert.ok(webhookAuthorized("Bearer s3cret", "s3cret"));
    assert.ok(!webhookAuthorized("Bearer s3creX", "s3cret"));
    assert.ok(!webhookAuthorized(undefined, "s3cret"));
  });
});

// ---------------------------------------------------------------- pipeline with fakes

function pipeline(opts: { cardB?: ReturnType<typeof makeCard>; renoticeAfterMs?: number; offramp?: OffRamp } = {}) {
  const db = openDb(":memory:");
  const store = new OrderStore(db);
  const registry = new GatewayRegistry(db);
  registry.register("gw-a", G1);
  registry.register("gw-b", G2);
  const card = makeCard();
  let lastCounter = 0;
  const calls: string[] = [];
  const downlinks: string[] = [];
  let cardBCounter = 0;
  const accepted = new Set<number>();
  const wallet: WalletPort = {
    device: async () => ({ publicKey: card.pub, deviceId: card.deviceId, lastCounter }),
    supplierDevice: async (id) => (id === 1 && opts.cardB ? { publicKey: opts.cardB.pub, deviceId: opts.cardB.deviceId, lastCounter: cardBCounter } : null),
    acceptOrders: async (m) => {
      const d = decodeMessage(m);
      cardBCounter = d.counter;
      if (d.type === TYPE_ACCEPT) d.orderRefs.forEach((r) => accepted.add(r));
      calls.push("accept_orders");
      return "tx-accept";
    },
    payee: async () => "GPAYOUT",
    placeOrder: async (m) => {
      lastCounter = decodeMessage(m).counter;
      calls.push("place_order");
      return "tx-place";
    },
    confirmDelivery: async (m) => {
      const d = decodeMessage(m);
      lastCounter = d.counter;
      calls.push("confirm_delivery");
      return { hash: "tx-confirm", orderRefs: d.type === TYPE_CONFIRM ? d.orderRefs : [] };
    },
    release: async (ref, og, ag, cg) => {
      // Supplier 1's orders need Card B's acceptance when Card B is registered (all orders here are coffee).
      if (opts.cardB && !accepted.has(ref)) throw new Error("HostError: Error(Contract, #17)");
      calls.push(`release ${ref} ${og ?? "fund"} ${ag ?? "fund"} ${cg ?? "fund"}`);
      return { hash: "tx-release", received: 8_703_000n };
    },
    expire: async () => "tx-expire",
    spentToday: async () => 0n,
    balance: async () => 0n,
  };
  let n = 0;
  const escrow: EscrowBackend = {
    name: "fake",
    deploy: async () => ({ escrowId: `CESCROW${++n}`, txHash: "tx-deploy" }),
    refund: async () => "tx-refund",
  };
  const service = new OrderService({
    db,
    store,
    registry,
    wallet,
    escrow,
    rate: { current: () => RATE },
    downlinks: { push: async (dev, p) => (downlinks.push(`${dev}:${p.toString("hex").slice(0, 4)}`), true) },
    offramp: opts.offramp ?? new MockOffRamp(),
    perOrderLimit: LIMIT,
    orderTimeoutSeconds: 3600,
    machineDevice: "card-a",
    supplierDevices: { 1: "card-b", 2: "card-c" },
    uplinkPort: 1,
    renoticeAfterMs: opts.renoticeAfterMs,
    log: () => undefined,
  });
  return { service, store, card, calls, downlinks };
}

describe("supplier card acceptance", () => {
  it("releases a coffee order only after Card B's signed acceptance, and acknowledges it", async () => {
    const cardB = makeCard(0xb0);
    const { service, store, card, calls, downlinks } = pipeline({ cardB });
    const order = card.order(1, [[1, 1]]);
    await service.submit(uplink(order.payload));
    // Card A confirms first: the release waits for the supplier.
    await service.submit(uplink(card.confirm([order.counter]).payload, "gw-b"));
    assert.equal(store.get(1)!.state, "confirmed");
    assert.match(store.get(1)!.error ?? "", /NotAcceptedBySupplier/);

    const acc = cardB.accept(1, [order.counter]);
    const r = await service.submit({ ...uplink(acc.payload, "gw-b"), deviceId: "card-b" });
    assert.deepEqual(r, { kind: "acceptance", orderIds: [1] });
    assert.equal(store.get(1)!.state, "released");
    // order via gw-a, acceptance via gw-b, confirmation via gw-b: every packet's gateway is paid (D-013)
    assert.deepEqual(calls, ["place_order", "confirm_delivery", "accept_orders", `release 1 ${G1} ${G2} ${G2}`]);
    assert.equal(store.get(1)!.accept_gateway, "gw-b");
    assert.equal(store.get(1)!.accept_gateway_owner, G2);
    assert.ok(downlinks.includes(`card-b:0183`)); // acknowledgement to Card B
    assert.ok(store.events(1).some((e) => e.state === "supplier_accepted" && e.tx_hash === "tx-accept"));

    // Card B sends the same acceptance again (lost acknowledgement): acknowledged, not submitted again.
    const before = calls.length;
    await service.submit({ ...uplink(acc.payload), deviceId: "card-b" });
    assert.equal(calls.length, before);
  });

  it("sends the order notice again on the card's heartbeat until the card accepts", async () => {
    const cardB = makeCard(0xb0);
    const { service, store, card, downlinks } = pipeline({ cardB, renoticeAfterMs: 0 });
    const order = card.order(1, [[1, 1]]);
    await service.submit(uplink(order.payload));
    const notices = () => downlinks.filter((d) => d === "card-b:0181").length;
    assert.equal(notices(), 1);
    const heartbeat = { ...uplink(Buffer.from([0])), deviceId: "card-b", fPort: 3 };
    assert.deepEqual(await service.submit(heartbeat), { kind: "heartbeat", device: "card-b" });
    assert.equal(notices(), 2); // the card is alive but did not answer: notice again
    assert.ok(store.events(1).some((e) => e.state === "notice_resent"));
    await service.submit({ ...uplink(cardB.accept(1, [order.counter]).payload), deviceId: "card-b" });
    await service.submit(heartbeat);
    assert.equal(notices(), 2); // accepted: no more notices
  });

  it("sends the payment notice again on the card's next heartbeats, at most twice", async () => {
    const cardB = makeCard(0xb0);
    const { service, store, card, downlinks } = pipeline({ cardB, renoticeAfterMs: 0 });
    const order = card.order(1, [[1, 1]]);
    await service.submit(uplink(order.payload));
    await service.submit({ ...uplink(cardB.accept(1, [order.counter]).payload), deviceId: "card-b" });
    await service.submit(uplink(card.confirm([order.counter]).payload));
    assert.equal(store.get(1)!.state, "released");
    const paid = () => downlinks.filter((d) => d.startsWith("card-b:0182")).length;
    assert.equal(paid(), 1);
    const heartbeat = { ...uplink(Buffer.from([0])), deviceId: "card-b", fPort: 3 };
    for (let i = 0; i < 4; i++) await service.submit(heartbeat);
    assert.equal(paid(), 3); // the first notice and two repeats
    assert.equal(store.events(1).filter((e) => e.state === "payment_resent").length, 2);
  });

  it("does not repeat the notice within the interval, nor for a supplier without a registered card", async () => {
    const cardB = makeCard(0xb0);
    const slow = pipeline({ cardB }); // default interval (2 min)
    await slow.service.submit(uplink(slow.card.order(1, [[1, 1]]).payload));
    await slow.service.submit({ ...uplink(Buffer.from([0])), deviceId: "card-b", fPort: 3 });
    assert.equal(slow.downlinks.filter((d) => d === "card-b:0181").length, 1);

    const noCard = pipeline({ renoticeAfterMs: 0 });
    await noCard.service.submit(uplink(noCard.card.order(1, [[1, 1]]).payload));
    await noCard.service.submit({ ...uplink(Buffer.from([0])), deviceId: "card-b", fPort: 3 });
    assert.equal(noCard.downlinks.filter((d) => d === "card-b:0181").length, 1);
  });

  it("rejects an acceptance signed by another key or for another supplier's order", async () => {
    const cardB = makeCard(0xb0);
    const { service, card, calls } = pipeline({ cardB });
    const order = card.order(1, [[1, 1]]);
    await service.submit(uplink(order.payload));
    const forged = makeCard(0xb0).accept(1, [order.counter]);
    assert.equal((await service.submit({ ...uplink(forged.payload), deviceId: "card-b" })).kind, "rejected");
    const wrong = cardB.accept(2, [order.counter]);
    assert.equal((await service.submit({ ...uplink(wrong.payload), deviceId: "card-b" })).kind, "rejected");
    assert.ok(!calls.includes("accept_orders"));
  });
});

describe("order pipeline", () => {
  it("runs order -> escrow -> confirmation -> release -> payout", async () => {
    const { service, store, card, calls, downlinks } = pipeline();
    const order = card.order(1, [[1, 1]]);
    const r1 = await service.submit(uplink(order.payload, "gw-a"));
    assert.deepEqual(r1, { kind: "order", orderId: 1, state: "notified" });
    assert.equal(store.get(1)!.order_gateway, "gw-a");
    assert.deepEqual(downlinks, ["card-a:0183", "card-b:0181"]); // ack + order notice

    const r2 = await service.submit(uplink(card.confirm([order.counter]).payload, "gw-b"));
    assert.deepEqual(r2, { kind: "confirmation", orderIds: [1] });
    const o = store.get(1)!;
    assert.equal(o.state, "released");
    assert.equal(o.confirm_gateway, "gw-b");
    // supplier 1 has no registered card in this pipeline: no acceptance, its share goes to the fund
    assert.deepEqual(calls, ["place_order", "confirm_delivery", `release 1 ${G1} fund ${G2}`]);

    const p = await service.payoutCoffeeSupplier();
    assert.equal(p.state, "completed");
    assert.equal(store.get(1)!.state, "paid_out");
  });

  it("never pays the same orders twice after a payout that is pending or failed after sending the USDC", async () => {
    // An off-ramp that plays one Gaian sandbox outcome per payout.
    const results: Array<Partial<PayoutResult>> = [];
    let payouts = 0;
    const offramp: OffRamp = {
      name: "scripted",
      canPayFrom: () => true,
      payout: async (max) => ({
        backend: "scripted", usdcStroops: max, fiatAmount: 10000, fiatCurrency: "VND", providerOrderId: `o${++payouts}`,
        txHash: null, state: "failed", detail: "", ...results.shift(),
      }),
      status: async () => "pending",
    };
    const { service, store, card } = pipeline({ offramp });
    const order = card.order(1, [[1, 1]]);
    await service.submit(uplink(order.payload));
    await service.submit(uplink(card.confirm([order.counter]).payload, "gw-b"));
    assert.equal(store.get(1)!.state, "released");

    // failed before any USDC was sent (sandbox "fail"): the orders may be paid out again
    results.push({ state: "failed", txHash: null, detail: "verify failed" });
    assert.equal((await service.payoutCoffeeSupplier()).state, "failed");
    assert.equal(store.get(1)!.state, "payout_failed");

    // still running (sandbox "pending", "stuck", "timeout"): a second payout is refused
    results.push({ state: "pending", txHash: "tx-pending" });
    assert.equal((await service.payoutCoffeeSupplier()).state, "pending");
    await assert.rejects(service.payoutCoffeeSupplier(), /still running/);
    assert.equal(payouts, 2);
  });

  it("refuses a new payout after one that sent the USDC but failed (sandbox paidbutfailed)", async () => {
    const offramp: OffRamp = {
      name: "scripted",
      canPayFrom: () => true,
      payout: async (max) => ({
        backend: "scripted", usdcStroops: max, fiatAmount: 10000, fiatCurrency: "VND", providerOrderId: "o1",
        txHash: "tx-paid", state: "failed", detail: "Gaian order o1: failed",
      }),
      status: async () => "failed",
    };
    const { service, store, card } = pipeline({ offramp });
    const order = card.order(1, [[1, 1]]);
    await service.submit(uplink(order.payload));
    await service.submit(uplink(card.confirm([order.counter]).payload, "gw-b"));
    assert.equal((await service.payoutCoffeeSupplier()).state, "failed");
    assert.equal(store.get(1)!.state, "payout_failed");
    await assert.rejects(service.payoutCoffeeSupplier(), /sent the USDC \(tx tx-paid\) but failed/);
  });

  it("rejects bad signatures before deploying an escrow", async () => {
    const { service, card, calls } = pipeline();
    const { payload } = card.order(1, [[1, 1]]);
    payload[13] = 5; // tamper with quantity
    const r = await service.submit(uplink(payload));
    assert.equal(r.kind, "rejected");
    assert.deepEqual(calls, []);
  });

  it("ignores duplicate uplinks and rejects orders above the limit", async () => {
    const { service, card, store } = pipeline();
    const o = card.order(2, [[3, 5]]); // 300 TRY > 5 USDC
    const r = await service.submit(uplink(o.payload));
    assert.deepEqual(r, { kind: "order", orderId: 1, state: "rejected" });
    assert.match(store.get(1)!.error!, /per-order limit/);
    assert.deepEqual(await service.submit(uplink(o.payload)), {
      kind: "ignored",
      reason: "duplicate order uplink, acknowledgement repeated",
    });
  });

  it("repeats the acknowledgement when the card sends an order again, at most once a minute", async () => {
    const { service, card, downlinks } = pipeline();
    const o = card.order(1, [[1, 1]]);
    assert.deepEqual(await service.submit(uplink(o.payload)), { kind: "order", orderId: 1, state: "notified" });
    const acks = () => downlinks.filter((d) => d.startsWith("card-a:")).length;
    assert.equal(acks(), 1);
    const again = await service.submit(uplink(o.payload));
    assert.deepEqual(again, { kind: "ignored", reason: "duplicate order uplink, acknowledgement repeated" });
    assert.equal(acks(), 2);
    assert.deepEqual(await service.submit(uplink(o.payload)), { kind: "ignored", reason: "duplicate order uplink" });
    assert.equal(acks(), 2);
  });

  it("refuses a confirmation for an order that is not open", async () => {
    const { service, card } = pipeline();
    const r = await service.submit(uplink(card.confirm([99]).payload));
    assert.deepEqual(r, { kind: "rejected", reason: "order 99 is not open" });
  });

  it("sends nothing to the cards for simulated uplinks", async () => {
    const { service, card, downlinks } = pipeline();
    const r = await service.submit({ ...uplink(card.order(1, [[1, 1]]).payload), simulated: true });
    assert.deepEqual(r, { kind: "order", orderId: 1, state: "escrowed" });
    assert.deepEqual(downlinks, []);
  });
});
