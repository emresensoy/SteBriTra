import { accountLink, api, fill, h, itemsText, link, loadCatalog, operatorToken, poll, setExplorer, simBadge, stateBadge, time, txLink, usdc } from "../assets/common.js";

const $ = (id) => document.getElementById(id);
let supplierId = Number(new URLSearchParams(location.search).get("id")) === 2 ? 2 : 1;

function tile(label, value, sub) {
  return h("div", { class: "tile" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), sub ? h("div", { class: "sub" }, sub) : null);
}

function render(s) {
  const coffee = s.supplierId === 1;
  const paid = s.orders.filter((o) => ["released", "paid_out", "payout_failed"].includes(o.state));
  const open = s.orders.filter((o) => ["escrowed", "notified", "confirmed"].includes(o.state));
  fill(
    $("tiles"),
    coffee
      ? tile("Unpaid share", usdc(s.unpaidUsdc), "released, not yet paid out in VND")
      : tile("Paid to the supplier", usdc(paid.reduce((a, o) => a + Number(o.supplierShareUsdc || 0), 0).toFixed(7)), "USDC sent straight to the supplier's account"),
    tile("Open orders", String(open.length), "locked in escrow, waiting for delivery"),
    tile("Payee account", s.payee ? accountLink(s.payee) : "–", s.payeeBalanceUsdc !== null ? `balance ${usdc(s.payeeBalanceUsdc)}` : null),
  );

  $("payout-card").hidden = !coffee;
  $("payouts-card").hidden = !coffee;
  if (coffee) {
    $("payout-btn").disabled = Number(s.unpaidUsdc) <= 0;
    $("payouts-empty").hidden = s.payouts.length > 0;
    fill(
      $("payouts"),
      s.payouts.map((p) =>
        h(
          "tr",
          {},
          h("td", {}, p.id),
          h("td", {}, time(p.created_at)),
          h("td", { class: "num" }, usdc(p.usdc)),
          h("td", { class: "num" }, p.fiat_amount ? `${Number(p.fiat_amount).toLocaleString("en-US")} ${p.fiat_currency}` : "–"),
          h("td", {}, h("span", { class: `badge ${p.state === "completed" ? "ok" : p.state === "failed" ? "bad" : "wait"}` }, p.state), p.backend === "mock" ? [" ", h("span", { class: "badge sim" }, "mock: no money moved")] : null),
          h("td", {}, p.provider_order ? h("code", {}, p.provider_order) : "–", h("div", { class: "msg" }, p.backend)),
          h("td", {}, p.txUrl ? txLink(p.txUrl, p.tx_hash) : "–"),
        ),
      ),
    );
  }

  $("orders-empty").hidden = s.orders.length > 0;
  fill(
    $("orders"),
    s.orders.map((o) =>
      h(
        "tr",
        {},
        h("td", {}, link(`../live/#order-${o.id}`, String(o.id), "Open in the live view")),
        h("td", {}, time(o.createdAt)),
        h("td", {}, itemsText(o.items)),
        h("td", { class: "num" }, o.totalTry !== null ? `${o.totalTry} TRY` : "–"),
        h("td", { class: "num" }, usdc(o.supplierShareUsdc)),
        h("td", {}, stateBadge(o.state), o.simulated ? [" ", simBadge()] : null),
        h("td", {}, o.escrow ? link(o.escrow.url, h("code", {}, `${o.escrow.id.slice(0, 6)}…`), o.escrow.id) : "–"),
      ),
    ),
  );
}

async function refresh() {
  const status = await api("/api/status");
  setExplorer(status.explorer);
  render(await api(`/api/suppliers/${supplierId}`));
}

for (const tab of document.querySelectorAll("[role=tab]")) {
  tab.setAttribute("aria-selected", String(Number(tab.dataset.supplier) === supplierId));
  tab.addEventListener("click", () => {
    supplierId = Number(tab.dataset.supplier);
    history.replaceState(null, "", `?id=${supplierId}`);
    for (const t of document.querySelectorAll("[role=tab]")) t.setAttribute("aria-selected", String(t === tab));
    refresh();
  });
}

$("token").value = operatorToken.get();
$("payout-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("payout-msg");
  const btn = $("payout-btn");
  const token = $("token").value.trim();
  operatorToken.set(token);
  btn.disabled = true;
  msg.className = "msg";
  msg.textContent = "Paying out through Gaian… this takes up to a minute.";
  try {
    const r = await api("/api/suppliers/1/payout", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    msg.className = `msg ${r.state === "failed" ? "bad" : "ok"}`;
    msg.textContent = r.detail || `payout ${r.payoutId}: ${r.state}`;
  } catch (err) {
    msg.className = "msg bad";
    msg.textContent = err.status === 401 ? "Wrong operator token." : err.message;
  }
  await refresh();
});

await loadCatalog();
poll(refresh, 10000);
