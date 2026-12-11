// Customer page behind the machine's QR code: /buy/?m=<device id>&t=<token>.
// Asks the server for a quote (unique USDC amount), shows how to pay it, then follows the sale.
import { api, link } from "../assets/common.js";

const q = new URLSearchParams(location.search);
const deviceId = Number(q.get("m"));
const token = (q.get("t") || "").toUpperCase();
const $ = (id) => document.getElementById(id);
const msg = $("pay-msg");

function say(text, cls = "") {
  msg.className = `msg ${cls}`;
  msg.replaceChildren(...[text].flat());
}

function show(sale) {
  if (sale.state === "awaiting_payment") {
    const left = Math.max(0, Math.round((sale.expiresAt * 1000 - Date.now()) / 60000));
    say(`Waiting for your payment… (valid for ${left} more minutes)`);
    return false;
  }
  if (sale.state === "paid") {
    say(["Payment received. Sending the sale to the machine… ", link(sale.txUrl, "transaction")], "ok");
    return false;
  }
  if (sale.state === "sent") {
    say(["Paid. The machine has your sale; its display shows it in a few seconds. ", link(sale.txUrl, "transaction")], "ok");
    return true;
  }
  say("This payment request expired. Scan the machine's QR code again.", "bad");
  return true;
}

async function follow(id) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      if (show(await api(`/api/sales/${id}`))) return;
    } catch {
      /* keep polling */
    }
  }
}

document.addEventListener("click", async (e) => {
  const id = e.target?.dataset?.copy;
  if (!id) return;
  await navigator.clipboard.writeText($(id).textContent).catch(() => undefined);
  e.target.textContent = "Copied";
  setTimeout(() => (e.target.textContent = "Copy"), 1500);
});

if (Number.isInteger(deviceId) && deviceId > 0 && /^[0-9A-F]{8}$/.test(token)) {
  $("machine").textContent = `Machine #${deviceId}. One coffee.`;
  api("/api/sales", { method: "POST", body: JSON.stringify({ deviceId, token }) })
    .then((sale) => {
      $("amount").textContent = `${sale.amountUsdc} USDC`;
      $("amount2").textContent = sale.amountUsdc;
      $("dest").textContent = sale.destination;
      $("pay").hidden = false;
      if (!show(sale)) follow(sale.id);
    })
    .catch((err) => {
      $("machine").textContent = err.message;
    });
}
