# Verification log

Results of the open verifications in `ARCHITECTURE.md` section 11. Testnet and sandbox only.
Public addresses and transaction hashes are listed so every claim can be checked on an explorer.

## 2026-12-11 — Gaian sandbox payout (verification 5): works end to end

Flow: quote → order → check the XDR → sign with the payout account → submit to Horizon → `verify` → poll.

- Quote: 100,000 VND to Gaian's test VietQR = 4.0689789 USDC (`chainId` 148, `fromAddress` = payout account).
- The payout account (`GBJMXXPESTBM723YOZBHEYKPIUG7OK265H74ATYHWAS3TOPJBMQNK65D`) does **not** need to be linked to the Gaian user. `fromAddress` alone is enough.
- The order XDR had exactly one USDC payment to `depositAddress`, the quoted amount, and a text memo. All checks passed before signing.
- Payment tx: `17a61c8531824cf5baaa95a91c2798e0e0d9b4f052069d2d7202c231c4a5a3c0`.
- `verify`: `status 1`, `statusLabel: verified`, message `verified and dispatched`.
- Order status reached `10` (`completed`) within 10 seconds.

The payout account got its USDC from the testnet DEX (path payment XLM → USDC, issuer `GBBD47IF…LFLA5`). The DEX has enough liquidity, so `tools/setup-testnet` can fund accounts the same way.

## 2026-12-11 — Fystack sandbox (verification 3): wallet works, memo and XDR signing open

- Wallet `supplier-vn` (MPC, purpose `general`, network `STELLAR_TESTNET`) created. Stellar address: `GBNOO2KOUXUKAMPL4NMUTLMHPPL2TL64V5HODWLMKVQWR7P4ODIETGF4`. The same address is returned for the USDC and XLM asset IDs.
- `wallet_purpose` accepts `general`, `user`, `gas_tank`, `payment`, `one_time_use` (`custody` from the SDK enum is rejected).
- The address did not exist on-chain after creation. It was activated with friendbot (testnet XLM).
- USDC `asset_opt_in_status` is `none`. No API endpoint for the trustline (opt-in) has been found yet.
- `request-withdrawal` accepts a `memo` field. The test withdrawal (1 XLM) waited in `PENDING_APPROVAL` until it was approved in the Fystack dashboard, then reached `SUCCESS`. Payment tx `50bf3246fc1ee9f1…` carries the **text memo** `stb-memo-test-1` on-chain. Automated payouts need an auto-approve policy.
- External XDR signing (`POST /web3/transaction/{wallet_id}/signRaw`): `403 Web3 signing is disabled for this wallet`.
- Request signing note: Fystack rejects a second request with the same timestamp and path (`Request signature already used`). The query string is not part of the signed path, so two GET requests to the same path within one second collide.

## 2026-12-11 — Trustless Work (verifications 1 and 2): contract roles work on-chain

Test: a probe contract `CBZZEE7K2CEH2E6QNXOEFWZXSCLJUHODQWWGPPMM37VM4AQBFCYKHFYE` was the funder, approver, release signer and receiver of escrow `CDBRSYBINF2FYOMPX5N3MRT2QQRBY3LFQ3MSPTCZNIZN6ORQDXWT2MPE` (single-release, 1 USDC, `platformFee` 3). The service provider and dispute resolver were plain accounts.

- Deploy through the API with `C…` roles: accepted.
- `POST /escrow/single-release/fund-escrow` with a `C…` signer: rejected (`invalid version byte. expected 48, got 16`). The API builds transactions only for `G…` signers.
- Calling the escrow contract directly from the probe contract works:
  - `fund_escrow(signer = probe, expected_escrow = get_escrow(), amount)`. The probe authorises the nested `token.transfer(probe, escrow, amount)` with `authorize_as_current_contract`.
  - `approve_milestone(0, approver = probe)`.
  - `release_funds(release_signer = probe, trustless_work_address)`.
- `change_milestone_status` was done through the API by the service provider account.
- Release result: receiver (probe) +0.967, platform +0.03, Trustless Work `GA6KH5VWPCHBOEF63X57SPX6T4H366YFFKKGCVDBTXT2N7JVL6PJCK7G` +0.003. Escrow balance 0.

Consequences:

- `contracts/escrow` (fallback) is not needed. The machine wallet calls the Trustless Work escrow contract directly.
- The platform share (3 %) can be taken by the Trustless Work `platformFee`. The protocol fee (0.3 %) is extra and comes out of the escrow too.
- The splitter receives 96.7 % of the order amount. It divides its balance in the ratio 9500 : 100 : 100, so the supplier gets about 94.7 % of the order amount instead of 95 %.
- Earlier PoC (2026-12-03): the dispute resolver can send the whole escrow to any address. The dispute resolver key is a trust point and must be stated in the README.

## 2026-12-11 — Machine wallet + splitter + Trustless Work on testnet: end to end

Order 1, signed with the simulator card key (P-256, low-S), 0.9 USDC, coffee supplier:

- Escrow `CBFTRF72XNE73XM67GFVHB6XK7PP2W7M77E7KIG6YJMOVYP47MY2XV4P` deployed through the Trustless Work API (wallet as approver, release signer and service provider; splitter as receiver).
- `place_order`: signature, counter, limits and escrow roles checked; escrow funded by the wallet contract.
- `confirm_delivery`: order confirmed; confirmation hash `55dcbff0…1991` stored and later written as milestone evidence.
- `release`: splitter received 0.8703 USDC (96.7 %). Supplier (payout account) +0.8523558 (94.7 %), gateway owner 1 +0.0089721, gateway owner 2 +0.0089721, platform +0.027 (3 %).

The SE050 key is not used yet; that is verification 4.

## 2026-12-11 — Server + simulator: full flow on testnet and Gaian sandbox

`tools/simulate demo` (simulated card and LoRa, real everything else), Reflector rate 1 USD = 51.19 TRY:

| Order | Items | TRY | Escrow (USDC) | Splitter received | Supplier share | State |
|---|---|---|---|---|---|---|
| 3 | coffee | 45 | 0.88 | 0.85096 | 0.8334146 | paid_out |
| 4 | cups + milk | 85 | 1.67 | 1.61489 | 1.5815934 | released |
| 5 | water | 25 | 0.49 | 0.47383 | 0.4640604 | released |
| 6 | cleaning | 35 | 0.69 | 0.66723 | 0.6534728 | released |

- Orders were placed at sales 10, 10, 14 and 20, as specified. One confirmation (counter 7) confirmed all four.
- Gateway shares: `emre-gateway-ucuncu` (order packets) and `emre-gateway-one` (confirmation) each earned 0.0371844 USDC.
- Coffee payout: Gaian order `3f5d4515-c904-49bb-b03c-3f34576c442a`, 16,000 VND for 0.8137958 USDC, `completed`. Tx `8ed603512763e2819dfe6e48b4d1958061b10f1319ce91b6ae694b42add27e51`.
- Gaian sandbox needs at least 10,000 VND per payout and charged a fixed fee of about 0.19 USDC.

## 2026-12-11 — Public deployment and TTN webhook

- https://stebritra.com serves the web pages and the API (systemd `stebritra-server` behind nginx, Let's Encrypt). See `deploy/README.md`.
- TTN webhook `stebritra-server` on application `stebritra`: uplink messages only, JSON, `https://stebritra.com/ttn/uplink`, `Authorization: Bearer` with the webhook secret.
- Check with TTN's "simulate uplink" from `card-d` (unused device, 1-byte payload): TTN delivered it (nginx log `POST /ttn/uplink 202` from a TTN address), the server accepted the webhook secret and ignored the message. No order was created. A request without the secret gets 401.
- Not yet tested: a real uplink from a board, downlinks to the boards.

## 2026-12-11 — Card A (real board): SE050 signature and LoRaWAN end to end (verification 4)

Firmware `firmware/` (ESP-IDF 5.3.1) built on the server, flashed on Card A through an RFC2217 tunnel.

- SE050C1: key pair generated inside the chip (object `0x5B7E0001`), public key read (65 bytes, uncompressed).
  `sign-test` signature verified with Node.js crypto and in low-S form (`tools/provision-card`).
- `set_device`: Card A's key replaced the simulator key in the machine wallet (device id 160).
- TTN: OTAA join (LoRaWAN 1.0.3, EU868), DevAddr `260B14BC`, DR5. Packets received by `emre-gateway-one` only.
- Sales 1–10 on the card: order #2 (cups + milk, 1.66 USDC) escrowed; the coffee order was rejected with
  `OrderExists`: after `set_device` the contract counter restarted at 0 and refs 1–9 were taken by simulator orders.
  The card counter was raised to 10 (`counter 10`); the next coffee order #11 (0.88 USDC) was escrowed.
- Acknowledgements (`escrow`) and later `released` arrived on the card as Class A downlinks after heartbeats.
- Long press equivalent (`confirm`): one signed confirmation (83 bytes) for orders 2 and 11; the wallet verified the
  SE050 signature on-chain; both escrows released (splitter received 1.6052200 and 0.8509600 USDC).
- Found and fixed: an acknowledgement arriving while orders were being sent shifted the open order list
  (`flush_unsent`); one order was sent twice (the server ignored the duplicate).
- Not yet tested: supplier cards B and C (order and payment notices on the display), the three-gateway setup,
  the USER button on the board (sales and confirmation were sent from the serial console).

## 2026-12-11 — QR sale on Card A over LoRaWAN Class C

- TTN device `card-a`: `supports_class_c` set; after a rejoin the network server's MAC state shows `CLASS_C`.
- Firmware: QR code (version 2, alphanumeric) with `HTTPS://STEBRITRA.COM/B/160/<token>` on the display.
- A phone scanned the QR code and pressed Buy on `web/buy`; the server sent the sale request downlink; the card
  recorded sale 15 and showed a new token. A second request with the same token was refused by the server
  (`already used`).
- Customer payment: simulated (no money moves).
- Remote flashing works through `tools/serial-bridge` (download mode and reset without buttons).

## 2026-12-11 — QR sale paid from Freighter mobile

- Quote 2: 1.0050417 USDC. Emre paid it from Freighter mobile (testnet) to the machine wallet contract
  `CAATQQ4A…LP56`: tx `7547af845e8cc65899b8e896d846c048683555881c105077ffc00c6779c0e9eb`.
- The server matched the USDC transfer event to the quote (14:47:03.357Z) and queued the sale request downlink
  0.25 s later. Card A recorded sale 16 and showed a new QR code; the page showed "Paid".
- Freighter mobile can send USDC to a contract (C...) address.

## 2026-12-11 — Wallet scans the machine's QR code

- Freighter mobile scanner: a SEP-7 `web+stellar:pay` QR code is rejected ("invalid stellar address", with and
  without memo); a plain contract address (`C...`) is accepted.
- Card A shows the machine wallet address as a QR code and "Pay 1 USDC". Emre scanned it with Freighter mobile and
  paid 1 USDC: tx `9794acc65135615951a57a4e95d610d737c685649c4037e09f2bc03a811ce736`. The server recorded paid sale 1
  (15:06:02.479Z) and sent the sale request 0.22 s later; the card showed "Paid sale" and recorded sale 17.
- The earlier payment of 1.0050417 USDC was logged as "not a sale" after the change, as intended.


## 2026-12-11 — Card B joins; a lost acknowledgement

- Card B (COM7 through a second serial bridge, ports 4820/4821): flashed, role `supplier1`, TTN `card-b`; OTAA join
  and heartbeat uplinks reach the server (webhook `202`). Card C is not connected; its order notices stay queued
  at TTN.
- Five paid sales (1 USDC each from Freighter) created orders #14 (coffee) and #15 (cups, milk, cleaning). The server
  escrowed both and sent both acknowledgements 14 s apart; Card A received #15 but not #14, so #14 stayed `sent`
  and could not be confirmed. After the acknowledgement was pushed again by hand, Card A showed `escrow`; the long
  press confirmed #13, #15 and later #14, and all three were released.
- Fix: Card A sends an order again when it has no acknowledgement after 2 minutes; the server answers a repeated
  order with the acknowledgement of its current state (at most once a minute per order). Server unit test added;
  Card A reflashed. The firmware resend path has not yet been seen live (it needs a lost downlink).
- A 1 USDC payment sent by mistake from Freighter on mainnet to the same `C...` address is lost: mainnet has no
  contract at that address (contract ids depend on the network), and Circle USDC has clawback disabled. The demo
  checklist must make sure the wallet is on Testnet.

## 2026-12-11 — All project accounts replaced with new, empty ones

- At Emre's request every account the project controls was replaced; software and firmware code are unchanged.
  The old accounts and the old machine wallet keep their balances (keys kept in a backup of the server env).
- New keys for fee payer, machine owner, platform, fund, gateway owners 1–3, service provider and payout account;
  Emre funded them with testnet XLM; USDC trustlines added. New Fystack sandbox wallet `supplier-vn-2`
  (`GBFJZUNB…2FO3`), USDC opt-in through the Fystack API (trustline on-chain, issuer `GBBD47IF…FLA5`).
- New splitter `CARDPHTU…X7AU` and machine wallet `CBOYY2R5…L2KU`, deployed without the 60 USDC top-up.
  Coffee payee: the new Fystack wallet; service payee: the new service provider account.
- Card A's SE050 key (read from the old wallet's `device`) registered with `set_device` (device 160, counter 0).
  Card A's QR address changes with `STEBRITRA_PAY_ADDRESS`; Card A must be reflashed.
- Unchanged (not ours): the Trustless Work fee address, the USDC issuer and the Gaian side.
- Follow-up: the gateway registry (`GATEWAY_REGISTRY_SEED` and the `gateways` table) still named the old gateway
  owners; corrected to the new accounts before any new order. The server database's orders, order events,
  confirmations, paid sales and payouts were cleared (backup kept on the server); the gateway registry was kept.

## 2026-12-11 — Zero day (baseline for the demo)

State recorded at Emre's request; everything below starts from here. Code: commit `eb92a59` (git tag `zero-day`).

- Contracts: machine wallet `CBOYY2R57PSE7AM7XH4SS2LHRUSEBET6KU35KR3QUNPUYS4NQM72L2KU` (device 160, contract counter 0,
  spent today 0), splitter `CARDPHTUZRKI3IC6IB424C5DBN6XGYUFOAGBBLN2GCS4KUOG6OSXX7AU`.
- Balances (testnet): machine wallet 20 USDC (and 10,000 XLM from friendbot); splitter 0 USDC (10,000 XLM); every
  project account 0 USDC and about 10,000 XLM (fee payer 9,999.97, platform 9,999.98 after the deploy fees).
- Prices: a cup 100 TRY, charged as 2 USDC (D-007).
- Server database: no orders, confirmations, paid sales or payouts; gateway registry: `emre-gateway-ucuncu`,
  `-one`, `-ofis` → gateway owners 1, 2, 3.
- Card A: QR code "Pay 2 USDC" to the machine wallet; sales 0, full stock (coffee 20, cups 20, milk 2000 ml,
  water 4000 ml, cleaning counter 0), no open orders, message counter 17 (never goes back; the contract accepts 18
  and up). LoRaWAN Class C, joined.
- Card B: supplier 1, joined, no orders. Card C: not connected.
- TTN downlink queues of card-a and card-b: empty.
- Snapshots kept on the server (not in the repository): the server env and the database at this point.

## 2026-12-11 — Sale 1, then every sale split by the contract (D-008)

- Sale 1: Emre paid 2 USDC from Freighter to the machine wallet (tx `91d030e8…e683`). The server saw it, sent the
  sale request; Card A recorded sale 1 (coffee 20 → 19). Not split (before D-008).
- New machine wallet `CDIXKBBCQPOJMB7GLGPBAL5TMQUTDDMLWZRBPFFVYWFS3CDVHK4P62GG` with `split_sale` (operator; fixed
  2 USDC price, 3 % platform, 2 % gateway owner or fund), `record_deposit`, `unsplit` and `upgrade`. Deployed with
  `tools/setup-testnet` (`npm run deploy`, no top-up). Same payees; Card A's SE050 key set with `set_device`
  (device 160). Splitter: new wallet allowed, old wallet `CBOYY2R5…L2KU` no longer allowed.
- Card A reflashed: QR "Pay 2 USDC to CDIXKBBC…62GG" shown in `status`. Sales count 1 and stock kept.
- Server: calls `split_sale` after each sale request (no owner key on the server); the `sale_splits` table of the
  first, `withdraw`-based version was empty and was recreated.
- The old wallet still holds 22 USDC; moving it needs Emre's approval.

## 2026-12-11 — Zero day 2 (baseline for the demo)

Recorded at Emre's request after the machine wallet change; everything below starts from here. Code: commit
`7a3b064` (git tag `zero-day-2`). Baseline file `docs/ledger/zero-day.json` (the first one: `zero-day-1.json`).

- Old wallet `CBOYY2R5…L2KU` → new wallet: 22 USDC with `withdraw` (tx `9a9abd1c…4a14`, machine owner), recorded as
  a deposit with `record_deposit` (tx `add9bc53…9011`). `unsplit` is 0, so none of it counts as sale income.
  Sale 1 was not split; it is part of this deposit.
- Contracts: machine wallet `CDIXKBBCQPOJMB7GLGPBAL5TMQUTDDMLWZRBPFFVYWFS3CDVHK4P62GG` (device 160, contract counter
  0), splitter `CARDPHTUZRKI3IC6IB424C5DBN6XGYUFOAGBBLN2GCS4KUOG6OSXX7AU`.
- Balances (testnet, ledger 6199112, 20:00:15 UTC): machine wallet 22 USDC; every project account, the splitter and
  the old wallet 0 USDC.
- Server database: no orders, confirmations, paid sales, sale splits or payouts (backup kept); gateway registry
  unchanged (`emre-gateway-ucuncu`, `-one`, `-ofis` → gateway owners 1, 2, 3).
- Card A: `stock-reset`: sales 0, coffee 20, cups 20, milk 2000 ml, water 4000 ml, cleaning 0, no open orders,
  message counter 17. QR "Pay 2 USDC" to the new wallet. Joined.
- Card B: no orders held (no order since zero day 1); its console did not answer this time. Card C: not connected.
- TTN downlink queues of card-a and card-b: empty.
- Snapshots kept on the server (not in the repository): the server env and the database at this point.

## 2026-12-11 — Card B signs its acceptance of coffee orders (D-009)

- Contract: machine wallet `CDIXKBBC…62GG` upgraded in place (wasm `4fe36e62…c8c2`): `accept_orders`,
  `set_supplier_device`, `supplier_device`, `accepted`; release needs the supplier card's acceptance when one is
  registered. State kept (Card A device 160, counter 20). `cargo test`: 20 + 8 passed.
- Card B (COM7) flashed; `device-id 176`; SE050 key read with `pubkey`; registered for supplier 1 with
  `set_supplier_device` (tx `92a5b56a…c01d`). Supplier 2 has no card.
- Server: decodes type `0x03` from supplier cards, submits it with `accept_orders`, acknowledges with result `4`,
  then releases confirmed orders. Tests 26 passed; firmware host tests 88 passed.
- Live, order #22 (coffee, 2.93 USDC, after sale 20): the order notice waited in TTN's queue until Card B's next
  uplink (Class A, 20:53:46 to about 20:56 UTC). Card B signed the acceptance with its SE050 key (counter 1) and sent
  it; the wallet recorded it (tx `51452ac7…fcbd`, `accepted(22)` set) and Card B got acknowledgement `4`. After Card A's
  long press, #21, #22 and #23 were released (20:57:36 to 20:57:45 UTC). #21 and #23 (supplier 2, no card) needed
  only Card A's confirmation.

## 2026-12-12 — Card B on LoRaWAN Class C (D-010)

- card-b's TTN device: `supports_class_c` set; after `rejoin` the network server shows `device_class: CLASS_C`.
- Card B (COM7) flashed with Class C for the supplier role; joined "DR5, Class C", device id 176, counter kept.
- Test: an acknowledgement downlink (`01 83 00000016 04`, order #22, already accepted) pushed to TTN at 21:36:27 UTC
  arrived within seconds without an uplink from Card B ("Class C downlink port 2, 7 bytes").
- Serial bridges: `tools/serial-bridge/bridges.py` runs both bridges and the SSH tunnel in one terminal, with a
  dedicated key limited to the bridge ports (no shell).

## 2026-12-12 — Card C connected (service supplier, supplier 2)

- Card C on COM21 of the office PC, bridged as 4830/4831 (`python bridges.py COM21:4830`; the bridge key of that PC
  is restricted like the first one: no shell, listen ports 4810–4831 only).
- The card's flash was empty (`invalid header: 0xffffffff`). Flashed over the bridge (ESP32-S3 rev 0.2, native
  USB-Serial/JTAG); `role supplier2`, `device-id 192`, LoRaWAN keys from the secret console file.
- Joined TTN as card-c, "DR5, Class C"; `supports_class_c` set in TTN, `mac_state.device_class` = CLASS_C after `rejoin`.
- SE050 key read with `pubkey`; registered for supplier 2 with `set_supplier_device` (tx `7a9302b2…bc0a`);
  `supplier_device(2)` returns device 192, counter 0. From now on, service orders (supplier 2) are released only
  after Card C's signed acceptance, like coffee orders with Card B.


## 2026-12-12 — Zero day 3 (baseline for the demo)

Recorded at Emre's request; everything below starts from here. Code: commit `bc22b0f` (git tag `zero-day-3`).
Baseline file `docs/ledger/zero-day.json` (the previous one: `zero-day-2.json`).

- Balances (testnet, ledger 6210016, 11:08:52 UTC): machine wallet 71.29 USDC, coffee supplier 8.3246742,
  service supplier 7.9742612, platform 2.6163, gateway owner 2 1.6631346, network fund 0.08, Gaian wallet 152.9196512;
  the splitter and the other project accounts 0. No money was moved for the zero day.
- Server database: no orders, confirmations, paid sales, sale splits or payouts (backup kept); gateway registry
  unchanged. Server code includes the escrow sequence fix (`0e69bfe`) and the order notice repeat (D-011, `04d0010`).
- Card A: `stock-reset`: sales 0, coffee 20, cups 20, milk 2000 ml, water 4000 ml, cleaning 0, no open orders,
  message counter 31 (contract counter 31). Joined, Class C.
- Card B (supplier 1, device 176, counter 2) and Card C (supplier 2, device 192, counter 1): rebooted, joined, Class C,
  no orders held. Both are registered supplier cards: every order needs its supplier card's acceptance.
- TTN downlink queues of card-a, card-b and card-c: empty.
- Snapshots kept on the server (not in the repository): the server env and the database at this point.

## 2026-12-12 — New Fystack wallet for the coffee supplier

- Fystack's balance view of `supplier-vn-2` (`GBFJZUNB…2FO3`) showed 0 USDC while the account held 8.3246742 USDC
  on-chain (all received from the splitter, a Soroban token transfer); XLM (from friendbot) was shown. A withdrawal was
  refused ("Available: 0 USDC"). Emre deleted that wallet in Fystack; the 8.3246742 USDC stay at the old address.
- New MPC wallet `supplier-vn-3` created through the API (`POST /wallets`, purpose `general`): address
  `GAQW26JNZJLHAOBKQZ2OQE7NLT3RPGOBQ4GLCIWJXKPJO3IFJRX4AQ5Q`, funded with friendbot, USDC opt-in through the API
  (trustline on-chain). Server env updated (wallet id and address; backup kept).
- Machine wallet `set_payee` for supplier 1 → the new address (tx `11495c26…f852`); `payee(1)` returns it.
- To check after the next coffee release: whether Fystack shows the USDC received from the splitter. If it does not,
  the coffee payout cannot use the Fystack wallet and the coffee payee should be a plain account again.

## 2026-12-12 — Zero day 4 (baseline for the demo)

Recorded at Emre's request; everything below starts from here. Code: commit `37c5f1f` (git tag `zero-day-4`).
Baseline file `docs/ledger/zero-day.json` (the previous one: `zero-day-3.json`). The manual ledger steps of the
Zero day 3 period (withdrawal and sweeps) were cleared from `docs/ledger/manual.json`; they stay in git history.

- Before: the 8.71 USDC top-up of the machine wallet (from the customer test account) recorded with
  `record_deposit` (tx `50bcb419…f51b`), so it is not counted as sale income (`unsplit` 0).
- Balances (testnet, ledger 6210457, 11:45:40 UTC): machine wallet 20 USDC, coffee supplier (new Fystack wallet
  `GAQW26JN…AQ5Q`) 10.01, old coffee supplier wallet (deleted in Fystack) 8.3246742; the splitter and the other
  project accounts 0 (the earlier balances were swept to the customer test account). No money was moved for the zero day.
- Server database: no orders, confirmations, paid sales, sale splits or payouts (backup kept); payments from
  ledger 6210457 on count as sales.
- Card A: `stock-reset`: sales 0, coffee 20, cups 20, milk 2000 ml, water 4000 ml, cleaning 0, no open orders,
  message counter 31. Joined.
- Card B (supplier 1, device 176, counter 2) and Card C (supplier 2, device 192, counter 1): rebooted, joined.
- TTN downlink queues of card-a, card-b and card-c: empty.

## 2026-12-12 — Acceptance gateway share (D-013) on testnet

- `cargo test`: machine-wallet 20 passed, splitter 8 passed (three gateway shares, one transfer per gateway, fund
  for unregistered or failing gateways). Server `npm test`: 33 passed.
- No open order (all of #32 to #37 released). New splitter deployed (admin: platform) with shares supplier 9400,
  order 100, acceptance 100, confirmation 100, platform 300, platform in escrow:
  `CAPVK7SOGXSXUI3OQ24EM76Y6CZ7GYK435AD5GHS4DIJVEJ3QGNSSKAX`; the machine wallet allowed in it (`is_wallet` true).
- Machine wallet upgraded in place (`upgrade`, new wasm hash `7b83916f…98de8`) and `update_config` with the new
  splitter; `config` returns it; `release` now takes `accept_gateway`. The old splitter
  `CARDPHTUZRKI3IC6IB424C5DBN6XGYUFOAGBBLN2GCS4KUOG6OSXX7AU` holds 0 USDC ("Old splitter" in the ledger).
- Server env `SPLITTER_ID` updated (backup kept), server restarted. The database got the columns `accept_gateway`,
  `accept_gateway_owner` and `supplier_stroops`; the released orders' supplier amounts were filled with the old
  two-gateway split and match what the supplier wallets received (e.g. #32 2.7748914, #33 1.666829).
- To check with the next order: the acceptance gateway's owner receives a share in the release transaction.

## 2026-12-16 — Gaian sandbox outcomes (`x-sandbox-outcome`)

Gaian (Kelvin Truong, by e-mail) described a sandbox header on `POST /api/v2/orders` that plays a result: `fail`,
`pending`, `stuck`, `timeout` or `paidbutfailed`. `server/scripts/gaian-outcomes.ts` ran each once, plus one normal
payout, from the payout account: 10,000 VND each for 0.5812827 test USDC (bought with 1.73 test XLM on the testnet DEX,
tx `1471dcc4…d630`). Every run sent its USDC to Gaian's deposit address.

| Header | Gaian order | Gaian status | Server result |
|---|---|---|---|
| none | `83efe0fd…6aaa` | 10 completed | completed |
| `fail` | `c6472093…f1d9f1` | 20 failed | failed, USDC sent (tx `5e687af3…2894`) |
| `pending` | `09c4806f…d907` | 10 completed | completed |
| `stuck` | `e672f4b8…2f2f` | 10 completed | completed |
| `timeout` | `cd72b980…1b38` | 10 completed | completed |
| `paidbutfailed` | `3de2c16b…124c` | 10 completed | completed |

- Only `fail` changed the result. The other four values completed like a normal payout in our runs; this is noted
  for Gaian. The server's handling of a pending payout is covered by unit tests instead.
- `fail` keeps the USDC: no refund reached the payout account. So a failed payout can mean the USDC is gone. The server
  now refuses a new payout of the same orders after a payout that sent its USDC and failed, and while a payout is
  still pending (unit tests). If Gaian's verify call fails after the USDC was sent, the payout stays pending with
  its transaction hash and is re-read later, instead of being marked failed without it.

## 2026-12-16 — Coffee supplier VND payout from the Fystack wallet

First payout paid from the supplier's Fystack custody wallet (`supplier-vn-3`), triggered with
`POST /api/suppliers/1/payout`. It covers the supplier share of the three released coffee orders.

| Step | Result |
|---|---|
| Gaian order | `a63fbdce-6429-406d-87f1-846c4c29215c`, 209,000 VND (sandbox, VND side simulated) |
| Fystack withdrawal | 8.2929665 USDC to Gaian's deposit address, text memo `846c4c29215c`; waited in `PENDING_APPROVAL` until approved in the Fystack dashboard |
| Stellar tx | `9ca69d587ed837fac110c3c49950ead011293de6cb2903c9a422d43d1bb640b7`, source `GAQW26JN…AQ5Q` (the Fystack wallet) |
| Gaian status | completed; orders 1, 4, 7 are `paid_out` (payout 2) |

The first attempt (payout 1) failed before any USDC moved: Fystack rejected the memo
(`STELLAR_BAD_MEMO: text memo must be <= 28 bytes`). The SDK gives a decoded text memo as a `Uint8Array`, and
`String()` turned it into `"100,102,52,…"`. The payout account path was not affected because it signs Gaian's
transaction as is. Fixed with `textMemo()` in `server/src/offramp/gaian.ts`, covered by a unit test.
