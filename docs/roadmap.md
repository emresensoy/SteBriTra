# Roadmap

What comes after the hackathon version. The current scope is in [ARCHITECTURE.md](../ARCHITECTURE.md) section 1. What you have to trust today is in [README_DETAILED.md](../README_DETAILED.md) section 6.

The order below is the planned order. Each item says why it matters and what changes.

## 1. NFC authenticity tag as delivery proof

**Why.** Today a long button press on the machine confirms the delivery. Anyone standing at the machine can press the button, and the escrow is released whether or not the right goods arrived.

**How.**

- The supplier's factory puts an NFC tag on each package. The tag holds the package serial number and a signature by the supplier's factory key over the supplier id, the item, the quantity and the serial.
- Card A reads the tag and puts the tag data into the confirmation.
- The wallet contract checks the signature against the supplier's registered public key and rejects a serial it has seen before.
- Optional: the supplier card shows the order reference when the goods are packed. This ties the tag to the order.

**What changes.**

- `confirm_delivery` already takes `proof: Option<Bytes>`; today it must be `None`.
- The contract gets a per-supplier tag key (`set_payee` grows into a supplier record) and a store of used serials.
- The message format gets a proof field; a signed tag adds about 80 bytes, so the confirmation may need two uplinks or a higher data rate.
- Card A needs an NFC reader.

## 2. Supplier custody wallet with automatic payout

**Why.** The coffee supplier's share goes to a plain payout account today. The plan in the architecture is a Fystack custody wallet that pays out through Gaian by itself.

**How.**

- Add a USDC trustline to the Fystack supplier wallet (blocked: no opt-in API found; the dashboard may offer it) and point the coffee payee at it with `set_payee`.
- A Fystack withdrawal policy sends the balance to Gaian when it passes a threshold, so the fixed Gaian fee stays small against the amount.
- Web3 signing for that wallet must be enabled at Fystack before the server can sign Gaian's payout transaction with it.

## 3. Less trust in the server

| Today | Next |
|---|---|
| The server applies the price list and the TRY/USD rate. | The wallet contract stores the price list and reads the Reflector rate on-chain. The server then only relays. Needs a Reflector feed with TRY on the same network as the wallet. |
| The wallet checks the escrow's roles and amount, not its code. | The wallet deploys the escrow itself from a pinned Trustless Work code hash, or checks the escrow's code hash before funding. |
| The server account is the escrow's dispute resolver. | A multisig of the machine owner and the platform, or the wallet contract itself with a fixed refund rule. |
| The server picks the credited gateways from TTN metadata. | Gateways sign receipts of the packets they forward, and the wallet checks the receipt before paying a gateway share. |
| Anyone can register an unclaimed TTN gateway id. | The registrant proves control, for example by setting a one-time code as a gateway attribute in the TTN console, which the server reads through the TTN API. |

## 4. Customer payments

**Why.** The machine pays its suppliers, but it does not earn money yet. In this version a sale is a button press.

**How.**

- The machine's display shows a payment request (SEP-7 link as a QR code) for each coffee.
- The customer pays in USDC, or in lira through a Turkish anchor.
- The payment goes into the machine wallet. The sale is recorded when the payment arrives, and supply orders are paid from the same balance.
- The owner withdraws the profit above a reserve.

## 5. Mainnet

**Prerequisites.**

- An external audit of `machine-wallet` and `splitter`.
- Admin accounts (machine owner, platform) as multisig accounts with hardware keys.
- Mainnet USDC, Trustless Work on mainnet, and production access at Gaian and Fystack (business verification).
- A funded fee payer account with a balance alarm.
- Monitoring: failed releases, expired orders, stale rate, wallet balance against limits.

## 6. More machines and suppliers

- One wallet contract per machine, deployed and provisioned from a factory tool (`tools/provision-card` grows into it).
- A supplier onboarding page: payout method, tag key, delivery area.
- An owner page to change limits, payees and devices, signed by the owner's wallet.
- Supplier cards on LoRaWAN Class C or WiFi when they have mains power, so order notices arrive at once instead of after the next uplink.
