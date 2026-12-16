# SteBriTra: a coffee machine that pays its own suppliers

**SteBriTra = Stellar Bridge for Trade.** Machines that sell, buy and pay, safely, on their own.

**Video (4:04):** https://youtu.be/fAGwyG9tQXA · **Live demo (Stellar testnet):** https://stebritra.com · **Code (MIT):** https://github.com/emresensoy/SteBriTra

## The problem

A vending machine knows exactly when it runs out of coffee, cups or milk, but paying for the refill still needs people: someone orders, someone invoices, someone approves a bank transfer, often across borders and currencies. Our coffee comes from Vietnam and the machine stands in Türkiye. Small cross-border supplier payments are slow, costly and need trust in whoever holds the money.

SteBriTra lets the machine order and pay by itself, safely: it can only spend within hard limits, only to known suppliers, and only after the goods have arrived.

## How it works

1. **A customer buys a cup.** They scan the QR code on the machine with a Stellar wallet (tested with Freighter) and pay 2 USDC to the machine's wallet contract. The server sees the payment and tells the machine over LoRaWAN within seconds. The contract shares out every sale by a fixed rule: 3 % to the platform, 2 % to the owner of the LoRa gateway that serves the machine.
2. **The machine orders.** When stock runs low, the machine's board (ESP32-S3) builds an order and signs it with the P-256 key inside its **NXP SE050 secure element**. The key never leaves the chip. The order travels over **LoRa radio** through community gateways and The Things Network.
3. **The money is locked.** The server prices the order in Turkish lira with the **Reflector** TRY/USD rate and creates a **Trustless Work** escrow. The machine's Soroban wallet contract verifies the chip's signature on-chain (`secp256r1_verify`), checks a strictly increasing counter (no replays), the supplier and the limits (5 USDC per order, 50 per day), and only then funds the escrow.
4. **The supplier accepts.** The order notice reaches the coffee supplier's own board in Vietnam (Card B), which signs an acceptance with *its* SE050 key. The wallet checks that signature too; a coffee order cannot be paid without it.
5. **Delivery and payment.** When the goods arrive, a long press on the machine signs a delivery confirmation. The escrow is released and a splitter contract pays everyone in one transaction: the supplier ~93.7 %, the gateways that carried the order, the acceptance and the confirmation 1 % each, the platform 3 %, Trustless Work 0.3 %.
6. **Local money.** The coffee supplier's USDC goes to its **Fystack** MPC custody wallet. From that wallet it is paid out in Vietnamese dong to a VietQR bank code through **Gaian** (sandbox; done on 16 Dec 2026 for the demo's three coffee orders, 209,000 VND).

## The demo, 12 to 16 December 2026

From a zero point, 32 cups were paid with a phone wallet and the machine placed 8 supply orders by itself, to the coffee grower and to the cups and milk supplier. All 8 were accepted by the suppliers' boards, delivered and paid, every step a public testnet transaction. On 16 December the coffee grower's share was paid out in Vietnamese dong (209,000 VND, Gaian sandbox). A step-by-step ledger checks every account's balance after each step (0 differences).

## Key features

- **A hardware-signed smart wallet:** a vending machine with its own Soroban wallet that only its secure chip can spend from, within on-chain limits.
- **Pay-on-delivery escrow** for machine-to-supplier payments (Trustless Work).
- **Two-party hardware proof:** the machine signs the order and the delivery; the supplier's board signs its acceptance. All signatures are verified on-chain.
- **Automatic revenue sharing:** every sale and every order is split on-chain; the owner of every gateway that carried one of an order's three signed messages (order, acceptance, delivery) earns a share, so running a gateway pays.
- **Pricing in local currency** with a live Reflector rate; payout in local currency (VND) through Gaian.
- **Works without internet at the machine:** low-power LoRaWAN instead of Wi-Fi or SIM. The boards run LoRaWAN Class C, so payments and order notices arrive in seconds.
- **Fully auditable:** a step-by-step ledger shows every transaction since the starting point with every account's balance, plus a plain-language explainer.
- **Web app:** live view of sales and orders, a supplier panel with VND payout, and gateway commissions.

## Tech stack

- **Stellar / Soroban (Rust):** machine wallet contract (P-256 signature check, counters, limits, payees, sale split, supplier acceptance, in-place upgrade) and splitter contract. USDC on testnet.
- **Trustless Work:** single-release escrow per order.
- **Reflector:** TRY/USD price feed.
- **Gaian:** USDC to VND off-ramp to VietQR (sandbox).
- **Fystack:** MPC custody wallet for the Vietnamese supplier (sandbox).
- **The Things Network:** LoRaWAN EU868, uplink webhook and downlinks; Heltec HT-M2808 gateways.
- **Hardware:** our own EserLink Core Board v1.0 (ESP32-S3, SX1262 LoRa, NXP SE050 secure element, TFT display).
- **Firmware:** ESP-IDF 5.3 (C/C++), RadioLib LoRaWAN, NXP Plug & Trust middleware.
- **Server:** Node.js / TypeScript, SQLite, Stellar SDK; static web front end; nginx.

## Hackathon requirements

- **Built on Stellar:** two Soroban contracts on testnet. Machine wallet `CDIXKBBCQPOJMB7GLGPBAL5TMQUTDDMLWZRBPFFVYWFS3CDVHK4P62GG`, splitter `CAPVK7SOGXSXUI3OQ24EM76Y6CZ7GYK435AD5GHS4DIJVEJ3QGNSSKAX`.
- **Ecosystem tools:** Smart Wallet (hardware-signed wallet contract), Reflector, Trustless Work.
- **Sponsored track (Fystack / Gaian):** Fystack: the coffee supplier's payee is a Fystack MPC wallet, created and opted in to USDC through the Fystack API. Gaian: USDC to VND payout to a VietQR beneficiary, paid from the Fystack wallet and completed in the Gaian sandbox for the live demo's coffee orders; Gaian's sandbox failure outcomes were tested too.
- **Open source:** public repository, MIT licence, with architecture, message format, decisions and a verification log with transaction links.

## What is real and what is test

| Part | Status |
|---|---|
| SE050 signatures (machine and supplier boards) | Real hardware; verified on-chain |
| LoRaWAN through TTN and three of our gateways in İzmir | Real |
| Wallet, escrow, split | Real contracts on Stellar **testnet**; test USDC |
| Customer payment | Real phone wallet payment (Freighter) on testnet |
| TRY/USD rate | Real, from Reflector (mainnet feed, read by the server) |
| VND payout | Gaian sandbox with a test VietQR beneficiary (VND side simulated). The live demo's coffee share was paid from the supplier's Fystack wallet through Gaian on 16 Dec; the Fystack withdrawal is approved by hand in the Fystack dashboard |
| Coffee machine | A board stands in for the machine; delivery is confirmed with a button (NFC tag on the roadmap) |
| Gateway attribution | Taken from TTN metadata by the server; not proven on-chain |
