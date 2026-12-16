// SteBriTra server entry point.

import { buildApi } from "./api/index.ts";
import { Chain, sc } from "./chain/index.ts";
import { config } from "./config/index.ts";
import { openDb } from "./db.ts";
import { TrustlessWorkEscrow } from "./escrow/index.ts";
import { GatewayRegistry } from "./gateway-registry/index.ts";
import { GaianOffRamp } from "./offramp/gaian.ts";
import { MockOffRamp, type OffRamp } from "./offramp/index.ts";
import { OrderService } from "./orders/service.ts";
import { OrderStore } from "./orders/store.ts";
import { ChainWallet } from "./orders/wallet.ts";
import { STROOPS_PER_USDC } from "./pricing/index.ts";
import { ReflectorRate } from "./pricing/reflector.ts";
import { TtnDownlink } from "./ttn/index.ts";
import { PaidSales } from "./sales/qr.ts";
import { TransferWatcher } from "./sales/watcher.ts";
import { Horizon } from "@stellar/stellar-sdk";
import { Fystack } from "./custody/fystack.ts";
import { AccountSource, FystackSource, type PayoutSource } from "./offramp/sources.ts";

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

async function main(): Promise<void> {
  const db = openDb(config.dbFile);
  const store = new OrderStore(db);
  const registry = new GatewayRegistry(db);
  registry.seed(config.gatewaySeed);

  const chain = new Chain(config.stellar.rpcUrl, config.stellar.feePayerSecret);
  const wallet = new ChainWallet(chain, config.contracts.machineWallet, config.stellar.usdcContractId);
  const escrow = new TrustlessWorkEscrow(
    {
      apiUrl: config.tw.apiUrl,
      apiKey: config.tw.apiKey,
      platformFee: config.tw.platformFee,
      machineWallet: config.contracts.machineWallet,
      splitter: config.contracts.splitter,
      platform: config.accounts.platform,
      usdcIssuer: config.stellar.usdcIssuer,
      twFeeAddress: config.contracts.twFeeAddress,
    },
    chain,
  );
  // Payout sources: the coffee payee in the wallet contract decides which one pays a Gaian payout.
  const horizon = new Horizon.Server(config.stellar.horizonUrl);
  const sources: PayoutSource[] = [new AccountSource(config.accounts.payoutSecret, horizon)];
  if (config.fystack.walletId && config.fystack.supplierAddress) {
    const fystack = new Fystack(config.fystack);
    const usdc = await fystack
      .assets()
      .then((a) => a.find((x) => x.symbol === "USDC" && x.network === "STELLAR_TESTNET" && x.optInStatus === "active"))
      .catch((e) => (log("Fystack unavailable", { error: (e as Error).message }), undefined));
    if (usdc) sources.push(new FystackSource(fystack, config.fystack.supplierAddress, usdc.assetId));
    else log("WARNING: the Fystack supplier wallet has no active USDC; payouts from it are disabled");
  }
  const offramp: OffRamp =
    config.offramp.backend === "gaian"
      ? new GaianOffRamp(
          { ...config.offramp.gaian, usdcIssuer: config.stellar.usdcIssuer, horizonUrl: config.stellar.horizonUrl },
          sources,
        )
      : new MockOffRamp();
  log("payout sources", { sources: sources.map((s) => `${s.name} ${s.address}`) });
  if (offramp.name === "mock") log("WARNING: OFFRAMP_BACKEND=mock, payouts move no money");

  const rate = new ReflectorRate(config.reflector.rpcUrl, config.reflector.contract, config.reflector.maxAgeSeconds);
  await rate.refresh().then(
    (r) => log("rate", { usdPerTry: r.usdPerTry, tryPerUsd: +(1 / r.usdPerTry).toFixed(4), at: new Date(r.timestamp * 1000).toISOString() }),
    (e) => log("rate unavailable", { error: (e as Error).message }),
  );
  setInterval(() => void rate.refresh().catch(() => undefined), 5 * 60 * 1000).unref();

  const downlinks = new TtnDownlink({ host: config.ttn.host, appId: config.ttn.appId, apiKey: config.ttn.apiKey, fPort: config.ttn.downlinkPort });
  const walletConfig = await chain.read<{ per_order_limit: bigint; daily_limit: bigint; order_timeout: bigint }>(config.contracts.machineWallet, "config");
  const service = new OrderService({
    db,
    store,
    registry,
    wallet,
    escrow,
    rate,
    downlinks,
    offramp,
    perOrderLimit: BigInt(walletConfig.per_order_limit),
    orderTimeoutSeconds: Number(walletConfig.order_timeout),
    machineDevice: config.ttn.machineDevice,
    supplierDevices: config.ttn.supplierDevices,
    uplinkPort: config.ttn.uplinkPort,
    log,
  });

  const paidSales = new PaidSales({
    db,
    downlinks,
    machineDevice: config.ttn.machineDevice,
    log,
    split: {
      splitSale: (gatewayOwner) => chain.invoke(config.contracts.machineWallet, "split_sale", sc.optAddress(gatewayOwner)).then((r) => r.hash),
      servingGateway: () => service.machineGateway,
    },
  });
  // Customer payments: USDC transfers to the machine wallet, checked every 5 s.
  const payments = new TransferWatcher(chain.server, config.stellar.usdcContractId, config.contracts.machineWallet, (p) => paidSales.onPayment(p));
  let watching = false;
  setInterval(() => {
    if (watching) return;
    watching = true;
    payments
      .tick()
      .then(() => paidSales.sendPaid())
      .then(() => paidSales.settleSplits())
      .catch((e) => log("payment watcher failed", { error: (e as Error).message }))
      .finally(() => (watching = false));
  }, 5000).unref();

  const app = await buildApi({
    db,
    store,
    registry,
    service,
    paidSales,
    wallet,
    rate,
    webhookSecret: config.ttn.webhookSecret,
    adminToken: config.adminToken,
    explorer: config.stellar.explorer,
    serviceProvider: config.accounts.serviceProvider,
    offrampBackend: offramp.name,
    info: {
      network: config.stellar.network,
      machineWallet: config.contracts.machineWallet,
      splitter: config.contracts.splitter,
      usdc: config.stellar.usdcContractId,
      escrowBackend: escrow.name,
      perOrderLimitUsdc: Number(BigInt(walletConfig.per_order_limit) / STROOPS_PER_USDC),
      dailyLimitUsdc: Number(BigInt(walletConfig.daily_limit) / STROOPS_PER_USDC),
      orderTimeoutSeconds: Number(walletConfig.order_timeout),
      explorer: config.stellar.explorer,
    },
  });

  setInterval(() => void service.maintain().catch((e) => log("maintain failed", { error: (e as Error).message })), config.expiryCheckMs).unref();
  await app.listen({ port: config.port, host: config.host });
  log("listening", { host: config.host, port: config.port });
}

main().catch((e) => {
  console.error("server failed:", (e as Error).message);
  process.exit(1);
});
