import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb } from "../src/db.ts";
import { QrSales } from "../src/sales/qr.ts";

function setup(pushOk = true, randoms: number[] = [0.5]) {
  const pushed: Array<{ dev: string; payload: string }> = [];
  let ok = pushOk;
  let i = 0;
  const q = new QrSales({
    db: openDb(":memory:"),
    downlinks: { push: async (dev, payload) => (pushed.push({ dev, payload: payload.toString("hex") }), ok) },
    machineDevice: "card-a",
    registeredDeviceId: async () => 160,
    destination: "CMACHINE",
    usdcIssuer: "GISSUER",
    explorer: "https://x",
    log: () => undefined,
    random: () => randoms[Math.min(i++, randoms.length - 1)]!,
  });
  return { q, pushed, setOk: (v: boolean) => (ok = v) };
}

const sale = <T>(r: T) => (r as { sale: { id: number; amountUsdc: string; state: string } }).sale;
const status = <T>(r: T) => (r as { status: number }).status;

test("a paid quote sends one sale request to the machine", async () => {
  const { q, pushed } = setup();
  const s = sale(await q.quote(160, "1a2b3c4d"));
  assert.equal(s.amountUsdc, "1.0050000");
  assert.equal(s.state, "awaiting_payment");
  assert.equal(pushed.length, 0, "nothing is sent before the payment");
  await q.onPayment({ amount: 10_050_000n, from: "GPAYER", txHash: "aa" });
  assert.deepEqual(pushed, [{ dev: "card-a", payload: "01841a2b3c4d" }]);
  assert.equal(q.get(s.id)!.state, "sent");
  await q.onPayment({ amount: 10_050_000n, from: "GPAYER", txHash: "aa" }); // same event again
  assert.equal(pushed.length, 1);
});

test("one sale per token; amounts are unique among open quotes", async () => {
  const { q } = setup(true, [0.5, 0.5, 0.25]);
  const a = sale(await q.quote(160, "1A2B3C4D"));
  assert.equal(sale(await q.quote(160, "1A2B3C4D")).id, a.id);
  const b = sale(await q.quote(160, "0000FFFF"));
  assert.notEqual(b.amountUsdc, a.amountUsdc);
});

test("wrong amount, invalid input and unknown machine", async () => {
  const { q, pushed } = setup();
  sale(await q.quote(160, "1A2B3C4D"));
  await q.onPayment({ amount: 10_000_000n, from: "G", txHash: "bb" });
  assert.equal(pushed.length, 0);
  assert.equal(status(await q.quote(160, "xyz")), 400);
  assert.equal(status(await q.quote("160", "1A2B3C4D")), 400);
  assert.equal(status(await q.quote(161, "1A2B3C4D")), 404);
});

test("a refused downlink is retried", async () => {
  const { q, pushed, setOk } = setup(false);
  const s = sale(await q.quote(160, "1A2B3C4D"));
  await q.onPayment({ amount: 10_050_000n, from: "G", txHash: "cc" });
  assert.equal(q.get(s.id)!.state, "paid");
  setOk(true);
  await q.sendPaid();
  assert.equal(q.get(s.id)!.state, "sent");
  assert.equal(pushed.length, 2);
});
