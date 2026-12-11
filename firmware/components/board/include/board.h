#pragma once
#include "esp_err.h"
#include "board_pins.h"

#ifdef __cplusplus
extern "C" {
#endif

// Sets the relays off and initialises the shared SPI bus (SX1262 + TFT) with a transfer size that
// fits full display rows. Call before display_init() and lorawan_init().
esp_err_t board_init(void);

#ifdef __cplusplus
}
#endif
