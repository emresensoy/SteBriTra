// Creates the SteBriTra testnet accounts, adds USDC trustlines and buys test USDC on the testnet DEX.
// Idempotent: existing secrets in the env file are reused; missing steps are done, finished steps are skipped.
// Secrets are written to the env file only. Only public addresses are printed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const BASE_FEE = "1000";
const MAX_XLM_PER_SWAP = "5000";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = process.env.ENV_FILE ?? path.resolve(here, "../../../server/.env");

interface AccountSpec {
  key: string; // env prefix: <key>_SECRET, <key>_ADDRESS
  role: string;
  usdc: number; // minimum USDC balance to hold after setup (0 = trustline only)
}

const ACCOUNTS: AccountSpec[] = [
  { key: "FEE_PAYER", role: "server: network fees, escrow service provider, machine wallet top-up", usdc: 100 },
  { key: "MACHINE_OWNER", role: "machine wallet administrator", usdc: 0 },
  { key: "PLATFORM", role: "platform share (Trustless Work platformFee)", usdc: 0 },
  { key: "FUND", role: "unregistered or failed gateway shares", usdc: 0 },
  { key: "GATEWAY_OWNER_1", role: "gateway owner 1", usdc: 0 },
  { key: "GATEWAY_OWNER_2", role: "gateway owner 2", usdc: 0 },
  { key: "GATEWAY_OWNER_3", role: "gateway owner 3", usdc: 0 },
  { key: "SERVICE_PROVIDER", role: "Card C supplier (cups, milk, water, cleaning)", usdc: 0 },
  { key: "PAYOUT_ACCOUNT", role: "coffee supplier payout account, signs Gaian transactions", usdc: 20 },
];

// ---- env file ----

function readEnv(file: string): { lines: string[]; values: Map<string, string> } {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const values = new Map<string, string>();
  for (const line of lines) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) values.set(m[1], m[2].trim());
  }
  return { lines, values };
}

function writeEnv(file: string, updates: Map<string, string>): void {
  const { lines } = readEnv(file);
  const pending = new Map(updates);
  const out = lines.map((line) => {
    const m = /^([A-Z0-9_]+)=/.exec(line);
    if (m && pending.has(m[1])) {
      const v = pending.get(m[1])!;
      pending.delete(m[1]);
      return `${m[1]}=${v}`;
    }
    return line;
  });
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  if (pending.size > 0) {
    out.push("", "# Testnet accounts (tools/setup-testnet)");
    for (const [k, v] of pending) out.push(`${k}=${v}`);
  }
  // writeFileSync follows a symlinked server/.env to its target.
  fs.writeFileSync(file, out.join("\n") + "\n", { mode: 0o600 });
}

// ---- stellar helpers ----

const horizon = new Horizon.Server(HORIZON_URL);

async function accountExists(address: string): Promise<boolean> {
  try {
    await horizon.loadAccount(address);
    return true;
  } catch (e: unknown) {
    if ((e as { response?: { status?: number } }).response?.status === 404) return false;
    throw e;
  }
}

async function friendbot(address: string): Promise<void> {
  const r = await fetch(`${FRIENDBOT_URL}/?addr=${address}`);
  if (!r.ok) throw new Error(`friendbot failed for ${address}: HTTP ${r.status}`);
}

function usdcBalance(account: Horizon.AccountResponse, usdc: Asset): number | undefined {
  const line = account.balances.find(
    (b) => "asset_code" in b && b.asset_code === usdc.code && "asset_issuer" in b && b.asset_issuer === usdc.issuer,
  );
  return line ? Number(line.balance) : undefined;
}

async function ensureAccount(kp: Keypair, spec: AccountSpec, usdc: Asset): Promise<string> {
  const address = kp.publicKey();
  const done: string[] = [];
  if (!(await accountExists(address))) {
    await friendbot(address);
    done.push("funded");
  }
  const account = await horizon.loadAccount(address);
  const balance = usdcBalance(account, usdc);
  const builder = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET });
  let ops = 0;
  if (balance === undefined) {
    builder.addOperation(Operation.changeTrust({ asset: usdc }));
    done.push("trustline");
    ops++;
  }
  const missing = spec.usdc - (balance ?? 0);
  if (missing > 0) {
    builder.addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: MAX_XLM_PER_SWAP,
        destination: address,
        destAsset: usdc,
        destAmount: missing.toFixed(7),
        path: [],
      }),
    );
    done.push(`bought ${missing.toFixed(2)} USDC`);
    ops++;
  }
  if (ops > 0) {
    const tx = builder.setTimeout(120).build();
    tx.sign(kp);
    await horizon.submitTransaction(tx);
  }
  return done.length > 0 ? done.join(", ") : "ok";
}

// ---- main ----

async function main(): Promise<void> {
  const { values } = readEnv(envFile);
  if (values.get("STELLAR_NETWORK") !== "testnet") {
    throw new Error(`STELLAR_NETWORK must be "testnet" in ${envFile}`);
  }
  const issuer = values.get("USDC_ISSUER");
  if (!issuer) throw new Error(`USDC_ISSUER is missing in ${envFile}`);
  const usdc = new Asset("USDC", issuer);

  const updates = new Map<string, string>();
  for (const spec of ACCOUNTS) {
    const existing = values.get(`${spec.key}_SECRET`);
    const kp = existing ? Keypair.fromSecret(existing) : Keypair.random();
    if (!existing) updates.set(`${spec.key}_SECRET`, kp.secret());
    if (values.get(`${spec.key}_ADDRESS`) !== kp.publicKey()) updates.set(`${spec.key}_ADDRESS`, kp.publicKey());
    // Persist each new key before touching the network, so a failure never loses a funded key.
    if (updates.size > 0) {
      writeEnv(envFile, updates);
      updates.forEach((v, k) => values.set(k, v));
      updates.clear();
    }
    const status = await ensureAccount(kp, spec, usdc);
    console.log(`${spec.key.padEnd(17)} ${kp.publicKey()}  ${status}  (${spec.role})`);
  }
  console.log(`\nAddresses and secrets are in ${envFile}.`);
}

main().catch((e: unknown) => {
  const extras = (e as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras;
  console.error("setup-testnet failed:", extras?.result_codes ? JSON.stringify(extras.result_codes) : (e as Error).message);
  process.exit(1);
});
