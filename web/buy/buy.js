// Customer page behind the machine's QR code: /buy/?m=<device id>&t=<token>.
import { api } from "../assets/common.js";

const q = new URLSearchParams(location.search);
const deviceId = Number(q.get("m"));
const token = (q.get("t") || "").toUpperCase();
const form = document.getElementById("buy-form");
const btn = document.getElementById("buy-btn");
const msg = document.getElementById("buy-msg");

if (Number.isInteger(deviceId) && deviceId > 0 && /^[0-9A-F]{8}$/.test(token)) {
  document.getElementById("machine").textContent = `Machine #${deviceId}. One coffee.`;
  form.hidden = false;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  btn.disabled = true;
  msg.className = "msg";
  msg.textContent = "Sending to the machine…";
  try {
    await api("/api/buy", { method: "POST", body: JSON.stringify({ deviceId, token }) });
    msg.className = "msg ok";
    msg.textContent = "Sent to the machine. Its display shows the sale in a few seconds, then a new QR code.";
  } catch (err) {
    msg.className = "msg bad";
    msg.textContent = err.message;
    if (err.status === 429 || err.status === 502) btn.disabled = false;
  }
});
