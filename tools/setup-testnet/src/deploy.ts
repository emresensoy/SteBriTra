// Deploys the splitter and the machine wallet to testnet and wires them together.
// Run `npm start` (accounts) first and `stellar contract build` in contracts/.
// Idempotent: a contract whose id is already in the env file is not deployed again.
//
// The machine wallet starts with the simulator card key (SIM_DEVICE_*). tools/provision-card
// replaces it with the SE050 key of Card A through `set_device`.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Asset, Horizon } from "@stellar/stellar-sdk";
import { envFile, readEnv, writeEnv } from "./env.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(here, "../../../contracts/target/wasm32v1-none/release");

// Trustless Work protocol fee receiver on testnet (observed in release transactions, 2026-12-11).
const TW_FEE_ADDRESS = "GA6KH5VWPCHBOEF63X57SPX6T4H366YFFKKGCVDBTXT2N7JVL6PJCK7G";
const PLATFORM_FEE_BPS = 300;
const USDC = 10_000_000n; // 7 decimals
const PER_ORDER_LIMIT = 5n * USDC;
const DAILY_LIMIT = 50n * USDC;
const ORDER_TIMEOUT_S = 7 * 24 * 3600;
const CARD_A_DEVICE_ID = 0xa0;
const COFFEE_SUPPLIER_ID = 1;
const SERVICE_SUPPLIER_ID = 2;
const WALLET_TOP_UP = 60n * USDC;
/** One cup: 2 USDC (server/src/sales/qr.ts SALE_PRICE). Each sale: 3 % platform, 2 % gateway owner (D-008). */
const SALE_PRICE = 2n * USDC;
const SALE_PLATFORM_BPS = 300;
const SALE_GATEWAY_BPS = 200;

const values = readEnv(envFile).values;
const updates = new Map<string, string>();

function need(key: string): string {
  const v = values.get(key);
  if (!v) throw new Error(`${key} is missing in ${envFile}; run "npm start" first`);
  return v;
}

function save(key: string, value: string): void {
  updates.set(key, value);
  values.set(key, value);
  writeEnv(envFile, updates);
  updates.clear();
}

/** Runs the stellar CLI. The signing secret goes through STELLAR_ACCOUNT, never the command line. */
function stellar(args: string[], secret?: string): string {
  return execFileSync("stellar", args, {
    env: { ...process.env, ...(secret ? { STELLAR_ACCOUNT: secret } : {}) },
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();
}

async function hasUsdcTrustline(address: string, usdc: Asset): Promise<boolean> {
  try {
    const acc = await new Horizon.Server("https://horizon-testnet.stellar.org").loadAccount(address);
    return acc.balances.some((b) => "asset_code" in b && b.asset_code === usdc.code && b.asset_issuer === usdc.issuer);
  } catch {
    return false;
  }
}

function simulatorKey(): string {
  let pub = values.get("SIM_DEVICE_PUBLIC_KEY");
  if (!pub) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const d = Buffer.from(privateKey.export({ format: "jwk" }).d!, "base64url").toString("hex");
    const jwk = publicKey.export({ format: "jwk" });
    pub = "04" + Buffer.from(jwk.x!, "base64url").toString("hex") + Buffer.from(jwk.y!, "base64url").toString("hex");
    save("SIM_DEVICE_PRIVATE_KEY", d);
    save("SIM_DEVICE_PUBLIC_KEY", pub);
  }
  return pub;
}

async function main(): Promise<void> {
  if (need("STELLAR_NETWORK") !== "testnet") throw new Error("STELLAR_NETWORK must be testnet");
  for (const w of ["splitter.wasm", "machine_wallet.wasm"]) {
    if (!fs.existsSync(path.join(wasmDir, w))) throw new Error(`${w} not found; run "stellar contract build" in contracts/`);
  }
  const net = ["--network", "testnet"];
  const usdc = new Asset("USDC", need("USDC_ISSUER"));
  const usdcId = stellar(["contract", "id", "asset", "--asset", `USDC:${usdc.issuer}`, ...net]);
  if (values.get("USDC_CONTRACT_ID") !== usdcId) save("USDC_CONTRACT_ID", usdcId);
  if (values.get("TW_FEE_ADDRESS") !== TW_FEE_ADDRESS) save("TW_FEE_ADDRESS", TW_FEE_ADDRESS);

  const platform = need("PLATFORM_ADDRESS");
  const feePayerSecret = need("FEE_PAYER_SECRET");

  // ---- splitter (admin: platform)
  let splitter = values.get("SPLITTER_ID");
  if (!splitter) {
    const config = {
      admin: platform,
      token: usdcId,
      fund: need("FUND_ADDRESS"),
      platform,
      shares: { supplier: 9400, order_gateway: 100, accept_gateway: 100, confirm_gateway: 100, platform: 300 },
      platform_in_escrow: true,
    };
    splitter = stellar(
      ["contract", "deploy", "--wasm", path.join(wasmDir, "splitter.wasm"), ...net, "--", "--config", JSON.stringify(config)],
      need("PLATFORM_SECRET"),
    );
    save("SPLITTER_ID", splitter);
  }
  console.log(`splitter        ${splitter}`);

  // ---- coffee supplier payee: Fystack wallet if it can hold USDC, otherwise the payout account
  const fystack = values.get("FYSTACK_SUPPLIER_ADDRESS");
  let coffeePayee = need("PAYOUT_ACCOUNT_ADDRESS");
  if (fystack && (await hasUsdcTrustline(fystack, usdc))) {
    coffeePayee = fystack;
  } else {
    console.log(
      "WARNING: the Fystack supplier wallet has no USDC trustline. Coffee payee = payout account.\n" +
        "         Switch later with: machine-wallet set_payee --supplier_id 1 --payee <fystack address>",
    );
  }

  // ---- machine wallet (admin: machine owner, operator: fee payer)
  let wallet = values.get("MACHINE_WALLET_ID");
  if (!wallet) {
    const config = {
      admin: need("MACHINE_OWNER_ADDRESS"),
      operator: need("FEE_PAYER_ADDRESS"),
      token: usdcId,
      splitter,
      tw_fee_address: TW_FEE_ADDRESS,
      platform_fee_bps: PLATFORM_FEE_BPS,
      per_order_limit: PER_ORDER_LIMIT.toString(),
      daily_limit: DAILY_LIMIT.toString(),
      order_timeout: ORDER_TIMEOUT_S,
      sale_price: SALE_PRICE.toString(),
      platform,
      fund: need("FUND_ADDRESS"),
      sale_platform_bps: SALE_PLATFORM_BPS,
      sale_gateway_bps: SALE_GATEWAY_BPS,
    };
    const payees = { [COFFEE_SUPPLIER_ID]: coffeePayee, [SERVICE_SUPPLIER_ID]: need("SERVICE_PROVIDER_ADDRESS") };
    wallet = stellar(
      [
        "contract", "deploy", "--wasm", path.join(wasmDir, "machine_wallet.wasm"), ...net, "--",
        "--config", JSON.stringify(config),
        "--device_public_key", simulatorKey(),
        "--device_id", String(CARD_A_DEVICE_ID),
        "--payees", JSON.stringify(payees),
      ],
      feePayerSecret,
    );
    save("MACHINE_WALLET_ID", wallet);
    save("CARD_A_DEVICE_ID", String(CARD_A_DEVICE_ID));
  }
  console.log(`machine wallet  ${wallet}`);

  // ---- allow the wallet in the splitter
  const allowed = stellar(["contract", "invoke", "--id", splitter, ...net, "--send=no", "--", "is_wallet", "--wallet", wallet], feePayerSecret);
  if (allowed !== "true") {
    stellar(["contract", "invoke", "--id", splitter, ...net, "--", "set_wallet", "--wallet", wallet, "--allowed", "true"], need("PLATFORM_SECRET"));
  }
  console.log("splitter        wallet allowed");

  // ---- top up the machine wallet with test USDC from the fee payer (only with --top-up)
  if (!process.argv.includes("--top-up")) {
    console.log("machine wallet  not topped up (pass --top-up to send test USDC from the fee payer)");
    return;
  }
  const balance = BigInt(
    JSON.parse(stellar(["contract", "invoke", "--id", usdcId, ...net, "--send=no", "--", "balance", "--id", wallet], feePayerSecret)),
  );
  if (balance < WALLET_TOP_UP) {
    const amount = WALLET_TOP_UP - balance;
    stellar(
      ["contract", "invoke", "--id", usdcId, ...net, "--", "transfer", "--from", need("FEE_PAYER_ADDRESS"), "--to", wallet, "--amount", amount.toString()],
      feePayerSecret,
    );
    // A top-up is not sale income: record it so that split_sale does not count it.
    stellar(["contract", "invoke", "--id", wallet, ...net, "--", "record_deposit", "--amount", amount.toString()], need("MACHINE_OWNER_SECRET"));
  }
  console.log(`machine wallet  balance topped up to ${WALLET_TOP_UP / USDC} USDC`);
}

main().catch((e: unknown) => {
  const err = e as { stderr?: Buffer; message: string };
  console.error("deploy failed:", err.stderr ? err.stderr.toString().trim().split("\n").slice(-3).join("\n") : err.message);
  process.exit(1);
});
