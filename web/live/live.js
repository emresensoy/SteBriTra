import { accountLink, api, fill, h, itemsText, loadCatalog, poll, setExplorer, simBadge, stateBadge, STATE_LABEL, time, txLink, usdc, link } from "../assets/common.js";

const $ = (id) => document.getElementById(id);
let selected = Number(location.hash.replace("#order-", "")) || null;

const toStroops = (s) => (s ? BigInt(s.replace(".", "").replace(/^0+(?=\d)/, "")) : null);
const fromStroops = (n) => (Number(n) / 1e7).toFixed(7);

function tile(label, value, sub) {
  return h("div", { class: "tile" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), sub ? h("div", { class: "sub" }, sub) : null);
}

function renderStatus(s) {
  setExplorer(s.explorer);
  const rate = s.rate;
  const ageH = rate ? Math.round((Date.now() / 1000 - rate.timestamp) / 3600) : null;
  fill(
    $("tiles"),
    tile("TRY / USD", rate ? rate.tryPerUsd.toFixed(2) : "–", rate ? `Reflector fiat feed (mainnet), ${ageH} h old` : "rate unavailable"),
    tile("Machine wallet", usdc(s.machineWalletBalanceUsdc), "USDC held by the wallet contract"),
    tile("Spent today", usdc(s.spentTodayUsdc), `limits: ${s.perOrderLimitUsdc} USDC per order, ${s.dailyLimitUsdc} USDC per day`),
    tile("Machine card", s.device ? `#${s.device.deviceId}` : "–", s.device ? `last message counter ${s.device.lastCounter}` : "no device registered"),
  );
  fill(
    $("contracts"),
    h("dt", {}, "Machine wallet"), h("dd", {}, accountLink(s.machineWallet)),
    h("dt", {}, "Splitter"), h("dd", {}, accountLink(s.splitter)),
    h("dt", {}, "USDC"), h("dd", {}, accountLink(s.usdc)),
    h("dt", {}, "Escrow"), h("dd", {}, "Trustless Work single-release escrow, one per order"),
    h("dt", {}, "Card public key"), h("dd", {}, s.device ? h("code", {}, s.device.publicKey) : "–"),
  );
}

function gatewayCell(o) {
  const g = (id, credited) => (id ? h("span", { title: credited ? "registered: share paid to the owner" : "not registered: share went to the fund" }, id, credited ? "" : " (fund)") : "–");
  return h("td", {}, g(o.orderGateway, o.orderGatewayCredited), " / ", g(o.acceptGateway, o.acceptGatewayCredited), " / ", g(o.confirmGateway, o.confirmGatewayCredited));
}

function renderOrders(orders) {
  $("orders-empty").hidden = orders.length > 0;
  fill(
    $("orders"),
    orders.map((o) =>
      h(
        "tr",
        {
          class: `clickable${o.id === selected ? " selected" : ""}`,
          tabindex: 0,
          "aria-label": `Order ${o.id}, open details`,
          onclick: () => select(o.id),
          onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), select(o.id)),
        },
        h("td", {}, o.id),
        h("td", {}, time(o.createdAt)),
        h("td", {}, o.supplier),
        h("td", {}, itemsText(o.items)),
        h("td", { class: "num" }, o.totalTry !== null ? `${o.totalTry} TRY` : "–"),
        h("td", { class: "num" }, usdc(o.amountUsdc)),
        h("td", {}, stateBadge(o.state), o.simulated ? [" ", simBadge()] : null, o.error ? h("div", { class: "msg bad" }, o.error) : null),
        gatewayCell(o),
      ),
    ),
  );
}

function split(o) {
  const amount = toStroops(o.amountUsdc);
  const received = toStroops(o.receivedBySplitterUsdc);
  if (amount === null || received === null) return null;
  const gw = (received * 100n) / 9700n;
  const three = o.gatewayShares === 3; // orders released before D-013 paid two gateway shares
  return [
    ["Locked in escrow", usdc(o.amountUsdc, true)],
    ["Platform 3 % + Trustless Work fee 0.3 %", usdc(fromStroops(amount - received), true)],
    ["Splitter received", usdc(o.receivedBySplitterUsdc, true)],
    [`Supplier (about ${three ? "93.7" : "94.7"} %)`, usdc(o.supplierShareUsdc, true)],
    [`Order gateway (${o.orderGateway || "none"})${o.orderGatewayCredited ? "" : ", paid to the fund"}`, usdc(fromStroops(gw), true)],
    ...(three ? [[`Acceptance gateway (${o.acceptGateway || "none"})${o.acceptGatewayCredited ? "" : ", paid to the fund"}`, usdc(fromStroops(gw), true)]] : []),
    [`Confirmation gateway (${o.confirmGateway || "none"})${o.confirmGatewayCredited ? "" : ", paid to the fund"}`, usdc(fromStroops(gw), true)],
  ];
}

async function renderDetail() {
  const box = $("detail");
  if (!selected) return void (box.hidden = true);
  const o = await api(`/api/orders/${selected}`).catch(() => null);
  if (!o) return void (box.hidden = true);
  box.hidden = false;
  const parts = split(o);
  fill(
    box,
    h("h2", {}, `Order ${o.id} `, stateBadge(o.state), o.simulated ? [" ", simBadge()] : null),
    h(
      "div",
      { class: "grid2" },
      h(
        "div",
        {},
        h(
          "dl",
          { class: "kv" },
          h("dt", {}, "Supplier"), h("dd", {}, o.supplier),
          h("dt", {}, "Items"), h("dd", {}, itemsText(o.items)),
          h("dt", {}, "Price"), h("dd", {}, o.totalTry !== null ? `${o.totalTry} TRY at ${(1 / o.usdPerTry).toFixed(2)} TRY/USD` : "–"),
          h("dt", {}, "Order reference"), h("dd", {}, `card #${o.deviceId}, counter ${o.orderRef}`),
          h("dt", {}, "Escrow"), h("dd", {}, o.escrow ? link(o.escrow.url, h("code", {}, o.escrow.id)) : "–"),
          parts ? parts.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]) : null,
        ),
      ),
      h(
        "div",
        {},
        h(
          "ol",
          { class: "timeline" },
          o.events.map((e) =>
            h(
              "li",
              {},
              h("div", { class: "what" }, STATE_LABEL[e.state] || e.state.replace(/_/g, " ")),
              h("div", { class: "when" }, time(e.at), e.txUrl ? [" · ", txLink(e.txUrl, e.tx)] : null),
              e.detail ? h("div", { class: "detail" }, e.detail) : null,
            ),
          ),
        ),
      ),
    ),
  );
}

function select(id) {
  selected = selected === id ? null : id;
  history.replaceState(null, "", selected ? `#order-${selected}` : location.pathname);
  refresh();
}

async function refresh() {
  const [status, { orders }] = await Promise.all([api("/api/status"), api("/api/orders")]);
  renderStatus(status);
  renderOrders(orders);
  await renderDetail();
}

await loadCatalog();
poll(refresh, 5000);
