import { accountLink, api, fill, h, link, operatorToken, poll, setExplorer, time, usdc } from "../assets/common.js";

const $ = (id) => document.getElementById(id);
let selected = null;
let gateways = [];

function renderList() {
  $("gateways-empty").hidden = gateways.length > 0;
  fill(
    $("gateways"),
    gateways.map((g) =>
      h(
        "tr",
        {
          class: `clickable${g.gatewayId === selected ? " selected" : ""}`,
          tabindex: 0,
          "aria-label": `Gateway ${g.gatewayId}, show commission history`,
          onclick: () => select(g.gatewayId),
          onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), select(g.gatewayId)),
        },
        h("td", {}, h("code", {}, g.gatewayId)),
        h("td", {}, accountLink(g.owner)),
        h("td", {}, time(g.registeredAt)),
        h("td", { class: "num" }, g.history.length),
        h("td", { class: "num" }, usdc(g.earnedUsdc)),
      ),
    ),
  );
  const g = gateways.find((x) => x.gatewayId === selected);
  $("history").hidden = !g;
  if (!g) return;
  fill(
    $("history"),
    h("h2", {}, `Commission history: `, h("code", {}, g.gatewayId)),
    g.history.length
      ? h(
          "div",
          { class: "table-scroll" },
          h(
            "table",
            {},
            h("thead", {}, h("tr", {}, h("th", {}, "Order"), h("th", {}, "Packet"), h("th", { class: "num" }, "Commission"))),
            h(
              "tbody",
              {},
              g.history.map((x) => h("tr", {}, h("td", {}, link(`../live/#order-${x.orderId}`, String(x.orderId))), h("td", {}, x.packet), h("td", { class: "num" }, usdc(x.usdc)))),
            ),
          ),
        )
      : h("div", { class: "empty" }, "This gateway has not carried a paid packet yet."),
  );
}

function select(id) {
  selected = selected === id ? null : id;
  renderList();
}

async function refresh() {
  const status = await api("/api/status");
  setExplorer(status.explorer);
  gateways = (await api("/api/gateways")).gateways;
  renderList();
}

$("token").value = operatorToken.get();
$("register").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("register-msg");
  const gatewayId = $("gatewayId").value.trim();
  const owner = $("owner").value.trim();
  const token = $("token").value.trim();
  if (token) operatorToken.set(token);
  try {
    await api("/api/gateways", {
      method: "POST",
      body: JSON.stringify({ gatewayId, owner }),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    msg.className = "msg ok";
    msg.textContent = `${gatewayId} registered. Its packets now earn commission for ${owner.slice(0, 6)}…`;
    selected = gatewayId;
    await refresh();
  } catch (err) {
    msg.className = "msg bad";
    msg.textContent = err.status === 401 ? "This gateway is already registered. Changing its owner needs the operator token." : err.message;
  }
});

poll(refresh, 15000);
