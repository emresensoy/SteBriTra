// WS2812B status LED.
#pragma once
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    LED_OFF = 0,
    LED_BOOT,     // white
    LED_JOINING,  // blue, blinking
    LED_IDLE,     // dim green
    LED_BUSY,     // yellow: signing / transmitting
    LED_NOTICE,   // cyan, blinking: new order or payment on a supplier card
    LED_ERROR,    // red
} led_state_t;

void status_led_init(void);
void status_led_set(led_state_t s);

// Short flash in green (ok) or red (error); then back to the current state.
void status_led_flash(bool ok);

#ifdef __cplusplus
}
#endif
