# LoRa message format

Version 1. All integers are big-endian. Item quantities are in order units (packs, litres, services), never prices.

## Signed uplinks (Card A machine, Card B supplier)

An uplink is `message || signature`.
`signature` is 64 bytes: `r || s` of an ECDSA P-256 signature over `SHA-256(message)`, made by the card's SE050 key. `s` must be in low form (`s <= n/2`); the firmware normalises it before sending. The Soroban host rejects high-S signatures.

The card signs only messages that it builds itself.

### Header (10 bytes)

| Offset | Size | Field | Value |
|---|---|---|---|
| 0 | 1 | version | `0x01` |
| 1 | 1 | type | `0x01` order, `0x02` delivery confirmation (Card A); `0x03` supplier acceptance (supplier card) |
| 2 | 4 | device_id | Set at provisioning, stored in the wallet contract |
| 6 | 4 | counter | Strictly increasing per device; stored in NVS |

### Order (`type = 0x01`)

| Offset | Size | Field |
|---|---|---|
| 10 | 1 | supplier_id |
| 11 | 1 | item count `n` (1 to 8) |
| 12 | 2 × n | `n` pairs of (item_id u8, quantity u8) |

The order reference is the order's `counter`.

Example: coffee order, 1 pack. `12 + 2 = 14` bytes, `78` bytes with the signature.
Largest Card C order in the demo (cups + milk): `16` bytes, `80` bytes with the signature.

### Delivery confirmation (`type = 0x02`)

| Offset | Size | Field |
|---|---|---|
| 10 | 1 | order count `n` (1 to 8) |
| 11 | 4 × n | `n` order references (the `counter` of each confirmed order) |

One long press confirms every open order in one message. Four open orders: `27` bytes, `91` bytes with the signature.

### Supplier acceptance (`type = 0x03`)

Sent by a supplier card (Card B, device id 176) with its own SE050 key and its own counter.

| Offset | Size | Field |
|---|---|---|
| 10 | 1 | supplier_id |
| 11 | 1 | order count `n` (1 to 8) |
| 12 | 4 × n | `n` order references (Card A's counter of each order) |

The card builds it itself, automatically, when an order notice arrives: it accepts every noticed, unpaid order that has
no acknowledgement yet, and sends it at its next poll instead of a heartbeat. Without acknowledgement `4` it sends a new
acceptance (new counter) every 2 minutes. The wallet contract records the acceptance after checking the signature, the
counter, that each order belongs to this supplier and is escrowed or confirmed. A supplier whose card is registered in
the wallet (`set_supplier_device`) gets no release without it. One order: `16` bytes, `80` bytes with the signature.

Signed uplinks must use SF7 to SF9 (EU868).

## LoRaWAN ports

| Port | Direction | Content |
|---|---|---|
| 1 | Uplink, Card A / supplier card | Signed order or delivery confirmation / signed supplier acceptance |
| 2 | Downlink | Order notice, payment notice, acknowledgement |
| 3 | Uplink, all cards | Heartbeat: one byte `0x01`. Lets TTN deliver queued Class A downlinks; the server takes no action. |

## Identifiers

| supplier_id | Supplier |
|---|---|
| 1 | Coffee supplier (Card B, Vietnam; card device id 176 in the wallet contract) |
| 2 | Service provider (Card C) |

| item_id | Item | Supplier | Order unit |
|---|---|---|---|
| 1 | Coffee | 1 | 10 portions |
| 2 | Cups | 2 | 10 pieces |
| 3 | Milk | 2 | 1 litre |
| 4 | Water | 2 | 2 litres |
| 5 | Cleaning | 2 | 1 service |

## Unsigned downlinks (server to card)

Downlinks carry no money authority; cards only display them.

| type | Message | Body after `version, type` |
|---|---|---|
| `0x81` | Order notice (to Card B or C) | order_ref u32, amount u32 (USDC, 7 decimals), n u8, n × (item_id u8, quantity u8) |
| `0x82` | Payment notice (to Card B or C) | order_ref u32, amount u32 (USDC, 7 decimals) |
| `0x83` | Acknowledgement (to Card A; result `4` to a supplier card) | order_ref u32, result u8 (`0` accepted, `1` rejected, `2` released, `3` expired, `4` supplier acceptance recorded) |
| `0x84` | Sale request (to Card A) | sale_id u32: the server's id of a paid sale |

Sale request: the machine's QR code holds the machine wallet address (alphanumeric mode, version 3). Each payment of
exactly 2 USDC (one cup) to it is one sale; the server sends its sale id. The card records one sale per sale id (a repeated id
is ignored). Example, sale 1: `01 84 00 00 00 01`.

Card A and Card B run Class C, so the server's downlinks reach them within seconds. Card C's TTN device is still
Class A (it is not connected yet): its downlinks wait for its next uplink.

Downlinks are unconfirmed and can be lost. Card A sends an order again (the same message, signed again) when it has no
acknowledgement after 2 minutes, every 2 minutes. The server answers a repeated order with the acknowledgement of
the order's current state (`0` escrowed or notified, `2` released, `1` rejected, `3` expired; nothing while it is
still being processed), at most once a minute per order. A repeated order never creates a second escrow.
