# SteBriTra: detailed description

This document explains how SteBriTra works, what each part does, where the money goes, what you have to trust, and how to run it.
The binding specification is [ARCHITECTURE.md](ARCHITECTURE.md). Decisions taken during the build are in [docs/decisions.md](docs/decisions.md).

## 1. Problem and solution

Vending machines run out of supplies. Ordering, paying and checking deliveries are manual work for the operator, and paying a supplier in another country costs time and money.

SteBriTra makes the machine an economic actor:

- The machine has its own **wallet contract** on Stellar. Only the machine's secure element can authorise a payment, and only within limits set by the owner.
- Payment goes into **escrow** and is released only when the machine confirms the delivery.
- The **LoRa gateways** that carried the machine's packets earn a small commission. This gives people a reason to run gateways.
- The coffee supplier in Vietnam is paid in **VND** through Gaian, without a crypto wallet of their own.

Scope of this version: supply orders only (the machine pays suppliers), Stellar testnet, USDC.

## 2. Actors

| Unit | Role | Location |
|---|---|---|
| Card A | Vending machine. Holds stock counters, signs orders and delivery confirmations with its SE050 chip | Türkiye |
| Card B | Coffee supplier. Shows orders and payments. Paid in VND through Gaian | Vietnam |
| Card C | Service provider (cups, milk, water, cleaning). Paid in USDC to its own Stellar account | Türkiye |
| Gateways | Forward LoRa packets to The Things Network. No keys, no accounts on the device | — |
| Server | Prices orders, deploys escrows, submits transactions and pays network fees. Cannot sign for the machine | — |

All cards are the EserLink Core Board v1.0: ESP32-S3, SX1262 LoRa (868 MHz), NXP SE050 secure element, TFT header, buttons and an RGB status LED.

## 3. Order flow

```mermaid
sequenceDiagram
    participant A as Card A (machine)
    participant T as TTN + gateways
    participant S as Server
    participant TW as Trustless Work escrow
    participant W as Machine wallet contract
    participant P as Splitter contract
    participant G as Gaian

    A->>T: signed order (P-256, low-S)
    T->>S: webhook (payload + gateway metadata)
    S->>S: verify signature, price in TRY, convert with Reflector rate
    S->>TW: deploy escrow (wallet = approver / release signer, splitter = receiver)
    S->>W: place_order(message, signature, amount, escrow)
    W->>W: check signature, counter, payee, per-order and daily limits, escrow roles
    W->>TW: fund_escrow
    S-->>A: downlink: accepted
    S-->>T: downlink to supplier card: order notice
    A->>T: signed delivery confirmation (button press)
    T->>S: webhook
    S->>W: confirm_delivery(message, signature)
    S->>W: release(order, gateway owners)
    W->>TW: change status, approve, release_funds
    TW->>P: 96.7 % (3 % platform, 0.3 % Trustless Work fee)
    W->>P: distribute
    P->>P: supplier, order gateway, confirmation gateway
    S->>G: coffee supplier: USDC -> VND on VietQR
```

The machine's stock rules (demo values from ARCHITECTURE.md 6.2): every sale uses coffee, a cup, milk and water. An item at its threshold creates an order. Items of the same supplier are combined. In the demo, sale 10 orders coffee (Card B) and cups + milk (Card C), sale 14 orders water, and sale 20 orders a cleaning service.

## 4. Money flow

Prices are in TRY and converted at order time with the TRY/USD rate from the Reflector fiat feed. The card signs only quantities; the server applies prices, and the contract enforces the limits.

| Item | Supplier | Unit | Price |
|---|---|---|---|
| Coffee | Card B | 10 portions | 45 TRY |
| Cups | Card C | 10 pieces | 10 TRY |
| Milk | Card C | 1 litre | 75 TRY |
| Water | Card C | 2 litres | 25 TRY |
| Cleaning | Card C | 1 service | 35 TRY |

Split of every order:

| Receiver | Share | How |
|---|---|---|
| Supplier | about 94.7 % | Splitter, 9500 of the remaining 9700 parts |
| Gateway that carried the order packet | about 1.0 % | Splitter, 100 parts |
| Gateway that carried the confirmation packet | about 1.0 % | Splitter, 100 parts |
| Platform | 3 % | Trustless Work `platformFee` |
| Trustless Work protocol fee | 0.3 % | Taken by the escrow |

Rules: if one gateway carried both packets, it gets both shares. If a gateway is not registered, or its transfer fails (for example, no USDC trustline), its share goes to a fund account.

Limits in the wallet contract: 5 USDC per order, 50 USDC per day, payments only to registered suppliers.

The coffee supplier is paid out in VND through Gaian. Gaian charges a fixed fee per payout (about 0.19 USDC in the sandbox) and needs at least 10,000 VND. The supplier therefore pays out the collected balance from the supplier panel instead of after every order.

## 5. Components

| Folder | What it is |
|---|---|
| `contracts/machine-wallet` | Soroban contract. Holds the machine's USDC. Verifies the card's P-256 signature over SHA-256 of the message with the Soroban host function, rejects reused counters, enforces limits and payees, checks the escrow's roles and amount, and calls the Trustless Work escrow directly. `confirm_delivery` takes an optional `proof` (reserved for an NFC tag) |
| `contracts/splitter` | Soroban contract. Splits the released funds; unpaid gateway shares go to the fund |
| `server` | Node.js + TypeScript. TTN webhook, signature pre-check, pricing, escrow deploy, contract calls, downlinks, gateway registry and commissions, Gaian payout, order state machine (SQLite), HTTP API |
| `tools/setup-testnet` | Creates the testnet accounts, adds USDC trustlines, buys test USDC on the testnet DEX, deploys and wires the contracts |
| `tools/simulate` | Card simulator: stock rules plus signed uplinks with a software key, marked as simulated |
| `firmware` | ESP-IDF firmware for the boards (see `firmware/README.md`) |
| `web` | Live view, supplier panel with "pay out to VND", gateway registration and commission history. Static pages served by the server |
| `deploy` | systemd service and nginx site for https://stebritra.com |
| `docs` | Message format, decisions, verification log |

LoRa messages are compact: a signed order is 78 to 80 bytes and a confirmation of four orders is 91 bytes, which fits SF7 to SF9 in EU868. See [docs/message-format.md](docs/message-format.md).

## 6. Trust model

What the design guarantees:

- Only the card's secure element can create an order or a delivery confirmation. The server cannot invent or replay one: the contract checks the signature and a strictly increasing counter.
- The card signs only messages it builds itself. It never signs data from the network.
- The server cannot spend more than the limits or pay anyone but a registered supplier.
- The server cannot release an escrow before the card has confirmed the delivery.

What you have to trust:

- **Prices.** The server applies the price list and the exchange rate. The limits bound the damage of a wrong price.
- **Gateway attribution.** The server picks the gateways from TTN metadata. This is not proven on-chain.
- **Dispute resolver.** The server account is the escrow's dispute resolver, so it can return expired orders to the wallet. A Trustless Work dispute resolver can send the escrow to any address.
- **Escrow code.** The wallet checks the escrow's roles and amount, but it cannot check on-chain that the escrow runs Trustless Work's code.
- **Delivery proof.** A button press confirms the delivery in this version. A factory-signed NFC tag on the package is on the roadmap.

## 7. What is real and what is simulated

| Part | Status |
|---|---|
| Hardware signature (SE050) | Real. Card A signs with its SE050 key; the wallet contract verifies it on-chain (tested 2026-12-11) |
| LoRa transport through TTN and three gateways | Real for Card A (uplinks and downlinks, 2026-12-11; one gateway received them). Supplier cards B and C not flashed yet |
| Wallet limits, escrow, split | Real, on Stellar testnet |
| TRY/USD rate | Real value from Reflector mainnet, read by the server; the testnet feed has no TRY |
| VND payout | Gaian sandbox with Gaian's test VietQR beneficiary |
| Coffee sale | Real on testnet: the customer scans the QR code on the machine and pays 1 USDC (test USDC) from a mobile wallet (tested with Freighter) to the machine wallet contract; the sale request reaches the card over LoRaWAN. A button press also records a sale (no payment) |
| Delivery proof | Button press; NFC authenticity tag is on the roadmap |
| Gateway attribution | Reported by the server from TTN metadata; not proven on-chain |
| Fystack custody | Supplier wallet created; it cannot hold USDC yet (no trustline API found), so the coffee share goes to a plain payout account for now |

## 8. Testnet deployment

| Item | Address |
|---|---|
| Machine wallet | `CAATQQ4AQXH2HUGSM3LHXDKE5EXFWGFIDLSU4X6TOXHVVPAUYS4KLP56` |
| Splitter | `CAJKYQZNEEXTPHMBRTPZOFU7XS5ATTPJD6NIILCLMINTMHVQH3RQSW24` |
| USDC (testnet SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

The full demo run (4 orders, one confirmation, release, VND payout) with all transaction hashes is in [docs/verification-log.md](docs/verification-log.md).

## 9. Run it

Requirements and the versions used:

| Tool | Version |
|---|---|
| Rust | 1.94.0, target `wasm32v1-none` |
| Stellar CLI | 30.0.1 |
| soroban-sdk | 30.0.0 |
| Node.js | 24.22.1 (LTS) |
| ESP-IDF | 5.3.1 (RadioLib 7.8.1, NXP Plug and Trust nano package 1.6.1) |

1. Configuration: copy `.env.example` to `server/.env` and fill in the sandbox keys (Gaian, Fystack, Trustless Work, TTN). Never commit it.
2. Contracts:
   ```sh
   cd contracts
   cargo test
   stellar contract build
   ```
3. Testnet accounts and deployment:
   ```sh
   cd tools/setup-testnet
   npm ci
   npm start
   npm run deploy
   ```
4. Server:
   ```sh
   cd server
   npm ci
   npm test
   npm start
   ```
5. Web pages: open `http://127.0.0.1:<PORT>/` (live view, supplier panel, gateways).
6. Simulated machine (in a second terminal):
   ```sh
   cd tools/simulate
   npm ci
   npm run sim -- demo
   ```
7. Coffee supplier payout: the "Pay out to VND" button in the supplier panel, or
   ```sh
   curl -X POST -H "Authorization: Bearer <ADMIN_TOKEN>" http://127.0.0.1:<PORT>/api/suppliers/1/payout
   ```

The same commands work in Windows PowerShell. For `curl` on Windows, use `curl.exe`.

## 10. Roadmap

After this version (details in [docs/roadmap.md](docs/roadmap.md)):

- Factory-signed NFC tag on each package as delivery proof (`proof` field in `confirm_delivery`).
- Fystack as the supplier's custody wallet with automatic payout.
- Less trust in the server: on-chain prices, pinned escrow code, multisig dispute resolver, signed gateway receipts.
- Customer payments for coffee.
- Mainnet.
