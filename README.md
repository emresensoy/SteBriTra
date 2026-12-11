# SteBriTra

**A coffee vending machine that pays its own suppliers on Stellar.**

Built for the *Build Your Bridge* hackathon (Stellar Passport).

## The idea

A vending machine in Türkiye knows when it is running out of coffee, cups or milk. SteBriTra lets the machine order supplies and pay for them by itself, with no person in between:

1. **The machine orders.** When stock runs low, the machine's board signs an order with its secure chip and sends it over LoRa.
2. **The money is locked.** The machine's wallet on Stellar checks the signature and its spending limits, then locks the payment in escrow (USDC).
3. **The supplier delivers.** When the delivery arrives, a button press on the machine signs a confirmation.
4. **Everyone is paid.** The escrow is released. The supplier gets about 94.7 %. Each of the two LoRa gateways that carried the packets gets about 1 %, and the platform gets 3 %.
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
| Hardware signature (SE050 secure element) | Real by design. **Today:** a software key on the simulator; the board firmware is in progress |
| LoRa transport through TTN and three gateways | Real by design. **Today:** simulated uplinks; devices are registered on TTN |
| Wallet limits, escrow, split | Real, on Stellar testnet |
| TRY/USD rate | Real value from Reflector mainnet, read by the server (the testnet feed has no TRY) |
| VND payout | Gaian sandbox with Gaian's test VietQR beneficiary |
| Coffee sale | Simulated by a button press |
| Delivery proof | Button press. An NFC authenticity tag is on the roadmap |
| Gateway attribution | Reported by the server from TTN metadata; not proven on-chain |

## Status (11 Dec 2026)

Working end to end on testnet with the card simulator: signed order → escrow → confirmation → release → split → VND payout. Web pages: live view, supplier panel, gateway registration. Firmware for the boards is next.

## More

- Live demo (Stellar testnet): https://stebritra.com
- Demo walkthrough and video script: [docs/demo-script.md](docs/demo-script.md), [docs/video-script.md](docs/video-script.md)
- How it works, the money flow, trust assumptions and how to run it: [README_DETAILED.md](README_DETAILED.md)
- Specification: [ARCHITECTURE.md](ARCHITECTURE.md)
- Test evidence with transaction links: [docs/verification-log.md](docs/verification-log.md)

License: MIT
