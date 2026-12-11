// Pin map of the EserLink Core Board v1.0 (ESP32-S3-WROOM-1-N16R8). Source: firmware/board-pins.md.
#pragma once

// Shared SPI bus: SX1262 and the TFT header
#define BOARD_SPI_HOST SPI2_HOST
#define BOARD_SPI_SCK 12
#define BOARD_SPI_MOSI 11
#define BOARD_SPI_MISO 13  // LoRa only; the TFT is write-only

// Ra-01SH (SX1262, 868 MHz)
#define BOARD_LORA_NSS 10
#define BOARD_LORA_RST 16   // active-low
#define BOARD_LORA_BUSY 15
#define BOARD_LORA_DIO1 14
#define BOARD_LORA_RXEN 47  // antenna switch, driven by the MCU (DIO2 is not connected)
#define BOARD_LORA_TXEN 48

// SE050C1 secure element (ENA and RST_N are tied to 3V3)
#define BOARD_I2C_SDA 8
#define BOARD_I2C_SCL 9
#define BOARD_SE050_ADDR 0x48

// Buttons (active-low, external pull-ups)
#define BOARD_BTN_USER 6
#define BOARD_BTN_BOOT 0

// WS2812B status LED (one LED)
#define BOARD_LED 7

// Relays (active-high)
#define BOARD_RELAY1 4
#define BOARD_RELAY2 5

// ST7735 1.8" 128 x 160 on header J11
#define BOARD_TFT_CS 39
#define BOARD_TFT_DC 38
#define BOARD_TFT_RST 41
#define BOARD_TFT_BL 40  // active-high
#define BOARD_TFT_WIDTH 128
#define BOARD_TFT_HEIGHT 160
