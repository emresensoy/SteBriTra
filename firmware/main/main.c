// SteBriTra card firmware: one image for all cards; the role comes from NVS (serial console).
#include <stdio.h>
#include <string.h>

#include "app.h"
#include "board.h"
#include "buttons.h"
#include "display.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "lorawan.h"
#include "roles.h"
#include "secure_element.h"
#include "status_led.h"
#include "storage.h"

static const char *TAG = "main";
static QueueHandle_t s_queue;
static card_config_t s_cfg;
static uint8_t s_pubkey[65];
static bool s_pubkey_ok;

void app_post(app_event_type_t type, uint32_t arg)
{
    app_event_t ev = {.type = type, .arg = arg};
    if (s_queue) xQueueSend(s_queue, &ev, 0);
}

const uint8_t *app_public_key(void)
{
    return s_pubkey_ok ? s_pubkey : NULL;
}

static void on_button(button_event_t ev)
{
    app_post(ev == BUTTON_LONG ? EV_CONFIRM : EV_SHORT_PRESS, 0);
}

static void print_public_key(void)
{
    if (!s_pubkey_ok) {
        printf("PUBKEY unavailable (SE050 not ready)\n");
        return;
    }
    printf("PUBKEY ");
    for (int i = 0; i < 65; i++) printf("%02x", s_pubkey[i]);
    printf("\n");
}

// Signs a fixed test message; tools/provision-card checks it against the public key.
static void sign_test(void)
{
    static const char msg[] = "SteBriTra card sign test";
    uint8_t sig[64];
    if (se_sign((const uint8_t *)msg, sizeof(msg) - 1, sig) != ESP_OK) {
        printf("SIGTEST failed\n");
        return;
    }
    printf("SIGTEST ");
    for (size_t i = 0; i < sizeof(msg) - 1; i++) printf("%02x", (uint8_t)msg[i]);
    printf(" ");
    for (int i = 0; i < 64; i++) printf("%02x", sig[i]);
    printf("\n");
}

static void handle(const app_event_t *ev)
{
    switch (ev->type) {
    case EV_SHORT_PRESS: roles_button(BUTTON_SHORT); break;
    case EV_SALE: roles_sale(); break;
    case EV_CONFIRM: roles_button(BUTTON_LONG); break;
    case EV_POLL: roles_poll(); break;
    case EV_REJOIN: roles_rejoin(); break;
    case EV_STATUS:
        roles_print_status();
        print_public_key();
        break;
    case EV_COUNTER:
        printf(roles_set_counter(ev->arg) ? "counter set to %lu\n" : "refused: counter %lu is lower, or not a machine\n",
               (unsigned long)ev->arg);
        break;
    case EV_RESET_STOCK: roles_reset_stock(); break;
    case EV_DROP: printf(roles_drop_order(ev->arg) ? "dropped\n" : "no such open order\n"); break;
    case EV_SIGN_TEST: sign_test(); break;
    case EV_SE_REGENERATE:
        if (se_regenerate_key() == ESP_OK && se_public_key(s_pubkey) == ESP_OK) {
            s_pubkey_ok = true;
            print_public_key();
            printf("New key. Register it in the wallet contract (tools/provision-card), then reboot.\n");
        } else {
            printf("key regeneration failed\n");
        }
        break;
    }
}

void app_main(void)
{
    ESP_ERROR_CHECK(storage_init());
    storage_load_config(&s_cfg);
    status_led_init();
    status_led_set(LED_BOOT);
    ESP_ERROR_CHECK(board_init());
    if (display_init() != ESP_OK) ESP_LOGW(TAG, "no display; continuing without it");
    display_row(7, "  SteBriTra", COLOR_WHITE, COLOR_BLACK);
    display_row(8, "  starting...", COLOR_GREY, COLOR_BLACK);

    bool se_ok = se_init() == ESP_OK;
    if (se_ok) s_pubkey_ok = se_public_key(s_pubkey) == ESP_OK;
    if (!se_ok || !s_pubkey_ok) ESP_LOGE(TAG, "SE050 not ready: this card cannot sign");
    print_public_key();

    if (lorawan_init() != ESP_OK) ESP_LOGE(TAG, "radio not ready");
    else if (s_cfg.has_lorawan) lorawan_set_credentials(s_cfg.dev_eui, s_cfg.join_eui, s_cfg.app_key);

    s_queue = xQueueCreate(8, sizeof(app_event_t));
    roles_init(&s_cfg, se_ok && s_pubkey_ok);
    buttons_start(on_button);
    console_start();

    for (;;) {
        app_event_t ev;
        uint32_t wait = roles_next_poll_ms();
        if (lorawan_class_c() && wait > 50) wait = 50;  // Class C downlinks are checked by polling a flag
        if (xQueueReceive(s_queue, &ev, pdMS_TO_TICKS(wait)) == pdTRUE) handle(&ev);
        roles_class_c();
        if (roles_next_poll_ms() == 0) roles_poll();
    }
}
