#include "status_led.h"

#include "board_pins.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "led_strip.h"

static const char *TAG = "led";
static led_strip_handle_t s_strip;
static volatile led_state_t s_state = LED_OFF;
static volatile int s_flash;  // ticks left; > 0 green, < 0 red

static void show(uint8_t r, uint8_t g, uint8_t b)
{
    led_strip_set_pixel(s_strip, 0, r, g, b);
    led_strip_refresh(s_strip);
}

static void task(void *arg)
{
    (void)arg;
    for (unsigned tick = 0;; tick++) {
        bool on = (tick / 5) % 2 == 0;  // 500 ms blink
        if (s_flash > 0) {
            show(0, 60, 0);
            s_flash--;
        } else if (s_flash < 0) {
            show(60, 0, 0);
            s_flash++;
        } else {
            switch (s_state) {
            case LED_BOOT: show(20, 20, 20); break;
            case LED_JOINING: on ? show(0, 0, 40) : show(0, 0, 0); break;
            case LED_IDLE: show(0, 6, 0); break;
            case LED_BUSY: show(40, 30, 0); break;
            case LED_NOTICE: on ? show(0, 40, 40) : show(0, 0, 0); break;
            case LED_ERROR: show(40, 0, 0); break;
            default: show(0, 0, 0); break;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

void status_led_init(void)
{
    led_strip_config_t cfg = {
        .strip_gpio_num = BOARD_LED,
        .max_leds = 1,
        .led_model = LED_MODEL_WS2812,
    };
    led_strip_rmt_config_t rmt = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 10 * 1000 * 1000,
    };
    if (led_strip_new_rmt_device(&cfg, &rmt, &s_strip) != ESP_OK) {
        ESP_LOGE(TAG, "LED init failed");
        return;
    }
    xTaskCreate(task, "led", 2560, NULL, 2, NULL);
}

void status_led_set(led_state_t s)
{
    s_state = s;
}

void status_led_flash(bool ok)
{
    s_flash = ok ? 5 : -10;
}
