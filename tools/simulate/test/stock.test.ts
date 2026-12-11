import assert from "node:assert/strict";
import { it } from "node:test";
import { deliver, initialState, pendingOrders, sell, type MachineState } from "../src/stock.ts";

function run(s: MachineState, sales: number, ref: { n: number }) {
  const log: Array<{ sale: number; supplierId: number; items: number[] }> = [];
  for (let i = 0; i < sales; i++) {
    assert.ok(sell(s), `sale ${s.sales + 1} rejected`);
    for (const o of pendingOrders(s)) {
      s.open.push({ orderRef: ++ref.n, ...o });
      log.push({ sale: s.sales, supplierId: o.supplierId, items: o.items.map((x) => x.itemId) });
    }
  }
  return log;
}

it("follows the expected demo sequence (ARCHITECTURE.md 6.2)", () => {
  const s = initialState();
  const log = run(s, 20, { n: 0 });
  assert.deepEqual(log, [
    { sale: 10, supplierId: 1, items: [1] }, // coffee -> Card B
    { sale: 10, supplierId: 2, items: [2, 3] }, // cups + milk -> Card C
    { sale: 14, supplierId: 2, items: [4] }, // water
    { sale: 20, supplierId: 2, items: [5] }, // cleaning
  ]);
  // Coffee and cups are empty after sale 20: the next sale is rejected.
  assert.equal(s.stock[1], 0);
  assert.equal(sell(s), false);
});

it("refills on delivery and resets the cleaning counter", () => {
  const s = initialState();
  run(s, 20, { n: 0 });
  deliver(s, s.open.map((o) => o.orderRef));
  assert.deepEqual(s.stock, { 1: 10, 2: 10, 3: 1000, 4: 3000, 5: 0 });
  assert.equal(s.open.length, 0);
  assert.ok(sell(s));
});
