# Build Your Bridge: submission notes

SteBriTra's entry in the *Build Your Bridge* hackathon (Stellar Chile, Stellar Türkiye and Rise In), submitted on
Stellar Passport. This hackathon is not run on DoraHacks; [dorahack.md](dorahack.md) is the separate DoraHacks BUIDL text.

- Submission deadline: 20 Dec 2026; Passport accepts edits until 21 Dec 2026, 05:59 Europe/Istanbul.
- Submitted on Passport to the *Build your Bridge* challenge (the form allows one challenge); last update 17 Dec 2026.
  Builder profile: https://demo.stellarpassport.xyz/builder/emresensoy
- Video: https://youtu.be/fAGwyG9tQXA · Live demo (Stellar testnet): https://stebritra.com ·
  Code: https://github.com/emresensoy/SteBriTra

## Tracks

- **Build Your Bridge track: Payments & Remittances.** A machine that pays its own suppliers across borders, in
  USDC on Stellar, with the coffee grower paid in Vietnamese dong.
- **Sponsored track: Stellar Payments with Fystack & Gaian** (requires at least one of the two APIs; we use both):
  - Fystack: the coffee supplier's payee is a Fystack MPC wallet, created and opted in to USDC through the Fystack
    API. It pays the supplier's payout to Gaian with a Fystack withdrawal that carries Gaian's memo.
  - Gaian: USDC to VND payout to a VietQR beneficiary. Paid from the Fystack wallet for the demo's three coffee
    orders on 16 Dec 2026 (209,000 VND, Gaian sandbox); Gaian's sandbox failure outcomes were tested too.
  - Evidence: [verification-log.md](verification-log.md), entries of 2026-12-16.

## Ecosystem tools (bonus for two or more)

- **Reflector:** TRY/USD rate for pricing the orders.
- **Trustless Work:** one escrow per supply order, released on delivery.

Not claimed: Passkey Kit / Smart Wallets. The machine's wallet is our own Soroban contract that checks P-256
signatures made by the SE050 secure element (`secp256r1_verify`). It is not a smart-wallet account (no
`__check_auth`) and does not use Passkey Kit.

## Eligibility (required)

- [x] Every team member has a Stellar Passport builder profile with GitHub connected.
- [x] Registered for the hackathon on Stellar Passport.
- [x] The public repository is linked on Stellar Passport.

## What makes a strong submission

- A working demo: https://stebritra.com, with every step a public testnet transaction (ledger:
  [ledger/money-flow.pdf](ledger/money-flow.pdf)).
- A README that explains what it does, how to run it and which Stellar tools are used:
  [README.md](../README.md), details and run steps in [README_DETAILED.md](../README_DETAILED.md).
- A real problem for real users: small cross-border supplier payments without invoices, bank transfers or trust
  in whoever holds the money.
