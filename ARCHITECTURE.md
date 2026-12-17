# SteBriTra — Architecture and Project Structure

Status: structure only. No implementation yet. This document is the specification for the build session.

Hackathon: Build Your Bridge (Stellar Passport). Submission deadline: 21 Dec 2026, 05:59 (Europe/Istanbul).
Repository: `emresensoy/SteBriTra` (existing content is tagged `archive-old`, then removed).

---

## 1. What the project does

A coffee vending machine in Türkiye pays its suppliers by itself.

The machine counts its stock. When an item runs low, the machine places a signed order. The payment is locked in escrow. When the delivery is confirmed at the machine, the escrow is released and split between the supplier, the LoRa gateways that carried the packets, and the platform. The coffee supplier in Vietnam receives local currency (VND) through a VietQR payout.

Scope of this version:

- Supply flow only (machine pays supplier). No end-customer coffee payment.
- Stellar testnet, USDC.
- Delivery proof is a long button press on the machine card. A factory-signed NFC tag on the package replaces it in the next version.

---

## 2. Actors and hardware

| Unit | Role | Location | Receives / pays |
|---|---|---|---|
| Card A | Vending machine | Türkiye | Pays. Funds are held in a Soroban wallet contract. Signer: SE050 on the card (P-256). |
| Card B | Coffee supplier | Vietnam | USDC to a Fystack wallet, then Gaian pays the supplier's VietQR in VND. |
| Card C | Service provider (cups, milk, water, cleaning) | Türkiye | USDC, kept in the provider's own Stellar account. |
| Card D | Spare | — | — |
| 3 x HT-M2808 | LoRa gateways | — | Forward packets to TTN only. No keys, no accounts on the device. |

All cards are the EserLink Core Board v1.0: ESP32-S3-WROOM-1-N16R8, Ra-01SH (SX1262, 868 MHz), SE050C1 secure element (I2C 0x48), 2 relays, TFT header, USER and BOOT buttons, WS2812B status LED.

One firmware image serves all roles. The role is a configuration value.

---

## 3. External services

| Service | Use | Environment | Verified |
|---|---|---|---|
| The Things Network (TTN) | LoRaWAN network server, uplink webhook, downlink | EU868, OTAA | Gateways and devices are registered |
| Stellar / Soroban | Contracts and payments | Testnet | — |
| USDC | Payment asset | Testnet, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` | Same issuer is used by Gaian, Fystack and Trustless Work |
| Reflector | TRY/USD rate | Mainnet fiat feed `CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC` (read-only) | TRY exists on mainnet, not on testnet |
| Trustless Work | Escrow | Testnet API `https://dev.api.trustlesswork.com`, header `x-api-key` | API is up. Contract-address roles are not verified |
| Fystack | Custody wallet for the coffee supplier (MPC) | Sandbox API `https://api.enterprise-sandbox.fystack.io/api/v1`, network `STELLAR_TESTNET` | Key works. Withdrawals with a text memo verified (Gaian payout, 2026-12-16); each needs a dashboard approval |
| Gaian | USDC to VND payout to VietQR | Sandbox `https://sandbox.gaian.network`, `chainId` 148 | User, wallet link, quote and order work on testnet |

Ecosystem tools claimed for the hackathon bonus: Reflector, Trustless Work. The machine wallet is our own Soroban contract that checks the SE050's P-256 signatures (`secp256r1_verify`); it is not a smart-wallet account (no `__check_auth`) and does not use Passkey Kit, so it is not claimed as one.
Sponsored track requirement (Fystack or Gaian): both are integrated.

---

## 4. Repository layout

```
SteBriTra/
├── README.md                  Project summary, how to run, tools used, what is simulated
├── ARCHITECTURE.md            This document
├── LICENSE
├── .gitignore                 Must exclude .env and all key material
├── .env.example               Variable names only, no values
│
├── contracts/                 Soroban (Rust)
│   ├── machine-wallet/        Holds machine funds, verifies SE050 signatures, enforces limits
│   ├── splitter/              Distributes released funds: supplier / gateways / fund
│   ├── escrow/                Fallback escrow, used only if Trustless Work cannot be used
│   └── README.md              Build, test, deploy steps and deployed addresses
│
├── server/                    Node.js + TypeScript
│   ├── src/
│   │   ├── ttn/               Uplink webhook, downlink sender, payload decoding
│   │   ├── gateway-registry/  gateway_id to owner address mapping, gateway selection
│   │   ├── pricing/           Price list (TRY), Reflector rate reader, order amount calculation
│   │   ├── chain/             Soroban RPC client, transaction building, fee payment
│   │   ├── escrow/            Escrow interface with two backends: trustless-work, own-contract
│   │   ├── custody/           Custody interface with one backend: fystack
│   │   ├── offramp/           Off-ramp interface with two backends: gaian, mock
│   │   ├── orders/            Order state machine and persistence
│   │   ├── sales/             Paid sales: USDC payment watcher, sale request to Card A
│   │   ├── api/               HTTP API for the web app
│   │   └── config/            Environment loading and validation
│   ├── test/
│   └── README.md
│
├── firmware/                  ESP-IDF
│   ├── main/                  Start-up, role selection, main loop
│   ├── components/
│   │   ├── board/             Pin map of EserLink Core Board v1.0
│   │   ├── lorawan/           SX1262 driver binding, OTAA join, uplink, downlink
│   │   ├── secure-element/    SE050 key generation, public key export, P-256 signing, low-S normalisation
│   │   ├── se05x-nano/        NXP Plug and Trust nano package (SE050 host library) with an ESP-IDF port
│   │   ├── protocol/          Message encoding and decoding (shared format, section 7)
│   │   ├── stock/             Stock counters, thresholds, order trigger rules (machine role)
│   │   ├── storage/           NVS: stock, message counter, open orders
│   │   ├── buttons/           Short press and long press detection
│   │   ├── display/           ST7735 1.8" 128 x 160 text display
│   │   ├── status-led/        WS2812B states
│   │   └── roles/             machine, supplier
│   ├── sdkconfig.defaults
│   └── README.md
│
├── web/                       stebritra.com
│   ├── live/                  Public live view: orders, escrow state, payouts, explorer links
│   ├── supplier/              Supplier panel: orders, balance, payout to VND
│   └── gateways/              Gateway registration: gateway_id and owner address
│
├── tools/
│   ├── setup-testnet/         Creates testnet accounts, adds USDC trustlines, deploys contracts
│   ├── provision-card/        Reads SE050 public key, registers the card in the wallet contract
│   └── simulate/              Sends test uplinks without hardware
│
└── docs/
    ├── demo-script.md         Step-by-step demo
    ├── message-format.md      Byte layout of LoRa messages
    └── roadmap.md             NFC authenticity tag, customer payments, mainnet
```

---

## 5. Component responsibilities

### 5.1 contracts/machine-wallet

Holds the machine's USDC. Releases money only for valid, signed orders.

State:

- Device public key (P-256, uncompressed, 65 bytes)
- Last accepted message counter
- Supplier cards (optional, per supplier): public key, device id, last counter; and the accepted orders
- Allowed payees (coffee supplier, service provider)
- Per-order limit: 5 USDC
- Daily limit: 50 USDC, with the spent amount of the current day
- Token address (parameter, not hard-coded)
- Sale price and sale shares; the book of balance that is not sale income
- Administrator address (machine owner)

Operations:

- Initialise: owner, device public key, token, limits, payees
- Place order: takes the device message and its signature; checks signature, counter, payee and limits; funds the escrow
- Confirm delivery: takes the device message and its signature; checks signature and counter; triggers escrow release
- Accept orders: takes a supplier card's message and signature; checks them against that supplier's registered card
  and records the acceptance. Release of an order whose supplier has a registered card needs this acceptance too.
- Split sale (operator): pays the fixed shares of one sale price (3 % platform, 2 % gateway owner or fund); only
  for incoming money not yet split
- Owner operations: add or remove payee, change limits, replace device key, register or remove a supplier card, withdraw, record a deposit (not a
  sale), upgrade the code (address stays)

Rules:

- The signature is verified over the SHA-256 hash of the device message with the Soroban P-256 host function. The signature must be low-S.
- A message with a counter equal to or lower than the last accepted counter is rejected.
- The network fee is paid by the server account. The machine holds no XLM.

### 5.2 contracts/splitter

Receives released escrow funds and distributes them.

- Shares are parameters in basis points. Sum must be 10000.
- Current shares: supplier 9400, order-packet gateway 100, acceptance-packet gateway 100, confirmation-packet gateway 100,
  platform 300 (D-013: every gateway that carried one of the order's three signed packets is paid).
- If the platform share is collected by the Trustless Work platform fee, the splitter distributes only the remaining four shares.
- A gateway that carried several of the packets receives all of their shares, in one transfer.
- If a gateway transfer fails (for example, missing trustline) or the gateway is not registered, the share goes to the fund account.

### 5.3 contracts/escrow (fallback)

Used only if Trustless Work cannot accept a contract address as funder or receiver. Locks the order amount, releases it to the splitter on a valid delivery confirmation, refunds the machine wallet after a timeout.

### 5.4 server

- **ttn**: receives uplinks, validates the webhook, decodes payloads, sends downlinks (order notice to supplier card, payment notice, acknowledgements).
- **gateway-registry**: maps TTN `gateway_id` to an owner Stellar address. Selects the registered gateway with the best signal from `rx_metadata`. Unregistered: fund account.
- **pricing**: holds the price list in TRY. Reads TRY/USD from the Reflector mainnet fiat feed. Computes the USDC amount at order time. Cuts an order that would exceed the per-order limit.
- **chain**: builds, signs (fee payer only) and submits Soroban transactions. Never holds the machine key.
- **escrow**: one interface, two backends. Chosen by configuration.
- **custody**: Fystack wallet for the coffee supplier. Reports incoming funds. Moves funds for payout.
- **offramp**: one interface, two backends (Gaian sandbox, mock). Quote is requested only after the escrow is released, because a quote is short-lived.
- **orders**: state machine (section 8) and storage.
- **api**: read endpoints for the live view; supplier actions; QR sale requests.
- **sales**: paid sales. Watches USDC transfer events to the machine wallet contract on Soroban RPC. Every payment of exactly the price (2 USDC, one cup) is one sale: stored once per transaction, then a sale request downlink with the sale id goes to Card A (retried if TTN refuses it). Other amounts, for example an operator top-up, are logged and are not sales.

### 5.5 firmware

- Role **machine**: a sale comes from a paid QR code. The USER button only confirms deliveries (long press); a short press does nothing. The display shows the machine wallet address as a QR code and the price (2 USDC, one cup). The customer scans it with a wallet (tested: Freighter mobile) and pays 1 USDC on Stellar testnet. The server sees the payment and sends a sale request downlink; the card records one sale per sale id and shows the stock for 10 s. Card A runs LoRaWAN Class C (receiver always on, mains powered), so the request arrives within seconds.
- Each sale reduces stock. When stock reaches a threshold, the card signs and sends an order. Long press on USER (3 s) confirms delivery for the open orders, signs and sends the confirmation, and refills the stock counters.
- Role **supplier**: shows incoming orders and received payments. When an order notice arrives, it signs an
  acceptance of the order with its SE050 key and sends it (Card B; device id 176). It sends nothing that moves money.
- The card signs only messages that it builds itself. It never signs data received from the network. A sale request can cause one sale and nothing else: orders are still built from the card's own stock and limited by the wallet contract.
- Stock, counter and open orders survive a reset (NVS).

### 5.6 web

- **live**: public, read-only. Shows each order from request to payout with explorer links.
- **supplier**: balance, orders, "pay out to VND" action.
- **gateways**: registration form and commission history per gateway.

---

## 6. Business data

### 6.1 Price list (TRY)

| Item | Supplier | Order unit | Price |
|---|---|---|---|
| Coffee | Card B (Vietnam) | 10 portions | 150 TRY |
| Cups | Card C | 10 pieces | 30 TRY |
| Milk | Card C | 1 litre | 60 TRY |
| Water | Card C | 2 litres | 20 TRY |
| Cleaning | Card C | 1 service | 120 TRY |

Sale price: one cup of coffee is 100 TRY, charged as a fixed 2 USDC (about 100 TRY at the rate of 2026-12-11; the
QR code carries no amount, so the price is fixed in USDC). Materials cost about 31.5 TRY per cup: coffee 15, cup 3,
milk 6 (100 ml), water 1.5 (150 ml), cleaning 6 (one service per 20 cups). The largest possible order (cups, milk,
water and cleaning, 230 TRY) stays below the 5 USDC per-order limit.

### 6.2 Stock table (demo values)

| Item | Used per sale | Full stock | Order threshold | Order quantity |
|---|---|---|---|---|
| Coffee | 1 portion | 20 portions | 10 | 1 pack (10 portions) |
| Cups | 1 piece | 20 pieces | 10 | 1 pack (10 pieces) |
| Milk | 100 ml | 2000 ml | 1000 ml | 1 litre |
| Water | 150 ml | 4000 ml | 2000 ml | 2 litres |
| Cleaning | counter +1 | — | counter = 20 | 1 service |

Rules:

- Order condition: stock is at or below the threshold. Cleaning: counter is at or above 20.
- An item with an open order does not create a second order.
- Items of the same supplier that reach the threshold together are combined into one order.
- A sale is rejected when any item is at zero.
- On delivery confirmation the stock rises by the ordered quantity; the cleaning counter returns to zero.

Expected demo sequence: sale 10 creates a coffee order (Card B) and a cups + milk order (Card C); sale 14 creates a water order; sale 20 creates a cleaning order.

### 6.3 Payment split

| Receiver | Share |
|---|---|
| Supplier | 95% |
| Gateway that carried the order packet | 1% |
| Gateway that carried the confirmation packet | 1% |
| Platform | 3% |

Split of every sale (2 USDC, D-008), paid right after the sale out of the machine wallet:

| Receiver | Share |
|---|---|
| Platform | 3% |
| Owner of the gateway that serves Card A (heard its latest uplink best), else the fund | 2% |
| Machine wallet (stays) | 95% |

The server calls the wallet's `split_sale` (operator) once per sale. The shares and the price are fixed in the wallet
config. The wallet keeps a book of the balance that is not sale income (order payments, expired-order refunds, the
kept 95 %, owner deposits recorded with `record_deposit`); `split_sale` works only while the rest (`unsplit`) is at
least one sale price.

### 6.4 Limits

- Per order: 5 USDC
- Per day: 50 USDC

### 6.5 Accounts (testnet, all separate)

Platform, fund, three gateway owners, service provider (Card C), payout account for the coffee supplier, fee payer (server). All USDC receivers need a USDC trustline.

---

## 7. LoRa message format

Details are fixed in `docs/message-format.md`. Outline:

| Message | Direction | Content | Signed |
|---|---|---|---|
| Order | Card A uplink | version, type, device id, counter, supplier id, list of (item id, quantity) | Yes, 64-byte P-256 signature |
| Delivery confirmation | Card A uplink | version, type, device id, counter, order reference | Yes |
| Order notice | Downlink to Card B or C | order reference, items, amount | No |
| Payment notice | Downlink to Card B or C | order reference, amount | No |
| Supplier acceptance | Supplier card uplink | version, type, device id, counter, supplier id, order references | Yes |
| Acknowledgement | Downlink to Card A (or supplier card) | order reference, result code | No |
| Sale request | Downlink to Card A | sale id of a paid sale | No |

Constraints:

- Signed uplinks are about 80 to 100 bytes. Use SF7 to SF9 (EU868). SF10 and above cannot carry them.
- Card A and Card B are Class C (mains powered; TTN device setting "supports Class C"): downlinks arrive at any time. A card without that TTN setting (Card C for now) is treated as Class A: a downlink is delivered only after its next uplink, so all cards send a periodic uplink.
- Downlinks are unconfirmed. Card A sends an order again when its acknowledgement does not arrive within 2 minutes; the server answers a repeated order with the acknowledgement of its current state and never escrows it twice.
- The card signs quantities, not prices. Prices are applied by the server and checked against the limits by the contract.

---

## 8. Order life cycle

1. `requested` — signed order received from TTN; order-packet gateway recorded.
2. `priced` — TRY total converted to USDC.
3. `escrowed` — wallet contract accepted the order; funds are in escrow.
4. `notified` — supplier card shows the order.
5. `confirmed` — signed delivery confirmation received; confirmation-packet gateway recorded.
   Event `supplier_accepted` (not a state): the supplier card's signed acceptance is recorded on-chain and the
   acceptance-packet gateway is recorded. It can come before or after the confirmation; with a registered supplier
   card, the release waits for it.
6. `released` — escrow released; splitter paid supplier, gateways, platform.
7. `paid_out` — coffee supplier only: Gaian order reached `completed`.

Failure states: `rejected` (signature, counter, limit or payee check failed), `expired` (no confirmation before timeout; funds return to the machine wallet), `payout_failed` (Gaian order failed; USDC stays in the supplier wallet).

Payout path for the coffee supplier: escrow release to the Fystack wallet, then transfer to a plain payout account, which signs the Gaian transaction (with the Gaian memo). If Fystack can send with a memo or sign the Gaian XDR, the payout account is removed.

---

## 9. Configuration (names only)

| Group | Variables |
|---|---|
| Stellar | `STELLAR_NETWORK`, `SOROBAN_RPC_URL`, `USDC_ISSUER`, `FEE_PAYER_SECRET` |
| Contracts | `MACHINE_WALLET_ID`, `SPLITTER_ID`, `ESCROW_BACKEND` |
| Accounts | `PLATFORM_ADDRESS`, `FUND_ADDRESS`, `PAYOUT_ACCOUNT_SECRET` |
| TTN | `TTN_APP_ID`, `TTN_API_KEY`, `TTN_WEBHOOK_SECRET`, device identifiers |
| Reflector | `REFLECTOR_RPC_URL`, `REFLECTOR_FIAT_CONTRACT` |
| Trustless Work | `TW_API_URL`, `TW_API_KEY` |
| Fystack | `FYSTACK_API_URL`, `FYSTACK_API_KEY`, `FYSTACK_API_SECRET`, `FYSTACK_WORKSPACE_ID` |
| Gaian | `GAIAN_BASE_URL`, `GAIAN_API_KEY`, `GAIAN_API_SECRET`, `GAIAN_USER_ID`, `OFFRAMP_BACKEND` |

Secrets are stored only in `.env` on the server. They are never committed and never pasted into chats or issues.

---

## 10. What is real and what is simulated

| Part | Status |
|---|---|
| Hardware signature (SE050) | Real: Card A signs orders and confirmations, Card B signs its acceptance of coffee orders |
| LoRa transport through TTN and three gateways | Real |
| Wallet limits, escrow, split | Real, on testnet |
| TRY/USD rate | Real value from Reflector mainnet, read by the server; the testnet feed has no TRY |
| VND payout | Gaian sandbox with Gaian's test VietQR beneficiary (VND side simulated by the sandbox). On 2026-12-16 the coffee supplier's share (8.29 test USDC, 209,000 VND) was paid from its Fystack wallet to Gaian; the Fystack withdrawal still needs an approval click in the Fystack dashboard |
| Coffee sale | Real on testnet: the customer scans the QR code on the machine with a mobile wallet (tested with Freighter) and pays 2 USDC (test USDC; one cup, 100 TRY) to the machine wallet contract; the sale request reaches the card over LoRaWAN. |
| Delivery proof | Button press; NFC authenticity tag is on the roadmap |
| Gateway attribution | Reported by the server from TTN metadata; not proven on-chain |

The README must state these points.

---

## 11. Open verifications (first tasks of the build session)

1. Trustless Work: can a contract address fund an escrow and be the receiver? If not, use `contracts/escrow`.
2. Trustless Work: request a testnet API key; confirm how `platformFee` and any protocol fee change the split.
3. Fystack: create the supplier wallet on `STELLAR_TESTNET`; test a transfer with a memo and signing an external XDR.
4. SE050C1: P-256 signing on the card; low-S normalisation; public key export. **Done 2026-12-11** (docs/verification-log.md).
5. Gaian: sign and broadcast an order transaction, verify, and check whether the sandbox reaches `completed`.
6. Gaian API notes found in testing: `X-Request-ID` is mandatory and must be a UUID; the verify endpoint returns HTTP 200 even when verification fails.
7. Stellar Passport: registration state, builder profile with GitHub, repository link, possibility of a second submission.

---

## 12. Build order

| Days | Work |
|---|---|
| 1–3 | Contracts and server with simulated uplinks (`tools/simulate`); verifications 1 to 3 |
| 4–6 | Firmware: LoRaWAN, SE050, stock logic, buttons; verification 4 |
| 7–8 | End to end with cards and gateways; Fystack and Gaian payout; verification 5 |
| 9 | README, demo script, demo video |
| 10 | Reserve |

Decision point at the end of day 6: if the on-chain SE050 signature check does not work, move the check to the server, keep the flow, and state it in the README.
