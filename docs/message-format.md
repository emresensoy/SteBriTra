# LoRa message format

Version 1. All integers are big-endian. Item quantities are in order units (packs, litres, services), never prices.

## Signed uplinks (Card A, machine)

An uplink is `message || signature`.
`signature` is 64 bytes: `r || s` of an ECDSA P-256 signature over `SHA-256(message)`, made by the card's SE050 key. `s` must be in low form (`s <= n/2`); the firmware normalises it before sending. The Soroban host rejects high-S signatures.

The card signs only messages that it builds itself.

### Header (10 bytes)

| Offset | Size | Field | Value |
|---|---|---|---|
| 0 | 1 | version | `0x01` |
| 1 | 1 | type | `0x01` order, `0x02` delivery confirmation |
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

Signed uplinks must use SF7 to SF9 (EU868).

## LoRaWAN ports

| Port | Direction | Content |
|---|---|---|
| 1 | Uplink, Card A | Signed order or delivery confirmation |
| 2 | Downlink | Order notice, payment notice, acknowledgement |
| 3 | Uplink, all cards | Heartbeat: one byte `0x01`. Lets TTN deliver queued Class A downlinks; the server takes no action. |

## Identifiers

| supplier_id | Supplier |
|---|---|
| 1 | Coffee supplier (Card B, Vietnam) |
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
| `0x83` | Acknowledgement (to Card A) | order_ref u32, result u8 (`0` accepted, `1` rejected, `2` released, `3` expired) |
| `0x84` | Sale request (to Card A) | token u32: the token of the QR code the customer scanned |

Sale request: the machine's QR code holds `HTTPS://STEBRITRA.COM/B/<device_id>/<token>` (token as 8 upper-case hex
digits; upper case keeps the QR code in alphanumeric mode, version 2). The card records one sale only if the token is
the one on its display, then draws a new random token. Example: `01 84 1A 2B 3C 4D`.

Card A runs Class C, so the server's downlinks reach it within seconds. The supplier cards are Class A.
