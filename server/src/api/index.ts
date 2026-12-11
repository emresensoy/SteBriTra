// HTTP API: TTN webhook, read endpoints for the live view, supplier and gateway actions.

import crypto from "node:crypto";
import path from "node:path";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Db } from "../db.ts";
import type { GatewayRegistry } from "../gateway-registry/index.ts";
import type { OrderService } from "../orders/service.ts";
import { supplierShare } from "../orders/service.ts";
import type { OrderRow, OrderStore } from "../orders/store.ts";
import type { QrSales } from "../sales/qr.ts";
import type { WalletPort } from "../orders/wallet.ts";
import { CATALOG, formatUsdc, SUPPLIER_NAMES, type Rate } from "../pricing/index.ts";
import { parseUplink, SIMULATED_HEADER, webhookAuthorized } from "../ttn/index.ts";

export interface ApiDeps {
  db: Db;
  store: OrderStore;
  registry: GatewayRegistry;
  service: OrderService;
  qrSales: QrSales;
  wallet: WalletPort;
  rate: { peek(): Rate | undefined };
  webhookSecret: string;
  adminToken: string;
  explorer: string;
  info: Record<string, unknown>;
  payoutAddress: string;
  serviceProvider: string;
  offrampBackend: string;
}

const WEB_ROOT = path.resolve(import.meta.dirname, "../../../web");

const tx = (explorer: string, hash: string | null) => (hash ? `${explorer}/tx/${hash}` : null);

function orderView(d: ApiDeps, o: OrderRow, withEvents = false) {
  const received = o.received_stroops ? BigInt(o.received_stroops) : null;
  return {
    id: o.id,
    orderRef: o.order_ref,
    deviceId: o.device_id,
    supplierId: o.supplier_id,
    supplier: SUPPLIER_NAMES[o.supplier_id] ?? `supplier ${o.supplier_id}`,
    items: JSON.parse(o.items),
    simulated: o.simulated === 1,
    state: o.state,
    totalTry: o.total_try,
    usdPerTry: o.usd_per_try,
    amountUsdc: o.amount_stroops ? formatUsdc(BigInt(o.amount_stroops)) : null,
    receivedBySplitterUsdc: received !== null ? formatUsdc(received) : null,
    supplierShareUsdc: received !== null ? formatUsdc(supplierShare(received)) : null,
    escrow: o.escrow_id ? { id: o.escrow_id, url: `${d.explorer}/contract/${o.escrow_id}` } : null,
    orderGateway: o.order_gateway,
    orderGatewayCredited: o.order_gateway_owner !== null,
    confirmGateway: o.confirm_gateway,
    confirmGatewayCredited: o.confirm_gateway_owner !== null,
    payoutId: o.payout_id,
    error: o.error,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
    ...(withEvents
      ? {
          events: d.store.events(o.id).map((e) => ({ state: e.state, at: e.at, detail: e.detail, tx: e.tx_hash, txUrl: tx(d.explorer, e.tx_hash) })),
        }
      : {}),
  };
}

function requireAdmin(req: FastifyRequest, token: string): void {
  const h = req.headers.authorization ?? "";
  const a = Buffer.from(h);
  const b = Buffer.from(`Bearer ${token}`);
  if (!token || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
  }
}

export async function buildApi(d: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  await app.register(cors, { origin: true, methods: ["GET", "POST"] });
  // Web app (web/live, web/supplier, web/gateways): static files, same origin as the API.
  await app.register(fastifyStatic, { root: WEB_ROOT, prefix: "/", redirect: true });

  // ---- TTN webhook (also used by tools/simulate, which marks its requests as simulated)
  app.post("/ttn/uplink", async (req, reply) => {
    if (!webhookAuthorized(req.headers.authorization, d.webhookSecret)) return reply.code(401).send({ error: "unauthorized" });
    const simulated = req.headers[SIMULATED_HEADER] === "1";
    const up = parseUplink(req.body, simulated);
    if (!up) return reply.code(202).send({ accepted: false, reason: "not a data uplink" });
    // TTN expects a quick answer; processing continues in the background unless ?wait=1.
    const done = d.service.submit(up);
    if ((req.query as Record<string, string>).wait === "1") return reply.send(await done);
    done.catch(() => undefined);
    return reply.code(202).send({ accepted: true });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/status", async () => {
    const [device, spent, walletBalance] = await Promise.all([
      d.wallet.device().catch(() => null),
      d.wallet.spentToday().catch(() => null),
      d.wallet.balance(String(d.info.machineWallet)).catch(() => null),
    ]);
    const rate = d.rate.peek();
    return {
      ...d.info,
      rate: rate ? { usdPerTry: rate.usdPerTry, tryPerUsd: 1 / rate.usdPerTry, timestamp: rate.timestamp, source: rate.source } : null,
      machineWalletBalanceUsdc: walletBalance !== null ? formatUsdc(walletBalance) : null,
      spentTodayUsdc: spent !== null ? formatUsdc(spent) : null,
      device: device ? { deviceId: device.deviceId, lastCounter: device.lastCounter, publicKey: device.publicKey.toString("hex") } : null,
      offrampBackend: d.offrampBackend,
    };
  });

  app.get("/api/catalog", async () => ({ items: CATALOG, suppliers: SUPPLIER_NAMES }));

  app.get("/api/orders", async () => ({ orders: d.store.list(200).map((o) => orderView(d, o)) }));

  app.get("/api/orders/:id", async (req, reply) => {
    const o = d.store.get(Number((req.params as { id: string }).id));
    if (!o) return reply.code(404).send({ error: "not found" });
    return orderView(d, o, true);
  });

  // ---- supplier panel
  app.get("/api/suppliers/:supplierId", async (req, reply) => {
    const supplierId = Number((req.params as { supplierId: string }).supplierId);
    if (!SUPPLIER_NAMES[supplierId]) return reply.code(404).send({ error: "unknown supplier" });
    const payee = await d.wallet.payee(supplierId).catch(() => null);
    const balance = payee ? await d.wallet.balance(payee).catch(() => null) : null;
    const orders = d.store.list(500).filter((o) => o.supplier_id === supplierId);
    const payouts =
      supplierId === 1
        ? (d.db.prepare("SELECT * FROM payouts ORDER BY id DESC LIMIT 50").all() as Array<Record<string, unknown>>).map((p) => ({
            ...p,
            usdc: p.usdc_stroops ? formatUsdc(BigInt(String(p.usdc_stroops))) : null,
            txUrl: tx(d.explorer, (p.tx_hash as string) ?? null),
          }))
        : [];
    const unpaid = orders
      .filter((o) => ["released", "payout_failed"].includes(o.state))
      .reduce((s, o) => s + supplierShare(BigInt(o.received_stroops ?? "0")), 0n);
    return {
      supplierId,
      name: SUPPLIER_NAMES[supplierId],
      payee,
      payeeBalanceUsdc: balance !== null ? formatUsdc(balance) : null,
      unpaidUsdc: supplierId === 1 ? formatUsdc(unpaid) : null,
      orders: orders.map((o) => orderView(d, o)),
      payouts,
    };
  });

  app.post("/api/suppliers/1/payout", async (req) => {
    requireAdmin(req, d.adminToken);
    return d.service.payoutCoffeeSupplier();
  });

  // ---- QR sales at the machine (customer pays from a wallet)
  // The card's QR code holds HTTPS://STEBRITRA.COM/B/<device id>/<token> (upper case: compact QR).
  app.get("/B/:device/:token", async (req, reply) => {
    const { device, token } = req.params as { device: string; token: string };
    if (!/^\d{1,10}$/.test(device) || !/^[0-9A-Fa-f]{8}$/.test(token)) return reply.code(404).send({ error: "not found" });
    return reply.redirect(`/buy/?m=${device}&t=${token.toUpperCase()}`, 302);
  });

  app.post("/api/sales", async (req, reply) => {
    const { deviceId, token } = (req.body ?? {}) as { deviceId?: unknown; token?: unknown };
    const r = await d.qrSales.quote(deviceId, token);
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    return r.sale;
  });

  app.get("/api/sales/:id", async (req, reply) => {
    const s = d.qrSales.get(Number((req.params as { id: string }).id));
    if (!s) return reply.code(404).send({ error: "not found" });
    return d.qrSales.view(s);
  });

  // ---- gateways
  app.get("/api/gateways", async () => {
    const rows = d.registry.list();
    const orders = d.store.list(1000).filter((o) => o.received_stroops);
    return {
      gateways: rows.map((g) => {
        let total = 0n;
        const history: Array<{ orderId: number; packet: string; usdc: string }> = [];
        for (const o of orders) {
          const share = (BigInt(o.received_stroops!) * 100n) / 9700n;
          if (o.order_gateway === g.gateway_id && o.order_gateway_owner === g.owner_address) {
            total += share;
            history.push({ orderId: o.id, packet: "order", usdc: formatUsdc(share) });
          }
          if (o.confirm_gateway === g.gateway_id && o.confirm_gateway_owner === g.owner_address) {
            total += share;
            history.push({ orderId: o.id, packet: "confirmation", usdc: formatUsdc(share) });
          }
        }
        return { gatewayId: g.gateway_id, owner: g.owner_address, registeredAt: g.created_at, earnedUsdc: formatUsdc(total), history };
      }),
    };
  });

  app.post("/api/gateways", async (req, reply) => {
    const { gatewayId, owner } = (req.body ?? {}) as { gatewayId?: string; owner?: string };
    if (!gatewayId || !owner) return reply.code(400).send({ error: "gatewayId and owner are required" });
    // New registrations are open; changing an existing owner needs the admin token.
    if (d.registry.ownerOf(gatewayId)) requireAdmin(req, d.adminToken);
    try {
      d.registry.register(gatewayId, owner);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    return { gatewayId, owner };
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    reply.code(err.statusCode ?? 500).send({ error: err.message });
  });
  return app;
}
