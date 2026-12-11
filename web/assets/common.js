// Shared helpers for the SteBriTra web pages. No framework, no build step.
// All dynamic text goes through textContent (h()), never innerHTML: gateway ids and details come from outside.

export const API = "";

export async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status });
  return body;
}

/** h("td", {class: "num"}, "text", childNode, ...) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function fill(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

export const short = (s, n = 6) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s || "");

export function link(url, text, title) {
  if (!url) return text;
  return h("a", { href: url, target: "_blank", rel: "noopener", title: title || url }, text);
}

let explorerBase = "https://stellar.expert/explorer/testnet";
export const setExplorer = (base) => { if (base) explorerBase = base; };
export const accountLink = (addr) => link(`${explorerBase}/${addr && addr.startsWith("C") ? "contract" : "account"}/${addr}`, h("code", {}, short(addr)), addr);
export const txLink = (url, hash) => link(url, h("code", {}, short(hash, 5)), hash);

/** Amount for tables (2 or 4 decimals); exact = all 7 decimals of a Stellar amount. */
export function usdc(v, exact = false) {
  if (v === null || v === undefined) return "–";
  const n = Number(v);
  const digits = exact ? 7 : n !== 0 && Math.abs(n) < 0.1 ? 4 : 2;
  return `${n.toLocaleString("en-US", { minimumFractionDigits: exact ? 7 : 2, maximumFractionDigits: digits })} USDC`;
}

/** Server timestamps are Unix seconds. */
export function time(seconds) {
  if (!seconds) return "–";
  const d = new Date(seconds * 1000);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export const STATE_LABEL = {
  requested: "requested",
  priced: "priced",
  escrowed: "escrowed",
  notified: "supplier notified",
  confirmed: "delivery confirmed",
  released: "released",
  paid_out: "paid out",
  payout_failed: "payout failed",
  rejected: "rejected",
  expired: "expired, refunded",
};

export function stateBadge(state) {
  const cls = ["released", "paid_out"].includes(state) ? "ok" : ["rejected", "payout_failed", "expired"].includes(state) ? "bad" : "wait";
  return h("span", { class: `badge ${cls}` }, STATE_LABEL[state] || state);
}

export const simBadge = () => h("span", { class: "badge sim", title: "Sent by tools/simulate: software key instead of the SE050, no LoRa radio" }, "simulated");

let catalog = null;
export async function loadCatalog() {
  if (!catalog) catalog = await api("/api/catalog");
  return catalog;
}
export function itemsText(items) {
  const byId = Object.fromEntries((catalog?.items || []).map((i) => [i.itemId, i]));
  return items.map((i) => `${i.quantity} × ${byId[i.itemId]?.name || `item ${i.itemId}`}`).join(", ");
}

/** Calls fn now and every ms while the tab is visible. */
export function poll(fn, ms) {
  let timer;
  const run = async () => {
    clearTimeout(timer);
    try { await fn(); } catch (e) { console.error(e); }
    timer = setTimeout(run, ms);
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) run(); });
  run();
}

/** Operator token for actions that need it. Kept for this browser tab only. */
export const operatorToken = {
  get: () => sessionStorage.getItem("stebritra-operator-token") || "",
  set: (v) => (v ? sessionStorage.setItem("stebritra-operator-token", v) : sessionStorage.removeItem("stebritra-operator-token")),
};
