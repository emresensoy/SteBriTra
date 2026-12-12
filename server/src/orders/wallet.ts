// Machine wallet contract access (contracts/machine-wallet). The interface lets tests use a fake.

import { Chain, sc, type TxResult } from "../chain/index.ts";

export interface DeviceInfo {
  publicKey: Buffer;
  deviceId: number;
  lastCounter: number;
}

export interface WalletPort {
  device(): Promise<DeviceInfo>;
  /** The supplier's registered card, or null when that supplier has none. */
  supplierDevice(supplierId: number): Promise<DeviceInfo | null>;
  acceptOrders(message: Buffer, signature: Buffer): Promise<string>;
  payee(supplierId: number): Promise<string | null>;
  placeOrder(message: Buffer, signature: Buffer, amountStroops: bigint, escrowId: string): Promise<string>;
  confirmDelivery(message: Buffer, signature: Buffer): Promise<{ hash: string; orderRefs: number[] }>;
  release(
    orderRef: number,
    orderGatewayOwner: string | null,
    acceptGatewayOwner: string | null,
    confirmGatewayOwner: string | null,
  ): Promise<{ hash: string; received: bigint }>;
  expire(orderRef: number): Promise<string>;
  spentToday(): Promise<bigint>;
  balance(address: string): Promise<bigint>;
}

export class ChainWallet implements WalletPort {
  constructor(
    private chain: Chain,
    private walletId: string,
    private usdcContractId: string,
  ) {}

  async device(): Promise<DeviceInfo> {
    const d = await this.chain.read<{ public_key: Buffer; device_id: number; last_counter: number }>(this.walletId, "device");
    return { publicKey: Buffer.from(d.public_key), deviceId: Number(d.device_id), lastCounter: Number(d.last_counter) };
  }

  async supplierDevice(supplierId: number): Promise<DeviceInfo | null> {
    const d = await this.chain.read<{ public_key: Buffer; device_id: number; last_counter: number } | undefined>(
      this.walletId,
      "supplier_device",
      sc.u32(supplierId),
    );
    return d ? { publicKey: Buffer.from(d.public_key), deviceId: Number(d.device_id), lastCounter: Number(d.last_counter) } : null;
  }

  async acceptOrders(message: Buffer, signature: Buffer): Promise<string> {
    return (await this.chain.invoke(this.walletId, "accept_orders", sc.bytes(message), sc.bytes(signature))).hash;
  }

  async payee(supplierId: number): Promise<string | null> {
    return (await this.chain.read<string | undefined>(this.walletId, "payee", sc.u32(supplierId))) ?? null;
  }

  async placeOrder(message: Buffer, signature: Buffer, amountStroops: bigint, escrowId: string): Promise<string> {
    const r = await this.chain.invoke(this.walletId, "place_order", sc.bytes(message), sc.bytes(signature), sc.i128(amountStroops), sc.address(escrowId));
    return r.hash;
  }

  async confirmDelivery(message: Buffer, signature: Buffer): Promise<{ hash: string; orderRefs: number[] }> {
    const r: TxResult<number[]> = await this.chain.invoke(this.walletId, "confirm_delivery", sc.bytes(message), sc.bytes(signature), sc.none());
    return { hash: r.hash, orderRefs: (r.value ?? []).map(Number) };
  }

  async release(orderRef: number, orderGatewayOwner: string | null, acceptGatewayOwner: string | null, confirmGatewayOwner: string | null) {
    const r = await this.chain.invoke<bigint>(
      this.walletId,
      "release",
      sc.u32(orderRef),
      sc.optAddress(orderGatewayOwner),
      sc.optAddress(acceptGatewayOwner),
      sc.optAddress(confirmGatewayOwner),
    );
    return { hash: r.hash, received: BigInt(r.value ?? 0) };
  }

  async expire(orderRef: number): Promise<string> {
    return (await this.chain.invoke(this.walletId, "expire", sc.u32(orderRef))).hash;
  }

  async spentToday(): Promise<bigint> {
    return BigInt(await this.chain.read<bigint>(this.walletId, "spent_today"));
  }

  async balance(address: string): Promise<bigint> {
    return BigInt(await this.chain.read<bigint>(this.usdcContractId, "balance", sc.address(address)));
  }
}
