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

test("each payment of the price sends one sale request with the sale id", async () => {
  const { s, pushed } = setup();
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  await s.onPayment({ amount: SALE_PRICE, from: "GB", txHash: "t2" });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" }); // same event seen again
  assert.deepEqual(pushed, ["card-a 018400000001", "card-a 018400000002"]);
  assert.deepEqual(s.list().map((r) => r.state), ["sent", "sent"]);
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
