// Price list in TRY and conversion to USDC. Prices are applied by the server; the card signs only
// quantities. The wallet contract enforces the per-order and daily limits on the result.

import { ITEM, SUPPLIER, type Item } from "../protocol/index.ts";

export interface CatalogEntry {
  itemId: number;
  name: string;
  supplierId: number;
  unit: string;
  priceTry: number;
}

export const CATALOG: CatalogEntry[] = [
  { itemId: ITEM.COFFEE, name: "Coffee", supplierId: SUPPLIER.COFFEE, unit: "10 portions", priceTry: 150 },
  { itemId: ITEM.CUPS, name: "Cups", supplierId: SUPPLIER.SERVICE, unit: "10 pieces", priceTry: 30 },
  { itemId: ITEM.MILK, name: "Milk", supplierId: SUPPLIER.SERVICE, unit: "1 litre", priceTry: 60 },
  { itemId: ITEM.WATER, name: "Water", supplierId: SUPPLIER.SERVICE, unit: "2 litres", priceTry: 20 },
  { itemId: ITEM.CLEANING, name: "Cleaning", supplierId: SUPPLIER.SERVICE, unit: "1 service", priceTry: 120 },
];

export const SUPPLIER_NAMES: Record<number, string> = {
  [SUPPLIER.COFFEE]: "Coffee supplier (Vietnam)",
  [SUPPLIER.SERVICE]: "Service provider (Türkiye)",
};

export const STROOPS_PER_USDC = 10_000_000n;
/** Escrow amounts are rounded up to whole cents so the Trustless Work API (which takes a JSON number) stores them exactly. */
const CENT = 100_000n;

export interface Rate {
  /** USD value of 1 TRY. */
  usdPerTry: number;
  /** Oracle timestamp, seconds. */
  timestamp: number;
  source: string;
}

export interface Priced {
  totalTry: number;
  amountStroops: bigint;
  lines: Array<Item & { name: string; priceTry: number }>;
}

export class PricingError extends Error {}

export function catalogEntry(itemId: number): CatalogEntry | undefined {
  return CATALOG.find((c) => c.itemId === itemId);
}

export function priceOrder(supplierId: number, items: Item[], rate: Rate, perOrderLimitStroops: bigint): Priced {
  const lines = items.map((it) => {
    const entry = catalogEntry(it.itemId);
    if (!entry) throw new PricingError(`unknown item ${it.itemId}`);
    if (entry.supplierId !== supplierId) throw new PricingError(`item ${entry.name} does not belong to supplier ${supplierId}`);
    return { ...it, name: entry.name, priceTry: entry.priceTry * it.quantity };
  });
  const totalTry = lines.reduce((s, l) => s + l.priceTry, 0);
  if (!(rate.usdPerTry > 0)) throw new PricingError("no TRY/USD rate");
  const raw = BigInt(Math.ceil(totalTry * rate.usdPerTry * Number(STROOPS_PER_USDC)));
  const amountStroops = ((raw + CENT - 1n) / CENT) * CENT;
  if (amountStroops > perOrderLimitStroops) {
    throw new PricingError(`order total ${formatUsdc(amountStroops)} USDC exceeds the per-order limit`);
  }
  return { totalTry, amountStroops, lines };
}

export function formatUsdc(stroops: bigint): string {
  const neg = stroops < 0n;
  const v = neg ? -stroops : stroops;
  const s = `${v / STROOPS_PER_USDC}.${(v % STROOPS_PER_USDC).toString().padStart(7, "0")}`;
  return neg ? `-${s}` : s;
}
