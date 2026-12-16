import assert from "node:assert/strict";
import { test } from "node:test";
import type { Fystack } from "../src/custody/fystack.ts";
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { textMemo } from "../src/offramp/gaian.ts";
import { FystackSource, type PaymentRequest } from "../src/offramp/sources.ts";

const req = { destination: "GDEST", amount: "0.8137958", memoText: "abc123", reference: "order-1" } as unknown as PaymentRequest;

function fake(statuses: Array<{ status: string; txHash?: string }>) {
  const calls: unknown[][] = [];
  let i = 0;
  const f = {
    withdraw: async (...a: unknown[]) => (calls.push(a), { id: "w1", status: "PENDING_APPROVAL" }),
    withdrawal: async () => {
      const s = statuses[Math.min(i++, statuses.length - 1)]!;
      return { status: s.status, txHash: s.txHash ?? null, reason: null };
    },
  };
  return { f: f as unknown as Fystack, calls };
}

test("fystack source: withdraws the requested payment with memo and idempotency key, returns the tx hash", async () => {
  const { f, calls } = fake([{ status: "PENDING_APPROVAL" }, { status: "PROCESSING" }, { status: "SUCCESS", txHash: "abc" }]);
  const hash = await new FystackSource(f, "GFY", "usdc-id", 1000, 1).send(req);
  assert.equal(hash, "abc");
  assert.deepEqual(calls[0], ["usdc-id", "0.8137958", "GDEST", "abc123", "order-1"]);
});

test("fystack source: failed withdrawal is an error", async () => {
  const { f } = fake([{ status: "FAILED" }]);
  await assert.rejects(new FystackSource(f, "GFY", "usdc-id", 1000, 1).send(req), /failed/);
});

test("fystack source: withdrawal still waiting for approval at the deadline is an error that says so", async () => {
  const { f } = fake([{ status: "PENDING_APPROVAL" }]);
  await assert.rejects(new FystackSource(f, "GFY", "usdc-id", 20, 1).send(req), /waiting for approval/);
});

test("gaian: the text memo of a decoded provider transaction is passed on as text, not as a list of bytes", () => {
  const dest = Keypair.random().publicKey();
  const built = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: dest, asset: Asset.native(), amount: "1" }))
    .addMemo(Memo.text("df4f245f1430"))
    .setTimeout(60)
    .build();
  const decoded = TransactionBuilder.fromXDR(built.toXDR(), Networks.TESTNET) as Transaction;
  assert.equal(textMemo(decoded), "df4f245f1430");
});
