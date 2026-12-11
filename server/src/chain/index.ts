// Soroban RPC client. Builds, simulates, signs (fee payer only) and submits contract calls.
// The server never holds the machine key; card signatures arrive inside the call arguments.

import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  nativeToScVal,
  rpc,
  scValToNative,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

export interface TxResult<T = unknown> {
  hash: string;
  value: T;
}

export class ChainError extends Error {
  constructor(
    message: string,
    public hash?: string,
  ) {
    super(message);
  }
}

export const sc = {
  bytes: (b: Buffer): xdr.ScVal => nativeToScVal(b, { type: "bytes" }),
  u32: (n: number): xdr.ScVal => nativeToScVal(n, { type: "u32" }),
  i128: (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" }),
  address: (a: string): xdr.ScVal => Address.fromString(a).toScVal(),
  optAddress: (a: string | null): xdr.ScVal => (a ? Address.fromString(a).toScVal() : xdr.ScVal.scvVoid()),
  none: (): xdr.ScVal => xdr.ScVal.scvVoid(),
};

export class Chain {
  readonly server: rpc.Server;
  readonly feePayer: Keypair;
  readonly passphrase = Networks.TESTNET;
  /** Serialises submissions: one fee-payer sequence number at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(rpcUrl: string, feePayerSecret: string) {
    this.server = new rpc.Server(rpcUrl);
    this.feePayer = Keypair.fromSecret(feePayerSecret);
  }

  /** Read-only call through simulation. */
  async read<T>(contractId: string, method: string, ...args: xdr.ScVal[]): Promise<T> {
    const account = await this.server.getAccount(this.feePayer.publicKey());
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) throw new ChainError(`${method}: ${describeSimError(sim)}`);
    return (sim.result ? scValToNative(sim.result.retval) : undefined) as T;
  }

  /** State-changing call, signed by the fee payer (who is also the wallet's operator). */
  invoke<T>(contractId: string, method: string, ...args: xdr.ScVal[]): Promise<TxResult<T>> {
    const run = this.queue.then(() => this.invokeNow<T>(contractId, method, args));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** State-changing call with `signer` as source account and signer (e.g. the wallet admin). */
  invokeAs<T>(signer: Keypair, contractId: string, method: string, ...args: xdr.ScVal[]): Promise<TxResult<T>> {
    const run = this.queue.then(() => this.invokeNow<T>(contractId, method, args, signer));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Signs an externally built transaction as the fee payer and hands it to `submit` (e.g. a third-party API). */
  withSigned<R>(unsignedXdr: string, submit: (signedXdr: string) => Promise<R>): Promise<{ hash: string; result: R }> {
    const run = this.queue.then(async () => {
      const tx = TransactionBuilder.fromXDR(unsignedXdr, this.passphrase) as Transaction;
      if (tx.source !== this.feePayer.publicKey()) throw new ChainError("refusing to sign: transaction source is not the fee payer");
      tx.sign(this.feePayer);
      return { hash: Buffer.from(tx.hash()).toString("hex"), result: await submit(tx.toXDR()) };
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async invokeNow<T>(contractId: string, method: string, args: xdr.ScVal[], signer = this.feePayer): Promise<TxResult<T>> {
    const account = await this.server.getAccount(signer.publicKey());
    const built = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(60)
      .build();
    let prepared: Transaction;
    try {
      prepared = (await this.server.prepareTransaction(built)) as Transaction;
    } catch (e) {
      throw new ChainError(`${method}: ${conciseError(e)}`);
    }
    prepared.sign(signer);
    const r = await this.send(prepared);
    return { hash: r.hash, value: (r.returnValue ? scValToNative(r.returnValue) : undefined) as T };
  }

  private async send(tx: Transaction): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === "ERROR" || sent.status === "DUPLICATE" || sent.status === "TRY_AGAIN_LATER") {
      throw new ChainError(`send failed: ${sent.status}`, sent.hash);
    }
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const got = await this.server.getTransaction(sent.hash);
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: sent.hash, returnValue: got.returnValue };
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new ChainError("transaction failed", sent.hash);
    }
    throw new ChainError("transaction not confirmed in 60 s", sent.hash);
  }
}

function describeSimError(sim: rpc.Api.SimulateTransactionResponse): string {
  return "error" in sim ? conciseError(sim.error) : "simulation failed";
}

/** Extracts the contract error code (e.g. "Error(Contract, #7)") from a long simulation error. */
export function conciseError(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  const m = /Error\((Contract|Crypto|Auth|Value|Storage|Budget|WasmVm|Object|Context), #?(\w+)\)/.exec(s);
  return m ? `Error(${m[1]}, #${m[2]})` : s.split("\n")[0]!.slice(0, 300);
}

/** Wallet contract errors (contracts/machine-wallet/src/lib.rs). */
export const WALLET_ERRORS: Record<number, string> = {
  1: "MalformedMessage",
  2: "WrongMessageType",
  3: "WrongDevice",
  4: "CounterNotIncreasing",
  5: "UnknownPayee",
  6: "AmountNotPositive",
  7: "PerOrderLimitExceeded",
  8: "DailyLimitExceeded",
  9: "EscrowMismatch",
  10: "OrderExists",
  11: "OrderNotFound",
  12: "WrongOrderStatus",
  13: "NotExpiredYet",
  14: "ProofNotSupported",
  15: "InvalidConfig",
};

export function walletErrorName(message: string): string {
  const m = /Error\(Contract, #(\d+)\)/.exec(message);
  return m ? (WALLET_ERRORS[Number(m[1])] ?? message) : message;
}
