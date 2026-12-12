// Plain-words explainer for readers with no blockchain or radio background. It tells the same story as the film
// (tools/film/scenes.json) with the same cartoon characters (docs/explainer/characters): the market, the players,
// how a sale and a supply order work, why it is safe, what happened since the last zero day, and what is real.
// Few numbers and few technical words on purpose: every amount is in the detailed ledger (docs/ledger/money-flow.pdf).
//
//   cd server && npm run ledger && npx tsx scripts/explainer.ts [--pdf]
//
// Reads docs/ledger/steps.json and the order rows of the server DB. Writes docs/explainer/explainer.html; with --pdf
// also docs/explainer/map.png (the live market map, https://stebritra.com/map/?full) and explainer.pdf (headless Chrome).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const outDir = path.join(repo, "docs/explainer");
const dbFile = process.env.DB_FILE ?? "/var/lib/stebritra-server/stebritra.db";
const chrome = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`;
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";
const MAP_URL = "https://stebritra.com/map/?full#world";

interface Step {
  title: string;
  time: string;
  hash: string;
}
interface StepsFile {
  baseline: { label: string; time: string };
  steps: Step[];
}
const data = JSON.parse(fs.readFileSync(path.join(repo, "docs/ledger/steps.json"), "utf8")) as StepsFile;

// What each order bought and from whom (server DB; the ledger only knows order numbers).
const GOODS: Record<number, string> = { 1: "coffee beans", 2: "cups", 3: "milk", 4: "water", 5: "a cleaning visit" };
const orders = new Map<number, { supplier_id: number; items: string }>();
if (fs.existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  for (const o of db.prepare("SELECT order_ref, supplier_id, items FROM orders").all() as unknown as Array<{ order_ref: number; supplier_id: number; items: string }>) {
    orders.set(o.order_ref, o);
  }
}
const goodsOf = (ref: number): string => {
  const o = orders.get(ref);
  if (!o) return "supplies";
  const list = [...new Set((JSON.parse(o.items) as Array<{ itemId: number }>).map((i) => GOODS[i.itemId] ?? "supplies"))];
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0]!;
};
const supplierOf = (ref: number): string =>
  orders.get(ref)?.supplier_id === 1 ? "the coffee grower (Vietnam)" : "the cups and milk supplier (İzmir)";

// ------------------------------------------------------------------ what happened

const steps = data.steps;
const sales = steps.filter((s) => s.title.endsWith(": a customer pays for a cup"));
interface OrderStory { ref: number; placed?: Step; accepted?: Step; delivered?: Step; paid?: Step }
const stories = new Map<number, OrderStory>();
const story = (ref: number): OrderStory => stories.get(ref) ?? stories.set(ref, { ref }).get(ref)!;
for (const s of steps) {
  let m: RegExpMatchArray | null;
  if ((m = s.title.match(/^Order #(\d+): escrow created/))) story(Number(m[1])).placed ??= s;
  else if ((m = s.title.match(/^Supplier accepted \(#(\d+)\)/))) story(Number(m[1])).accepted ??= s;
  else if ((m = s.title.match(/^Delivery confirmed \((.+)\)/))) for (const r of m[1]!.matchAll(/#(\d+)/g)) story(Number(r[1])).delivered ??= s;
  else if ((m = s.title.match(/^Order #(\d+): escrow released/))) story(Number(m[1])).paid ??= s;
}
const ordered = [...stories.values()].filter((o) => o.placed).sort((a, b) => a.ref - b.ref);
const paidCount = ordered.filter((o) => o.paid).length;

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });
const day = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Istanbul" });
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const check = (s: Step | undefined, text: string): string =>
  s ? `<a href="${EXPLORER}${s.hash}">${esc(text)}</a> <span class="t">${clock(s.time)}</span>` : `<span class="no">${esc(text)}: not yet</span>`;
const pic = (c: string, cls = ""): string => `<img class="char ${cls}" src="characters/${c}.svg" alt="">`;

// ------------------------------------------------------------------ the market map (live page)

const mapFile = path.join(outDir, "map.png");
if (process.argv.includes("--pdf")) {
  execFileSync(chrome, ["--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--window-size=1600,900", "--virtual-time-budget=9000",
    `--screenshot=${mapFile}`, MAP_URL], { stdio: "ignore", timeout: 120_000 });
}
const mapImg = fs.existsSync(mapFile) ? `<img class="map" src="map.png" alt="Map of the supplier market">` : "";

// ------------------------------------------------------------------ page

const PLAYERS: Array<[string, string, string]> = [
  ["machine", "The coffee machine", "Sells coffee and buys its own supplies. It has its own wallet and a security chip that signs its orders."],
  ["customer", "The customer", "Buys a coffee by scanning a code and paying with a phone wallet."],
  ["farmer", "The coffee grower", "Sells coffee beans from Vietnam. Has a little box that shows each order and signs “I accept”."],
  ["service", "The cups and milk supplier", "Sells cups, milk, water and cleaning in İzmir. Has its own little box too."],
  ["gateway", "The radio antenna", "Carries the machine's radio messages to the internet. Its owner earns a little per message."],
  ["safebox", "The safe box", "Holds the money of one order until the goods arrive. Nobody can open it early."],
];

const body = `
<section class="cover">
  <img class="logo" src="../brand/logo-light.png" alt="SteBriTra · Stellar Bridge for Trade">
  <div class="kicker">Explained in plain words</div>
  <h1>A coffee machine that pays its own suppliers</h1>
  <p>No invoices, no bank transfers, nobody approving a payment. The machine sells, buys and pays by itself, by rules that anyone can check.</p>
  <div class="strip">${PLAYERS.map(([c]) => pic(c)).join("")}</div>
</section>

<h2>1. The market</h2>
<p>The coffee machine stands in İzmir, Türkiye. It buys what it needs from suppliers, near and far: coffee beans from a grower in Vietnam,
cups and milk from a supplier in İzmir. The grey pins on the map are <b>example</b> suppliers. They show what a bigger market could look
like; they are not connected. The live map is at <a href="https://stebritra.com/map/">stebritra.com/map</a>.</p>
${mapImg}

<h2>2. The players</h2>
<div class="players">${PLAYERS.map(([c, name, text]) => `<div class="player">${pic(c)}<div><b>${name}</b><p>${text}</p></div></div>`).join("")}</div>

<h2>3. Buying a coffee</h2>
<div class="row">${pic("customer", "small")}${pic("machine", "small")}
<ol>
  <li>The customer scans the code on the machine and pays with a phone.</li>
  <li>The money goes straight into the machine's wallet.</li>
  <li>A small share goes to the platform, and a small share to the owner of the radio antenna that serves the machine.</li>
</ol></div>
<p class="aside">The machine has no internet cable. It talks by long-range radio. Antennas on rooftops hear it and pass its messages on.</p>

<h2>4. Buying supplies</h2>
<div class="row">${pic("machine", "small")}${pic("safebox", "small")}${pic("farmer", "small")}
<ol>
  <li><b>The machine orders.</b> When something runs low, it writes an order and signs it with its chip. The wallet checks the signature and the spending limits.</li>
  <li><b>The money waits.</b> The money goes into a safe box made just for this order. The supplier is not paid yet.</li>
  <li><b>The supplier accepts.</b> The supplier's little box shows the order; one tap, and the supplier's own chip signs “I accept”.</li>
  <li><b>The goods arrive.</b> Someone holds the machine's button to confirm the delivery.</li>
  <li><b>Everyone is paid.</b> Only now the safe box opens: almost all of the money goes to the supplier, a little to the antenna owners and the platform.</li>
</ol></div>

<h2>5. Why you can trust it</h2>
<div class="row">${pic("safebox", "small")}
<ul class="checks">
  <li><b>No chip, no order.</b> Only the machine's chip can sign an order, and the secret key never leaves the chip.</li>
  <li><b>Limits.</b> The wallet pays only known suppliers, and never more than a small amount per order or per day.</li>
  <li><b>No payment before delivery.</b> The money waits in the safe box until the delivery is confirmed and the supplier has accepted.</li>
  <li><b>Everything is public.</b> Every step is a record on the Stellar blockchain that anyone can look up.</li>
</ul></div>

<h2>6. What happened since ${esc(data.baseline.label)}</h2>
<p>The demo was set back to zero on ${esc(day(data.baseline.time))} at ${clock(data.baseline.time)} (Istanbul time).</p>
<div class="tiles">
  <div><b>${sales.length}</b>cups sold</div>
  <div><b>${ordered.length}</b>supply orders</div>
  <div><b>${paidCount}</b>delivered and paid</div>
</div>
${ordered.length === 0 ? "<p>No supply orders yet.</p>" : `<table class="orders"><tr><th>Order</th><th>What, from whom</th><th>Ordered</th><th>Accepted</th><th>Delivered</th><th>Paid</th></tr>
${ordered.map((o) => `<tr><td>${o.ref}</td><td>${esc(goodsOf(o.ref))} from ${esc(supplierOf(o.ref))}</td><td>${check(o.placed, "money locked")}</td><td>${check(o.accepted, "signed")}</td><td>${check(o.delivered, "confirmed")}</td><td>${check(o.paid, "paid")}</td></tr>`).join("\n")}
</table>`}
<p class="aside">Each link opens that step on the public blockchain explorer. Every amount, step by step, is in the detailed ledger (<i>docs/ledger/money-flow.pdf</i>).</p>

<h2>7. What is real, and what is played</h2>
<table class="real">
<tr><td>Real</td><td>The three boards and their security chips, the radio messages and antennas, the wallet, the safe boxes and the payments. The payments run on the Stellar <b>test</b> network, with test money that has no value.</td></tr>
<tr><td>Played</td><td>No coffee is poured: a board plays the coffee machine, and a sale is a real phone payment. A board in İzmir plays the coffee grower in Vietnam. A button confirms each delivery (a tag on the package is planned). The grey suppliers on the map are examples.</td></tr>
</table>
`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SteBriTra explained</title><style>
@page { size: A4; margin: 16mm 15mm; }
body { font-family: "DejaVu Sans", Arial, sans-serif; font-size: 10.5pt; line-height: 1.5; color: #101d2d; margin: 0; }
a { color: #0f766e; }  /* brand colours: docs/brand/README.md */
h2 { color: #101d2d; font-size: 15pt; margin: 22px 0 8px; break-after: avoid; }
.cover { background: #fff; color: #101d2d; border: 2px solid #2dd4bf; border-top-width: 8px; border-radius: 14px; padding: 18px 26px 12px; }
.cover .logo { display: block; width: 250px; margin: 0 0 10px; }
.cover .kicker { font-size: 9pt; letter-spacing: .12em; text-transform: uppercase; color: #0f766e; font-weight: bold; }
.cover h1 { font-size: 24pt; margin: 6px 0 8px; line-height: 1.2; }
.cover p { margin: 0 0 10px; max-width: 520px; }
.strip { display: flex; justify-content: space-between; background: #e8faf6; border-radius: 10px; padding: 10px 14px 4px; }
.strip .char { height: 92px; }
img.map { width: 100%; border-radius: 10px; border: 1px solid #d5dde6; margin-top: 4px; }
.players { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 16px; }
.player { display: flex; gap: 12px; align-items: center; border: 1px solid #e3e8ee; border-radius: 10px; padding: 8px 12px; break-inside: avoid; }
.player .char { height: 78px; flex: none; }
.player p { margin: 2px 0 0; font-size: 9.5pt; color: #3a4655; }
.row { display: flex; gap: 10px; align-items: flex-start; break-inside: avoid; }
.row .char.small { height: 80px; flex: none; }
ol, ul { margin: 0 0 0 6px; padding-left: 18px; }
li { margin-bottom: 4px; }
ul.checks { list-style: none; padding-left: 4px; }
ul.checks li::before { content: "✔ "; color: #1a7f37; font-weight: bold; }
.aside { color: #4a5a6c; font-size: 9.5pt; }
.tiles { display: flex; gap: 12px; margin: 8px 0 12px; }
.tiles div { flex: 1; border: 2px solid #101d2d; border-radius: 12px; text-align: center; padding: 8px; color: #3a4655; }
.tiles b { display: block; font-size: 26pt; color: #101d2d; }
table { width: 100%; border-collapse: collapse; font-size: 9pt; }
th { text-align: left; color: #4a5a6c; font-weight: 600; border-bottom: 2px solid #d5dde6; padding: 5px; }
td { border-bottom: 1px solid #e3e8ee; padding: 5px; vertical-align: top; }
.orders .t { color: #7a8796; }
.orders .no { color: #9aa5b1; }
.real td:first-child { font-weight: bold; width: 70px; color: #101d2d; }
</style></head><body>${body}</body></html>`;

fs.mkdirSync(outDir, { recursive: true });
const htmlFile = path.join(outDir, "explainer.html");
fs.writeFileSync(htmlFile, html);
console.log(`wrote ${path.relative(repo, htmlFile)} (${sales.length} sales, ${ordered.length} orders, ${paidCount} paid)`);
if (process.argv.includes("--pdf")) {
  const pdfFile = path.join(outDir, "explainer.pdf");
  execFileSync(chrome, ["--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer", "--allow-file-access-from-files",
    `--print-to-pdf=${pdfFile}`, `file://${htmlFile}`], { stdio: "ignore" });
  console.log(`wrote ${path.relative(repo, pdfFile)}`);
}
