// Map of the demo hardware and the supplier market. Positions are rounded to two decimals (about 1 km) on purpose:
// the home lab is a private home. Leaflet is vendored in assets/vendor/leaflet (loaded as a classic script, global
// `L`); map tiles come from OpenStreetMap.
//
// The market shows two kinds of suppliers:
// - live: the two suppliers the machine really orders from. Their offers and prices come from the server's catalog
//   (/api/catalog, the same prices the server uses to price an order), converted with the Reflector rate (/api/status).
// - example: made-up suppliers in other places, to show what a wider market could look like. They are not connected:
//   no card, no account, no orders. The page labels them as examples everywhere they appear.

import { api, h, fill, usdc } from "../assets/common.js";

const SITES = {
  home: { name: "Home lab", city: "İzmir, Türkiye", at: [38.43, 27.21] },
  office: { name: "Office", city: "İzmir, Türkiye", at: [38.42, 27.17] },
};

const HARDWARE = [
  { site: "home", device: "Card A", kind: "LoRa board (ESP32-S3, SE050, SX1262)", plays: "The coffee machine: sells coffee, signs supply orders, confirms deliveries" },
  { site: "home", device: "Card B", kind: "LoRa board (ESP32-S3, SE050, SX1262)", plays: "Coffee supplier in Vietnam: accepts coffee orders" },
  { site: "home", device: "emre-gateway-one", kind: "LoRaWAN gateway", plays: "Carries radio messages to The Things Network (gateway owner 2)" },
  { site: "office", device: "Card C", kind: "LoRa board (ESP32-S3, SE050, SX1262)", plays: "Service supplier in Türkiye: accepts orders for cups, milk, water and cleaning" },
  { site: "office", device: "emre-gateway-ofis", kind: "LoRaWAN gateway", plays: "Carries radio messages to The Things Network (gateway owner 3)" },
  { site: "office", device: "emre-gateway-ucuncu", kind: "LoRaWAN gateway", plays: "Carries radio messages to The Things Network (gateway owner 1)" },
];

/** Live suppliers: where they are on the map and which card signs for them. Offers come from /api/catalog. */
const LIVE = [
  { supplierId: 1, goods: "🫘", label: "Coffee grower · Vietnam", city: "Central Highlands, Vietnam", at: [12.67, 108.04], card: "Card B", cardSite: "home",
    about: "Coffee beans. Card B in the İzmir home lab plays this supplier and accepts each order with its chip." },
  { supplierId: 2, goods: "🥛", label: "Cups and milk supplier", city: "İzmir, Türkiye", at: SITES.office.at, card: "Card C", cardSite: "office",
    about: "Cups, milk, water and cleaning for the machine. Card C in the office accepts each order with its chip." },
];

/** Made-up suppliers (prices in lira, like the live catalog). Not connected to anything. */
const EXAMPLES = [
  { name: "Tea grower", goods: "🍵", city: "Rize, Türkiye", at: [41.02, 40.52],
    offers: [{ name: "Black tea", unit: "1 kg", priceTry: 350 }, { name: "Green tea", unit: "500 g", priceTry: 220 }] },
  { name: "Snack wholesaler", goods: "🍪", city: "Manisa, Türkiye", at: [38.61, 27.43],
    offers: [{ name: "Biscuits", unit: "24 packs", priceTry: 480 }, { name: "Chocolate bars", unit: "20 bars", priceTry: 400 }] },
  { name: "Machine technician", goods: "🔧", city: "Karşıyaka, İzmir", at: [38.46, 27.11],
    offers: [{ name: "Maintenance visit", unit: "1 visit", priceTry: 900 }, { name: "Descaling", unit: "1 service", priceTry: 450 }] },
  { name: "Cocoa processor", goods: "🍫", city: "Kumasi, Ghana", at: [6.69, -1.62],
    offers: [{ name: "Cocoa powder", unit: "1 kg", priceTry: 420 }] },
  { name: "Spare parts maker", goods: "⚙️", city: "Shenzhen, China", at: [22.54, 114.06],
    offers: [{ name: "Grinder burr set", unit: "1 set", priceTry: 650 }, { name: "Water pump", unit: "1 piece", priceTry: 1100 }] },
  { name: "Sugar refinery", goods: "🍬", city: "Konya, Türkiye", at: [37.87, 32.49],
    offers: [{ name: "Sugar sticks", unit: "500 sticks", priceTry: 300 }] },
];

const ICON = {
  // Coffee machine: body, control panel, spout and a cup with steam.
  machine: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="2.5" width="15" height="19" rx="2"/><path d="M4.5 7.5h15M11 7.5v2.5h2V7.5M8.5 13.5h7v3a2.5 2.5 0 0 1-2.5 2.5h-2a2.5 2.5 0 0 1-2.5-2.5zM15.5 14.5h1a1 1 0 0 1 0 2h-1"/><circle cx="16" cy="5" r=".9" class="fill"/></svg>`,
  // Gateway: mast on a base, antenna tip and radio waves on both sides.
  gateway: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11v10M8.5 21h7M9.2 6.2a4 4 0 0 0 0 5.6M14.8 6.2a4 4 0 0 1 0 5.6M6.4 3.4a8 8 0 0 0 0 11.2M17.6 3.4a8 8 0 0 1 0 11.2"/><circle cx="12" cy="9" r="1.6" class="fill"/></svg>`,
};

/** `?full`: the map fills the window with every label open (used for the explainer film). */
const FULL = new URLSearchParams(location.search).has("full");
if (FULL) document.body.classList.add("full");

const COLORS = { home: "#3b3fd8", office: "#1a7f37", live: "#9a6700", example: "#8a929c" };

const lira = (n) => `${n.toLocaleString("en-US")} TRY`;

// ------------------------------------------------------------------ hardware table

function fillHardware() {
  fill(document.getElementById("hardware"), HARDWARE.map((x) =>
    h("tr", {}, h("td", {}, SITES[x.site].name), h("td", { class: "mono" }, x.device), h("td", {}, x.kind), h("td", {}, x.plays))));
}

// ------------------------------------------------------------------ market

function offerTable(offers, usdPerTry) {
  return h("table", { class: "offers" },
    h("thead", {}, h("tr", {}, h("th", {}, "Offer"), h("th", {}, "Unit"), h("th", { class: "num" }, "Price"))),
    h("tbody", {}, offers.map((o) => h("tr", {},
      h("td", {}, o.name),
      h("td", {}, o.unit),
      h("td", { class: "num" }, lira(o.priceTry), usdPerTry ? h("div", { class: "muted" }, `≈ ${usdc(o.priceTry * usdPerTry)}`) : null)))));
}

function supplierCard({ name, city, badge, about, offers, usdPerTry }) {
  return h("article", { class: `supplier-card ${badge.kind}` },
    h("header", {}, h("h3", {}, name), h("span", { class: `badge ${badge.kind === "live" ? "ok" : ""}` }, badge.text)),
    h("div", { class: "muted" }, city),
    about ? h("p", {}, about) : null,
    offerTable(offers, usdPerTry));
}

async function fillMarket() {
  const box = document.getElementById("market");
  const [catalog, status] = await Promise.all([api("/api/catalog"), api("/api/status").catch(() => ({}))]);
  const usdPerTry = status.rate?.usdPerTry;
  const cards = LIVE.map((s) => supplierCard({
    name: catalog.suppliers[s.supplierId] ?? `Supplier ${s.supplierId}`,
    city: s.city,
    badge: { kind: "live", text: `live · ${s.card}` },
    about: s.about,
    offers: catalog.items.filter((i) => i.supplierId === s.supplierId),
    usdPerTry,
  }));
  for (const e of EXAMPLES) cards.push(supplierCard({ name: e.name, city: e.city, badge: { kind: "example", text: "example" }, offers: e.offers, usdPerTry }));
  fill(box, cards);
  document.getElementById("rate-note").textContent = usdPerTry
    ? `USDC prices use the lira rate from Reflector: 1 USD = ${(1 / usdPerTry).toFixed(2)} TRY. The machine pays the live suppliers at this rate when it orders.`
    : "The lira rate is not available right now; prices are shown in lira only.";
  return catalog;
}

// ------------------------------------------------------------------ map

function popup(title, sub, lines, note) {
  return h("div", { class: "map-popup" }, h("strong", {}, title), h("div", { class: "muted" }, sub),
    lines.length ? h("ul", {}, lines.map((l) => h("li", {}, l))) : null, note ? h("p", {}, note) : null);
}

function initMap(catalog) {
  const map = L.map("map", { scrollWheelZoom: true, zoomControl: !FULL });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 15, // positions are rounded to about 1 km: no street-level zoom
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  // Icons: hardware is a round badge (coffee machine, gateway), a supplier is a pin with what it sells.
  // Devices at the same place sit side by side (dx: pixel shift) so each one stays visible at every zoom.
  const badge = (kind, svg, dx = 0) =>
    L.divIcon({ className: "", html: `<div class="mk mk-${kind}">${svg}</div>`, iconSize: [34, 34], iconAnchor: [17 - dx, 17], tooltipAnchor: [dx, -18], popupAnchor: [dx, -18] });
  const pin = (kind, goods, dx = 0) =>
    L.divIcon({ className: "", html: `<div class="mk-pin mk-${kind}"><span>${goods}</span></div>`, iconSize: [36, 36], iconAnchor: [18 - dx, 40], tooltipAnchor: [dx, -40], popupAnchor: [dx, -40] });

  // In `?full` (film) mode labels stay open: short ones, placed so neighbours do not cover each other, and only those
  // that fit the view (İzmir view: the İzmir hardware; world view: the suppliers far away and the machine).
  const labels = [];
  const place = (at, icon, tip, content, full = {}) => {
    const m = L.marker(at, { icon, keyboard: true, title: tip }).bindTooltip(tip, { direction: "top" }).bindPopup(content).addTo(map);
    labels.push({ m, tip, ...full });
    return m;
  };
  const showLabels = (view) => {
    if (!FULL) return;
    for (const l of labels) {
      l.m.unbindTooltip();
      const open = view === "izmir" ? l.izmir && l.short : l.world;
      const text = view === "izmir" ? l.short : l.world;
      l.m.bindTooltip(open ? text : l.tip, { direction: open ? (l.dir ?? "top") : "top", permanent: Boolean(open), className: open ? "film-label" : "" });
    }
  };

  // Hardware in İzmir
  const onSite = (key, device) => HARDWARE.find((x) => x.site === key && x.device === device);
  const machine = onSite("home", "Card A");
  place(SITES.home.at, badge("machine", ICON.machine, -20), "Coffee machine (Card A)",
    popup("Coffee machine (Card A)", `${SITES.home.name}, ${SITES.home.city}`, [machine.plays]),
    { izmir: true, short: "Coffee machine", dir: "left", world: "The coffee machine · İzmir" });
  const gateways = HARDWARE.filter((x) => x.kind === "LoRaWAN gateway");
  for (const [key, site] of Object.entries(SITES)) {
    gateways.filter((g) => g.site === key).forEach((g, i) =>
      place(site.at, badge("gateway", ICON.gateway, 20 + i * 36), `Gateway ${g.device}`,
        popup(`Gateway ${g.device}`, `${site.name}, ${site.city}`, [g.plays]),
        { izmir: i === 0, short: key === "office" ? "Radio antennas" : "Radio antenna", dir: "right" }));
  }

  // Live suppliers. A supplier whose card sits elsewhere gets a dashed line to that card's place.
  for (const s of LIVE) {
    const name = catalog?.suppliers?.[s.supplierId] ?? `Supplier ${s.supplierId}`;
    const offers = (catalog?.items ?? []).filter((i) => i.supplierId === s.supplierId).map((i) => `${i.name}, ${i.unit}: ${lira(i.priceTry)}`);
    const away = s.at !== SITES[s.cardSite].at;
    place(s.at, pin("live", s.goods, away ? 0 : -20), `${name} · live (${s.card})`,
      popup(name, s.city, offers, away
        ? `No hardware here. ${s.card} in the İzmir ${SITES[s.cardSite].name.toLowerCase()} plays this supplier and accepts each order with its chip.`
        : `${s.card} here accepts each order with its chip.`),
      away ? { world: s.label } : { izmir: true, short: s.label, dir: "left" });
    if (away) L.polyline([SITES[s.cardSite].at, s.at], { color: COLORS.live, weight: 2, dashArray: "6 8" }).addTo(map);
  }

  for (const e of EXAMPLES) {
    place(e.at, pin("example", e.goods), `${e.name} (example)`,
      popup(`${e.name} (example)`, e.city, e.offers.map((o) => `${o.name}, ${o.unit}: ${lira(o.priceTry)}`), "Made-up supplier: not connected, no orders."),
      { world: e.at[0] > 37 && e.at[0] < 39.5 && e.at[1] < 30 ? undefined : `${e.name} (example)` });
  }

  const izmir = L.latLngBounds(Object.values(SITES).map((s) => s.at)).pad(0.6);
  const world = L.latLngBounds([...Object.values(SITES).map((s) => s.at), ...LIVE.map((s) => s.at), ...EXAMPLES.map((e) => e.at)]).pad(0.1);
  const buttons = { izmir: document.getElementById("view-izmir"), world: document.getElementById("view-world") };
  const show = (which) => {
    showLabels(which);
    map.fitBounds(which === "izmir" ? izmir : world, { maxZoom: 13 });
    for (const [k, b] of Object.entries(buttons)) b.setAttribute("aria-pressed", String(k === which));
  };
  // Legend: static markup only (the same icons as on the map).
  document.getElementById("legend").innerHTML =
    `<span><span class="mk mk-machine">${ICON.machine}</span>Coffee machine (Card A)</span>` +
    `<span><span class="mk mk-gateway">${ICON.gateway}</span>LoRaWAN gateway</span>` +
    `<span><span class="mk-pin mk-live"><span>🫘</span></span>Live supplier (has a card)</span>` +
    `<span><span class="mk-pin mk-example"><span>🍵</span></span>Example supplier (not connected)</span>`;
  buttons.izmir.addEventListener("click", () => show("izmir"));
  buttons.world.addEventListener("click", () => show("world"));
  show(location.hash === "#izmir" ? "izmir" : "world");
}

fillHardware();
const catalog = await fillMarket().catch((e) => {
  fill(document.getElementById("market"), h("p", { class: "empty" }, `Could not load the supplier offers: ${e.message}`));
  return null;
});
initMap(catalog);
