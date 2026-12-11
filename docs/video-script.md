# Demo video script

Length: about 3 minutes. Language: English. Format: screen recording plus camera shots of the boards, with voice-over.

Rules for the video:

- Show only what really happened in the recording. Every simulated part is named on screen.
- If simulator mode is used (see [demo-script.md](demo-script.md)), show the purple **simulated** badge and say "simulated card" in the voice-over.
- Long waits (escrow deployment, Class A downlinks to Cards B and C, payout) are cut or sped up. Show a small "sped up" label when they are.
- Sales 1 to 9 are recorded before the recording with the console command `sale` (no payment). Say so on screen. Sale 10 is a real wallet payment.

| # | Time | Picture | Voice-over | On-screen text |
|---|---|---|---|---|
| 1 | 0:00–0:15 | Coffee machine mock-up with Card A. Cut to Card B with a Vietnam label and Card C with a Türkiye label | "This coffee machine in Türkiye buys its own supplies. Coffee from Vietnam, cups and milk from Türkiye. Nobody sends an invoice, and nobody approves a bank transfer." | SteBriTra: a machine that pays its own suppliers |
| 2 | 0:15–0:35 | Close-up of Card A: ESP32-S3, LoRa radio, SE050 chip, the QR code and "Pay 2 USDC" on its display. Then the live view tiles | "The machine has a wallet contract on Stellar. Customers pay into it, and only this secure chip can approve a payment out of it, within the owner's limits: five dollars per order, fifty per day." | Signer: SE050 P-256 key · Limits: 5 USDC / order, 50 USDC / day |
| 3 | 0:35–0:55 | A phone with Freighter scans the QR code on Card A and sends 2 USDC. Card A shows "Paid sale" and its stock screen: coffee, cups and milk turn yellow | "A customer scans the machine with a wallet and pays two dollars in USDC, one hundred lira for a cup. The server sees the payment on Stellar and tells the machine over LoRa within seconds. This was the tenth sale: coffee, cups and milk reach their limits, and the card builds two orders and signs them in the chip." | Sales 1–9 recorded earlier on the console (no payment) · test USDC on Stellar testnet |
| 4 | 0:55–1:20 | Live view: two orders appear as requested, then escrowed. Click the coffee order; the timeline opens | "The order travels over LoRa through a community gateway and The Things Network. The server prices it in lira with the Reflector rate and deploys a Trustless Work escrow. The wallet contract checks the chip's signature, the counter, the supplier and the limits, and then locks the USDC." | 45 TRY = 0.88 USDC · locked in escrow |
| 5 | 1:20–1:30 | Stellar Expert: the funding transaction | "Everything is on-chain and public." | Stellar testnet |
| 6 | 1:30–1:40 | Card B display: order notice | "The supplier's board receives the order." | |
| 7 | 1:40–2:00 | Delivery box placed next to the machine. Long press on USER. Live view: delivery confirmed, then released | "The delivery arrives. A long press signs the confirmation. The escrow is released." | Delivery proof: button press today, NFC tag on the roadmap |
| 8 | 2:00–2:20 | Order detail: the split. Then the gateways page with commissions | "The supplier gets about ninety-five percent. The two gateways that carried the order and the confirmation earn one percent each, so running a gateway pays. The platform takes three." | Supplier ~94.7 % · gateways 1 % + 1 % · platform 3 % · Trustless Work 0.3 % |
| 9 | 2:20–2:45 | Supplier panel: press "Pay out to VND". The payout row becomes completed. Stellar Expert transaction | "The coffee supplier in Vietnam needs no crypto wallet. Gaian converts the USDC and pays dong to a VietQR bank code." | ≈ 16,000 VND · Gaian sandbox |
| 10 | 2:45–3:00 | The three boards side by side, then the stebritra.com live view | "One machine, two countries, three gateway owners, settled on Stellar. SteBriTra." | stebritra.com · github.com/emresensoy/SteBriTra · Stellar testnet, Gaian sandbox |

## Recording checklist

- Run the checks in [demo-script.md](demo-script.md) section 2 first.
- Use a fresh demo state: stock reset, then nine sales on Card A's console (demo-script.md section 2), no open orders, unpaid share 0.
- The phone: Freighter on Testnet with at least 2 USDC (Circle test USDC) and some XLM for fees.
- TTN fair use allows about 10 downlinks per device per day. Each paid sale and each acknowledgement is one downlink to Card A, so rehearse on a different day from the recording or keep rehearsals short.
- Browser zoom 125 %, window 1920 × 1080, dark terminal theme.
- Record the board shots and the screen at the same time, or cut them together by the order timestamps.
- Before publishing, check that no token, key or `.env` content is visible in any frame (browser autofill, terminal history, address bar).
