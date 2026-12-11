// Loads server/.env (or ENV_FILE) and validates the values the server needs.
// Secret values are never logged.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENV_FILE = process.env.ENV_FILE ?? path.resolve(here, "../../.env");

function load(): Record<string, string> {
  const out: Record<string, string> = {};
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, "utf8").split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (m) out[m[1]!] = m[2]!.trim();
    }
  }
  // Process environment wins over the file.
  for (const [k, v] of Object.entries(process.env)) if (/^[A-Z0-9_]+$/.test(k) && v !== undefined) out[k] = v;
  return out;
}

const env = load();

function req(key: string): string {
  const v = env[key];
  if (!v) throw new Error(`config: ${key} is missing (${ENV_FILE})`);
  return v;
}

function opt(key: string, fallback: string): string {
  return env[key] || fallback;
}

function gatewaySeed(raw: string): Array<{ gatewayId: string; owner: string }> {
  // "gateway-id=G...,other-id=G..."
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const [gatewayId, owner] = pair.split("=").map((x) => x.trim());
      if (!gatewayId || !owner) throw new Error(`config: bad GATEWAY_REGISTRY_SEED entry "${pair}"`);
      return { gatewayId, owner };
    });
}

export const config = {
  port: Number(opt("PORT", "8787")),
  host: opt("HOST", "127.0.0.1"),
  dbFile: opt("DB_FILE", path.resolve(here, "../../data/stebritra.db")),
  publicBaseUrl: opt("PUBLIC_BASE_URL", ""),
  /** Bearer token for admin actions (payout, gateway owner change). */
  adminToken: req("ADMIN_TOKEN"),

  stellar: {
    network: req("STELLAR_NETWORK"),
    rpcUrl: req("SOROBAN_RPC_URL"),
    horizonUrl: opt("HORIZON_URL", "https://horizon-testnet.stellar.org"),
    usdcIssuer: req("USDC_ISSUER"),
    usdcContractId: req("USDC_CONTRACT_ID"),
    feePayerSecret: req("FEE_PAYER_SECRET"),
    /** Machine wallet admin; pays the platform and gateway shares of each sale (D-008). Empty: no sale split. */
    machineOwnerSecret: opt("MACHINE_OWNER_SECRET", ""),
    explorer: opt("EXPLORER_URL", "https://stellar.expert/explorer/testnet"),
  },
  contracts: {
    machineWallet: req("MACHINE_WALLET_ID"),
    splitter: req("SPLITTER_ID"),
    escrowBackend: opt("ESCROW_BACKEND", "trustless-work"),
    twFeeAddress: req("TW_FEE_ADDRESS"),
  },
  accounts: {
    platform: req("PLATFORM_ADDRESS"),
    fund: req("FUND_ADDRESS"),
    payoutSecret: req("PAYOUT_ACCOUNT_SECRET"),
    serviceProvider: req("SERVICE_PROVIDER_ADDRESS"),
  },
  ttn: {
    host: opt("TTN_REGION_HOST", "eu1.cloud.thethings.network"),
    appId: req("TTN_APP_ID"),
    apiKey: req("TTN_API_KEY"),
    webhookId: opt("TTN_WEBHOOK_ID", "stebritra"),
    webhookSecret: req("TTN_WEBHOOK_SECRET"),
    machineDevice: opt("TTN_DEVICE_MACHINE", "card-a"),
    supplierDevices: {
      1: opt("TTN_DEVICE_SUPPLIER_1", "card-b"),
      2: opt("TTN_DEVICE_SUPPLIER_2", "card-c"),
    } as Record<number, string>,
    uplinkPort: 1,
    downlinkPort: 2,
  },
  reflector: {
    rpcUrl: req("REFLECTOR_RPC_URL"),
    contract: req("REFLECTOR_FIAT_CONTRACT"),
    maxAgeSeconds: Number(opt("REFLECTOR_MAX_AGE_S", String(3 * 24 * 3600))),
  },
  tw: { apiUrl: req("TW_API_URL"), apiKey: req("TW_API_KEY"), platformFee: 3 },
  fystack: {
    apiUrl: req("FYSTACK_API_URL"),
    apiKey: req("FYSTACK_API_KEY"),
    apiSecret: req("FYSTACK_API_SECRET"),
    walletId: opt("FYSTACK_SUPPLIER_WALLET_ID", ""),
  },
  offramp: {
    backend: opt("OFFRAMP_BACKEND", "gaian"),
    gaian: {
      baseUrl: req("GAIAN_BASE_URL"),
      apiKey: req("GAIAN_API_KEY"),
      apiSecret: req("GAIAN_API_SECRET"),
      userId: req("GAIAN_USER_ID"),
      // Gaian's sandbox test beneficiary (static VietQR, no amount).
      vietQr: opt(
        "SUPPLIER_VIETQR",
        "00020101021238600010A00000072701300006970407011697040000000000180208QRIBFTTA53037045802VN63047A5B",
      ),
    },
  },
  gatewaySeed: gatewaySeed(opt("GATEWAY_REGISTRY_SEED", "")),
  expiryCheckMs: Number(opt("EXPIRY_CHECK_MS", String(10 * 60 * 1000))),
};

if (config.stellar.network !== "testnet") throw new Error("config: only STELLAR_NETWORK=testnet is supported");
if (config.contracts.escrowBackend !== "trustless-work") {
  throw new Error("config: ESCROW_BACKEND must be trustless-work (own escrow contract dropped, docs/decisions.md D-001)");
}
if (!["gaian", "mock"].includes(config.offramp.backend)) throw new Error("config: OFFRAMP_BACKEND must be gaian or mock");

export type Config = typeof config;
