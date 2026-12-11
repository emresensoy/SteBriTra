// LoRa message encoding and decoding. Byte layout: docs/message-format.md.
// Shared by the server and tools/simulate. Mirrors firmware/components/protocol.

export const VERSION = 1;
export const TYPE_ORDER = 0x01;
export const TYPE_CONFIRM = 0x02;
export const TYPE_ACCEPT = 0x03;
export const TYPE_ORDER_NOTICE = 0x81;
export const TYPE_PAYMENT_NOTICE = 0x82;
export const TYPE_ACK = 0x83;
export const TYPE_SALE = 0x84;
export const SIGNATURE_LEN = 64;
const HEADER_LEN = 10;
const MAX_ENTRIES = 8;

export const SUPPLIER = { COFFEE: 1, SERVICE: 2 } as const;
export const ITEM = { COFFEE: 1, CUPS: 2, MILK: 3, WATER: 4, CLEANING: 5 } as const;

export enum AckResult {
  Accepted = 0,
  Rejected = 1,
  Released = 2,
  Expired = 3,
  /** To a supplier card: its signed acceptance of the order is recorded on-chain. */
  SupplierAccepted = 4,
}

export interface Item {
  itemId: number;
  quantity: number;
}

export interface OrderMessage {
  type: typeof TYPE_ORDER;
  deviceId: number;
  counter: number;
  supplierId: number;
  items: Item[];
}

export interface ConfirmMessage {
  type: typeof TYPE_CONFIRM;
  deviceId: number;
  counter: number;
  orderRefs: number[];
}

/** A supplier card accepts orders of its supplier (signed with its SE050 key). */
export interface AcceptMessage {
  type: typeof TYPE_ACCEPT;
  deviceId: number;
  counter: number;
  supplierId: number;
  orderRefs: number[];
}

export type DeviceMessage = OrderMessage | ConfirmMessage | AcceptMessage;

export interface SignedUplink {
  message: Buffer;
  signature: Buffer;
  decoded: DeviceMessage;
}

export class ProtocolError extends Error {}

function header(type: number, deviceId: number, counter: number): Buffer {
  const b = Buffer.alloc(HEADER_LEN);
  b[0] = VERSION;
  b[1] = type;
  b.writeUInt32BE(deviceId, 2);
  b.writeUInt32BE(counter, 6);
  return b;
}

export function encodeOrder(m: Omit<OrderMessage, "type">): Buffer {
  if (m.items.length < 1 || m.items.length > MAX_ENTRIES) throw new ProtocolError("order: 1 to 8 items");
  const body = Buffer.alloc(2 + 2 * m.items.length);
  body[0] = m.supplierId;
  body[1] = m.items.length;
  m.items.forEach((it, i) => {
    body[2 + 2 * i] = it.itemId;
    body[3 + 2 * i] = it.quantity;
  });
  return Buffer.concat([header(TYPE_ORDER, m.deviceId, m.counter), body]);
}

export function encodeConfirm(m: Omit<ConfirmMessage, "type">): Buffer {
  if (m.orderRefs.length < 1 || m.orderRefs.length > MAX_ENTRIES) throw new ProtocolError("confirm: 1 to 8 orders");
  const body = Buffer.alloc(1 + 4 * m.orderRefs.length);
  body[0] = m.orderRefs.length;
  m.orderRefs.forEach((r, i) => body.writeUInt32BE(r, 1 + 4 * i));
  return Buffer.concat([header(TYPE_CONFIRM, m.deviceId, m.counter), body]);
}

export function encodeAccept(m: Omit<AcceptMessage, "type">): Buffer {
  if (m.orderRefs.length < 1 || m.orderRefs.length > MAX_ENTRIES) throw new ProtocolError("accept: 1 to 8 orders");
  const body = Buffer.alloc(2 + 4 * m.orderRefs.length);
  body[0] = m.supplierId;
  body[1] = m.orderRefs.length;
  m.orderRefs.forEach((r, i) => body.writeUInt32BE(r, 2 + 4 * i));
  return Buffer.concat([header(TYPE_ACCEPT, m.deviceId, m.counter), body]);
}

/** Decodes a device message (without signature). Applies the same checks as the wallet contract. */
export function decodeMessage(m: Buffer): DeviceMessage {
  if (m.length < HEADER_LEN || m[0] !== VERSION) throw new ProtocolError("bad header");
  const type = m[1];
  const deviceId = m.readUInt32BE(2);
  const counter = m.readUInt32BE(6);
  if (type === TYPE_ORDER) {
    const supplierId = m[HEADER_LEN];
    const n = m[HEADER_LEN + 1];
    if (supplierId === undefined || n === undefined || n < 1 || n > MAX_ENTRIES || m.length !== HEADER_LEN + 2 + 2 * n) {
      throw new ProtocolError("bad order body");
    }
    const items: Item[] = [];
    for (let i = 0; i < n; i++) {
      const itemId = m[HEADER_LEN + 2 + 2 * i]!;
      const quantity = m[HEADER_LEN + 3 + 2 * i]!;
      if (quantity === 0) throw new ProtocolError("zero quantity");
      items.push({ itemId, quantity });
    }
    return { type: TYPE_ORDER, deviceId, counter, supplierId, items };
  }
  if (type === TYPE_CONFIRM) {
    const n = m[HEADER_LEN];
    if (n === undefined || n < 1 || n > MAX_ENTRIES || m.length !== HEADER_LEN + 1 + 4 * n) {
      throw new ProtocolError("bad confirmation body");
    }
    const orderRefs: number[] = [];
    for (let i = 0; i < n; i++) orderRefs.push(m.readUInt32BE(HEADER_LEN + 1 + 4 * i));
    if (new Set(orderRefs).size !== orderRefs.length) throw new ProtocolError("duplicate order reference");
    return { type: TYPE_CONFIRM, deviceId, counter, orderRefs };
  }
  if (type === TYPE_ACCEPT) {
    const supplierId = m[HEADER_LEN];
    const n = m[HEADER_LEN + 1];
    if (supplierId === undefined || n === undefined || n < 1 || n > MAX_ENTRIES || m.length !== HEADER_LEN + 2 + 4 * n) {
      throw new ProtocolError("bad acceptance body");
    }
    const orderRefs: number[] = [];
    for (let i = 0; i < n; i++) orderRefs.push(m.readUInt32BE(HEADER_LEN + 2 + 4 * i));
    if (new Set(orderRefs).size !== orderRefs.length) throw new ProtocolError("duplicate order reference");
    return { type: TYPE_ACCEPT, deviceId, counter, supplierId, orderRefs };
  }
  throw new ProtocolError(`unknown message type ${type}`);
}

/** Splits an uplink payload into message and trailing 64-byte signature. */
export function decodeSignedUplink(payload: Buffer): SignedUplink {
  if (payload.length <= SIGNATURE_LEN) throw new ProtocolError("payload too short");
  const message = payload.subarray(0, payload.length - SIGNATURE_LEN);
  const signature = payload.subarray(payload.length - SIGNATURE_LEN);
  return { message, signature, decoded: decodeMessage(message) };
}

// ---- downlinks

export function encodeOrderNotice(orderRef: number, amountStroops: bigint, items: Item[]): Buffer {
  const b = Buffer.alloc(2 + 4 + 4 + 1 + 2 * items.length);
  b[0] = VERSION;
  b[1] = TYPE_ORDER_NOTICE;
  b.writeUInt32BE(orderRef, 2);
  b.writeUInt32BE(Number(amountStroops), 6);
  b[10] = items.length;
  items.forEach((it, i) => {
    b[11 + 2 * i] = it.itemId;
    b[12 + 2 * i] = it.quantity;
  });
  return b;
}

export function encodePaymentNotice(orderRef: number, amountStroops: bigint): Buffer {
  const b = Buffer.alloc(10);
  b[0] = VERSION;
  b[1] = TYPE_PAYMENT_NOTICE;
  b.writeUInt32BE(orderRef, 2);
  b.writeUInt32BE(Number(amountStroops), 6);
  return b;
}

export function encodeAck(orderRef: number, result: AckResult): Buffer {
  const b = Buffer.alloc(7);
  b[0] = VERSION;
  b[1] = TYPE_ACK;
  b.writeUInt32BE(orderRef, 2);
  b[6] = result;
  return b;
}

/** Sale request for Card A: the token of the QR code the customer scanned (the card checks it). */
export function encodeSaleRequest(token: number): Buffer {
  const b = Buffer.alloc(6);
  b[0] = VERSION;
  b[1] = TYPE_SALE;
  b.writeUInt32BE(token >>> 0, 2);
  return b;
}

// ---- P-256 helpers

const P256_N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");

/** Returns the low-S form of a 64-byte r||s signature (what the Soroban host accepts). */
export function normalizeLowS(sig: Buffer): Buffer {
  const s = BigInt("0x" + sig.subarray(32).toString("hex"));
  if (s <= P256_N / 2n) return Buffer.from(sig);
  const low = (P256_N - s).toString(16).padStart(64, "0");
  return Buffer.concat([sig.subarray(0, 32), Buffer.from(low, "hex")]);
}

export function isLowS(sig: Buffer): boolean {
  return BigInt("0x" + sig.subarray(32).toString("hex")) <= P256_N / 2n;
}
