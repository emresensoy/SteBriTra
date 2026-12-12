# web

Static pages (HTML, CSS, plain JavaScript modules). No framework and no build step. The server serves this folder at `/`, on the same origin as the API.

| Page | Path | What it shows |
|---|---|---|
| Live view | `/live/` | Status (Reflector TRY/USD, wallet balance, spending against limits, card counter), every order with its state, and per order the split and an event timeline with explorer links. Public, read-only. `/live/#order-<id>` opens one order |
| Map and market | `/map/` (nav: Market; opens on all suppliers, `/map/#izmir` on the İzmir hardware) | Supplier market: one card per supplier with its offers and prices. The two live suppliers (coffee, Card B; services, Card C) come from `/api/catalog`, the prices the server orders with, with the USDC equivalent at the Reflector rate. Six made-up suppliers in other places (tea, snacks, technician, cocoa, spare parts, sugar) are labelled **example** on the page and on the map: no card, no account, no orders. Map: where the demo hardware is: home lab (Card A, Card B, one gateway) and office (Card C, two gateways) in İzmir, and the coffee supplier role in Vietnam that Card B plays. Positions rounded to about 1 km. Leaflet is vendored in `assets/vendor/leaflet` (BSD-2-Clause); tiles come from OpenStreetMap, so the CSP allows `img-src https://tile.openstreetmap.org` |
| Supplier panel | `/supplier/?id=1`, `/supplier/?id=2` | Orders, supplier share, payee account. Coffee supplier: unpaid share, "Pay out to VND" (Gaian) and payout history |
| Gateways | `/gateways/` | Registered gateways, commission per packet, registration form |

Orders sent by `tools/simulate` carry a **simulated** badge.

"Pay out to VND" and changing the owner of a registered gateway need the operator token (`ADMIN_TOKEN` in `server/.env`). The page keeps it in `sessionStorage` for the open tab only. Registering a new gateway is open; the server does not check that the person owns the TTN gateway.

All dynamic text is inserted with `textContent`, never as HTML.

## Run

Start the server (`cd server && npm start`), then open `http://127.0.0.1:<PORT>/` (Linux and Windows). Pages refresh themselves every 5 to 15 seconds.
