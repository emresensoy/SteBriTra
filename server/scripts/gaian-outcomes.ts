// Plays every Gaian sandbox outcome once and shows how the server classifies it.
//
// Each run is a real, smallest possible payout (10,000 VND, about 0.6 test USDC with Gaian's fee) from the
// payout account (PAYOUT_ACCOUNT_SECRET), placed with the header `x-sandbox-outcome`. The VND side is simulated
// by the sandbox. The payout account needs about 0.6 test USDC per run.
//
//   cd server && npx tsx scripts/gaian-outcomes.ts                 # all: none (normal), fail, pending, stuck, timeout, paidbutfailed
//   cd server && npx tsx scripts/gaian-outcomes.ts fail paidbutfailed
//
// What the server must do with each result (OrderService.payoutCoffeeSupplier, GaianOffRamp.payout):
// - completed: orders paid out.
// - failed and no USDC sent: orders back to payout_failed; a new payout may be tried.
// - failed after the USDC was sent: payout_failed, and a new payout is refused until it is settled.
// - pending: the payout stays pending, is re-read by the maintenance loop, and a new payout is refused meanwhile.

import { Horizon } from "@stellar/stellar-sdk";
import { config } from "../src/config/index.ts";
import { GaianOffRamp, SANDBOX_OUTCOMES, type SandboxOutcome } from "../src/offramp/gaian.ts";
import { AccountSource } from "../src/offramp/sources.ts";

const SMALLEST = 6_000_000n; // 0.6 USDC: fits the 10,000 VND minimum plus the fixed fee
const RECHECK_MS = 4 * 60_000;

const wanted = process.argv.slice(2);
const runs: Array<SandboxOutcome | undefined> = wanted.length
  ? wanted.map((w) => {
      if (w === "none") return undefined;
      if (!(SANDBOX_OUTCOMES as readonly string[]).includes(w)) throw new Error(`unknown outcome ${w}; use none or ${SANDBOX_OUTCOMES.join(", ")}`);
      return w as SandboxOutcome;
    })
  : [undefined, ...SANDBOX_OUTCOMES];

const horizon = new Horizon.Server(config.stellar.horizonUrl);
const source = new AccountSource(config.accounts.payoutSecret, horizon);

for (const outcome of runs) {
  const label = outcome ?? "none";
  const gaian = new GaianOffRamp(
    { ...config.offramp.gaian, usdcIssuer: config.stellar.usdcIssuer, horizonUrl: config.stellar.horizonUrl, sandboxOutcome: outcome },
    [source],
  );
  const t0 = Date.now();
  try {
    const r = await gaian.payout(SMALLEST, source.address);
    let state = r.state;
    // Pending results: keep reading the order like the maintenance loop does.
    while (state === "pending" && Date.now() - t0 < RECHECK_MS) {
      await new Promise((res) => setTimeout(res, 15_000));
      state = await gaian.status(r.providerOrderId).catch(() => "pending" as const);
    }
    console.log(
      JSON.stringify({
        outcome: label,
        firstResult: r.state,
        afterRecheck: state,
        usdcSent: r.txHash !== null,
        tx: r.txHash,
        gaianOrder: r.providerOrderId,
        vnd: r.fiatAmount,
        usdc: (Number(r.usdcStroops) / 1e7).toFixed(7),
        detail: r.detail,
        seconds: Math.round((Date.now() - t0) / 1000),
      }),
    );
  } catch (e) {
    console.log(JSON.stringify({ outcome: label, error: (e as Error).message, seconds: Math.round((Date.now() - t0) / 1000) }));
  }
}
