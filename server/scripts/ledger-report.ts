// Ledger report: every USDC movement since a baseline (docs/ledger/zero-day.json), one step per
// transaction, with the balance of each account before and after. Sources: the server database
// (paid sales, order events, payouts), USDC transfer events to the machine wallet on Soroban RPC
// (top-ups that are not sales), Soroban RPC for the transfers of each transaction and Horizon for its
// fee. Fetched transactions are kept in docs/ledger/transactions.json, so the report can be rebuilt
// after the RPC history window has passed.
//
//   cd server && npm run ledger                      # writes docs/ledger/money-flow.html
//   cd server && npm run ledger -- --pdf             # and docs/ledger/money-flow.pdf (headless Chrome)
//   cd server && npm run ledger -- --zero-day --pdf  # new baseline from the live balances (scripts/zero-day.sh)
//
// Environment: ENV_FILE (server env), DB_FILE (server database), CHROME (Chrome or Chromium binary),
// BASELINE (another baseline file), OUT_DIR (another output folder).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Address, Asset, Networks, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const ledgerDir = path.join(repo, "docs/ledger");
const envFile = process.env.ENV_FILE ?? path.join(repo, "server/.env");
const dbFile = process.env.DB_FILE ?? "/var/lib/stebritra-server/stebritra.db";
const HORIZON = "https://horizon-testnet.stellar.org";
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";
const STROOPS = 10_000_000n;
const ITEMS: Record<number, string> = { 1: "coffee", 2: "cups", 3: "milk", 4: "water", 5: "cleaning" };

// ------------------------------------------------------------------ inputs

const env = new Map<string, string>();
for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (m) env.set(m[1], m[2].trim());
}
const need = (k: string): string => {
  const v = env.get(k);
  if (!v) throw new Error(`${k} missing in ${envFile}`);
  return v;
};
const usdcContract = need("USDC_CONTRACT_ID");
const machineWallet = need("MACHINE_WALLET_ID");
const server = new rpc.Server(need("SOROBAN_RPC_URL"));

interface Baseline {
  label: string;
  time: string;
  ledger: number;
  commit: string;
  note: string;
  usdc: Record<string, string>;
}
const baselineFile = process.env.BASELINE ?? path.join(ledgerDir, "zero-day.json");
let baseline = JSON.parse(fs.readFileSync(baselineFile, "utf8")) as Baseline;
let baselineUnix = Math.floor(Date.parse(baseline.time) / 1000);

const db = new DatabaseSync(dbFile, { readOnly: true });
const gatewayOf = new Map<string, string>();
for (const g of db.prepare("SELECT gateway_id, owner_address FROM gateways").all() as Array<{ gateway_id: string; owner_address: string }>) {
  gatewayOf.set(g.owner_address, g.gateway_id);
}

// ------------------------------------------------------------------ account names

interface Account {
  name: string;
  role: string;
  /** Also moves money outside this demo: only its change is shown, its balance is not checked. */
  shared?: boolean;
}
const accounts = new Map<string, Account>();
const named = (key: string, name: string, role: string): void => {
  const a = env.get(key);
  if (a) accounts.set(a, { name, role });
};
named("MACHINE_WALLET_ID", "Machine wallet", "The coffee machine's wallet contract. Receives the customers' payments and pays the suppliers through escrow.");
named("SPLITTER_ID", "Splitter", "Contract that splits a released payment between the supplier and the owners of the gateways that carried the order, the acceptance and the confirmation (D-013).");
named("FEE_PAYER_ADDRESS", "Fee payer", "The server's operating account. Pays network fees and submits the orders Card A signed.");
named("MACHINE_OWNER_ADDRESS", "Machine owner", "The business that owns the machine. Administers the machine wallet.");
named("PLATFORM_ADDRESS", "Platform", "SteBriTra. Receives the 3 % platform fee of every order.");
named("FUND_ADDRESS", "Network fund", "Receives a gateway share when the gateway is not registered.");
for (const n of [1, 2, 3]) {
  const a = env.get(`GATEWAY_OWNER_${n}_ADDRESS`);
  named(`GATEWAY_OWNER_${n}_ADDRESS`, `Gateway owner ${n}`, `Owner of the LoRaWAN gateway ${a ? (gatewayOf.get(a) ?? "(not registered)") : ""}. Receives 1 % for each order or confirmation packet its gateway carried.`);
}
named("SERVICE_PROVIDER_ADDRESS", "Service supplier", "Supplier in Türkiye (Card C): cups, milk, water, cleaning.");
named("PAYOUT_ACCOUNT_ADDRESS", "Payout account", "Can pay a Gaian order from its own USDC. Used for the Gaian sandbox outcome tests; the coffee supplier is paid from its Fystack wallet.");
named("FYSTACK_SUPPLIER_ADDRESS", "Coffee supplier", "Coffee supplier in Vietnam (Card B): Fystack custody wallet.");
named("TW_FEE_ADDRESS", "Trustless Work", "Trustless Work's fee address. Receives the 0.3 % protocol fee of every release.");
named("GAIAN_USER_WALLET", "Gaian user wallet", "Wallet registered to the Gaian sandbox user for the first Gaian tests. Not used by the payouts.");

// Steps done by hand (not in the server's database) and names of accounts no longer in the env file.
interface Manual {
  accounts: Record<string, Account>;
  steps: Array<{ tx: string; title: string; text: string }>;
}
const manualFile = path.join(ledgerDir, "manual.json");
const manual: Manual = fs.existsSync(manualFile) ? JSON.parse(fs.readFileSync(manualFile, "utf8")) : { accounts: {}, steps: [] };
for (const [a, k] of Object.entries(manual.accounts)) if (!accounts.has(a)) accounts.set(a, k);

const usdc = (stroops: bigint): string => {
  const neg = stroops < 0n;
  const v = neg ? -stroops : stroops;
  return `${neg ? "-" : ""}${v / STROOPS}.${(v % STROOPS).toString().padStart(7, "0")}`;
};

// --zero-day: the current baseline is kept as zero-day-N.json and a new one is taken from the live
// balances of every project account (not the customers, Trustless Work or Gaian).
if (process.argv.includes("--zero-day")) {
  let n = 1;
  const dir = path.dirname(baselineFile);
  while (fs.existsSync(path.join(dir, `zero-day-${n}.json`))) n++;
  fs.copyFileSync(baselineFile, path.join(dir, `zero-day-${n}.json`));
  const usdcNow: Record<string, string> = {};
  const tracked = new Set([...accounts.keys(), ...Object.keys(baseline.usdc)]);
  tracked.delete(env.get("TW_FEE_ADDRESS") ?? "");
  for (const a of tracked) usdcNow[a] = usdc(await liveUsdc(a));
  const commit = execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"]).toString().trim();
  baseline = {
    label: `Zero day ${n + 1}`,
    time: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    ledger: (await server.getLatestLedger()).sequence,
    commit,
    note: process.env.ZERO_DAY_NOTE ?? "Server database cleared, cards reset; balances as on Stellar testnet at this moment.",
    usdc: usdcNow,
  };
  baselineUnix = Math.floor(Date.parse(baseline.time) / 1000);
  fs.writeFileSync(baselineFile, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`new baseline ${baseline.label} at ledger ${baseline.ledger}; previous kept as zero-day-${n}.json`);
}

/** Addresses that also move money outside this demo (Trustless Work's fee address, Gaian's wallets): only their change is shown. */
const sharedSet = new Set([env.get("TW_FEE_ADDRESS") ?? "", env.get("GAIAN_USER_WALLET") ?? ""].filter(Boolean));
for (const [a, k] of Object.entries(manual.accounts)) if (k.shared) sharedSet.add(a);

const escrowOrder = new Map<string, number>(); // escrow contract -> order ref
for (const r of db
  .prepare("SELECT o.order_ref, e.detail FROM order_events e JOIN orders o ON o.id = e.order_id WHERE e.state = 'escrow_deployed'")
  .all() as Array<{ order_ref: number; detail: string }>) {
  const m = /(C[A-Z2-7]{55})/.exec(r.detail ?? "");
  if (m) escrowOrder.set(m[1], r.order_ref);
}
const short = (a: string): string => `${a.slice(0, 4)}…${a.slice(-4)}`;
function nameOf(a: string): string {
  const k = accounts.get(a);
  if (k) return k.name;
  const ref = escrowOrder.get(a);
  if (ref !== undefined) return `Escrow of order #${ref}`;
  return `Customer ${short(a)}`;
}

// ------------------------------------------------------------------ transactions (cached)

interface Transfer {
  from: string;
  to: string;
  amount: string; // stroops
}
interface Tx {
  hash: string;
  ledger: number;
  time: string;
  fee: string; // stroops of XLM
  feeAccount: string;
  transfers: Transfer[];
}
const cacheFile = path.join(process.env.OUT_DIR ?? ledgerDir, "transactions.json");
const cache: Record<string, Tx> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};

const val = (x: unknown): unknown => (typeof x === "function" ? (x as () => unknown)() : x);

async function loadTx(hash: string): Promise<Tx> {
  if (cache[hash]) return cache[hash];
  const h = (await (await fetch(`${HORIZON}/transactions/${hash}`)).json()) as {
    ledger: number;
    created_at: string;
    fee_charged: string;
    fee_account: string;
  };
  const t = (await server.getTransaction(hash)) as unknown as {
    status: string;
    events?: { contractEventsXdr?: unknown[][] };
  };
  if (t.status !== "SUCCESS") throw new Error(`transaction ${hash}: ${t.status} (outside the RPC history window?)`);
  const transfers: Transfer[] = [];
  for (const op of t.events?.contractEventsXdr ?? []) {
    for (const e of op as Array<Record<string, unknown>>) {
      const cid = val(e.contractId);
      if (!cid) continue;
      const raw = (cid as { value?: unknown }).value ?? cid; // ContractId wraps the 32-byte hash
      const contract = Address.contract(Buffer.from(raw as Uint8Array)).toString();
      if (contract !== usdcContract) continue;
      const body = (e.body as Record<string, unknown>).v0 ? val((e.body as Record<string, unknown>).v0) : e.body;
      const topics = (val((body as Record<string, unknown>).topics) as xdr.ScVal[]).map((s) => scValToNative(s));
      if (topics[0] !== "transfer") continue;
      const data = scValToNative(val((body as Record<string, unknown>).data) as xdr.ScVal) as bigint | { amount: bigint };
      const amount = typeof data === "bigint" ? data : data.amount;
      transfers.push({ from: String(topics[1]), to: String(topics[2]), amount: amount.toString() });
    }
  }
  const tx: Tx = { hash, ledger: h.ledger, time: h.created_at, fee: h.fee_charged, feeAccount: h.fee_account, transfers };
  cache[hash] = tx;
  return tx;
}

/** USDC transfers to the machine wallet since the baseline (payments that may not be sales). */
async function transfersToWallet(): Promise<string[]> {
  const filters: rpc.Api.EventFilter[] = [
    {
      type: "contract",
      contractIds: [usdcContract],
      topics: [["AAAADwAAAAh0cmFuc2Zlcg==", "*", new Address(machineWallet).toScVal().toXDR("base64"), "*"]],
    },
  ];
  // The public RPC stops a scan that takes too long ("request exceeded processing limit threshold"), so the
  // range since the baseline is read in windows, and a window that fails is halved and read again.
  const latest = (await server.getLatestLedger()).sequence;
  const hashes: string[] = [];
  let window = 2_000;
  for (let start = baseline.ledger; start <= latest; ) {
    const endLedger = Math.min(start + window, latest + 1);
    try {
      const found: string[] = [];
      let res = await server.getEvents({ startLedger: start, endLedger, filters, limit: 200 });
      for (;;) {
        for (const e of res.events) found.push(e.txHash);
        if (res.events.length < 200) break;
        res = await server.getEvents({ cursor: res.cursor, endLedger, filters, limit: 200 });
      }
      hashes.push(...found);
      start = endLedger;
    } catch (e) {
      if ((e as { code?: number }).code !== -32001 || window <= 50) throw e;
      window = Math.floor(window / 2);
    }
  }
  return hashes;
}

// ------------------------------------------------------------------ steps

interface Step {
  hash: string;
  title: string;
  text: string;
  tx?: Tx;
}
const steps = new Map<string, Step>();
const add = (hash: string, title: string, text: string): void => {
  const s = steps.get(hash);
  if (s) {
    if (!s.title.includes(title)) s.title += `; ${title}`;
    if (!s.text.includes(text)) s.text += ` ${text}`;
  } else steps.set(hash, { hash, title, text });
};

for (const s of db.prepare("SELECT id, amount_stroops, payer, tx_hash FROM paid_sales WHERE created_at >= ? ORDER BY id").all(baselineUnix) as Array<{
  id: number;
  amount_stroops: string;
  payer: string;
  tx_hash: string;
}>) {
  add(
    s.tx_hash,
    `Sale ${s.id}: a customer pays for a cup`,
    `The customer (${short(s.payer)}) scanned the QR code on Card A and paid ${usdc(BigInt(s.amount_stroops))} USDC to the machine wallet. ` +
      "The server saw the payment on Stellar and sent a sale request to Card A over LoRaWAN; Card A recorded one sale and lowered its stock.",
  );
}

const hasSplits = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sale_splits'").get();
for (const r of (hasSplits
  ? db.prepare("SELECT sale_id, gateway_id, gateway_owner, tx_hash FROM sale_splits WHERE tx_hash IS NOT NULL AND created_at >= ? ORDER BY id").all(baselineUnix)
  : []) as Array<{ sale_id: number; gateway_id: string | null; gateway_owner: string | null; tx_hash: string }>) {
  add(
    r.tx_hash,
    `Sale ${r.sale_id}: split`,
    "The server asked the machine wallet to split the sale. The contract paid fixed shares: 3 % to the platform and 2 % " +
      (r.gateway_owner
        ? `to the owner of gateway ${r.gateway_id}, which serves Card A (it heard Card A's latest uplink best and carried the sale request).`
        : "to the network fund, because the gateway that serves Card A was not known or not registered.") +
      " The other 95 % stays in the machine wallet.",
  );
}

const orderInfo = new Map<number, string>();
for (const r of db
  .prepare(
    "SELECT o.order_ref, o.supplier_id, o.items, e.detail FROM orders o LEFT JOIN order_events e ON e.order_id = o.id AND e.state = 'priced' WHERE o.created_at >= ?",
  )
  .all(baselineUnix) as Array<{ order_ref: number; supplier_id: number; items: string; detail: string | null }>) {
  const items = (JSON.parse(r.items) as Array<{ itemId: number; quantity: number }>)
    .map((i) => `${i.quantity} × ${ITEMS[i.itemId] ?? `item ${i.itemId}`}`)
    .join(", ");
  const supplier = r.supplier_id === 1 ? "the coffee supplier (Card B)" : "the service supplier (Card C)";
  orderInfo.set(r.order_ref, `${items} from ${supplier}${r.detail ? ` (${r.detail})` : ""}`);
}

for (const e of db
  .prepare(
    "SELECT o.order_ref, e.state, e.tx_hash, e.detail FROM order_events e JOIN orders o ON o.id = e.order_id " +
      "WHERE e.tx_hash IS NOT NULL AND e.tx_hash <> '' AND e.at >= ? ORDER BY e.id",
  )
  .all(baselineUnix) as Array<{ order_ref: number; state: string; tx_hash: string; detail: string }>) {
  const ref = e.order_ref;
  const what = orderInfo.get(ref) ?? "";
  switch (e.state) {
    case "escrow_deployed":
      add(e.tx_hash, `Order #${ref}: escrow created`, `Stock reached its limit and Card A signed order #${ref}: ${what}. Trustless Work created an escrow contract for it. No USDC moves yet.`);
      break;
    case "escrowed":
      add(e.tx_hash, `Order #${ref}: money locked in escrow`, `The machine wallet checked Card A's signature, the counter and its limits, and moved the order amount into the escrow of order #${ref}.`);
      break;
    case "confirmed": {
      const s = steps.get(e.tx_hash);
      if (s) s.title = s.title.replace(/\)$/, `, #${ref})`);
      else add(e.tx_hash, `Delivery confirmed (#${ref})`, "The goods arrived: a long press on Card A sent a signed delivery confirmation. It is recorded on-chain; no USDC moves.");
      break;
    }
    case "supplier_accepted": {
      const s = steps.get(e.tx_hash);
      if (s) s.title = s.title.replace(/\)$/, `, #${ref})`);
      else
        add(
          e.tx_hash,
          `Supplier accepted (#${ref})`,
          "The order notice reached the supplier's card (Card B), which signed an acceptance with its SE050 key. The machine wallet checked that signature and recorded the acceptance; without it the escrow cannot be released. No USDC moves.",
        );
      break;
    }
    case "released":
      add(
        e.tx_hash,
        `Order #${ref}: escrow released and split`,
        `The escrow of order #${ref} paid the Trustless Work fee (0.3 %) and the platform fee (3 %) and sent the rest to the splitter, which paid the supplier and the gateway owners in the same transaction.`,
      );
      break;
    case "paid_out":
      add(e.tx_hash, `Coffee supplier paid out`, ""); // the text comes from the payouts table below
      break;
    default:
      add(e.tx_hash, `Order #${ref}: ${e.state}`, e.detail ?? "");
  }
}

for (const p of db.prepare("SELECT tx_hash, fiat_amount, fiat_currency, detail FROM payouts WHERE tx_hash IS NOT NULL AND created_at >= ?").all(baselineUnix) as Array<{
  tx_hash: string;
  fiat_amount: number;
  fiat_currency: string;
  detail: string | null;
}>) {
  // The server writes which account paid into the detail ("paid from the Fystack wallet"); older payouts used the payout account.
  const from = /paid from the (.+?):/.exec(p.detail ?? "")?.[1] ?? "payout account";
  add(p.tx_hash, "Coffee supplier paid out", `The ${from} sent USDC to Gaian's deposit address, and Gaian paid ${p.fiat_amount.toLocaleString("en-US")} ${p.fiat_currency} to the coffee supplier (sandbox).`);
}

for (const m of manual.steps) add(m.tx, m.title, m.text);

for (const hash of await transfersToWallet()) {
  if (!steps.has(hash)) {
    add(hash, "USDC sent to the machine wallet (not a sale)", "Someone sent USDC to the machine wallet with an amount other than the price. It is not a sale; the USDC stays in the wallet and funds future orders.");
  }
}

for (const s of steps.values()) s.tx = await loadTx(s.hash);
fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2) + "\n");
const ordered = [...steps.values()].sort((a, b) => a.tx!.ledger - b.tx!.ledger);

// ------------------------------------------------------------------ balances

const balance = new Map<string, bigint>();
for (const [a, v] of Object.entries(baseline.usdc)) balance.set(a, BigInt(Math.round(Number(v) * 1e7)));
const get = (a: string): bigint => balance.get(a) ?? 0n;

const xlmContract = Asset.native().contractId(Networks.TESTNET);

function liveUsdc(a: string): Promise<bigint> {
  return liveBalance(a, "USDC");
}

async function liveBalance(a: string, asset: "USDC" | "XLM"): Promise<bigint> {
  if (a.startsWith("G")) {
    const r = await fetch(`${HORIZON}/accounts/${a}`);
    if (!r.ok) return 0n;
    const j = (await r.json()) as { balances: Array<{ asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }> };
    const b = j.balances.find((x) =>
      asset === "XLM" ? x.asset_type === "native" : x.asset_code === "USDC" && x.asset_issuer === env.get("USDC_ISSUER"),
    );
    return b ? BigInt(Math.round(Number(b.balance) * 1e7)) : 0n;
  }
  try {
    const e = await server.getContractData(
      asset === "XLM" ? xlmContract : usdcContract,
      xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), new Address(a).toScVal()]),
      rpc.Durability.Persistent,
    );
    const v = scValToNative((e.val as unknown as { contractData: { val: xdr.ScVal } }).contractData.val) as { amount: bigint };
    return v.amount;
  } catch {
    return 0n;
  }
}

// ------------------------------------------------------------------ HTML

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const istanbul = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/Istanbul", dateStyle: "medium", timeStyle: "medium" });
const signed = (v: bigint): string => (v > 0n ? `+${usdc(v)}` : v < 0n ? usdc(v) : "0");

let body = "";
body += `<h1>SteBriTra: where the money goes, step by step</h1>
<p class="sub">Stellar testnet · test USDC · generated ${esc(istanbul(new Date().toISOString()))} (Istanbul time)</p>

<h2>1. How a sale works</h2>
<ol>
<li>Card A, the coffee machine's board, shows a QR code with the machine wallet's address and the price: <b>2 USDC</b> for a cup (100 TRY).</li>
<li>The customer scans it with a mobile wallet (Freighter) and pays 2 USDC. The server sees the payment on Stellar and tells Card A over LoRaWAN: one cup sold.</li>
<li>Right after the sale the machine wallet pays 3 % of it to the platform and 2 % to the owner of the gateway that serves Card A. The rest (95 %) stays in the machine wallet and pays for supplies.</li>
<li>Each sale uses stock. When an item reaches its limit, Card A builds an order and signs it with the SE050 secure element. The order travels over LoRaWAN through a gateway to the server.</li>
<li>The server prices the order in TRY with the Reflector exchange rate, creates a Trustless Work escrow, and the machine wallet contract moves the money into it after checking the card's signature and its limits.</li>
<li>When the goods arrive, a long press on Card A sends a signed delivery confirmation.</li>
<li>The escrow is released: 0.3 % to Trustless Work, 3 % to the platform, and the rest to the splitter, which pays the supplier (about 93.7 %) and 1 % each to the owners of the gateways that carried the order, the supplier's acceptance and the confirmation. Orders released before D-013 (until order #37) paid two gateway shares and about 94.7 % to the supplier.</li>
</ol>
<p>Every step below is one Stellar transaction. The tables show the USDC balance of each account that changed: before, change, after. Network fees are paid in XLM and are listed under each step.</p>

<h2>2. Accounts</h2>
<table><tr><th>Account</th><th>Address</th><th>Role</th></tr>`;
for (const [a, k] of accounts) body += `<tr><td>${esc(k.name)}</td><td class="mono">${a}</td><td>${esc(k.role)}</td></tr>`;
body += `<tr><td>Customer</td><td>any wallet</td><td>Pays 2 USDC per cup from a mobile wallet.</td></tr></table>
<p>Each order also gets its own Trustless Work escrow contract, shown as "Escrow of order #n".</p>

<h2>3. Starting point: ${esc(baseline.label)}</h2>
<p>${esc(istanbul(baseline.time))} (Istanbul time), ledger ${baseline.ledger}, code version <span class="mono">${esc(baseline.commit)}</span>. ${esc(baseline.note)}</p>
<table><tr><th>Account</th><th class="num">USDC</th></tr>`;
for (const [a, v] of Object.entries(baseline.usdc)) body += `<tr><td>${esc(nameOf(a))}</td><td class="num">${v}</td></tr>`;
body += `</table>

<h2>4. Steps</h2>`;
if (ordered.length === 0) body += `<p>No transactions since the starting point yet.</p>`;

const stepDelta: Array<Map<string, bigint>> = [];
// Machine-readable copy of the steps (docs/ledger/steps.json): used by the plain explainer and the film.
interface StepJson {
  n: number;
  title: string;
  text: string;
  time: string;
  ledger: number;
  hash: string;
  changes: Array<{ account: string; name: string; before: string | null; change: string; after: string | null }>;
}
const stepsJson: StepJson[] = [];
ordered.forEach((s, i) => {
  const tx = s.tx!;
  const delta = new Map<string, bigint>();
  stepDelta.push(delta);
  const moved = new Map<string, bigint>();
  for (const t of tx.transfers) {
    const v = BigInt(t.amount);
    delta.set(t.from, (delta.get(t.from) ?? 0n) - v);
    delta.set(t.to, (delta.get(t.to) ?? 0n) + v);
    moved.set(t.from, (moved.get(t.from) ?? 0n) + v);
  }
  body += `<div class="step"><h3>Step ${i + 1}. ${esc(s.title)}</h3>
<p class="when">${esc(istanbul(tx.time))} · ledger ${tx.ledger} · <a href="${EXPLORER}${tx.hash}">${tx.hash.slice(0, 16)}…</a></p>
<p>${esc(s.text)}</p>`;
  if (tx.transfers.length > 0) {
    body += `<table><tr><th>Account</th><th class="num">Before</th><th class="num">Change</th><th class="num">After</th></tr>`;
    for (const [a, d] of delta) {
      const before = get(a);
      const after = before + d;
      balance.set(a, after);
      const trackedJ = !sharedSet.has(a) && (accounts.has(a) || escrowOrder.has(a) || a in baseline.usdc);
      if (!stepsJson[i]) stepsJson[i] = { n: i + 1, title: s.title, text: s.text, time: tx.time, ledger: tx.ledger, hash: tx.hash, changes: [] };
      stepsJson[i].changes.push({ account: a, name: nameOf(a), before: trackedJ ? usdc(before) : null, change: signed(d), after: trackedJ ? usdc(after) : null });
      const through = d === 0n && moved.has(a) ? ` (received and passed on ${usdc(moved.get(a)!)})` : "";
      // Customers' wallets are not tracked from the starting point: show only the change.
      const tracked = !sharedSet.has(a) && (accounts.has(a) || escrowOrder.has(a) || a in baseline.usdc);
      body += `<tr><td>${esc(nameOf(a))}${through}</td><td class="num">${tracked ? usdc(before) : "–"}</td><td class="num ${d > 0n ? "pos" : d < 0n ? "neg" : ""}">${signed(d)}</td><td class="num">${tracked ? usdc(after) : "–"}</td></tr>`;
    }
    body += `</table>`;
    body += `<p class="transfers">Transfers: ${tx.transfers.map((t) => `${esc(nameOf(t.from))} → ${esc(nameOf(t.to))} ${usdc(BigInt(t.amount))}`).join("; ")}.</p>`;
  } else {
    body += `<p class="transfers">No USDC moved in this step.</p>`;
  }
  body += `<p class="fee">Network fee: ${usdc(BigInt(tx.fee))} XLM, paid by ${esc(nameOf(tx.feeAccount))}.</p></div>`;
  stepsJson[i] ??= { n: i + 1, title: s.title, text: s.text, time: tx.time, ledger: tx.ledger, hash: tx.hash, changes: [] };
});
fs.writeFileSync(
  path.join(process.env.OUT_DIR ?? ledgerDir, "steps.json"),
  JSON.stringify({ baseline: { label: baseline.label, time: baseline.time, usdc: baseline.usdc }, names: Object.fromEntries([...balance.keys()].map((a) => [a, nameOf(a)])), steps: stepsJson }, null, 2) + "\n",
);

body += `<h2>5. Summary</h2>
<table><tr><th>Account</th><th class="num">${esc(baseline.label)}</th><th class="num">Now</th><th class="num">Change</th><th>On-chain check</th></tr>`;
const shown = new Set<string>([...Object.keys(baseline.usdc), ...balance.keys()]);
let mismatches = 0;
for (const a of shown) {
  if (escrowOrder.has(a) && get(a) === 0n) continue; // empty escrows
  if (!accounts.has(a) && !escrowOrder.has(a)) continue; // customers: their other activity is not tracked
  const start = BigInt(Math.round(Number(baseline.usdc[a] ?? "0") * 1e7));
  const now = get(a);
  if (sharedSet.has(a)) {
    body += `<tr><td>${esc(nameOf(a))}</td><td class="num">–</td><td class="num">–</td><td class="num">${signed(now - start)}</td><td>not checked: also used outside this demo</td></tr>`;
    continue;
  }
  const live = await liveUsdc(a);
  const ok = live === now;
  if (!ok) mismatches++;
  body += `<tr><td>${esc(nameOf(a))}</td><td class="num">${usdc(start)}</td><td class="num">${usdc(now)}</td><td class="num">${signed(now - start)}</td><td>${ok ? "matches" : `differs: ${usdc(live)} on-chain`}</td></tr>`;
}
body += `</table>
<p>"On-chain check" compares the balance computed from the steps with the balance on Stellar testnet now.${mismatches ? " A difference means a transfer that this report does not track (for example a direct transfer to that account)." : ""}</p>
<p class="note">Sales recorded on Card A's console for a short demo have no payment and do not appear here.</p>`;

// ------------------------------------------------------------------ matrix: every account, every step

const short7 = (v: bigint): string => {
  if (v === 0n) return "0";
  const t = usdc(v < 0n ? -v : v).replace(/\.?0+$/, "");
  return `${v < 0n ? "−" : "+"}${t}`;
};
const rows: string[] = [...accounts.keys()];
for (const d of stepDelta) for (const a of d.keys()) if (!rows.includes(a)) rows.push(a);
const liveNow = new Map<string, { xlm: bigint; usdc: bigint }>();
for (const a of rows) {
  liveNow.set(a, escrowOrder.has(a) && !stepDelta.some((d) => d.has(a)) ? { xlm: 0n, usdc: 0n } : { xlm: await liveBalance(a, "XLM"), usdc: await liveBalance(a, "USDC") });
}
const PER_TABLE = 10;
body += `<div class="wide"><h2>6. Every account, step by step</h2>
<p>XLM and USDC: balances on Stellar testnet now. Numbered columns: the USDC change of that step (section 4). Network
fees are paid in XLM and are listed with each step.</p>`;
if (stepDelta.length === 0) body += `<p>No steps yet.</p>`;
for (let from = 0; from < Math.max(stepDelta.length, 1) && stepDelta.length > 0; from += PER_TABLE) {
  const cols = stepDelta.slice(from, from + PER_TABLE);
  body += `<table class="matrix"><tr><th>Account</th><th class="num">XLM</th><th class="num">USDC</th>${cols.map((_, k) => `<th class="num">${from + k + 1}</th>`).join("")}</tr>`;
  for (const a of rows) {
    const live = liveNow.get(a)!;
    const cells = cols.map((d) => {
      const v = d.get(a) ?? 0n;
      return `<td class="num ${v > 0n ? "pos" : v < 0n ? "neg" : "zero"}">${short7(v)}</td>`;
    });
    body += `<tr><td>${esc(nameOf(a))}</td><td class="num">${usdc(live.xlm)}</td><td class="num">${usdc(live.usdc)}</td>${cells.join("")}</tr>`;
  }
  body += `</table>`;
}
body += `</div>`;

const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>SteBriTra money flow</title><style>
@page { size: A4; margin: 16mm 14mm; }
body { font-family: "DejaVu Sans", Arial, sans-serif; font-size: 10pt; color: #1b1f24; line-height: 1.4; }
h1 { font-size: 18pt; margin: 0 0 2pt; } h2 { font-size: 13pt; margin: 16pt 0 6pt; border-bottom: 1px solid #ccd; }
h3 { font-size: 11pt; margin: 0 0 2pt; } .sub, .when, .fee, .transfers, .note { color: #57606a; font-size: 8.5pt; }
table { border-collapse: collapse; width: 100%; margin: 4pt 0; } th, td { border: 1px solid #d0d7de; padding: 3pt 5pt; text-align: left; vertical-align: top; }
th { background: #f3f5f7; } .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pos { color: #1a7f37; } .neg { color: #cf222e; } .mono { font-family: "DejaVu Sans Mono", monospace; font-size: 7.5pt; word-break: break-all; }
.wide { page: wide; } @page wide { size: A4 landscape; margin: 12mm 10mm; }
.matrix { font-size: 7pt; break-inside: avoid; } .matrix th, .matrix td { padding: 1.5pt 3pt; } .matrix tr { break-inside: avoid; } .zero { color: #afb8c1; }
.step { break-inside: avoid; border-left: 3px solid #0969da; padding: 2pt 0 2pt 8pt; margin: 10pt 0; } a { color: #0969da; }
</style></head><body>${body}</body></html>`;

const outDir = process.env.OUT_DIR ?? ledgerDir;
const htmlFile = path.join(outDir, "money-flow.html");
fs.writeFileSync(htmlFile, html);
console.log(`${ordered.length} steps since ${baseline.label}; ${mismatches} balance differences; wrote ${path.relative(repo, htmlFile)}`);

if (process.argv.includes("--pdf")) {
  const chrome = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome`;
  const pdfFile = path.join(outDir, "money-flow.pdf");
  execFileSync(chrome, ["--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer", `--print-to-pdf=${pdfFile}`, `file://${htmlFile}`], {
    stdio: "ignore",
  });
  console.log(`wrote ${path.relative(repo, pdfFile)}`);
}
