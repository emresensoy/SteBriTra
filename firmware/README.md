# SteBriTra card firmware

ESP-IDF v5.3 firmware for the EserLink Core Board v1.0 (ESP32-S3, SX1262, SE050C1, ST7735).
One image serves all cards; the role is stored in NVS and set on the serial console.

| Card | Role | Console |
|---|---|---|
| Card A | Vending machine: sales, signed orders, signed delivery confirmation | `role machine`, `device-id 160` |
| Card B | Coffee supplier: shows orders and payments | `role supplier1` |
| Card C | Service provider: shows orders and payments | `role supplier2` |
| Card D | Spare | `role none` |

Pin map: [`board-pins.md`](board-pins.md). Message format: [`../docs/message-format.md`](../docs/message-format.md).

Status (2026-12-11): written and checked on a Linux host only (portable parts tested against the server's
TypeScript code; the rest syntax-checked against stub headers). Not yet built with ESP-IDF or run on a card.

## What the card does

**Machine (Card A)**

- The display shows the machine wallet address as a QR code and "Pay 2 USDC" (menuconfig: `STEBRITRA_PAY_ADDRESS`,
  `STEBRITRA_PRICE_TEXT`). A customer scans it with a wallet and pays 2 USDC (one cup, 100 TRY) on Stellar testnet. The server sees
  the payment and sends a sale request downlink (`0x84`, sale id); the card records one sale per sale id and shows
  the stock for 10 s, then the QR code again. `status` on the console prints the address and price.
- Card A runs LoRaWAN Class C (receiver always on), so a sale request or an acknowledgement arrives within
  seconds. The TTN device needs "supports Class C"; after changing it, run `rejoin` once.
- A short press on USER does nothing. The console command `sale` records a sale without payment (service and
  tests only). Each sale lowers stock (ARCHITECTURE.md 6.2). When an item reaches its threshold,
  the card builds an order, signs `SHA-256(message)` with the SE050 key and sends `message || r || s` on port 1.
  `s` is normalised to low-S.
- The message counter is saved in NVS before anything is signed, so it never repeats.
- The server answers with an acknowledgement downlink (port 2): `escrow` (accepted), rejected, expired or paid out.
  An order without an acknowledgement after 2 minutes is sent again (downlinks can be lost); the server repeats
  the acknowledgement.
- Long press (3 s): confirms delivery of the orders the server reported as `escrow`, in one signed message,
  and refills those items.
- Orders that could not be sent stay `unsent` and are sent first on the next poll, in counter order.
- Stock, counter and open orders survive a reset (NVS).

**Supplier (Card B, Card C)**

- Shows order notices (items, escrow amount) and payment notices (supplier share) from the server.
- Sends only a 1-byte heartbeat on port 3. Nothing on a supplier card moves money.

**All cards**

- LoRaWAN 1.0.3 OTAA on EU868 (RadioLib 7.8.1), ADR off, DR5 (SF7) by default. Machine and supplier cards run
  Class C (all cards are mains powered): downlinks arrive within seconds. The TTN device needs "supports Class C"
  (set for card-a and card-b; card-c still Class A in TTN until it is connected); after changing it, run `rejoin` once.
- Without that TTN setting the network treats the card as Class A: downlinks arrive only after an uplink. The card
  polls every 30 s while it waits for the server (and for 3 minutes after any activity), otherwise every 5 minutes
  (menuconfig → SteBriTra card).
- The LoRaWAN session and DevNonce are kept in NVS; a reboot does not need a new join.

Status LED: white = booting, blue blinking = joining, dim green = idle, yellow = signing / sending,
cyan blinking = new order on a supplier card, green flash = ok, red = error or missing keys.

## Build and flash

Needs ESP-IDF v5.3.x and internet access on the first build (the component manager downloads RadioLib
and led_strip). The SE050 host library is in the repository (`components/se05x-nano`).

**Windows** (ESP-IDF 5.3 CMD or PowerShell from the ESP-IDF installer):

```bat
cd C:\path\to\SteBriTra\firmware
idf.py set-target esp32s3
idf.py build
idf.py -p COM5 flash monitor
```

**Linux / macOS:**

```sh
. ~/esp/esp-idf/export.sh
cd SteBriTra/firmware
idf.py set-target esp32s3
idf.py build
idf.py -p /dev/ttyACM0 flash monitor
```

`set-target` is needed once (it creates `sdkconfig` from `sdkconfig.defaults`). The board has native USB
only (USB Serial/JTAG). If the first flash does not connect: hold BOOT, press and release RESET, release BOOT.
Leave the monitor with `Ctrl+]`.

## Set up a card

In `idf.py monitor`, type the commands at the `stebritra>` prompt. The lines for each card, with the TTN keys,
are in `/root/secrets/stebritra/card-console.txt` on the server (secret: contains the AppKeys; not in the repo).
The keys are also in the TTN console: application `stebritra` → device → Activation information.

```
role machine
device-id 160
lorawan <DevEUI> <JoinEUI> <AppKey>
reboot
```

After the reboot the card joins TTN; the display shows `LoRa: joined DR5`.

**Card A only: register the card key in the wallet contract.** The SE050 creates the key on the first start.

```
pubkey
sign-test
```

Send both output lines (`PUBKEY ...`, `SIGTEST ...`) to the server operator. The public key is not secret.
On the server: `tools/provision-card` (see its README) checks them and calls `set_device`.
From then on the simulator key is no longer accepted.

## Console commands

| Command | Effect |
|---|---|
| `status` | Role, device id, EUIs (the AppKey is never printed), LoRaWAN state, stock, orders |
| `pubkey`, `sign-test` | Public key and a test signature for `tools/provision-card` |
| `role ...`, `device-id <n>`, `lorawan <DevEUI> <JoinEUI> <AppKey>` | Configuration; applies after `reboot` |
| `sale` | Card A: one sale without payment (service and tests) |
| `confirm` | Same as a long press on USER |
| `poll` | Uplink now (fetches queued downlinks) |
| `rejoin` | New OTAA join (the DevNonce counter is kept) |
| `counter <n>` | Raise the message counter (if the contract's counter is ahead, e.g. after an NVS erase) |
| `stock-reset` | Full stock, no open orders; counter kept |
| `drop <ref>` | Remove an open order without changing stock |
| `se-regenerate yes` | New key in the SE050; Card A must then be provisioned again |
| `reboot` | Restart |

## First test on a card (checklist)

1. Boot log: `ST7735 ready`, `SX1262 ready`, a `PUBKEY 04...` line. A `PUBKEY unavailable` line means the SE050
   did not answer (check the `se05x` log lines).
2. `sign-test` prints a `SIGTEST` line. On the server, `npm run provision -- --pubkey ... --sigtest ...`
   (without `--yes`) verifies it: this checks SE050 signing and low-S normalisation (open verification 4).
3. After `lorawan ...` and `reboot`: `joined` in the log, an uplink appears in the TTN console.
   `join failed: -1116` means no join accept (gateway range, keys, or TTN device settings).
4. Card A, after provisioning: 10 sales (paid QR codes, or `sale` on the console) create the coffee order and the cups + milk order.
   The live page on https://stebritra.com shows them; the card shows `escrow` after the acknowledgement.
5. Long press: delivery confirmation; the live page shows `released`; Card B / C show the payment.

## Layout

```
main/                 start-up, event loop (app task), serial console, menuconfig options
components/
  board/              pin map, shared SPI bus (SX1262 + TFT)
  protocol/           message encoding / decoding (portable C)
  stock/              stock rules (portable C; same results as tools/simulate)
  secure-element/     SE050 key, public key, signing, DER to r || s, low-S (p256.c is portable C)
  se05x-nano/         NXP Plug and Trust nano package (Apache-2.0) + ESP-IDF port
  lorawan/            RadioLib LoRaWAN node, session and nonces in NVS
  storage/            NVS: configuration, machine state, LoRaWAN buffers
  buttons/            USER short / long press
  display/            ST7735 text display (X11 misc-fixed 6x10 font, public domain)
  status-led/         WS2812B states
  roles/              machine and supplier logic
test/host/            host tests of the portable code against the server's TypeScript implementation
```

Host tests (Linux, needs gcc and the server's Node.js dependencies):

```sh
cd server && npx tsx ../firmware/test/host/run.mts
```

## Security notes

- The card key is generated inside the SE050 and never leaves it. The card signs only messages it builds.
- The SE050 is used with a plain session: no Platform SCP03 between the ESP32-S3 and the SE050. Someone with
  physical access to the I2C lines could ask the chip to sign. Binding the host with SCP03 is on the roadmap.
- The TTN AppKey is stored in NVS without flash encryption.
