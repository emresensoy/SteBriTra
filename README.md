# SteBriTra

[![CI](https://github.com/emresensoy/SteBriTra/actions/workflows/ci.yml/badge.svg)](https://github.com/emresensoy/SteBriTra/actions/workflows/ci.yml)

**A coffee vending machine that pays its own suppliers on Stellar.**

Built for the *Build Your Bridge* hackathon (Stellar Passport).

**Video (4:04):** [A coffee machine that pays its own suppliers](https://youtu.be/fAGwyG9tQXA)

[![SteBriTra explainer video](docs/brand/video-thumbnail.jpg)](https://youtu.be/fAGwyG9tQXA)

## The idea

A vending machine in Türkiye knows when it is running out of coffee, cups or milk. SteBriTra lets the machine order supplies and pay for them by itself, with no person in between:

1. **The machine orders.** When stock runs low, the machine's board signs an order with its secure chip and sends it over LoRa.
2. **The money is locked.** The machine's wallet on Stellar checks the signature and its spending limits, then locks the payment in escrow (USDC).
3. **The supplier delivers.** When the delivery arrives, a button press on the machine signs a confirmation.
4. **Everyone is paid.** The escrow is released. The supplier gets about 93.7 %. Each LoRa gateway that carried one of the order's three signed packets (order, acceptance, confirmation) gets about 1 %, and the platform gets 3 %.
5. **Local money.** The coffee supplier in Vietnam receives Vietnamese dong (VND) on a VietQR bank code.

The machine never holds a private key that can leave the chip. It can only spend within its limits and only to registered suppliers.

## Built with

- **Stellar / Soroban:** a wallet contract signed by the hardware (P-256), and a splitter contract.
- **Trustless Work:** escrow.
- **Reflector:** live TRY/USD rate for pricing.
- **Gaian:** USDC to VND payout.
- **Fystack:** custody wallet for the supplier.
- **The Things Network:** LoRaWAN transport.

## What is real and what is simulated

| Part | Status |
|---|---|
| Hardware signature (SE050 secure element) | Real. Card A signs orders and delivery confirmations, Card B signs its acceptance of coffee orders, each with its own SE050 key; the wallet contract checks both signatures on-chain |
| LoRa transport through TTN and three gateways | Real for cards A, B and C: orders, acceptances, confirmations and acknowledgements went over LoRaWAN through our three gateways (Dec 2026) |
| Wallet limits, escrow, split | Real, on Stellar testnet |
| TRY/USD rate | Real value from Reflector mainnet, read by the server (the testnet feed has no TRY) |
| VND payout | Gaian sandbox with Gaian's test VietQR beneficiary (VND side simulated by the sandbox). On 2026-12-16 the coffee supplier's share (8.29 test USDC, 209,000 VND) was paid from its Fystack wallet to Gaian; the Fystack withdrawal still needs an approval click in the Fystack dashboard |
| Coffee sale | Real on testnet: the customer scans the QR code on the machine with a mobile wallet (tested with Freighter) and pays 2 USDC (test USDC; one cup, 100 TRY) to the machine wallet contract; the sale request reaches the card over LoRaWAN. |
| Delivery proof | Button press. An NFC authenticity tag is on the roadmap |
| Gateway attribution | Reported by the server from TTN metadata; not proven on-chain |

## Status (16 Dec 2026)

Working end to end on testnet: signed order → escrow → supplier acceptance → confirmation → release → split → VND payout. Cards A, B and C (real boards) place, accept and confirm orders over LoRaWAN; Card A's orders and confirmations and Card B's acceptances carry SE050 signatures. The coffee supplier's share was paid out in VND from its Fystack wallet through Gaian (sandbox). Web pages: live view, supplier panel, gateway registration. Next: an NFC authenticity tag as delivery proof (roadmap).

## Run it

Needs Rust with the `wasm32v1-none` target, Stellar CLI and Node.js 24. Versions and all steps: [README_DETAILED.md, section 9](README_DETAILED.md#9-run-it).

Linux / macOS:

```sh
cp .env.example server/.env          # fill in sandbox / testnet keys; never commit it
(cd contracts && cargo test && stellar contract build)
(cd tools/setup-testnet && npm ci && npm start && npm run deploy)
(cd server && npm ci && npm test && npm start)
# second terminal: simulated machine
(cd tools/simulate && npm ci && npm run sim -- demo)
```

Windows (PowerShell):

```powershell
Copy-Item .env.example server\.env   # fill in sandbox / testnet keys; never commit it
cd contracts; cargo test; stellar contract build; cd ..
cd tools\setup-testnet; npm ci; npm start; npm run deploy; cd ..\..
cd server; npm ci; npm test; npm start
# second terminal: simulated machine
cd tools\simulate; npm ci; npm run sim -- demo
```

Then open `http://127.0.0.1:<PORT>/` (live view, supplier panel, gateways). Firmware for the real boards: `cd firmware && idf.py build` (ESP-IDF 5.3.1).

## More

- Live demo (Stellar testnet): https://stebritra.com
- Explainer video: https://youtu.be/fAGwyG9tQXA
- Demo walkthrough and video script: [docs/demo-script.md](docs/demo-script.md), [docs/video-script.md](docs/video-script.md)
- How it works, the money flow, trust assumptions and how to run it: [README_DETAILED.md](README_DETAILED.md)
- Specification: [ARCHITECTURE.md](ARCHITECTURE.md)
- Test evidence with transaction links: [docs/verification-log.md](docs/verification-log.md)
- Build Your Bridge submission notes (tracks, sponsor APIs, eligibility): [docs/build-your-bridge.md](docs/build-your-bridge.md)

License: MIT
