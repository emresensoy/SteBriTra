// Machine card simulator. Runs the machine role's stock rules, signs messages with the simulator
// P-256 key (SIM_DEVICE_PRIVATE_KEY) and posts TTN-shaped uplinks to the server webhook.
// Every request is marked "x-stebritra-simulated: 1"; the server records such orders as simulated
// and sends no downlinks for them. No LoRa radio or gateway is involved.
//
//   npm run sim -- status
//   npm run sim -- sale [count] [--gateway <ttn gateway id>]
//   npm run sim -- confirm [--gateway <ttn gateway id>]
//   npm run sim -- demo            (20 sales, then confirm all open orders)
//   npm run sim -- reset           (full stock, no open orders; the counter is kept)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeConfirm, encodeOrder, normalizeLowS } from "../../../server/src/protocol/index.ts";
import { deliver, initialState, ITEMS, pendingOrders, sell, type MachineState } from "./stock.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = process.env.ENV_FILE ?? path.resolve(here, "../../../server/.env");
const STATE_FILE = process.env.SIM_STATE_FILE ?? path.resolve(here, "../.state.json");

const env: Record<string, string> = {};
for (const line of fs.readFileSync(ENV_FILE, "utf8").split("\n")) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (m) env[m[1]!] = m[2]!.trim();
}
const SERVER = process.env.SERVER_URL ?? env.SIM_SERVER_URL ?? "http://127.0.0.1:8787";
const DEVICE_ID = Number(env.CARD_A_DEVICE_ID ?? 0xa0);

interface SimState extends MachineState {
  counter: number;
  fCnt: number;
}

function loadState(): SimState {
  if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as SimState;
  return { ...initialState(), counter: 0, fCnt: 0 };
}

function saveState(s: SimState): void {
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

const privateKey = (() => {
  const d = env.SIM_DEVICE_PRIVATE_KEY;
  const pub = env.SIM_DEVICE_PUBLIC_KEY;
  if (!d || !pub) throw new Error(`SIM_DEVICE_PRIVATE_KEY / SIM_DEVICE_PUBLIC_KEY missing in ${ENV_FILE} (run tools/setup-testnet deploy)`);
  return crypto.createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: Buffer.from(d, "hex").toString("base64url"),
      x: Buffer.from(pub.slice(2, 66), "hex").toString("base64url"),
      y: Buffer.from(pub.slice(66), "hex").toString("base64url"),
    },
    format: "jwk",
  });
})();

const sign = (m: Buffer): Buffer => normalizeLowS(crypto.sign("sha256", m, { key: privateKey, dsaEncoding: "ieee-p1363" }));

async function syncCounter(s: SimState): Promise<void> {
  const r = await fetch(`${SERVER}/api/status`);
  if (!r.ok) throw new Error(`server ${SERVER} not reachable (HTTP ${r.status})`);
  const st = (await r.json()) as { device?: { lastCounter: number; publicKey: string } };
  if (!st.device) throw new Error("server could not read the wallet device");
  if (st.device.publicKey !== env.SIM_DEVICE_PUBLIC_KEY) {
    throw new Error("the wallet contract holds another device key (a real card is provisioned); the simulator would be rejected");
  }
  s.counter = Math.max(s.counter, st.device.lastCounter);
}

async function send(s: SimState, message: Buffer, gateway: string): Promise<Record<string, unknown>> {
  const payload = Buffer.concat([message, sign(message)]);
  s.fCnt++;
  const body = {
    end_device_ids: { device_id: env.TTN_DEVICE_MACHINE ?? "card-a" },
    received_at: new Date().toISOString(),
    uplink_message: {
      f_port: 1,
      f_cnt: s.fCnt,
      frm_payload: payload.toString("base64"),
      rx_metadata: [
        { gateway_ids: { gateway_id: gateway }, rssi: -70 - Math.floor(Math.random() * 20), snr: 6 + Math.floor(Math.random() * 4) },
      ],
    },
  };
  const r = await fetch(`${SERVER}/ttn/uplink?wait=1`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.TTN_WEBHOOK_SECRET}`,
      "x-stebritra-simulated": "1",
    },
    body: JSON.stringify(body),
  });
  const out = (await r.json()) as Record<string, unknown>;
  if (!r.ok) throw new Error(`webhook HTTP ${r.status}: ${JSON.stringify(out)}`);
  return out;
}

function stockLine(s: SimState): string {
  return ITEMS.map((it) => `${it.name}=${s.stock[it.itemId]}`).join(" ");
}

async function sale(s: SimState, count: number, gateway: string): Promise<void> {
  for (let i = 0; i < count; i++) {
    if (!sell(s)) {
      console.log(`sale rejected: an item is empty (${stockLine(s)})`);
      break;
    }
    console.log(`sale ${s.sales}: ${stockLine(s)}`);
    for (const o of pendingOrders(s)) {
      const counter = ++s.counter;
      const msg = encodeOrder({ deviceId: DEVICE_ID, counter, supplierId: o.supplierId, items: o.items });
      saveState(s);
      const r = await send(s, msg, gateway);
      const names = o.items.map((x) => ITEMS.find((it) => it.itemId === x.itemId)!.name).join(" + ");
      console.log(`  order ${counter} (${names}, supplier ${o.supplierId}) -> ${JSON.stringify(r)}`);
      if (r.kind === "order" && r.state !== "rejected") s.open.push({ orderRef: counter, ...o });
    }
    saveState(s);
  }
}

async function confirm(s: SimState, gateway: string): Promise<void> {
  if (s.open.length === 0) {
    console.log("no open orders");
    return;
  }
  const refs = s.open.map((o) => o.orderRef).slice(0, 8);
  const counter = ++s.counter;
  saveState(s);
  const r = await send(s, encodeConfirm({ deviceId: DEVICE_ID, counter, orderRefs: refs }), gateway);
  console.log(`confirmation ${counter} for orders ${refs.join(", ")} -> ${JSON.stringify(r)}`);
  if (r.kind === "confirmation") {
    deliver(s, refs);
    console.log(`stock refilled: ${stockLine(s)}`);
  }
  saveState(s);
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? "status";
  const s = loadState();
  const orderGw = arg("--gateway", env.SIM_ORDER_GATEWAY ?? "emre-gateway-ucuncu");
  const confirmGw = arg("--gateway", env.SIM_CONFIRM_GATEWAY ?? "emre-gateway-one");
  if (cmd === "reset") {
    saveState({ ...initialState(), counter: s.counter, fCnt: s.fCnt });
    console.log("stock reset; open orders cleared");
    return;
  }
  if (cmd === "status") {
    console.log(`sales=${s.sales} counter=${s.counter} ${stockLine(s)}`);
    console.log(`open orders: ${s.open.map((o) => `${o.orderRef}(supplier ${o.supplierId})`).join(", ") || "none"}`);
    return;
  }
  await syncCounter(s);
  if (cmd === "sale") await sale(s, Number(process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : 1), orderGw);
  else if (cmd === "confirm") await confirm(s, confirmGw);
  else if (cmd === "demo") {
    await sale(s, 20, orderGw);
    await confirm(s, confirmGw);
  } else throw new Error(`unknown command ${cmd}`);
}

main().catch((e) => {
  console.error("simulate:", (e as Error).message);
  process.exit(1);
});
