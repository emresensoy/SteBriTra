// Plain-words explainer of everything that happened since the last zero day, for readers with no blockchain or
// LoRa background. Reads docs/ledger/steps.json (written by `npm run ledger`) and the order rows of the server DB.
//   cd server && npm run ledger && npx tsx scripts/explainer.ts [--pdf]
// Writes docs/explainer/explainer.html (and explainer.pdf with --pdf, headless Chrome).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const outDir = path.join(repo, "docs/explainer");
const dbFile = process.env.DB_FILE ?? "/var/lib/stebritra-server/stebritra.db";
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

interface Change {
  account: string;
  name: string;
  before: string | null;
  change: string;
  after: string | null;
}
interface Step {
  n: number;
  title: string;
  text: string;
  time: string;
  ledger: number;
  hash: string;
  changes: Change[];
}
interface StepsFile {
  baseline: { label: string; time: string; usdc: Record<string, string> };
  names: Record<string, string>;
  steps: Step[];
}
const data = JSON.parse(fs.readFileSync(path.join(repo, "docs/ledger/steps.json"), "utf8")) as StepsFile;

const ITEMS: Record<number, string> = { 1: "coffee", 2: "cups", 3: "milk", 4: "water", 5: "a cleaning service" };
interface OrderRow {
  order_ref: number;
  supplier_id: number;
  items: string;
  total_try: number | null;
  amount_stroops: string | null;
}
const orders = new Map<number, OrderRow>();
if (fs.existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  for (const o of db.prepare("SELECT order_ref, supplier_id, items, total_try, amount_stroops FROM orders").all() as unknown as OrderRow[]) {
    orders.set(o.order_ref, o);
  }
}
const what = (ref: number): string => {
  const o = orders.get(ref);
  if (!o) return "supplies";
  const list = (JSON.parse(o.items) as Array<{ itemId: number }>).map((i) => ITEMS[i.itemId] ?? `item ${i.itemId}`);
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0]!;
};
const supplierOf = (ref: number): string =>
  orders.get(ref)?.supplier_id === 1 ? "the coffee supplier in Vietnam (Card B)" : "the service supplier in Türkiye (Card C)";

// ------------------------------------------------------------------ helpers

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const num = (s: string): number => Number(s.replace(/^\+/, ""));
/** USDC with at most 4 decimals, trailing zeros removed ("2", "0.06", "2.7749"). */
const money = (v: number): string => {
  const r = Math.round(v * 10_000) / 10_000;
  return r.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 4 });
};
const signedMoney = (v: number): string => (v > 0 ? `+${money(v)}` : v < 0 ? `−${money(-v)}` : "0");
const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Europe/Istanbul", hour: "2-digit", minute: "2-digit" });
const day = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", { timeZone: "Europe/Istanbul", day: "numeric", month: "long", year: "numeric" });
const tx = (hash: string): string => `<a class="tx" href="${EXPLORER}${hash}">${hash.slice(0, 8)}</a>`;

/** Plain names: who each account is, in one short phrase. */
function plain(name: string): string {
  if (name.startsWith("Customer")) return "Customer";
  if (name.startsWith("Escrow of order")) return name.replace("Escrow of order", "Safe box of order");
  return name;
}
const ROLE_CLASS: Array<[RegExp, string]> = [
  [/^Customer/, "c-customer"],
  [/^Machine wallet/, "c-machine"],
  [/^Platform/, "c-platform"],
  [/^Gateway owner/, "c-gateway"],
  [/^Coffee supplier/, "c-coffee"],
  [/^Service supplier/, "c-service"],
  [/^(Escrow|Safe box)/, "c-escrow"],
  [/^Trustless Work/, "c-tw"],
];
const chip = (name: string): string => `<span class="chip ${ROLE_CLASS.find(([r]) => r.test(name))?.[1] ?? ""}">${esc(plain(name))}</span>`;

/** "who gets what" list of one or more steps, without zero rows (the splitter passes money on). */
function moves(steps: Step[]): string {
  const total = new Map<string, number>();
  for (const s of steps) for (const c of s.changes) total.set(c.name, (total.get(c.name) ?? 0) + num(c.change));
  const rows = [...total].filter(([, v]) => Math.abs(v) >= 0.00005);
  if (rows.length === 0) return `<p class="nomoney">No money moves in this step.</p>`;
  return `<table class="moves">${rows
    .map(([n, v]) => `<tr><td>${chip(n)}</td><td class="num ${v > 0 ? "pos" : "neg"}">${signedMoney(v)} USDC</td></tr>`)
    .join("")}</table>`;
}

// ------------------------------------------------------------------ the story, event by event

interface Event {
  icon: string;
  title: string;
  body: string;
  steps: Step[];
  kind: "sale" | "order" | "accept" | "confirm" | "release";
}
const events: Event[] = [];
const steps = data.steps;
let cup = 0;
for (let i = 0; i < steps.length; i++) {
  const s = steps[i]!;
  let m: RegExpMatchArray | null;
  if ((m = s.title.match(/^Sale (\d+): a customer pays/))) {
    cup++;
    const split = steps[i + 1]?.title.startsWith(`Sale ${m[1]}: split`) ? steps[++i]! : undefined;
    events.push({
      kind: "sale",
      icon: "☕",
      title: `Cup ${cup}: a customer buys a coffee`,
      body: cup > 1 ? `Same as cup 1: a phone payment of 2 USDC, then the fixed share-out. The machine keeps 1.90.` :
        `A customer scans the QR code on the machine with a phone wallet and pays 2 USDC (about 100 lira). ` +
        `The machine hears about it by radio within seconds and counts one more cup sold. ` +
        (split
          ? `Right after the payment, the machine's wallet shares the sale out by its fixed rule: 3 % (0.06) to the platform, 2 % (0.04) to the owner of the radio gateway that serves the machine. The machine keeps 1.90.`
          : ""),
      steps: split ? [s, split] : [s],
    });
  } else if ((m = s.title.match(/^Order #(\d+): escrow created/))) {
    const ref = Number(m[1]);
    const lock = steps[i + 1]?.title.startsWith(`Order #${ref}: money locked`) ? steps[++i]! : undefined;
    const o = orders.get(ref);
    events.push({
      kind: "order",
      icon: "📦",
      title: `Order #${ref}: the machine runs low and orders ${what(ref)}`,
      body:
        `Stock of ${what(ref)} reached its limit, so the machine wrote an order to ${supplierOf(ref)} and signed it with the secret key ` +
        `inside its security chip. The order went out by LoRa radio. The server priced it` +
        (o?.total_try ? ` (${o.total_try} lira = ${money(Number(o.amount_stroops) / 1e7)} USDC)` : "") +
        `, and the machine's wallet checked the signature and its spending limits. Then it put the money in a locked safe box (an escrow). ` +
        `Nobody is paid yet: the money waits there until the goods arrive.`,
      steps: lock ? [s, lock] : [s],
    });
  } else if ((m = s.title.match(/^Supplier accepted \((.+)\)/))) {
    events.push({
      kind: "accept",
      icon: "✍️",
      title: `${supplierOf(Number(m[1].replace(/\D/g, ""))).startsWith("the coffee") ? "The coffee supplier's" : "The service supplier's"} box accepts ${m[1]}`,
      body:
        `The order notice reached ${supplierOf(Number(m[1].replace(/\D/g, "")))}. The supplier's box signed "I received this order" with the secret key ` +
        `in its own security chip and sent it back by radio. The machine's wallet checked that signature. ` +
        `From now on, the order can only be paid when the supplier's box has accepted it. No money moves.`,
      steps: [s],
    });
  } else if ((m = s.title.match(/^Delivery confirmed \((.+)\)/))) {
    events.push({
      kind: "confirm",
      icon: "✅",
      title: `The goods arrived: delivery of ${m[1]} confirmed`,
      body:
        `Someone at the machine held its button for 3 seconds. The machine signed "the delivery is here" with its chip and sent it by radio. ` +
        `The wallet checked the signature. This unlocks the safe boxes. No money moves in this step.`,
      steps: [s],
    });
  } else if ((m = s.title.match(/^Order #(\d+): escrow released/))) {
    const ref = Number(m[1]);
    events.push({
      kind: "release",
      icon: "💸",
      title: `Order #${ref} is paid: the safe box opens`,
      body:
        `The safe box of order #${ref} opened and the money was shared out in one go: about 94.7 % to ${supplierOf(ref)}, ` +
        `3 % to the platform, 0.3 % to Trustless Work (who runs the safe box) and 1 % + 1 % to the owners of the radio gateways ` +
        `that carried the order and the delivery message. Here one gateway carried both, so its owner got 2 %.`,
      steps: [s],
    });
  } else {
    events.push({ kind: "confirm", icon: "•", title: s.title, body: s.text, steps: [s] });
  }
}

// ------------------------------------------------------------------ balances: start and now

const names = data.names;
const start = new Map<string, number>(Object.entries(data.baseline.usdc).map(([a, v]) => [a, Number(v)]));
const now = new Map(start);
for (const s of steps) for (const c of s.changes) if (c.after !== null) now.set(c.account, Number(c.after));
const ORDER = ["Machine wallet", "Platform", "Gateway owner", "Coffee supplier", "Service supplier"];
const rank = (n: string): number => {
  const i = ORDER.findIndex((o) => n.startsWith(o));
  return i < 0 ? 99 : i;
};
const balanceRows = [...now.keys()]
  .map((a) => ({ a, name: names[a] ?? a, s: start.get(a) ?? 0, n: now.get(a) ?? 0 }))
  .filter((r) => (r.s !== 0 || r.n !== 0) && rank(r.name) < 99)
  .sort((x, y) => rank(x.name) - rank(y.name) || x.name.localeCompare(y.name));
const maxBal = Math.max(...balanceRows.map((r) => Math.max(r.s, r.n)), 1);

// Totals by kind
const sales = events.filter((e) => e.kind === "sale").length;
const sum = (kind: Event["kind"], who: RegExp): number =>
  events.filter((e) => e.kind === kind).reduce((t, e) => t + e.steps.flatMap((s) => s.changes).filter((c) => who.test(c.name)).reduce((u, c) => u + num(c.change), 0), 0);
const ordersPlaced = events.filter((e) => e.kind === "order");
const lockedTotal = 0 - sum("order", /^Machine wallet/); // 0 - x, not -x: no "-0" when nothing was spent

// ------------------------------------------------------------------ HTML

const first = steps[0];
const last = steps.at(-1);
let body = `
<section class="cover">
  <p class="kicker">SteBriTra · Stellar testnet</p>
  <h1>A coffee machine that pays its own suppliers</h1>
  <p class="lead">Everything that happened since “${esc(data.baseline.label)}”, explained in plain words.
  ${first && last ? `${esc(day(first.time))}, ${clock(first.time)} to ${clock(last.time)} (Istanbul time).` : ""}</p>
  <div class="facts">
    <div><b>${sales}</b><span>cups sold</span></div>
    <div><b>${ordersPlaced.length}</b><span>supply orders</span></div>
    <div><b>${money(lockedTotal)}</b><span>USDC paid to suppliers through safe boxes</span></div>
    <div><b>${steps.length}</b><span>steps on the blockchain</span></div>
  </div>
</section>

<h2>1. The idea in one minute</h2>
<p>Imagine a coffee machine in an office in Türkiye. It sells coffee, and when it runs low on coffee beans, cups or milk,
it <b>orders and pays for them by itself</b>. Nobody writes an invoice and nobody approves a bank transfer.</p>
<p>How can a machine pay safely? Three ideas:</p>
<ol class="ideas">
  <li><b>The machine has a wallet.</b> Customers pay into it. The wallet is a small program on the Stellar blockchain
  (a public record that everyone can check). Money is in USDC, a digital dollar: 1 USDC ≈ 1 US dollar. Here it is test money.</li>
  <li><b>Only the machine's chip can approve a payment.</b> The machine's electronics (Card A) has a security chip with a secret key
  that never leaves the chip. The wallet pays only for orders signed with that key, and never more than 5 USDC per order or 50 per day.</li>
  <li><b>Money waits in a safe box until the goods arrive.</b> For each order the money goes into an escrow, a locked box run by
  Trustless Work. It opens only when the machine confirms the delivery, and then it shares the money out automatically.</li>
</ol>
<div class="flow">
  <div class="box c-customer">Customer<br><small>pays 2 USDC</small></div><div class="arrow">→</div>
  <div class="box c-machine">Machine wallet<br><small>keeps 1.90</small></div><div class="arrow">→</div>
  <div class="box c-escrow">Safe box<br><small>per order</small></div><div class="arrow">→</div>
  <div class="box c-coffee">Suppliers<br><small>~94.7 %</small></div>
</div>
<p class="note">The messages between the machine and the server travel by <b>LoRa radio</b>: a long-range, low-power radio. Small receivers on
rooftops, called <b>gateways</b>, pass the messages to the internet. Whoever owns a gateway earns a small share for carrying them.</p>

<h2>2. Who is who</h2>
<table class="who">
<tr><td>${chip("Customer")}</td><td>A person buying coffee with a phone wallet (here: Emre's test wallet).</td></tr>
<tr><td>${chip("Machine wallet")}</td><td>The coffee machine's own wallet. Customers pay into it; it pays the suppliers.</td></tr>
<tr><td>${chip("Coffee supplier")}</td><td>Sells coffee beans from Vietnam. Has its own box (Card B) that shows orders and signs “I accept”.</td></tr>
<tr><td>${chip("Service supplier")}</td><td>Sells cups, milk, water and cleaning in Türkiye. Has its own box (Card C) that shows orders and signs “I accept”.</td></tr>
<tr><td>${chip("Gateway owner 2")}</td><td>Owns the radio gateway that carried the machine's messages today. Earns 2 % of each cup and 1 % per message of each order.</td></tr>
<tr><td>${chip("Platform")}</td><td>SteBriTra, the service that runs all this. Earns 3 % of each cup and of each order.</td></tr>
<tr><td>${chip("Escrow of order")}</td><td>A safe box made for one order. Holds the money until the delivery is confirmed.</td></tr>
<tr><td>${chip("Trustless Work")}</td><td>The company whose safe boxes are used. Earns 0.3 % of each order.</td></tr>
</table>
<p class="note">Also in the picture: the <b>server</b>, which reads the radio messages, prices the orders in lira and sends them to the blockchain.
It pays the small network fees, but it cannot invent an order or move the machine's money on its own: the wallet checks the chip's signature.</p>

<h2>3. The starting point</h2>
<p>On ${esc(day(data.baseline.time))} at ${clock(data.baseline.time)} the system was set back to zero (“${esc(data.baseline.label)}”):
no orders, no sales, the machine's stock full. The machine's wallet held <b>${money(start.get(Object.keys(names).find((a) => names[a] === "Machine wallet") ?? "") ?? 0)} USDC</b>
from its owner. ${(() => {
  const others = [...start.entries()].filter(([a, v]) => v !== 0 && names[a] !== "Machine wallet").map(([a, v]) => `${esc(names[a] ?? a)} ${money(v)} USDC`);
  return others.length ? `Other accounts that already held USDC: ${others.join(", ")}. Every other account had 0 USDC.` : "Every other account had 0 USDC.";
})()}</p>

<h2>4. What happened, step by step</h2>
<p>Each card below is one thing that happened. The coloured list shows <b>who got how much</b> (USDC; + received, − paid).
The small code links to the transaction on the public blockchain explorer, where anyone can check it.</p>
`;

if (events.length === 0) body += `<p>Nothing yet: no sales and no orders since the starting point.</p>`;
let lastChapter = "";
for (const e of events) {
  const chapter = e.kind === "sale" ? "sales" : "orders";
  if (chapter !== lastChapter && e.kind === "sale") body += `<h3 class="chapter">Customers buy coffee</h3>`;
  if (chapter !== lastChapter && e.kind !== "sale") body += `<h3 class="chapter">Stock runs low: orders, delivery, payment</h3>`;
  lastChapter = chapter;
  const t = e.steps[0]!;
  body += `<div class="event k-${e.kind}">
  <div class="head"><span class="icon">${e.icon}</span><span class="title">${esc(e.title)}</span><span class="time">${clock(t.time)} · ${e.steps.map((s) => tx(s.hash)).join(" ")}</span></div>
  <div class="cols"><p>${esc(e.body)}</p>${moves(e.steps)}</div>
</div>`;
}

body += `
<h2>5. Where the money is now</h2>
<table class="bal"><tr><th>Account</th><th class="num">At the start</th><th class="num">Now</th><th class="num">Change</th><th></th></tr>
${balanceRows
  .map(
    (r) =>
      `<tr><td>${chip(r.name)}</td><td class="num">${money(r.s)}</td><td class="num"><b>${money(r.n)}</b></td><td class="num ${r.n - r.s > 0 ? "pos" : r.n - r.s < 0 ? "neg" : ""}">${signedMoney(r.n - r.s)}</td>` +
      `<td><div class="bar"><div style="width:${((100 * r.n) / maxBal).toFixed(1)}%"></div></div></td></tr>`,
  )
  .join("")}
</table>
<p>In short:</p>
<ul>
  <li>Customers paid <b>${money(sales * 2)} USDC</b> for ${sales} cups. The machine kept 1.90 of each and shared out 0.10.</li>
  <li>The machine spent <b>${money(lockedTotal)} USDC</b> on ${ordersPlaced.length} supply orders. Each one waited in a safe box until delivery.</li>
  <li>The platform earned <b>${money(sum("sale", /^Platform/) + sum("release", /^Platform/))} USDC</b>
  (${money(sum("sale", /^Platform/))} from cups, ${money(sum("release", /^Platform/))} from orders).</li>
  <li>The gateway owner earned <b>${money(sum("sale", /^Gateway owner/) + sum("release", /^Gateway owner/))} USDC</b> for carrying radio messages.</li>
  <li>The coffee supplier received <b>${money(sum("release", /^Coffee supplier/))} USDC</b>; the service supplier <b>${money(sum("release", /^Service supplier/))} USDC</b>.</li>
</ul>

<h2>6. Why this is safe</h2>
<ul>
  <li><b>Nobody can fake an order.</b> Only the security chip in the machine can sign one, and the wallet checks every signature.
  Each message carries a counter that only goes up, so an old message cannot be sent again.</li>
  <li><b>Limits.</b> The wallet never pays more than 5 USDC for one order or 50 USDC a day, and only to known suppliers.</li>
  <li><b>No payment before delivery.</b> The money sits in a safe box until the machine confirms the delivery.
  The supplier's own box (Card B for coffee, Card C for the service supplier) must also have accepted the order with its chip.</li>
  <li><b>Everything is public.</b> Every step above is a transaction on the Stellar blockchain that anyone can look up.</li>
</ul>

<h2>7. What is real and what is not</h2>
<table class="real">
<tr><td>Security chips (SE050) on Cards A, B and C</td><td>Real. Their signatures were checked on the blockchain.</td></tr>
<tr><td>LoRa radio, gateway, The Things Network</td><td>Real. One gateway in the office carried today's messages.</td></tr>
<tr><td>Wallet, safe boxes, sharing out</td><td>Real programs, on the Stellar <b>test</b> network. The USDC is test money with no value.</td></tr>
<tr><td>Coffee machine</td><td>A board (Card A) stands in for the machine. A sale is a real phone payment; the coffee itself is not poured.</td></tr>
<tr><td>Delivery</td><td>Confirmed by holding a button. A tag on the package is planned.</td></tr>
<tr><td>Lira to dollar rate</td><td>Real, read from Reflector (an on-chain price feed).</td></tr>
</table>
<p class="note">Cup numbers count the cups since the starting point. The server's own sale numbers are shown in the detailed ledger
(<code>docs/ledger/money-flow.pdf</code>), which lists every transaction with every account's balance before and after.</p>
`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SteBriTra explained simply</title>
<style>
@page { size: A4; margin: 14mm 14mm 16mm; }
body { font-family: "DejaVu Sans", Arial, sans-serif; font-size: 10.5pt; color: #1d2430; line-height: 1.45; }
h1 { font-size: 26pt; line-height: 1.15; margin: 6px 0 10px; color: #0b3d63; }
h2 { font-size: 16pt; color: #0b3d63; border-bottom: 2px solid #d7e3ee; padding-bottom: 3px; margin-top: 22px; break-after: avoid; }
h3.chapter { font-size: 12.5pt; color: #6b4a1f; margin: 16px 0 6px; break-after: avoid; }
.cover { background: linear-gradient(135deg, #0b3d63, #13789a); color: #fff; border-radius: 12px; padding: 22px 24px; }
.cover h1 { color: #fff; }
.kicker { text-transform: uppercase; letter-spacing: .12em; font-size: 9pt; opacity: .85; margin: 0; }
.lead { font-size: 12pt; opacity: .95; }
.facts { display: flex; gap: 10px; margin-top: 14px; }
.facts div { flex: 1; background: rgba(255,255,255,.14); border-radius: 8px; padding: 8px 10px; }
.facts b { display: block; font-size: 20pt; }
.facts span { font-size: 8.5pt; opacity: .9; }
.ideas li { margin-bottom: 6px; }
.flow { display: flex; align-items: center; gap: 6px; margin: 12px 0; }
.box { flex: 1; text-align: center; border-radius: 10px; padding: 10px 4px; font-weight: bold; }
.box small { font-weight: normal; }
.arrow { font-size: 18pt; color: #7a8796; }
.note { background: #f3f6f9; border-left: 4px solid #9fb7cc; padding: 6px 10px; font-size: 9.5pt; }
table { border-collapse: collapse; width: 100%; }
td, th { padding: 4px 6px; vertical-align: top; }
.who td, .real td { border-bottom: 1px solid #e3e8ee; }
.who td:first-child { width: 36%; white-space: nowrap; }
.real td:first-child { width: 40%; font-weight: bold; }
.chip { display: inline-block; border-radius: 10px; padding: 1px 8px; font-size: 9pt; font-weight: bold; white-space: nowrap; }
.c-customer { background: #ece4f7; color: #4b2a7a; }
.c-machine { background: #dcebf8; color: #0b3d63; }
.c-platform { background: #e1f3e6; color: #1d6b37; }
.c-gateway { background: #fff0cc; color: #7a5300; }
.c-coffee { background: #f3e2d3; color: #6b3a12; }
.c-service { background: #d9f1f1; color: #105c5c; }
.c-escrow { background: #e8e8e8; color: #333; }
.c-tw { background: #fbe1e6; color: #7a1f33; }
.event { border: 1px solid #dfe5ec; border-radius: 8px; padding: 6px 10px; margin: 6px 0; break-inside: avoid; }
.event.k-sale { border-left: 5px solid #13789a; }
.event.k-order { border-left: 5px solid #c98a1b; }
.event.k-accept { border-left: 5px solid #8b5a2b; }
.event.k-confirm { border-left: 5px solid #2e8b57; }
.event.k-release { border-left: 5px solid #1d6b37; background: #fbfdfb; }
.head { display: flex; align-items: baseline; gap: 8px; }
.icon { font-size: 13pt; }
.title { font-weight: bold; flex: 1; }
.time { font-size: 8.5pt; color: #6a7685; white-space: nowrap; }
.cols { display: flex; gap: 12px; }
.cols p { flex: 1.5; margin: 4px 0; font-size: 9.5pt; }
.moves { flex: 1; width: auto; margin: 4px 0; }
.moves td { padding: 1px 4px; font-size: 9pt; }
.nomoney { flex: 1; color: #6a7685; font-size: 9pt; margin: 4px 0; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.pos { color: #1d6b37; font-weight: bold; }
.neg { color: #a1261b; }
.bal th { text-align: left; border-bottom: 2px solid #d7e3ee; font-size: 9pt; }
.bal td { border-bottom: 1px solid #e3e8ee; }
.bar { background: #eef2f6; height: 10px; border-radius: 5px; width: 120px; }
.bar div { background: #13789a; height: 10px; border-radius: 5px; }
a.tx { color: #13789a; font-family: monospace; text-decoration: none; }
code { font-size: 9pt; }
</style></head><body>${body}</body></html>`;

fs.mkdirSync(outDir, { recursive: true });
const htmlFile = path.join(outDir, "explainer.html");
fs.writeFileSync(htmlFile, html);
console.log(`wrote ${path.relative(repo, htmlFile)} (${events.length} events from ${steps.length} steps)`);
if (process.argv.includes("--pdf")) {
  const chrome = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`;
  const pdfFile = path.join(outDir, "explainer.pdf");
  execFileSync(chrome, ["--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer", `--print-to-pdf=${pdfFile}`, `file://${htmlFile}`], {
    stdio: "ignore",
  });
  console.log(`wrote ${path.relative(repo, pdfFile)}`);
}
