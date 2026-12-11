# Demo script

A live demo of one full supply cycle: the machine sells coffee, runs low, orders, the payment is locked in escrow, the delivery is confirmed, the escrow is split, and the coffee supplier in Vietnam receives VND.

Duration: about 10 minutes live, or 3 minutes as a video (see [video-script.md](video-script.md)).

Two modes:

- **Hardware mode (main):** Card A signs with its SE050 chip and sends over LoRa through TTN.
- **Simulator mode (fallback):** `tools/simulate` plays Card A with a software key. Use it only if the boards or LoRa coverage fail, and say so to the audience. Simulated orders carry a purple **simulated** badge in the web pages.

## 1. Setup

| What | Where |
|---|---|
| Card A (machine), Card B (coffee supplier), Card C (service provider) | Powered, joined to TTN, in range of at least one of the three registered gateways |
| Screen 1 | https://stebritra.com/live/ |
| Screen 2 | https://stebritra.com/supplier/?id=1 (coffee supplier) |
| Screen 3 (optional) | https://stebritra.com/gateways/ |
| Terminal | Server log: `journalctl -u stebritra-server -f` |
| Explorer | https://stellar.expert/explorer/testnet, for transaction links from the live view |

## 2. Checks before the demo

Run these 15 minutes before. Each check must pass.

1. The service runs: `systemctl is-active stebritra-server` prints `active`.
2. The live view shows a fresh TRY/USD rate (less than 3 days old). Without a rate the server rejects orders.
3. The machine wallet holds at least 5 USDC. The demo uses about 3.7 USDC.
4. "Spent today" is below 46 USDC (the daily limit is 50 USDC).
5. The machine card tile shows the device id of the card in use. Hardware mode: Card A's id. Simulator mode: `#160`.
6. Card A has full stock and no open orders. In simulator mode: `npm run sim -- reset`.
7. The coffee supplier panel shows "Unpaid share 0.00 USDC", so the payout in step 5 pays only this demo's order.
8. Hardware mode: each card has sent an uplink in the last minutes. Check the TTN console or the server log.

Switching to simulator mode: the wallet contract must hold the simulator's public key (`set_device`, signed by the machine owner). The simulator refuses to run while the card's key is registered. Register the card's key again afterwards with `tools/provision-card` (written together with the firmware).

## 3. Script

### Step 1: Introduce the machine (1 min)

Show Card A and the live view.

> This is a coffee machine in Türkiye. It has its own wallet on Stellar. Only the secure chip on this board can approve a payment from it, and only within the limits set by the owner: 5 USDC per order and 50 USDC per day. The server pays the network fees, but it cannot spend the machine's money.

Point to the tiles: TRY/USD rate from Reflector, wallet balance, spent today, card counter.

### Step 2: Sell coffee until stock runs low (2 min)

Press USER on Card A 10 times (one press = one sale).
Simulator: `npm run sim -- sale 10`.

At sale 10, coffee and cups reach their threshold, and milk too. Card A signs two orders:

- coffee → Card B (Vietnam)
- cups + milk → Card C (Türkiye)

On the live view, both orders appear as **requested**. After about 10 to 20 seconds each one is **escrowed**.

> The board built and signed the order itself. The server priced it in lira with the Reflector rate, deployed a Trustless Work escrow, and called the wallet contract. The contract checked the chip's signature, the message counter, the supplier and the limits, and then funded the escrow.

Click the coffee order. Show the timeline: price, escrow contract, funding transaction. Open one transaction in the explorer.

Show Card B: the order notice arrives after Card B's next uplink (LoRaWAN Class A).

### Step 3: More sales (1 min, optional)

Press USER 4 more times (sale 14): a water order to Card C.
Press 6 more times (sale 20): a cleaning order to Card C.
Simulator: `npm run sim -- sale 10`.

Skip this step when time is short.

### Step 4: Confirm the delivery (2 min)

> The supplier has delivered. The operator confirms it on the machine.

Hold USER on Card A for 3 seconds. The card signs one confirmation for all open orders and refills its stock.
Simulator: `npm run sim -- confirm`.

On the live view, the orders go **delivery confirmed**, then **released**. Click the coffee order and show the split:

| Receiver | Share |
|---|---|
| Supplier | about 94.7 % |
| Gateway that carried the order packet | about 1 % |
| Gateway that carried the confirmation packet | about 1 % |
| Platform | 3 % |
| Trustless Work fee | 0.3 % |

Open the gateways page: the commission per packet appears next to the gateway that heard the card best.

Show Card B and Card C: the payment notice arrives after their next uplink.

### Step 5: Pay the coffee supplier in VND (2 min)

Open the coffee supplier panel. "Unpaid share" shows about 0.83 USDC.

Enter the operator token and press **Pay out to VND**. After 10 to 60 seconds the payout is **completed**: about 16,000 VND to Gaian's test VietQR beneficiary. Open the transaction in the explorer.

> The coffee farmer does not need a crypto wallet. USDC goes to Gaian, and Gaian pays dong to a VietQR bank code. The supplier pays out the collected balance, because Gaian charges a fixed fee per payout.

### Step 6: Close (1 min)

> One machine, two suppliers in two countries, three gateway owners, and nobody had to send an invoice or approve a bank transfer. The machine only spends what its chip signs, within its limits, and only to its suppliers.

Name what is simulated:

- The coffee sale is a button press.
- The delivery proof is a long button press; an NFC tag on the package is on the roadmap.
- Payouts use the Gaian sandbox; contracts run on Stellar testnet.

## 4. If something goes wrong

| Problem | What to do |
|---|---|
| An order stays **requested** | Check the server log. "TRY/USD rate is … h old" or "no TRY/USD rate yet" means the Reflector rate is missing; a limit error names the limit. |
| No uplink arrives | Check the card's join state and the gateways in the TTN console. Move the card nearer a gateway. Otherwise switch to simulator mode and say so. |
| Release fails | The server retries every 10 minutes. Show the error in the order timeline. |
| Payout fails | The order state becomes **payout failed** and the share stays unpaid. Press the button again. Gaian needs at least 10,000 VND per payout. |
| Downlink does not show on a card | Class A: it arrives after the card's next uplink. Wait one heartbeat interval. |
