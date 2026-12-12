import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { Chain } from "../src/chain/index.ts";

// A transaction from the fee payer, as a third-party builder (Trustless Work) would return it.
function unsignedFrom(source: string, seq: string): string {
  return new TransactionBuilder(new Account(source, seq), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "0" }))
    .setTimeout(30)
    .build()
    .toXDR();
}

test("an externally built transaction is built only after the previous submission finished (no tx_bad_seq)", async () => {
  const chain = new Chain("https://soroban-testnet.stellar.org", Keypair.random().secret());
  const me = chain.feePayer.publicKey();
  const log: string[] = [];
  let release!: () => void;
  const firstSubmitDone = new Promise<void>((r) => (release = r));

  const first = chain.withSigned(
    async () => (log.push("build 1"), unsignedFrom(me, "10")),
    async () => {
      log.push("submit 1 start");
      await firstSubmitDone;
      log.push("submit 1 end");
      return 1;
    },
  );
  const second = chain.withSigned(
    async () => (log.push("build 2"), unsignedFrom(me, "11")),
    async () => (log.push("submit 2"), 2),
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(log, ["build 1", "submit 1 start"], "the second build must wait for the first submission");
  release();
  assert.equal((await first).result, 1);
  assert.equal((await second).result, 2);
  assert.deepEqual(log, ["build 1", "submit 1 start", "submit 1 end", "build 2", "submit 2"]);
});

test("a transaction whose source is not the fee payer is not signed", async () => {
  const chain = new Chain("https://soroban-testnet.stellar.org", Keypair.random().secret());
  const other = Keypair.random().publicKey();
  await assert.rejects(
    chain.withSigned(async () => unsignedFrom(other, "1"), async () => 0),
    /transaction source is not the fee payer/,
  );
});
