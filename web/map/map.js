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
  { supplierId: 1, city: "Central Highlands, Vietnam", at: [12.67, 108.04], card: "Card B", cardSite: "home",
    about: "Coffee beans. Card B in the İzmir home lab plays this supplier and accepts each order with its chip." },
  { supplierId: 2, city: "İzmir, Türkiye", at: SITES.office.at, card: "Card C", cardSite: "office",
    about: "Cups, milk, water and cleaning for the machine. Card C in the office accepts each order with its chip." },
];

/** Made-up suppliers (prices in lira, like the live catalog). Not connected to anything. */
const EXAMPLES = [
  { name: "Tea grower", city: "Rize, Türkiye", at: [41.02, 40.52],
    offers: [{ name: "Black tea", unit: "1 kg", priceTry: 350 }, { name: "Green tea", unit: "500 g", priceTry: 220 }] },
  { name: "Snack wholesaler", city: "Manisa, Türkiye", at: [38.61, 27.43],
    offers: [{ name: "Biscuits", unit: "24 packs", priceTry: 480 }, { name: "Chocolate bars", unit: "20 bars", priceTry: 400 }] },
  { name: "Machine technician", city: "Karşıyaka, İzmir", at: [38.46, 27.11],
    offers: [{ name: "Maintenance visit", unit: "1 visit", priceTry: 900 }, { name: "Descaling", unit: "1 service", priceTry: 450 }] },
  { name: "Cocoa processor", city: "Kumasi, Ghana", at: [6.69, -1.62],
    offers: [{ name: "Cocoa powder", unit: "1 kg", priceTry: 420 }] },
  { name: "Spare parts maker", city: "Shenzhen, China", at: [22.54, 114.06],
    offers: [{ name: "Grinder burr set", unit: "1 set", priceTry: 650 }, { name: "Water pump", unit: "1 piece", priceTry: 1100 }] },
  { name: "Sugar refinery", city: "Konya, Türkiye", at: [37.87, 32.49],
    offers: [{ name: "Sugar sticks", unit: "500 sticks", priceTry: 300 }] },
];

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
  const map = L.map("map", { scrollWheelZoom: false });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 15, // positions are rounded to about 1 km: no street-level zoom
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const dot = (color, extra = {}) => ({ radius: 11, color: "#fff", weight: 2, fillColor: color, fillOpacity: 0.95, ...extra });

  // The two İzmir sites keep their labels open in the İzmir view; zoomed out they would cover each other.
  const siteMarkers = [];
  for (const [key, site] of Object.entries(SITES)) {
    const here = HARDWARE.filter((x) => x.site === key);
    const boards = here.filter((x) => x.device.startsWith("Card")).length;
    const m = L.circleMarker(site.at, dot(COLORS[key]))
      .bindPopup(popup(site.name, site.city, here.map((x) => `${x.device} · ${x.plays}`)))
      .addTo(map);
    siteMarkers.push({ m, label: `${site.name}: ${boards} board(s), ${here.length - boards} gateway(s)` });
  }
  const labelSites = (permanent) => {
    for (const { m, label } of siteMarkers) m.unbindTooltip().bindTooltip(label, { permanent, direction: "top", offset: [0, -10] });
  };

  for (const s of LIVE) {
    const name = catalog?.suppliers?.[s.supplierId] ?? `Supplier ${s.supplierId}`;
    const offers = (catalog?.items ?? []).filter((i) => i.supplierId === s.supplierId).map((i) => `${i.name}, ${i.unit}: ${lira(i.priceTry)}`);
    if (s.at !== SITES[s.cardSite].at) {
      L.circleMarker(s.at, dot(COLORS.live, { dashArray: "3 3" }))
        .bindTooltip(`${name} (played by ${s.card})`, { direction: "top", offset: [0, -10] })
        .bindPopup(popup(name, s.city, offers, `No hardware here. ${s.card} in the İzmir ${SITES[s.cardSite].name.toLowerCase()} plays this supplier.`))
        .addTo(map);
      L.polyline([SITES[s.cardSite].at, s.at], { color: COLORS.live, weight: 2, dashArray: "6 8" }).addTo(map);
    }
  }

  for (const e of EXAMPLES) {
    L.circleMarker(e.at, dot(COLORS.example, { radius: 8 }))
      .bindTooltip(`${e.name} (example)`, { direction: "top", offset: [0, -8] })
      .bindPopup(popup(`${e.name} (example)`, e.city, e.offers.map((o) => `${o.name}, ${o.unit}: ${lira(o.priceTry)}`), "Made-up supplier: not connected, no orders."))
      .addTo(map);
  }

  const izmir = L.latLngBounds(Object.values(SITES).map((s) => s.at)).pad(0.6);
  const world = L.latLngBounds([...Object.values(SITES).map((s) => s.at), ...LIVE.map((s) => s.at), ...EXAMPLES.map((e) => e.at)]).pad(0.1);
  const buttons = { izmir: document.getElementById("view-izmir"), world: document.getElementById("view-world") };
  const show = (which) => {
    labelSites(which === "izmir");
    map.fitBounds(which === "izmir" ? izmir : world, { maxZoom: 13 });
    for (const [k, b] of Object.entries(buttons)) b.setAttribute("aria-pressed", String(k === which));
  };
  buttons.izmir.addEventListener("click", () => show("izmir"));
  buttons.world.addEventListener("click", () => show("world"));
  show(location.hash === "#world" ? "world" : "izmir");
}

fillHardware();
const catalog = await fillMarket().catch((e) => {
  fill(document.getElementById("market"), h("p", { class: "empty" }, `Could not load the supplier offers: ${e.message}`));
  return null;
});
initMap(catalog);
