// Registers the SE050 key of Card A in the machine wallet contract (set_device).
//
// On the card's serial console: "pubkey" and "sign-test". Then on the server host:
//   npm run provision -- --pubkey <130 hex> --sigtest "<msg hex> <sig hex>"          (check only)
//   npm run provision -- --pubkey <130 hex> --sigtest "<msg hex> <sig hex>" --yes    (register)
// Options: --device-id <n> (default CARD_A_DEVICE_ID from the env file).
//
// The public key is not secret. set_device is signed by the wallet admin (MACHINE_OWNER_SECRET).
// After registration the contract counter starts at 0 and the simulator key is no longer accepted.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { envFile, readEnv } from "../../setup-testnet/src/env.ts";

const P256_HALF_N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551") / 2n;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function fail(msg: string): never {
  console.error(`provision-card: ${msg}`);
  process.exit(1);
}

const env = readEnv(envFile).values;
const need = (k: string): string => env.get(k) ?? fail(`${k} is missing in ${envFile}`);

// Runs the stellar CLI with a clean environment: server variables such as SOROBAN_RPC_URL
// would override --network. The signing secret goes through STELLAR_ACCOUNT only.
function stellar(args: string[], secret: string): string {
  return execFileSync("stellar", args, {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", STELLAR_ACCOUNT: secret },
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();
}

const pubHex = (arg("--pubkey") ?? fail("--pubkey <130 hex> is required (card console: pubkey)")).replace(/^PUBKEY\s+/i, "").toLowerCase();
if (!/^04[0-9a-f]{128}$/.test(pubHex)) fail("the public key must be 65 bytes hex starting with 04");
const deviceId = Number(arg("--device-id") ?? need("CARD_A_DEVICE_ID"));
if (!Number.isInteger(deviceId) || deviceId <= 0 || deviceId > 0xffffffff) fail("bad --device-id");

// 1. The point must be on P-256 (createPublicKey validates it).
let key: crypto.KeyObject;
try {
  key = crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: Buffer.from(pubHex.slice(2, 66), "hex").toString("base64url"), y: Buffer.from(pubHex.slice(66), "hex").toString("base64url") },
    format: "jwk",
  });
} catch {
  fail("the public key is not a valid P-256 point");
}
console.log("public key      valid P-256 point");

// 2. The card's test signature must verify with this key and be in low-S form.
const sigtest = (arg("--sigtest") ?? fail('--sigtest "<msg hex> <sig hex>" is required (card console: sign-test)')).replace(/^SIGTEST\s+/i, "").trim().split(/\s+/);
if (sigtest.length !== 2) fail("--sigtest needs two hex values: message and signature");
const msg = Buffer.from(sigtest[0]!, "hex");
const sig = Buffer.from(sigtest[1]!, "hex");
if (sig.length !== 64) fail("the test signature must be 64 bytes (r || s)");
if (!crypto.verify("sha256", msg, { key, dsaEncoding: "ieee-p1363" }, sig)) fail("the test signature does not verify with this public key");
if (BigInt("0x" + sig.subarray(32).toString("hex")) > P256_HALF_N) fail("the test signature is high-S; the firmware must normalise s");
console.log(`test signature  verifies, low-S ("${msg.toString()}")`);

// 3. Current state of the wallet contract.
const wallet = need("MACHINE_WALLET_ID");
const owner = need("MACHINE_OWNER_SECRET");
const net = ["--network", "testnet"];
const current = JSON.parse(stellar(["contract", "invoke", "--id", wallet, ...net, "--send=no", "--", "device"], owner)) as {
  public_key: string;
  device_id: number;
  last_counter: number;
};
console.log(`wallet          ${wallet}`);
console.log(`current device  id ${current.device_id}, last counter ${current.last_counter}, key ${current.public_key.slice(0, 18)}...`);
if (current.public_key.toLowerCase() === pubHex && current.device_id === deviceId) {
  console.log("already registered; nothing to do");
  process.exit(0);
}
if (current.public_key.toLowerCase() === (env.get("SIM_DEVICE_PUBLIC_KEY") ?? "").toLowerCase()) {
  console.log("                (this is the simulator key)");
}

if (!process.argv.includes("--yes")) {
  console.log(`\ncheck only. Run again with --yes to call set_device (device id ${deviceId}, counter reset to 0).`);
  process.exit(0);
}

// 4. Register the card key.
stellar(["contract", "invoke", "--id", wallet, ...net, "--", "set_device", "--public_key", pubHex, "--device_id", String(deviceId)], owner);
const after = JSON.parse(stellar(["contract", "invoke", "--id", wallet, ...net, "--send=no", "--", "device"], owner)) as typeof current;
if (after.public_key.toLowerCase() !== pubHex || after.device_id !== deviceId) fail("set_device did not take effect");
console.log(`registered      device id ${after.device_id}, counter ${after.last_counter}. The simulator key is no longer accepted.`);
// The wallet keys orders by order_ref only, and the server keys them by (device id, ref). Refs used
// before this registration stay taken, so the card must continue above the previous counter.
if (current.last_counter > 0) {
  console.log(`\nIMPORTANT: on the card's console run   counter ${current.last_counter}`);
  console.log("Order refs up to that value are already used by earlier orders (OrderExists / duplicate).");
}
