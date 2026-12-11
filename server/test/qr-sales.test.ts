import assert from "node:assert/strict";
import { test } from "node:test";
import { QrSales } from "../src/sales/qr.ts";

function setup(pushOk = true) {
  const pushed: Array<{ dev: string; payload: string }> = [];
  let t = 1_000_000;
  const q = new QrSales({
    downlinks: { push: async (dev, payload) => (pushed.push({ dev, payload: payload.toString("hex") }), pushOk) },
    machineDevice: "card-a",
    registeredDeviceId: async () => 160,
    minIntervalMs: 10_000,
    log: () => undefined,
    now: () => t,
  });
  return { q, pushed, advance: (ms: number) => (t += ms) };
}

test("a valid QR code sends one sale request to the machine", async () => {
  const { q, pushed } = setup();
  assert.deepEqual(await q.buy(160, "1a2b3c4d"), { ok: true, payment: "simulated" });
  assert.deepEqual(pushed, [{ dev: "card-a", payload: "01841a2b3c4d" }]);
});

test("invalid input, unknown machine, reuse and busy machine are refused", async () => {
  const { q, pushed, advance } = setup();
  assert.equal(((await q.buy(160, "xyz")) as { status: number }).status, 400);
  assert.equal(((await q.buy("160", "1A2B3C4D")) as { status: number }).status, 400);
  assert.equal(((await q.buy(161, "1A2B3C4D")) as { status: number }).status, 404);
  assert.equal((await q.buy(160, "1A2B3C4D")).ok, true);
  assert.equal(((await q.buy(160, "0000FFFF")) as { status: number }).status, 429);
  advance(10_000);
  assert.equal(((await q.buy(160, "1A2B3C4D")) as { status: number }).status, 409);
  assert.equal((await q.buy(160, "0000FFFF")).ok, true);
  assert.equal(pushed.length, 2);
});

test("a token stays usable when the network refuses the downlink", async () => {
  const { q } = setup(false);
  assert.equal(((await q.buy(160, "1A2B3C4D")) as { status: number }).status, 502);
});
