// ST7735 1.8" 128 x 160 text display: 21 columns x 16 rows of 6x10 characters.
// Call from one task only.
#pragma once
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DISPLAY_COLS 21
#define DISPLAY_ROWS 16

#define RGB565(r, g, b) ((uint16_t)((((r) & 0xF8) << 8) | (((g) & 0xFC) << 3) | ((b) >> 3)))
#define COLOR_BLACK RGB565(0, 0, 0)
#define COLOR_WHITE RGB565(255, 255, 255)
#define COLOR_GREY RGB565(140, 140, 140)
#define COLOR_GREEN RGB565(60, 220, 90)
#define COLOR_RED RGB565(240, 60, 60)
#define COLOR_YELLOW RGB565(250, 210, 40)
#define COLOR_CYAN RGB565(60, 200, 230)
#define COLOR_BLUE RGB565(30, 60, 150)

// Needs board_init() first (shared SPI bus). Returns an error if the display does not start;
// the rest of the firmware keeps running without it.
esp_err_t display_init(void);

void display_clear(uint16_t bg);

// Writes one full row (text cut or padded to 21 characters).
void display_row(int row, const char *text, uint16_t fg, uint16_t bg);

// Writes text in double size over rows row and row + 1 (at most 10 characters, centred).
void display_big(int row, const char *text, uint16_t fg, uint16_t bg);

// Draws text as a QR code (low error correction, version 1 to 4) with a white quiet zone of two
// modules, centred horizontally, starting at pixel row y. The module size is the largest that fits
// in max_height pixels. Returns the height drawn in pixels, or 0 on failure.
int display_qr(const char *text, int y, int max_height);

#ifdef __cplusplus
}
#endif
