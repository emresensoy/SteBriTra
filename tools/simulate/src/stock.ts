// Stock rules of the machine role (ARCHITECTURE.md section 6.2). Reference implementation for
// firmware/components/stock; tests check the expected demo sequence.

export interface StockItem {
  itemId: number;
  name: string;
  supplierId: number;
  /** Amount used by one sale (portions, pieces, ml; cleaning: +1 on the counter). */
  perSale: number;
  /** Full stock; null for the cleaning counter. */
  full: number | null;
  /** Order when stock <= threshold (cleaning: counter >= threshold). */
  threshold: number;
  /** Stock added by one ordered unit. */
  perUnit: number;
  /** Units per order. */
  orderQuantity: number;
  counter?: true;
}

export const ITEMS: StockItem[] = [
  { itemId: 1, name: "coffee", supplierId: 1, perSale: 1, full: 20, threshold: 10, perUnit: 10, orderQuantity: 1 },
  { itemId: 2, name: "cups", supplierId: 2, perSale: 1, full: 20, threshold: 10, perUnit: 10, orderQuantity: 1 },
  { itemId: 3, name: "milk", supplierId: 2, perSale: 100, full: 2000, threshold: 1000, perUnit: 1000, orderQuantity: 1 },
  { itemId: 4, name: "water", supplierId: 2, perSale: 150, full: 4000, threshold: 2000, perUnit: 2000, orderQuantity: 1 },
  { itemId: 5, name: "cleaning", supplierId: 2, perSale: 1, full: null, threshold: 20, perUnit: 0, orderQuantity: 1, counter: true },
];

export interface OpenOrder {
  orderRef: number;
  supplierId: number;
  items: Array<{ itemId: number; quantity: number }>;
}

export interface MachineState {
  /** Stock per item id; for cleaning, the sales since the last service. */
  stock: Record<number, number>;
  sales: number;
  open: OpenOrder[];
}

export function initialState(): MachineState {
  const stock: Record<number, number> = {};
  for (const it of ITEMS) stock[it.itemId] = it.counter ? 0 : it.full!;
  return { stock, sales: 0, open: [] };
}

const itemOf = (id: number): StockItem => ITEMS.find((i) => i.itemId === id)!;

function needsOrder(it: StockItem, level: number): boolean {
  return it.counter ? level >= it.threshold : level <= it.threshold;
}

/** One sale. Returns false (and changes nothing) if any item cannot cover the sale. */
export function sell(s: MachineState): boolean {
  for (const it of ITEMS) if (!it.counter && (s.stock[it.itemId] ?? 0) < it.perSale) return false;
  for (const it of ITEMS) s.stock[it.itemId] = (s.stock[it.itemId] ?? 0) + (it.counter ? 1 : -it.perSale);
  s.sales++;
  return true;
}

/** Orders to place now: items at threshold without an open order, grouped per supplier. */
export function pendingOrders(s: MachineState): Array<Omit<OpenOrder, "orderRef">> {
  const ordered = new Set(s.open.flatMap((o) => o.items.map((i) => i.itemId)));
  const bySupplier = new Map<number, Array<{ itemId: number; quantity: number }>>();
  for (const it of ITEMS) {
    if (ordered.has(it.itemId) || !needsOrder(it, s.stock[it.itemId] ?? 0)) continue;
    const list = bySupplier.get(it.supplierId) ?? [];
    list.push({ itemId: it.itemId, quantity: it.orderQuantity });
    bySupplier.set(it.supplierId, list);
  }
  return [...bySupplier.entries()].map(([supplierId, items]) => ({ supplierId, items }));
}

/** Delivery confirmed: stock rises by the ordered quantity; the cleaning counter returns to zero. */
export function deliver(s: MachineState, orderRefs: number[]): void {
  for (const ref of orderRefs) {
    const o = s.open.find((x) => x.orderRef === ref);
    if (!o) continue;
    for (const line of o.items) {
      const it = itemOf(line.itemId);
      s.stock[it.itemId] = it.counter ? 0 : (s.stock[it.itemId] ?? 0) + line.quantity * it.perUnit;
    }
    s.open = s.open.filter((x) => x.orderRef !== ref);
  }
}
