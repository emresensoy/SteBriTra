// Reads TRY/USD from the Reflector fiat feed on Stellar MAINNET (read-only simulation; the testnet
// feed has no TRY). `lastprice(Other("TRY"))` returns the USD value of 1 TRY with 14 decimals.

import { Account, BASE_FEE, Contract, Keypair, Networks, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { Rate } from "./index.ts";

export class ReflectorRate {
  private server: rpc.Server;
  private cached?: Rate;
  private decimals?: number;

  constructor(
    rpcUrl: string,
    private contractId: string,
    private maxAgeSeconds: number,
  ) {
    this.server = new rpc.Server(rpcUrl);
  }

  private async call(method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    // Simulation only: a throwaway source account is enough, nothing is signed or sent.
    const source = new Account(Keypair.random().publicKey(), "0");
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC })
      .addOperation(new Contract(this.contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error(`reflector ${method}: ${"error" in sim ? sim.error : "no result"}`);
    }
    return scValToNative(sim.result.retval);
  }

  /** Fetches a fresh rate; falls back to the last good one if the oracle is unreachable. */
  async refresh(): Promise<Rate> {
    try {
      this.decimals ??= Number(await this.call("decimals"));
      const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("TRY")]);
      const r = (await this.call("lastprice", asset)) as { price: bigint; timestamp: bigint } | undefined;
      if (!r) throw new Error("reflector lastprice: no TRY price");
      this.cached = {
        usdPerTry: Number(r.price) / 10 ** this.decimals,
        timestamp: Number(r.timestamp),
        source: `Reflector mainnet fiat feed ${this.contractId}`,
      };
    } catch (e) {
      if (!this.cached) throw e;
    }
    return this.current();
  }

  /** Last rate, or an error if none is known or it is too old. Never a made-up value. */
  current(): Rate {
    if (!this.cached) throw new Error("no TRY/USD rate yet");
    const age = Date.now() / 1000 - this.cached.timestamp;
    if (age > this.maxAgeSeconds) throw new Error(`TRY/USD rate is ${Math.round(age / 3600)} h old`);
    return this.cached;
  }

  peek(): Rate | undefined {
    return this.cached;
  }
}
