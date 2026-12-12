# Contracts

Soroban contracts (Rust, `soroban-sdk` 30.0.0).

| Contract | Role |
|---|---|
| `machine-wallet` | Holds the vending machine's USDC. Accepts only orders and delivery confirmations signed by the card (P-256, SHA-256, low-S), with a strictly increasing counter. Enforces per-order and daily limits and the payee list. Drives the Trustless Work escrow directly: funds it, marks the milestone, approves and releases it, and opens a dispute when an order expires. |
| `splitter` | Receives the released escrow funds and pays supplier, order-packet gateway, acceptance-packet gateway and confirmation-packet gateway (9400 : 100 : 100 : 100, D-013). The platform's 3 % is taken by the escrow (`platformFee`). Unregistered or failing gateway shares go to the fund account. |

No own escrow contract: Trustless Work accepts contract addresses in every role (see `docs/decisions.md` D-001).

## Order flow on-chain

1. The server deploys a Trustless Work single-release escrow through the API: approver, release signer and service provider = machine wallet; receiver = splitter; dispute resolver = server account; `platformFee` 3.
2. `place_order(message, signature, amount, escrow)`, operator-signed: checks the card signature, counter, payee, limits and the escrow's roles and amount, then calls `fund_escrow`.
3. `confirm_delivery(message, signature, proof)`, card-signed, anyone may submit: marks the listed orders confirmed. `proof` is reserved for an NFC authenticity tag and must be empty.
4. `release(order_ref, order_gateway, accept_gateway, confirm_gateway)`, operator-signed: `change_milestone_status`, `approve_milestone`, `release_funds`, then `splitter.distribute`.
5. `expire(order_ref)`, anyone, after `order_timeout`: opens a dispute so the resolver can return the funds to the wallet.

Effective shares of an order: supplier about 93.7 %, each of the three gateways about 1.0 %, platform 3 %, Trustless Work protocol fee 0.3 %.

## Build and test

Requires Rust (stable, target `wasm32v1-none`) and the `stellar` CLI.

Linux / macOS:

```sh
cd contracts
cargo test
stellar contract build
```

Windows (PowerShell): the same commands.

```powershell
cd contracts
cargo test
stellar contract build
```

The unit tests replace the Trustless Work escrow with `MockEscrow` (same interface, role checks and fees). The real escrow was tested on testnet (`docs/verification-log.md`).

## Deploy (testnet)

```sh
cd tools/setup-testnet
npm ci
npm start        # accounts, trustlines, test USDC
npm run deploy   # splitter, machine wallet, wallet allowed in splitter, 60 USDC top-up
```

The machine wallet starts with a simulator card key. `tools/provision-card` replaces it with the SE050 key of Card A (`set_device`).

## Deployed addresses (testnet)

| Item | Address |
|---|---|
| splitter | `CARDPHTUZRKI3IC6IB424C5DBN6XGYUFOAGBBLN2GCS4KUOG6OSXX7AU` |
| machine-wallet | `CDIXKBBCQPOJMB7GLGPBAL5TMQUTDDMLWZRBPFFVYWFS3CDVHK4P62GG` |
| USDC (SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Trustless Work fee address | `GA6KH5VWPCHBOEF63X57SPX6T4H366YFFKKGCVDBTXT2N7JVL6PJCK7G` |

The coffee supplier payee is the Fystack wallet `GAQW26JNZJLHAOBKQZ2OQE7NLT3RPGOBQ4GLCIWJXKPJO3IFJRX4AQ5Q`; the service
supplier payee is `GCO3AG6LWZSHIGYBPYBENVLTKYGP36BVT5WILGD7COFANGI4LHTZPTLG`.

These contracts and all project accounts were replaced on 2026-12-11 with new, empty ones (the earlier machine wallet
was `CAATQQ4AQXH2HUGSM3LHXDKE5EXFWGFIDLSU4X6TOXHVVPAUYS4KLP56`). The new machine wallet was deployed without the
60 USDC top-up and funded by hand. On the same day the machine wallet was deployed again with `split_sale`,
`record_deposit` and `upgrade` (D-008); the replaced one is `CBOYY2R57PSE7AM7XH4SS2LHRUSEBET6KU35KR3QUNPUYS4NQM72L2KU`. From now on the owner can
change the code with `upgrade` and the address stays.
