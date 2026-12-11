#include "buttons.h"

#include <stdbool.h>
#include <stddef.h>

#include "board_pins.h"
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define POLL_MS 10
#define DEBOUNCE_MS 40
#define LONG_MS 3000

static button_cb_t s_cb;

static void task(void *arg)
{
    (void)arg;
    bool pressed = false, long_sent = false;
    int stable_ms = 0, held_ms = 0;
    bool last_raw = false;
    for (;;) {
        bool raw = gpio_get_level(BOARD_BTN_USER) == 0;
        stable_ms = raw == last_raw ? stable_ms + POLL_MS : 0;
        last_raw = raw;
        if (stable_ms >= DEBOUNCE_MS && raw != pressed) {
            pressed = raw;
            if (pressed) {
                held_ms = 0;
                long_sent = false;
            } else if (!long_sent) {
                s_cb(BUTTON_SHORT);
            }
        }
        if (pressed) {
            held_ms += POLL_MS;
            if (!long_sent && held_ms >= LONG_MS) {
                long_sent = true;
                s_cb(BUTTON_LONG);
            }
        }
        vTaskDelay(pdMS_TO_TICKS(POLL_MS));
    }
}

void buttons_start(button_cb_t cb)
{
    s_cb = cb;
    gpio_config_t in = {
        .pin_bit_mask = 1ULL << BOARD_BTN_USER,
        .mode = GPIO_MODE_INPUT,  // external 10 k pull-up and 100 nF on the board
    };
    gpio_config(&in);
    xTaskCreate(task, "buttons", 2560, NULL, 5, NULL);
}
