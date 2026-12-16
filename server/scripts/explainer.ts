// Plain-words explainer for readers with no blockchain or radio background. It tells the same story as the film
// (tools/film/scenes.json) with the same cartoon characters (docs/explainer/characters): the market, the players,
// how a sale and a supply order work, when the machine orders, how prices and shares are set, what travels over the
// radio, why it is safe and what happens when something goes wrong, what happened since the last zero day (with one
// worked example and where the money went), what is real, and a short glossary. Technical words are kept for the
// glossary; every amount, step by step, is in the detailed ledger (docs/ledger/money-flow.pdf).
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
const chrome = process.env.CHROME ?? `${process.env.HOME}/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome`;
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";
const MAP_URL = "https://stebritra.com/map/?full#world";

interface Change {
  name: string;
  account: string;
  change: string;
}
interface Step {
  title: string;
  time: string;
  hash: string;
  changes: Change[];
}
interface StepsFile {
  baseline: { label: string; time: string; usdc: Record<string, string> };
  names: Record<string, string>;
  steps: Step[];
}
const data = JSON.parse(fs.readFileSync(path.join(repo, "docs/ledger/steps.json"), "utf8")) as StepsFile;

// What each order bought and from whom (server DB; the ledger only knows order numbers).
const GOODS: Record<number, string> = { 1: "coffee beans", 2: "cups", 3: "milk", 4: "water", 5: "a cleaning visit" };
const orders = new Map<number, { supplier_id: number; items: string; price?: string }>();
if (fs.existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  for (const o of db.prepare("SELECT order_ref, supplier_id, items FROM orders").all() as unknown as Array<{ order_ref: number; supplier_id: number; items: string }>) {
    orders.set(o.order_ref, o);
  }
  // the price in lira at order time: "150 TRY = 2.9300000 USDC at 0.019528 USD/TRY"
  for (const r of db.prepare("SELECT o.order_ref, e.detail FROM order_events e JOIN orders o ON o.id = e.order_id WHERE e.state = 'priced'").all() as unknown as Array<{ order_ref: number; detail: string }>) {
    const m = r.detail?.match(/^(\d+) TRY/);
    if (m && orders.has(r.order_ref)) orders.get(r.order_ref)!.price = m[1];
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

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Amounts: plain dollars with two decimals (USDC is a digital dollar); the ledger has all seven decimals.
const usd = (v: number): string => `$${Math.abs(v).toFixed(2)}`;

// Every account's balance at the zero day and now, as in the film's balance slides (tools/film/build.py ACCOUNTS):
// the zero-day snapshot plus the sum of the ledger's changes. The customer's wallet is not in the snapshot; its start
// is its balance now on Stellar (public Horizon data) minus its changes. Trustless Work is a shared protocol account:
// only its change is ours to show.
const ACCOUNTS: Array<[string, string]> = [
  ["Customer", "The customer"],
  ["Machine wallet", "The coffee machine's wallet"],
  ["Platform", "The platform"],
  ["Gateway owner 1", "Antenna owner 1 (office antenna)"],
  ["Gateway owner 2", "Antenna owner 2 (home antenna)"],
  ["Gateway owner 3", "Antenna owner 3 (office antenna)"],
  ["Coffee supplier", "The coffee grower"],
  ["Service supplier", "The cups and milk supplier"],
  ["Escrow of order", "Safe boxes of orders not yet paid"],
  ["Trustless Work", "Trustless Work (the safe box service)"],
];
async function horizonUsdc(account: string): Promise<number> {
  try {
    const r = await fetch(`https://horizon-testnet.stellar.org/accounts/${account}`, { signal: AbortSignal.timeout(20_000) });
    const b = ((await r.json()) as { balances: Array<{ asset_code?: string; balance: string }> }).balances;
    return Number(b.find((x) => x.asset_code === "USDC")?.balance ?? 0);
  } catch {
    return NaN;
  }
}
// The grower's payouts in dong: its balance change is net of them, so the table note names them.
let growerPaidOut = 0;
for (const st of steps) if (st.title.includes("Coffee supplier paid out")) for (const c of st.changes ?? []) if (c.name === "Coffee supplier") growerPaidOut -= Number(c.change);
const accountRows: string[] = [];
for (const [pre, plain] of ACCOUNTS) {
  const accts = new Set(Object.entries(data.names).filter(([, n]) => n.startsWith(pre)).map(([a]) => a));
  let change = 0;
  for (const st of steps) for (const c of st.changes ?? []) if (c.name.startsWith(pre)) { accts.add(c.account); change += Number(c.change); }
  let start: number | null;
  if (pre === "Trustless Work") start = null;
  else if (pre === "Customer") {
    let now = 0;
    for (const a of accts) if (a.startsWith("G")) now += await horizonUsdc(a);
    start = Number.isNaN(now) ? null : now - change;
  } else start = [...accts].reduce((t, a) => t + Number(data.baseline.usdc[a] ?? 0), 0);
  if ((start ?? 0) === 0 && Math.abs(change) < 0.005 && !pre.startsWith("Gateway owner")) continue;
  const cell = (v: number | null): string => (v === null ? "–" : usd(v));
  const sign = Math.abs(change) < 0.005 ? "" : change < 0 ? "−" : "+";
  accountRows.push(`<tr><td>${esc(plain)}</td><td class="num">${cell(start)}</td><td class="num">${cell(start === null ? null : start + change)}</td>` +
    `<td class="num ${change < 0 ? "neg" : "pos"}">${sign}${usd(change)}</td></tr>`);
}

// What each antenna owner earned, from sales (2 % of each cup) and from carrying the signed order messages.
const antennaLines: string[] = [];
for (const n of [1, 2, 3]) {
  let fromSales = 0, fromMessages = 0;
  for (const st of steps) for (const c of st.changes ?? []) {
    if (c.name !== `Gateway owner ${n}`) continue;
    if (/^Sale \d+: split/.test(st.title)) fromSales += Number(c.change); else fromMessages += Number(c.change);
  }
  const where = n === 2 ? "home" : "office";
  const parts = [fromSales >= 0.005 ? `${usd(fromSales)} from sales` : "", fromMessages >= 0.005 ? `${usd(fromMessages)} for carrying the signed messages of supply orders` : ""].filter(Boolean);
  antennaLines.push(`<li>Antenna owner ${n} (${where} antenna): ${parts.length ? parts.join(" and ") : "nothing yet; no message of a paid order went through this antenna"}.</li>`);
}


// One worked example: the latest order that was paid.
const example = [...ordered].reverse().find((o) => o.paid);
const exampleHtml = ((): string => {
  if (!example) return "";
  const ch = example.paid!.changes ?? [];
  const sum = (re: RegExp): number => ch.filter((c) => re.test(c.name)).reduce((a, c) => a + Number(c.change), 0);
  const locked = -sum(/^Escrow of order/);
  const supplier = sum(/^(Coffee|Service) supplier$/);
  const antennas = sum(/^Gateway owner/);
  const platform = sum(/^Platform$/);
  const tw = sum(/^Trustless Work$/);
  const price = orders.get(example.ref)?.price;
  // How many messages' antennas were paid: 3 since D-013 (order, acceptance, confirmation), 2 for orders paid before.
  const perMessage = Math.floor(((supplier + antennas) * 1e7 * 100) / 9700) / 1e7;
  const messages = perMessage > 0 ? Math.round(antennas / perMessage) : 0;
  const before = messages === 2
    ? `<p class="small">This order was paid before the antenna that carries the supplier's “I accept” got a share too (12 December, 23:10 Istanbul time).
Paid now, the supplier would get about 93.7 % and three antennas about 1 % each.</p>`
    : "";
  return `<div class="example"><b>Example: order ${example.ref}</b>
<p>The machine ordered ${esc(goodsOf(example.ref))} from ${esc(supplierOf(example.ref))}${price ? ` for ${price} lira` : ""}.
At that day's rate this was ${usd(locked)}, which went into the safe box. When the order was paid, the safe box sent:</p>
<table class="split"><tr><td>to the supplier</td><td class="num">${usd(supplier)}</td></tr>
<tr><td>to the antenna owners (for carrying ${messages} messages)</td><td class="num">${usd(antennas)}</td></tr>
<tr><td>to the platform</td><td class="num">${usd(platform)}</td></tr>
<tr><td>to Trustless Work (the safe box service)</td><td class="num">${usd(tw)}</td></tr></table>${before}</div>`;
})();

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });
const day = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Istanbul" });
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
cups, milk, water and cleaning from a supplier in İzmir. The grey pins on the map are <b>example</b> suppliers. They show what a bigger
market could look like; they are not connected. The live map, with each supplier's price list, is at
<a href="https://stebritra.com/map/">stebritra.com/map</a>.</p>
${mapImg}

<h2>2. The players</h2>
<div class="players">${PLAYERS.map(([c, name, text]) => `<div class="player">${pic(c)}<div><b>${name}</b><p>${text}</p></div></div>`).join("")}</div>

<h2>3. Buying a coffee</h2>
<div class="row">${pic("customer", "small")}${pic("machine", "small")}
<ol>
  <li>The customer scans the code on the machine and pays with a phone wallet. A cup costs 2 digital dollars (USDC).</li>
  <li>The money goes straight into the machine's own wallet. Nobody in between holds it.</li>
  <li>The system sees the payment and tells the machine by radio. The machine counts the sale and lowers its stock.</li>
  <li>Right away, the wallet pays two small shares: 3 % to the platform and 2 % to the owner of the radio antenna that serves the machine.</li>
</ol></div>
<table class="split narrow"><tr><th colspan="2">Where the $2.00 of one cup goes</th></tr>
<tr><td>stays with the machine, to buy its supplies</td><td class="num">$1.90</td></tr>
<tr><td>to the platform (3 %)</td><td class="num">$0.06</td></tr>
<tr><td>to the antenna owner (2 %)</td><td class="num">$0.04</td></tr></table>
<p class="aside">The machine has no internet cable. It talks by long-range radio, which reaches several kilometres. Antennas on rooftops
hear it and pass its messages on to the internet. Anyone can put up an antenna and earn these shares.</p>

<div class="keep"><h2>4. When the machine orders</h2>
<p>The machine keeps count of its stock. Each cup uses one portion of coffee, one cup, 100 ml of milk and 150 ml of water. When an item
falls to its order level, the machine orders more by itself:</p>
<table class="stock"><tr><th>Item</th><th>Full</th><th>Orders at</th><th>Orders</th><th>From</th></tr>
<tr><td>Coffee</td><td>20 portions</td><td>10 portions</td><td>1 pack (10 portions)</td><td>the coffee grower</td></tr>
<tr><td>Cups</td><td>20 cups</td><td>10 cups</td><td>1 pack (10 cups)</td><td>the cups and milk supplier</td></tr>
<tr><td>Milk</td><td>2 litres</td><td>1 litre</td><td>1 litre</td><td>the cups and milk supplier</td></tr>
<tr><td>Water</td><td>4 litres</td><td>2 litres</td><td>2 litres</td><td>the cups and milk supplier</td></tr>
<tr><td>Cleaning</td><td>–</td><td>after 20 cups</td><td>1 cleaning visit</td><td>the cups and milk supplier</td></tr></table>
<p class="aside">An item that is already on order is not ordered twice. Items from the same supplier that run low together go into one
order. If any item runs out, the machine refuses the sale. (These are small demo amounts, so that a few sales show the whole cycle.)</p></div>

<h2>5. Buying supplies</h2>
<div class="row">${pic("machine", "small")}${pic("safebox", "small")}${pic("farmer", "small")}
<ol>
  <li><b>The machine orders.</b> It writes an order and signs it with its chip. The wallet checks the signature, the supplier and the spending limits.</li>
  <li><b>The price is set.</b> Suppliers list their prices in Turkish lira. At order time the lira price is turned into digital dollars at
  the day's exchange rate, read from a public price feed.</li>
  <li><b>The money waits.</b> The money goes into a safe box made just for this order. The supplier is not paid yet, but can see that the money is there.</li>
  <li><b>The supplier accepts.</b> The supplier's little box shows the order; one tap, and the supplier's own chip signs “I accept”.</li>
  <li><b>The goods arrive.</b> Someone holds the machine's button to confirm the delivery, and the machine refills its stock count.</li>
  <li><b>Everyone is paid.</b> Only now the safe box opens. The supplier's box shows “paid”.</li>
</ol></div>
<p>Of the money in the safe box, about 93.7 % goes to the supplier, about 1 % to each antenna that carried one of the three signed
messages (the order, the supplier's “I accept” and the delivery message), 3 % to the platform and 0.3 % to Trustless Work, the service
that runs the safe boxes.</p>
${exampleHtml}

<h2>6. What travels over the radio</h2>
<div class="row">${pic("gateway", "small")}
<ul>
  <li><b>From the machine:</b> an order, and later the delivery confirmation. Both are signed by the machine's chip.</li>
  <li><b>From a supplier's box:</b> “I accept”, signed by the supplier's own chip.</li>
  <li><b>To the boxes:</b> “new order”, “your acceptance arrived”, “paid”; to the machine: “a cup was paid”.</li>
</ul></div>
<p class="aside">The messages are tiny, a few dozen bytes. Radio is not perfect: a message can get lost, for example when an antenna is busy
sending something else. So each box checks in every few minutes, and the system repeats a “new order” or “paid” message that the box has
not answered. A message that arrives twice is counted once.</p>

<h2>7. Why you can trust it</h2>
<div class="row">${pic("safebox", "small")}
<ul class="checks">
  <li><b>No chip, no order.</b> Only the machine's chip can sign an order, and the secret key never leaves the chip. Every message has a
  running number, so an old message cannot be sent again.</li>
  <li><b>Limits.</b> The wallet pays only known suppliers, and never more than 5 digital dollars per order or 50 per day.</li>
  <li><b>No payment before delivery.</b> The money waits in the safe box until the supplier has accepted and the delivery is confirmed.</li>
  <li><b>Fixed shares.</b> The shares of the platform and the antennas are written into the wallet and the safe box; nobody can change
  them for one order.</li>
  <li><b>Everything is public.</b> Every step is a record on the Stellar blockchain that anyone can look up.</li>
</ul></div>
<p><b>When something goes wrong.</b> A forged or repeated message is refused and nothing is paid. If a delivery is never confirmed, the
order expires after seven days and the money goes back from the safe box to the machine's wallet. If an antenna owner has not signed up,
their share goes to a common network fund.</p>

<div class="keep"><h2>8. What happened since ${esc(data.baseline.label)}</h2>
<p>The demo was set back to zero on ${esc(day(data.baseline.time))} at ${clock(data.baseline.time)} (Istanbul time).</p>
<div class="tiles">
  <div><b>${sales.length}</b>cups sold</div>
  <div><b>${ordered.length}</b>supply orders</div>
  <div><b>${paidCount}</b>delivered and paid</div>
</div></div>
${ordered.length === 0 ? "<p>No supply orders yet.</p>" : `<table class="orders"><tr><th>Order</th><th>What, from whom</th><th>Ordered</th><th>Accepted</th><th>Delivered</th><th>Paid</th></tr>
${ordered.map((o) => `<tr><td>${o.ref}</td><td>${esc(goodsOf(o.ref))} from ${esc(supplierOf(o.ref))}</td><td>${check(o.placed, "money locked")}</td><td>${check(o.accepted, "signed")}</td><td>${check(o.delivered, "confirmed")}</td><td>${check(o.paid, "paid")}</td></tr>`).join("\n")}
</table>`}
<p class="aside">Each link opens that step on the public blockchain explorer.</p>
${accountRows.length ? `<div class="keep"><table class="split money"><tr><th>Account</th><th class="num">At ${esc(data.baseline.label)}</th><th class="num">Now</th><th class="num">Change</th></tr>${accountRows.join("")}</table>
<p class="aside">In digital dollars, rounded to cents. The customer is one test wallet that paid for every cup.${growerPaidOut > 0.005 ? ` The coffee grower received its order money and then paid ${usd(growerPaidOut)} of it out in Vietnamese dong (section 9), so its change is small.` : ""} Every amount, step by step, is in the detailed ledger (<i>docs/ledger/money-flow.pdf</i>).</p></div>
<div class="keep"><p>What the antenna owners earned:</p><ul class="antennas">${antennaLines.join("")}</ul></div>` : ""}

<h2>9. What is real, and what is played</h2>
<table class="real">
<tr><td>Real</td><td>The three boards and their security chips, the radio messages and antennas, the wallet, the safe boxes and the payments. The payments run on the Stellar <b>test</b> network, with test money that has no value.</td></tr>
<tr><td>Played</td><td>No coffee is poured: a board plays the coffee machine, and a sale is a real phone payment. A board in İzmir plays the coffee grower in Vietnam. A button confirms each delivery (a tag on the package is planned). The grey suppliers on the map are examples.</td></tr>
<tr><td>Test system</td><td>The grower is paid in Vietnamese dong. On 16 December its digital dollars from the three coffee orders ($8.29) went from its custody wallet (Fystack) to the payment company (Gaian), which paid 209,000 dong to a test bank account. That last step runs in Gaian's test system: the dong payment is simulated. The cups and milk supplier keeps its digital dollars.</td></tr>
</table>

<div class="keep"><h2>10. Words, if you want them</h2>
<dl class="glossary">
<dt>USDC</dt><dd>A digital dollar: one USDC is meant to be worth one US dollar. Here it is test money.</dd>
<dt>Stellar</dt><dd>A public blockchain: a shared record of payments that anyone can read and nobody can quietly change.</dd>
<dt>Wallet contract</dt><dd>The machine's wallet is a small program on Stellar. It pays only when the rules are met.</dd>
<dt>Escrow</dt><dd>The safe box: money locked for one order until the conditions are met. Here it is run by Trustless Work.</dd>
<dt>Security chip</dt><dd>A chip on each board (SE050) that keeps a secret key and signs messages with it. The key cannot be copied out.</dd>
<dt>LoRa / LoRaWAN</dt><dd>Low-power, long-range radio for small messages. The antennas (gateways) pass the messages on through The Things Network.</dd>
<dt>Exchange rate feed</dt><dd>Reflector: a public price feed on Stellar that gives the lira to dollar rate.</dd>
</dl></div>

<div class="keep bridge"><h2>About the logo</h2>
<img src="../brand/logo-light.png" alt="SteBriTra logo">
<p>The bridge in the SteBriTra logo is drawn after the <b>II. Bayezid Bridge</b> at Geyve, also called the Alifuatpaşa
Bridge, in Sakarya, Türkiye. The Ottoman sultan Bayezid II had this stone arch bridge built over the Sakarya River;
its inscription dates it to 1495–96. For more than five hundred years it carried travellers and goods on an old
trade road between Istanbul and inner Anatolia.</p>
<p>SteBriTra stands for <b>Ste</b>llar <b>Bri</b>dge for <b>Tra</b>de. The old bridge carried trade across a river;
SteBriTra carries it across borders and currencies, so that machines and suppliers can trade and pay each other safely.</p>
</div>
`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SteBriTra explained</title><style>
@page { size: A4; margin: 16mm 15mm; }
body { font-family: "DejaVu Sans", Arial, sans-serif; font-size: 10pt; line-height: 1.45; color: #101d2d; margin: 0; }
a { color: #0f766e; }  /* brand colours: docs/brand/README.md */
h2 { color: #101d2d; font-size: 14pt; margin: 18px 0 6px; break-after: avoid; }
.keep { break-inside: avoid; }
.cover { background: #fff; color: #101d2d; border: 2px solid #2dd4bf; border-top-width: 8px; border-radius: 14px; padding: 18px 26px 12px; }
.cover .logo { display: block; width: 250px; margin: 0 0 10px; }
.bridge img { float: right; width: 190px; margin: 2px 0 6px 16px; }
.bridge p { margin: 4px 0; }
.bridge::after { content: ""; display: block; clear: both; }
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
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pos { color: #0f766e; } .neg { color: #a1261b; }
table.split { margin: 8px 0; break-inside: avoid; }
table.split th { color: #101d2d; }
table.narrow { width: 62%; }
table.money td.num, table.money th.num { text-align: right; }
ul.antennas { margin: 2px 0 0 18px; padding: 0; }
table.stock { margin: 6px 0; break-inside: avoid; }
.example { background: #e8faf6; border-left: 5px solid #2dd4bf; border-radius: 8px; padding: 10px 14px; margin: 10px 0; break-inside: avoid; }
.example p { margin: 4px 0; }
.example p.small { font-size: 9pt; color: #4a5a6c; }
.example table { background: #fff; }
dl.glossary { display: grid; grid-template-columns: 130px 1fr; gap: 4px 12px; margin: 0; font-size: 9.5pt; }
dl.glossary dt { font-weight: bold; color: #0f766e; }
dl.glossary dd { margin: 0; }
h2 { break-after: avoid; }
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
