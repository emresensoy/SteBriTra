// Map of the demo hardware. Static data: the boards and gateways do not move. Positions are rounded to two
// decimals (about 1 km) on purpose: the home lab is a private home. Leaflet is vendored in assets/vendor/leaflet
// (loaded as a classic script, global `L`); map tiles come from OpenStreetMap.

const SITES = {
  home: { name: "Home lab", city: "İzmir, Türkiye", at: [38.43, 27.21] },
  office: { name: "Office", city: "İzmir, Türkiye", at: [38.42, 27.17] },
};

/** Coffee supplier role played by Card B: Central Highlands, the coffee region of Vietnam. */
const VIETNAM = { name: "Coffee supplier (role)", city: "Central Highlands, Vietnam", at: [12.67, 108.04] };

const HARDWARE = [
  { site: "home", device: "Card A", kind: "LoRa board (ESP32-S3, SE050, SX1262)", plays: "The coffee machine: sells coffee, signs supply orders, confirms deliveries" },
  { site: "home", device: "Card B", kind: "LoRa board (ESP32-S3, SE050, SX1262)", plays: "Coffee supplier in Vietnam: accepts coffee orders" },
  { site: "home", device: "emre-gateway-one", kind: "LoRaWAN gateway", plays: "Carries radio messages to The Things Network (gateway owner 2)" },
  { site: "office", device: "Card C", kind: "LoRa board (ESP32-S3, SE050, SX1262)", plays: "Service supplier in Türkiye: accepts orders for cups, milk, water and cleaning" },
  { site: "office", device: "emre-gateway-ofis", kind: "LoRaWAN gateway", plays: "Carries radio messages to The Things Network (gateway owner 3)" },
  { site: "office", device: "emre-gateway-ucuncu", kind: "LoRaWAN gateway", plays: "Carries radio messages to The Things Network (gateway owner 1)" },
];

const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};

function popup(site) {
  const box = el("div", undefined, "map-popup");
  box.append(el("strong", site.name), el("div", site.city, "muted"));
  const list = el("ul");
  for (const h of HARDWARE.filter((x) => SITES[x.site] === site)) {
    const li = el("li");
    li.append(el("b", h.device), document.createTextNode(` · ${h.plays}`));
    list.append(li);
  }
  box.append(list);
  return box;
}

function fillTable() {
  const body = document.getElementById("hardware");
  for (const h of HARDWARE) {
    const tr = el("tr");
    tr.append(el("td", SITES[h.site].name), el("td", h.device, "mono"), el("td", h.kind), el("td", h.plays));
    body.append(tr);
  }
}

function initMap() {
  const map = L.map("map", { scrollWheelZoom: false });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 15, // positions are rounded to about 1 km: no street-level zoom
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const dot = (color) => ({ radius: 11, color: "#fff", weight: 2, fillColor: color, fillOpacity: 0.95 });
  for (const [key, site] of Object.entries(SITES)) {
    const count = HARDWARE.filter((h) => h.site === key);
    const label = `${site.name}: ${count.filter((h) => h.device.startsWith("Card")).length} board(s), ${count.filter((h) => !h.device.startsWith("Card")).length} gateway(s)`;
    L.circleMarker(site.at, dot(key === "home" ? "#3b3fd8" : "#1a7f37"))
      .bindTooltip(label, { permanent: true, direction: "top", offset: [0, -10] })
      .bindPopup(popup(site))
      .addTo(map);
  }
  const vn = el("div", undefined, "map-popup");
  vn.append(el("strong", VIETNAM.name), el("div", VIETNAM.city, "muted"), el("p", "No hardware here. Card B in the İzmir home lab plays this supplier."));
  L.circleMarker(VIETNAM.at, { ...dot("#9a6700"), dashArray: "3 3" })
    .bindTooltip("Coffee supplier (role, played by Card B)", { direction: "top", offset: [0, -10] })
    .bindPopup(vn)
    .addTo(map);
  L.polyline([SITES.home.at, VIETNAM.at], { color: "#9a6700", weight: 2, dashArray: "6 8" }).addTo(map);

  const izmir = L.latLngBounds(Object.values(SITES).map((s) => s.at)).pad(0.6);
  const world = L.latLngBounds([SITES.home.at, VIETNAM.at]).pad(0.15);
  const buttons = { izmir: document.getElementById("view-izmir"), world: document.getElementById("view-world") };
  const show = (which) => {
    map.fitBounds(which === "izmir" ? izmir : world, { maxZoom: 13 });
    for (const [k, b] of Object.entries(buttons)) b.setAttribute("aria-pressed", String(k === which));
  };
  buttons.izmir.addEventListener("click", () => show("izmir"));
  buttons.world.addEventListener("click", () => show("world"));
  show("izmir");
}

fillTable();
initMap();
