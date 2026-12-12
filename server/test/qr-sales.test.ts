import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb } from "../src/db.ts";
import { PaidSales, SALE_PRICE } from "../src/sales/qr.ts";

function setup(pushOk = true) {
  const pushed: string[] = [];
  let ok = pushOk;
  const s = new PaidSales({
    db: openDb(":memory:"),
    downlinks: { push: async (dev, payload) => (pushed.push(`${dev} ${payload.toString("hex")}`), ok) },
    machineDevice: "card-a",
    log: () => undefined,
  });
  return { s, pushed, setOk: (v: boolean) => (ok = v) };
}

test("payments before the zero day ledger are not sales", async () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO settings (key, value) VALUES ('payments_from_ledger', '1000')").run();
  const pushed: string[] = [];
  const s = new PaidSales({ db, downlinks: { push: async (dev) => (pushed.push(dev), true) }, machineDevice: "card-a", log: () => undefined });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "old", ledger: 999 });
  assert.equal(s.list().length, 0);
  assert.deepEqual(pushed, []);
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "new", ledger: 1000 });
  assert.equal(s.list().length, 1);
  assert.equal(s.list()[0]!.id, 1);
});

test("each payment of the price sends one sale request with the sale id", async () => {
  const { s, pushed } = setup();
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  await s.onPayment({ amount: SALE_PRICE, from: "GB", txHash: "t2" });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" }); // same event seen again
  assert.deepEqual(pushed, ["card-a 018400000001", "card-a 018400000002"]);
  assert.deepEqual(s.list().map((r) => r.state), ["sent", "sent"]);
});

test("payments seen again (after a restart) leave no gap in the sale numbers", async () => {
  const { s, pushed } = setup();
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  await s.onPayment({ amount: SALE_PRICE, from: "GB", txHash: "t2" });
  assert.deepEqual(pushed, ["card-a 018400000001", "card-a 018400000002"]);
});

test("other amounts are not sales", async () => {
  const { s, pushed } = setup();
  await s.onPayment({ amount: SALE_PRICE + 1n, from: "GA", txHash: "t1" });
  await s.onPayment({ amount: 100_000_000n, from: "GOPERATOR", txHash: "t2" });
  assert.equal(pushed.length, 0);
  assert.equal(s.list().length, 0);
});

test("a refused downlink is retried", async () => {
  const { s, pushed, setOk } = setup(false);
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  assert.equal(s.list()[0]!.state, "paid");
  setOk(true);
  await s.sendPaid();
  assert.equal(s.list()[0]!.state, "sent");
  assert.equal(pushed.length, 2);
});

function splitSetup(gateway: { creditedGateway: string | null; owner: string | null } | null, failFirst = 0) {
  const calls: Array<string | null> = [];
  let fails = failFirst;
  const s = new PaidSales({
    db: openDb(":memory:"),
    downlinks: { push: async () => true },
    machineDevice: "card-a",
    log: () => undefined,
    split: {
      splitSale: async (owner) => {
        if (fails-- > 0) throw new Error("rpc down");
        calls.push(owner);
        return `h${calls.length}`;
      },
      servingGateway: () => gateway,
    },
  });
  return { s, calls };
}

test("each sale is split once, crediting the owner of the gateway that serves Card A", async () => {
  const { s, calls } = splitSetup({ creditedGateway: "gw-one", owner: "GOWNER2" });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  assert.deepEqual(calls, ["GOWNER2"]);
  const r = s.split(1);
  assert.deepEqual([r?.gateway_id, r?.state, r?.tx_hash], ["gw-one", "done", "h1"]);
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" }); // same payment again: nothing new
  assert.equal(calls.length, 1);
});

test("without a known gateway owner the fund gets the share; a failed split is retried", async () => {
  const { s, calls } = splitSetup({ creditedGateway: "gw-x", owner: null }, 1);
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  assert.deepEqual(calls, []);
  assert.equal(s.split(1)?.attempts, 1);
  assert.equal(s.split(1)?.gateway_id, null);
  await s.settleSplits();
  assert.deepEqual(calls, [null]);
});
