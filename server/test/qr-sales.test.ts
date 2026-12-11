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

function splitSetup(gateway: { creditedGateway: string | null; owner: string | null } | null, failFirst = 0) {
  const paid: string[] = [];
  let fails = failFirst;
  const s = new PaidSales({
    db: openDb(":memory:"),
    downlinks: { push: async () => true },
    machineDevice: "card-a",
    log: () => undefined,
    split: {
      withdraw: async (to, amount) => {
        if (fails-- > 0) throw new Error("rpc down");
        paid.push(`${to} ${amount}`);
        return `h${paid.length}`;
      },
      platform: "GPLATFORM",
      fund: "GFUND",
      servingGateway: () => gateway,
    },
  });
  return { s, paid };
}

test("a sale pays 3 % to the platform and 2 % to the serving gateway's owner; the rest stays", async () => {
  const { s, paid } = splitSetup({ creditedGateway: "gw-one", owner: "GOWNER2" });
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  assert.deepEqual(paid, ["GPLATFORM 600000", "GOWNER2 400000"]); // 0.06 and 0.04 of 2 USDC
  assert.deepEqual(
    s.splits(1).map((r) => [r.receiver, r.gateway_id, r.state, r.tx_hash]),
    [["platform", null, "done", "h1"], ["gateway", "gw-one", "done", "h2"]],
  );
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" }); // same payment again: nothing new
  assert.equal(paid.length, 2);
});

test("without a known gateway the gateway share goes to the fund; failed shares are retried", async () => {
  const { s, paid } = splitSetup(null, 1);
  await s.onPayment({ amount: SALE_PRICE, from: "GA", txHash: "t1" });
  assert.deepEqual(paid, []);
  assert.equal(s.splits(1)[0]?.attempts, 1);
  await s.settleSplits();
  assert.deepEqual(paid, ["GPLATFORM 600000", "GFUND 400000"]);
});
