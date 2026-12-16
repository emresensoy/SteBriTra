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
| Card B | Coffee supplier. Shows orders and payments; signs its acceptance of each order with its SE050 chip. Paid in VND through Gaian | Vietnam |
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
| Coffee | Card B | 10 portions | 150 TRY |
| Cups | Card C | 10 pieces | 30 TRY |
| Milk | Card C | 1 litre | 60 TRY |
| Water | Card C | 2 litres | 20 TRY |
| Cleaning | Card C | 1 service | 120 TRY |

Sale price: one cup of coffee is 100 TRY, charged as a fixed 2 USDC (about 100 TRY at the rate of 2026-12-11; the
QR code carries no amount, so the price is fixed in USDC). Materials cost about 31.5 TRY per cup: coffee 15, cup 3,
milk 6 (100 ml), water 1.5 (150 ml), cleaning 6 (one service per 20 cups). The largest possible order (cups, milk,
water and cleaning, 230 TRY) stays below the 5 USDC per-order limit.

Split of every order:

| Receiver | Share | How |
|---|---|---|
| Supplier | about 93.7 % | Splitter, 9400 of the remaining 9700 parts |
| Gateway that carried the order packet | about 1.0 % | Splitter, 100 parts |
| Gateway that carried the supplier's acceptance packet | about 1.0 % | Splitter, 100 parts (D-013) |
| Gateway that carried the confirmation packet | about 1.0 % | Splitter, 100 parts |
| Platform | 3 % | Trustless Work `platformFee` |
| Trustless Work protocol fee | 0.3 % | Taken by the escrow |

Split of every sale (2 USDC, D-008), paid right after the sale:

| Receiver | Share | How |
|---|---|---|
| Platform | 3 % (0.06 USDC) | Machine wallet `split_sale`, fixed in the contract |
| Owner of the gateway that serves Card A | 2 % (0.04 USDC) | Same call; the gateway that heard Card A's latest uplink best (TTN sends the sale request through it). Unknown or unregistered: the fund |
| Machine wallet | 95 % (1.90 USDC) | Stays; pays for supplies |

The server calls `split_sale` once per sale as the operator. The contract counts the incoming money that is not yet
split, so it splits only money that came in, once per sale price. Money the owner sends to the wallet is recorded with
`record_deposit` and is not split.

Rules for orders: if one gateway carried both packets, it gets both shares. If a gateway is not registered, or its transfer fails (for example, no USDC trustline), its share goes to a fund account.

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
- The server cannot spend more than the limits or pay anyone but a registered supplier. Per sale it can pay only the
  fixed shares (3 % platform, 2 % gateway owner), and only for money that came into the wallet.
- The server cannot release an escrow before the card has confirmed the delivery.
- The server cannot release a coffee order before the coffee supplier's card (Card B) has accepted it: the wallet
  checks Card B's SE050 signature and counter. The service provider has no registered card yet, so its orders need
  only Card A's confirmation.

What you have to trust:

- **Prices.** The server applies the price list and the exchange rate. The limits bound the damage of a wrong price.
- **Gateway attribution.** The server picks the gateways from TTN metadata (also the gateway owner of a sale's 2 %). This is not proven on-chain.
- **Dispute resolver.** The server account is the escrow's dispute resolver, so it can return expired orders to the wallet. A Trustless Work dispute resolver can send the escrow to any address.
- **Escrow code.** The wallet checks the escrow's roles and amount, but it cannot check on-chain that the escrow runs Trustless Work's code.
- **Delivery proof.** A button press confirms the delivery in this version. A factory-signed NFC tag on the package is on the roadmap.

## 7. What is real and what is simulated

| Part | Status |
|---|---|
| Hardware signature (SE050) | Real. Card A signs orders and confirmations, Card B signs its acceptance of coffee orders; the wallet contract verifies both on-chain (Card A tested 2026-12-11) |
| LoRa transport through TTN and three gateways | Real for cards A, B and C (uplinks and downlinks through our three gateways, December 2026) |
| Wallet limits, escrow, split | Real, on Stellar testnet |
| TRY/USD rate | Real value from Reflector mainnet, read by the server; the testnet feed has no TRY |
| VND payout | Gaian sandbox with Gaian's test VietQR beneficiary (VND side simulated by the sandbox). On 2026-12-16 the coffee supplier's share (8.29 test USDC, 209,000 VND) was paid from its Fystack wallet to Gaian; the Fystack withdrawal still needs an approval click in the Fystack dashboard |
| Coffee sale | Real on testnet: the customer scans the QR code on the machine with a mobile wallet (tested with Freighter) and pays 2 USDC (test USDC; one cup, 100 TRY) to the machine wallet contract; the sale request reaches the card over LoRaWAN. |
| Delivery proof | Button press; NFC authenticity tag is on the roadmap |
| Gateway attribution | Reported by the server from TTN metadata; not proven on-chain |
| Fystack custody | Real in the Fystack sandbox: the supplier wallet holds USDC (opt-in through the API), receives the coffee share and pays the Gaian payout through a Fystack withdrawal with Gaian's memo (2026-12-16). Each withdrawal waits for an approval in the Fystack dashboard |

## 8. Testnet deployment

| Item | Address |
|---|---|
| Machine wallet | `CDIXKBBCQPOJMB7GLGPBAL5TMQUTDDMLWZRBPFFVYWFS3CDVHK4P62GG` |
| Splitter | `CAPVK7SOGXSXUI3OQ24EM76Y6CZ7GYK435AD5GHS4DIJVEJ3QGNSSKAX` |
| USDC (testnet SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

### Accounts and who holds them

In this demo the server holds the secret keys of most `G...` accounts (in its env file, never in the repository).
In a real deployment each party holds its own key. Four addresses have keys we do not hold: the Fystack wallet,
the customer's wallet, the Gaian wallet and the Trustless Work fee address.

**Contracts** (no private key; the contract code sets the rules)

| Account | Address | Role |
|---|---|---|
| Machine wallet | `CDIXKBBCQPOJMB7GLGPBAL5TMQUTDDMLWZRBPFFVYWFS3CDVHK4P62GG` | The coffee machine's own wallet. Receives customer payments, pays each sale's fixed shares (`split_sale`) and locks supplier orders in escrow from them. Accepts orders and delivery confirmations only when signed by Card A's SE050 key. Limits: 5 USDC per order, 50 USDC per day. |
| Splitter | `CAPVK7SOGXSXUI3OQ24EM76Y6CZ7GYK435AD5GHS4DIJVEJ3QGNSSKAX` | Splits a released payment between the supplier and the owners of the gateways that carried the order, the supplier's acceptance and the confirmation (D-013; the splitter before 12 Dec 2026 23:10 Istanbul, `CARDPHTU…X7AU`, paid only the order and confirmation gateways). Admin: the platform account. |

**Project accounts** (keys held by the server in this demo)

| Account | Address | Role |
|---|---|---|
| Fee payer | `GAE63L3PXPWRJIM3DGS55UDQVL3FGZ7MMBWY5GIOIIYRZTIIKPZKK7GO` | The server's operating account. Pays all network fees in XLM, is the machine wallet's operator (submits the orders Card A signed) and deploys the Trustless Work escrows. |
| Machine owner | `GAK77I366MCTIT3BSXS4R2D6OE3QNUQKPSPCO4DZ5PUPW3PO5COY3F2J` | The business that owns the coffee machine in Türkiye. Admin of the machine wallet: registers the card key (`set_device`), changes supplier addresses (`set_payee`) and limits, can withdraw. |
| Platform | `GDEA6PJT53MZCUYLVZFMOL55PW3UA4AZZEUFFAMNYX7KIVRZUJDGH3TO` | SteBriTra itself. Receives the 3 % platform fee of every order; admin of the splitter. |
| Fund | `GDR6GR7YU4RGCUPSEGEXGGKYFZRK65LI6SZ5JZAMZ2CSHZDQCL4IYQEF` | Network fund. Receives a gateway share when the gateway is not registered or the payment to its owner fails. |
| Gateway owner 1 | `GDUZK7KP5JIO3XDG7P7VHIIF7FANJWWJ3BIMQQPEZC3YYK4LNM3KFTSC` | Owner of gateway `emre-gateway-ucuncu`. |
| Gateway owner 2 | `GAHFAJYE7WRMPR3PJH7L6CIV52IWDHRIDVPUECWVDVAIFEQ4JTCR5C3D` | Owner of gateway `emre-gateway-one`. |
| Gateway owner 3 | `GAR55HHR26GBTBTE6QVWOJBAKYMUU6HFVIKQQN6466ZW4YKSMIQ5DBKG` | Owner of gateway `emre-gateway-ofis`. All three gateways belong to one person; the demo treats them as three owners. |
| Service provider | `GCO3AG6LWZSHIGYBPYBENVLTKYGP36BVT5WILGD7COFANGI4LHTZPTLG` | Service supplier in Türkiye (Card C). Receives the supplier share of cups, milk, water and cleaning orders. |
| Payout account | `GAEYMCF4JZEPTMSJZJMOMU7YGLHXPL4WWFQSFEWS7ULNSVZFAGJ7HT6A` | Second payout source: can pay a Gaian order from its own USDC (used for the Gaian sandbox outcome tests on 2026-12-16). The coffee share goes to the Fystack wallet, which pays the coffee supplier's payout. |

**External accounts** (keys not held by the project)

| Account | Address | Role |
|---|---|---|
| Fystack supplier wallet | `GAQW26JNZJLHAOBKQZ2OQE7NLT3RPGOBQ4GLCIWJXKPJO3IFJRX4AQ5Q` | MPC wallet of the coffee supplier in Vietnam (Card B) in the Fystack sandbox. Fystack holds the key; the project manages it through the API. Receives the 94.7 % supplier share of coffee orders. |
| Customer | any wallet | In the demo, a Freighter mobile wallet on testnet; its key stays on the phone. |
| Gaian user wallet | `GC3UDO4WRMX4T65DW5NAR5JH4AN3N6RP5QPRPWGGMFPJ2ET2TN4ROMI4` | Wallet registered to the Gaian sandbox user, created by the project on 2026-12-03 for the first Gaian tests (key in the proof-of-concept secrets on the server, not in the env file). The code does not use it. |
| Trustless Work fee | `GA6KH5VWPCHBOEF63X57SPX6T4H366YFFKKGCVDBTXT2N7JVL6PJCK7G` | Trustless Work's own address. Receives the 0.3 % protocol fee of every release, from all Trustless Work users. |

All project accounts and both contracts were replaced with new, empty ones on 2026-12-11 (see the verification log).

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
