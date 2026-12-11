# EserLink Core Board v1.0 — pin map

Filled on 2026-12-11 from the KiCad netlist of `ESER_PCB.kicad_sch` (exported with kicad-cli 10, ERC 0 errors).
Module: ESP32-S3-WROOM-1-N16R8 (16 MB flash, 8 MB octal PSRAM).
The firmware takes its pin numbers from this table (`components/board/include/board_pins.h`).

Checked on two assembled boards with a test firmware (Arduino core 3.3.0, RadioLib 7.8.1):
flash 16 MB, PSRAM 8 MB, SE050 answers at I2C 0x48, SX1262 answers on SPI and reads a noise floor
of about -116 dBm on 868.1 MHz, ST7735 display shows correct picture and colours.
Not tested yet with that firmware: LoRa transmit, relays, RS485, SE050 commands (only the address ACK was seen).

| Block | Signal | GPIO | Notes |
|---|---|---|---|
| Ra-01SH (SX1262) | NSS | GPIO10 | 10 k pull-up to 3V3 on the board |
| | SCK | GPIO12 | shared with the TFT header |
| | MOSI | GPIO11 | shared with the TFT header |
| | MISO | GPIO13 | LoRa only; the TFT header has no MISO |
| | RST | GPIO16 | active-low |
| | BUSY | GPIO15 | |
| | DIO1 | GPIO14 | |
| | RXEN / TXEN (antenna switch) | RXEN = GPIO47, TXEN = GPIO48 | Each through a 0 Ω link (R14, R13), fitted. Module pin DIO2 is not connected on the board; drive RXEN/TXEN from the MCU. RXEN high in receive gave the -116 dBm noise floor. Transmit path not tested. |
| | TCXO on DIO3 | — | Module pin DIO3 is not connected on the board. TCXO or crystal on this Ra-01SH is not confirmed. Receive works with TCXO voltage = 0 (crystal setting). |
| SE050C1 (I2C 0x48) | SDA | GPIO8 | 4.7 k pull-up to 3V3; also on I2C header J5 |
| | SCL | GPIO9 | 4.7 k pull-up to 3V3; also on I2C header J5 |
| | ENA / RST | — | ENA and RST_N are tied to 3V3 (always enabled, no MCU control). No other I2C device on the board. |
| Buttons | USER | GPIO6 | active-low; external 10 k pull-up to 3V3 and 100 nF to GND |
| | BOOT | GPIO0 | active-low; external 10 k pull-up. RESET button is on EN (not a GPIO). |
| Status LED | WS2812B DIN | GPIO7 | one LED, through 100 Ω; LED supply about 4.4 V (5 V through a diode), so 3.3 V logic is valid |
| Relays | RELAY1 | GPIO4 | active-high; 10 k pull-down; optocoupler, NPN, 5 V relay |
| | RELAY2 | GPIO5 | active-high; 10 k pull-down; same circuit |
| TFT header J11 | SCK / MOSI | SCK = GPIO12, MOSI = GPIO11 | shared SPI with LoRa. No MISO on the header (write-only display). |
| | CS | GPIO39 | active-low; 10 k pull-up to 3V3 |
| | DC | GPIO38 | |
| | RST | GPIO41 | active-low |
| | BL | GPIO40 | active-high; 10 k pull-down; high-side P-MOSFET switch, PWM possible |
| Other | USB | D- = GPIO19, D+ = GPIO20 | Native USB of the ESP32-S3 (USB Serial/JTAG, VID 303A PID 1001). No UART bridge. First flash may need: hold BOOT, press and release RESET, release BOOT. |
| | RS485 (SP485EEN) | TX (DI) = GPIO17, RX (RO) = GPIO18, DIR = GPIO21 | DIR high = transmit, low = receive; 10 k pull-down |
| | UART0 debug header J3 | TX = GPIO43, RX = GPIO44 | |
| | Expansion header J4 | GPIO1, GPIO2, GPIO42 | free |
| | Expansion header J12 | GPIO3, GPIO46, GPIO45 | strapping pins: do not drive from outside at power-up (GPIO45 must be low at boot) |
| | Not usable | GPIO35, GPIO36, GPIO37 | used inside the module by the octal PSRAM |

There is no temperature / humidity sensor, no GPS and no battery measurement on the board.

TFT header J11 pin order (pin 1 first): 3V3, GND, CS, RST, DC, MOSI, SCK, LED.

TFT fitted: ST7735, 1.8 inch, 128 x 160. Verified with SPI mode 0, 16 MHz, 16-bit colour (COLMOD 0x05),
MADCTL 0x00 (RGB order), no column / row offset.

Build PC: ESP-IDF v5.3.1 (Windows, `C:\Espressif\frameworks\esp-idf-v5.3.1`).
