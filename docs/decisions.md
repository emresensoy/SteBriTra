# Decisions

Decisions taken during the build that refine `ARCHITECTURE.md`. Newest last.

## D-001 (2026-12-11): Trustless Work escrow, called directly by the wallet contract

Trustless Work accepts contract addresses in every role on-chain, but its API builds transactions only for `G…` signers.
The machine wallet contract therefore calls the Trustless Work escrow contract directly (`fund_escrow`, `approve_milestone`, `release_funds`).
The server deploys each escrow through the API and marks the milestone as delivered as the service provider.
`contracts/escrow` (fallback) is not built. Evidence: `docs/verification-log.md`.

## D-002 (2026-12-11): Platform share is the Trustless Work `platformFee` of 3

The platform's 3 % is collected by Trustless Work as `platformFee` 3. Trustless Work also takes its own protocol fee of 0.3 % from the escrow.
The splitter receives 96.7 % of the order amount and divides it 9500 : 100 : 100.

Effective shares of the order amount:

| Receiver | Share |
|---|---|
| Supplier | about 94.7 % (96.7 × 95 / 97) |
| Order-packet gateway | about 1.0 % (96.7 / 97) |
| Confirmation-packet gateway | about 1.0 % |
| Platform | 3 % |
| Trustless Work protocol fee | 0.3 % |

The README states the supplier share as 94.7 %.

## D-003 (2026-12-11): Node.js 24 LTS

Node.js 20 reached end of life in April 2026. Server and tools use Node.js 24 LTS (`.nvmrc`).

## D-004 (2026-12-11): QR sales with a simulated customer payment; Card A in Class C

Emre chose QR sales on 2026-12-11. The machine shows a QR code with a one-time token; the customer's phone sends it to
the server, which passes it to Card A in a sale request downlink (`0x84`). The customer payment is simulated and
stated as such. The USER button still records a sale.

Card A switched to LoRaWAN Class C (TTN `supports_class_c`), so a sale request arrives in seconds instead of after the
next uplink. The machine is mains powered, so the always-on receiver is acceptable.

Trust: a sale request is unsigned. Whoever controls the server could request sales and so make the card order supplies
earlier. The card still builds and signs every order from its own stock, accepts each token once, and the wallet
contract keeps its per-order and daily limits. A sale request never moves money by itself.

TTN fair use allows about 10 downlinks per device per day; acknowledgements and sale requests share that budget.

## D-005 (2026-12-11): The customer pays from a mobile wallet

Replaces the simulated payment of D-004. Emre chose a fixed price of 1 USDC, paid to the machine wallet contract, and
tested it with Freighter mobile. The page shows a unique amount per QR code (1.00xxxxx USDC); the server matches the
USDC transfer event to it and only then sends the sale request. Sale revenue therefore funds the supplier orders from
the same wallet. Emre removed the short-press sale on the same day: the USER button only confirms deliveries; the
console command `sale` remains for service and tests.

## D-006 (2026-12-11): The wallet scans the machine wallet address; fixed price

Emre wanted the customer to scan the QR code with the wallet itself. Freighter mobile's scanner rejects a SEP-7
payment request ("invalid stellar address") but accepts a plain contract address. The QR code therefore holds only
the machine wallet address, and the display shows the price. The amount is fixed at 1 USDC: every payment of exactly
1 USDC to the machine wallet is one sale. A payment with another amount is not a sale and stays in the machine wallet.
The quote page of D-005 is no longer used.


## D-007 (2026-12-11): A cup costs 100 TRY; material prices

Emre set the sale price to 100 TRY per cup and left the material prices to Claude. The price is charged as a fixed
2 USDC (about 100 TRY at 51.2 TRY/USD on 2026-12-11): the QR code carries no amount and a sale is recognised by an
exact amount, so the price cannot follow the rate. Order prices (TRY): coffee 150 per 10 portions, cups 30 per 10,
milk 60 per litre, water 20 per 2 litres, cleaning 120 per service. Materials cost about 31.5 TRY per cup. The
largest order the card can build (cups, milk, water and cleaning, 230 TRY, about 4.5 USDC) stays below the 5 USDC
per-order limit.

## D-008 (2026-12-11): Every sale is split too

Emre: "3 % to the platform, 2 % to the gateways, the rest to the machine". Each paid sale (2 USDC) pays 0.06 USDC to
the platform and 0.04 USDC to the owner of the gateway that serves Card A, right after the sale request; 1.90 USDC
stays in the machine wallet. A sale request is a downlink: TTN sends it through the gateway that heard Card A's
latest uplink best, so that gateway is credited (the server records it from Card A's uplinks; unknown after a server
restart until Card A's next uplink, in which case the share goes to the fund, as for unregistered gateways).

Mechanism: a new machine wallet function `split_sale(gateway_owner)`, callable by the operator. The price (2 USDC) and
the shares (300 and 200 basis points) are in the wallet config. The wallet keeps a book of the balance that is not
sale income; `split_sale` pays only while the rest is at least one price, so the server can split only money that came
in, once. The owner marks top-ups with `record_deposit`. A first version used the admin `withdraw` with the owner's key
on the server; it was replaced the same day because `withdraw` has no limit.

This needed a new deploy (the old wallet had no `upgrade`), so the wallet address and Card A's QR code changed. The
new wallet has `upgrade` (admin only): later code changes keep the address. Sale 1 after zero day was paid to the old
wallet before this change and was not split.

## D-009 (2026-12-11): The supplier card signs its acceptance of an order

Emre: "Card B should sign the order acceptance as the supplier", with "the release waits for it" and "automatically
when the notice arrives". Before this, Card B had an SE050 key but signed nothing.

Mechanism: message type `0x03` (supplier acceptance) signed by the supplier card's SE050 key with its own counter. The
machine wallet keeps an optional card per supplier (`set_supplier_device`, admin) and records accepted orders
(`accept_orders`, anyone may submit; only the card can sign). `release` returns `NotAcceptedBySupplier` (17) for an
order whose supplier has a registered card and no acceptance. Card B (device id 176) is registered for supplier 1;
supplier 2 (Card C, not connected) has none, so its orders work as before. The card accepts automatically, so the
acceptance proves the order notice reached the supplier's card, not that a person agreed; a button-press acceptance is
a later option. The wallet was changed with `upgrade`; its address stays.

## D-010 (2026-12-12): Card B runs LoRaWAN Class C

Emre: "Card B is mains powered too; make it Class C." Supplier cards were Class A because the design assumed remote,
battery-powered boxes; the order notice for #22 waited about 2.5 minutes in TTN's queue for Card B's next uplink.
The firmware now turns on Class C for the supplier role as for the machine, and card-b's TTN device has
`supports_class_c`. Card C's TTN device stays Class A until it is connected; the firmware works with either.

## D-011 (2026-12-12): Order notices are sent again on the supplier card's heartbeat

Class C downlinks are not acknowledged: on 2026-12-12 Card C missed the notice for #29 although TTN reported the
transmission, and Card B was off (its EGEKEY test firmware replaced ours) when #30's notice went out. Both had to be
sent again by hand. The server now sends the notice again when a supplier card with a registered key sends a heartbeat
while one of its open orders has no acceptance and its last notice is at least 2 minutes old. Tying the repeat to the
heartbeat means a switched-off card gets no downlinks and TTN's downlink fair use stays low; a card that comes back
accepts within one heartbeat (about 5 minutes). Card C is connected and registered for supplier 2 (device id 192).

## D-012 (2026-12-12): Payment notices are sent again on the supplier card's heartbeat

On 2026-12-12 the payment notice of order #32 to Card B was dropped by the gateway (TTN `ns.down.transmission.fail`,
`COLLISION_PACKET`: the gateway was sending another card's downlink at that moment). The release was on-chain; only
the card kept showing the order as unpaid, until the notice was sent again by hand. The card does not acknowledge
payment notices, so the server now sends the notice of a released order again on the supplier card's heartbeats: at
most twice, at least 2 minutes apart, and only within 15 minutes of the release (events `payment_resent`). The card
treats a repeated notice as the same payment.

## D-013 (2026-12-12): The gateway that carries the supplier's acceptance is paid too

Until now the splitter paid only the gateways that carried the machine's two packets (the order and the delivery
confirmation). The supplier card's signed acceptance also travels over a gateway, often a different one: Card C's
acceptances went through the office gateways, which earned nothing. Every gateway that carries one of an order's three
signed packets is now paid the same share. The splitter divides the escrow's payout 9400 : 100 : 100 : 100 (supplier,
order-packet gateway, acceptance-packet gateway, confirmation-packet gateway); the supplier gets about 93.7 % instead of
94.7 %, each gateway about 1 %. A gateway that carried several packets gets their shares in one transfer; an
unregistered one's share goes to the fund. The machine wallet's `release` takes the acceptance gateway as a fourth
argument. On testnet a new splitter was deployed (the splitter has no upgrade function) and the machine wallet was
upgraded in place and pointed to it; no order was open at that moment. Orders #32 to #37 were released by the old
splitter and keep their two-gateway split (the server stores what each order paid its supplier).
