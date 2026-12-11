# Server

Node.js 24 + TypeScript. Receives TTN uplinks, prices orders, deploys Trustless Work escrows, calls the machine wallet contract, sends downlinks, and pays the coffee supplier out through Gaian.

| Module | Responsibility |
|---|---|
| `src/ttn` | Webhook parsing and secret check (`Authorization: Bearer <TTN_WEBHOOK_SECRET>`), downlink push |
| `src/protocol` | LoRa message encoding and decoding (`docs/message-format.md`); shared with `tools/simulate` |
| `src/gateway-registry` | `gateway_id` → owner address; credits the registered gateway with the best RSSI (then SNR) |
| `src/pricing` | Price list (TRY), TRY/USD from the Reflector **mainnet** fiat feed (the testnet feed has no TRY), USDC amount rounded up to cents |
| `src/chain` | Soroban RPC: simulate, sign as fee payer, submit; one submission at a time |
| `src/escrow` | Trustless Work single-release escrow deploy (API) and refund after expiry (contract call) |
| `src/custody` | Fystack supplier wallet (assets, withdrawals) |
| `src/offramp` | Gaian sandbox payout (USDC → VND on VietQR); `mock` backend that moves no money |
| `src/orders` | State machine (`ARCHITECTURE.md` section 8), SQLite store, pipeline, wallet contract access |
| `src/api` | HTTP API for the web app; also serves `web/` at `/` |

## Pipeline

1. Uplink from `card-a`, port 1: decode, check device id, verify the P-256 signature (low-S) off-chain before spending anything.
2. `requested` → price with the current Reflector rate → `priced`.
3. Deploy a Trustless Work escrow (wallet = approver, release signer, service provider; splitter = receiver; fee payer = dispute resolver), then `place_order` → `escrowed`.
4. Ack downlink to Card A, order notice to Card B or C → `notified` (simulated orders get no downlinks).
5. Confirmation uplink → `confirm_delivery` → `confirmed` → `release` → `released`; payment notice downlink.
6. Coffee supplier: `POST /api/suppliers/1/payout` pays out the unpaid share of all released coffee orders in one Gaian order → `paid_out` or `payout_failed`. One payout for many orders, because Gaian charges a fixed fee per payout (about 0.19 USDC in sandbox) and needs at least 10,000 VND.
7. Every 10 minutes: retry failed releases, expire unconfirmed orders after the wallet's timeout (dispute + refund to the wallet), refresh pending payouts.

## API

| Method | Path | |
|---|---|---|
| POST | `/ttn/uplink` | TTN webhook (`?wait=1` waits for the result; used by the simulator) |
| GET | `/api/status` | Rate, wallet balance, spent today, device counter, contract ids |
| GET | `/api/orders`, `/api/orders/:id` | Orders; single order with its events and explorer links |
| GET | `/api/catalog` | Price list |
| GET | `/api/suppliers/:id` | Supplier panel data (payee balance, orders, payouts) |
| POST | `/api/suppliers/1/payout` | Admin token required |
| GET/POST | `/api/gateways` | Registry and commission history; changing an existing owner needs the admin token |

## Run

Configuration is `server/.env` (see `.env.example`). Run `tools/setup-testnet` first.

Linux / macOS:

```sh
cd server
npm ci
npm test
npm start
```

Windows (PowerShell): the same commands.

The server listens on `127.0.0.1:$PORT` (default 8787). Web pages: `http://127.0.0.1:$PORT/`. Data is in `server/data/stebritra.db`.
