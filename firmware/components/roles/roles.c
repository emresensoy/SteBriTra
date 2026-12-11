#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "lorawan.h"
#include "roles.h"
#include "roles_internal.h"
#include "sdkconfig.h"
#include "secure_element.h"
#include "status_led.h"

static const char *TAG = "roles";

const card_config_t *g_cfg;
static int64_t s_fast_until;
static int64_t s_next_poll;
static int64_t s_next_join;
static int s_join_backoff_s = 30;
static int s_join_error;

int64_t roles_now_ms(void)
{
    return esp_timer_get_time() / 1000;
}

void roles_message(uint16_t color, const char *fmt, ...)
{
    char buf[64];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    ESP_LOGI(TAG, "%s", buf);
    display_row(15, buf, color, COLOR_BLACK);
}

void roles_fast_poll(void)
{
    s_fast_until = roles_now_ms() + CONFIG_STEBRITRA_FAST_WINDOW_S * 1000LL;
    int64_t soon = roles_now_ms() + CONFIG_STEBRITRA_FAST_POLL_S * 1000LL;
    if (s_next_poll > soon) s_next_poll = soon;
}

static void render_header(void)
{
    char title[32];
    if (g_cfg->role == ROLE_MACHINE) snprintf(title, sizeof(title), "SteBriTra  MACHINE");
    else if (g_cfg->role == ROLE_SUPPLIER) snprintf(title, sizeof(title), "SteBriTra  SUPPLIER %u", g_cfg->supplier_id);
    else snprintf(title, sizeof(title), "SteBriTra  no role");
    display_row(0, title, COLOR_WHITE, COLOR_BLUE);

    char lora[32];
    uint16_t color = COLOR_GREY;
    if (!g_cfg->has_lorawan) {
        snprintf(lora, sizeof(lora), "LoRa: no keys");
        color = COLOR_RED;
    } else if (lorawan_joined()) {
        snprintf(lora, sizeof(lora), "LoRa: joined DR%d", CONFIG_STEBRITRA_LORA_DR);
        color = COLOR_GREEN;
    } else if (s_join_error) {
        snprintf(lora, sizeof(lora), "LoRa: retry (%d)", s_join_error);
        color = COLOR_YELLOW;
    } else {
        snprintf(lora, sizeof(lora), "LoRa: joining...");
    }
    display_row(1, lora, color, COLOR_BLACK);
}

static void render(void)
{
    render_header();
    if (g_cfg->role == ROLE_MACHINE) machine_render();
    else if (g_cfg->role == ROLE_SUPPLIER) supplier_render();
    else {
        display_row(3, "Set the role on the", COLOR_WHITE, COLOR_BLACK);
        display_row(4, "serial console:", COLOR_WHITE, COLOR_BLACK);
        display_row(5, " role machine", COLOR_CYAN, COLOR_BLACK);
        display_row(6, " role supplier1", COLOR_CYAN, COLOR_BLACK);
    }
}

static void idle_led(void)
{
    if (!g_cfg->has_lorawan) status_led_set(LED_ERROR);
    else if (!lorawan_joined()) status_led_set(LED_JOINING);
    else if (g_cfg->role == ROLE_SUPPLIER && supplier_waiting()) status_led_set(LED_NOTICE);
    else status_led_set(LED_IDLE);
}

bool roles_uplink(uint8_t port, const uint8_t *buf, size_t len)
{
    status_led_set(LED_BUSY);
    static lorawan_downlink_t down;
    int r = lorawan_send(port, buf, len, &down);
    if (r < 0) {
        roles_message(COLOR_RED, "LoRa error %d", r);
        idle_led();
        return false;
    }
    if (port == PROTO_PORT_SIGNED) roles_fast_poll();
    if (r == 1) {
        roles_fast_poll();  // more downlinks may be queued
        roles_downlink(&down);
    }
    idle_led();
    render();
    return true;
}

bool roles_send_signed(const uint8_t *msg, size_t len, bool se_ok)
{
    if (!se_ok) {
        roles_message(COLOR_RED, "SE050 not ready");
        return false;
    }
    uint8_t payload[PROTO_MAX_MESSAGE + PROTO_SIGNATURE_LEN];
    if (len > PROTO_MAX_MESSAGE) return false;
    memcpy(payload, msg, len);
    status_led_set(LED_BUSY);
    if (se_sign(msg, len, payload + len) != ESP_OK) {
        roles_message(COLOR_RED, "SE050 sign failed");
        status_led_flash(false);
        return false;
    }
    return roles_uplink(PROTO_PORT_SIGNED, payload, len + PROTO_SIGNATURE_LEN);
}

void roles_downlink(const lorawan_downlink_t *down)
{
    proto_downlink_t d;
    if (down->port != PROTO_PORT_DOWNLINK || !proto_decode_downlink(down->data, down->len, &d)) {
        ESP_LOGW(TAG, "ignored downlink on port %u (%u bytes)", down->port, (unsigned)down->len);
        return;
    }
    if (g_cfg->role == ROLE_MACHINE) machine_downlink(&d);
    else if (g_cfg->role == ROLE_SUPPLIER) supplier_downlink(&d);
}

void roles_class_c(void)
{
    static lorawan_downlink_t down;
    if (lorawan_poll_class_c(&down) == 1) {
        roles_downlink(&down);
        idle_led();
        render();
    } else if (g_cfg->role == ROLE_MACHINE && machine_tick()) {
        render();
    }
}

void roles_init(const card_config_t *cfg, bool se_ok)
{
    g_cfg = cfg;
    display_clear(COLOR_BLACK);
    // Mains-powered cards listen all the time (Class C): a QR sale reaches the machine, and an order notice
    // reaches a supplier card, within seconds. The TTN device needs "supports Class C" too; without it the
    // network server still treats the card as Class A (downlinks after its uplinks).
    lorawan_set_class_c(cfg->role == ROLE_MACHINE || cfg->role == ROLE_SUPPLIER);
    if (cfg->role == ROLE_MACHINE) machine_init(se_ok);
    else if (cfg->role == ROLE_SUPPLIER) supplier_init(se_ok);
    s_next_poll = roles_now_ms();
    s_next_join = roles_now_ms();
    render();
    idle_led();
}

void roles_button(button_event_t ev)
{
    if (g_cfg->role == ROLE_MACHINE) machine_button(ev == BUTTON_LONG);
    else if (g_cfg->role == ROLE_SUPPLIER) supplier_button(ev == BUTTON_LONG);
    render();
}

void roles_sale(void)
{
    if (g_cfg->role != ROLE_MACHINE) {
        printf("only the machine role sells\n");
        return;
    }
    machine_sale();
    render();
}

static bool waiting(void)
{
    if (roles_now_ms() < s_fast_until) return true;
    if (g_cfg->role == ROLE_MACHINE) return machine_waiting();
    if (g_cfg->role == ROLE_SUPPLIER) return supplier_waiting();
    return false;
}

void roles_poll(void)
{
    int64_t now = roles_now_ms();
    if (!g_cfg->has_lorawan || g_cfg->role == ROLE_NONE) {
        s_next_poll = now + 60000;
        return;
    }
    if (!lorawan_joined()) {
        if (now < s_next_join) {
            s_next_poll = s_next_join;
            return;
        }
        status_led_set(LED_JOINING);
        render_header();
        int st = lorawan_join();
        if (st == 0) {
            s_join_error = 0;
            s_join_backoff_s = 30;
            roles_message(COLOR_GREEN, "LoRaWAN joined");
        } else {
            s_join_error = st;
            s_next_join = roles_now_ms() + s_join_backoff_s * 1000LL;
            roles_message(COLOR_YELLOW, "Join failed, retry %ds", s_join_backoff_s);
            if (s_join_backoff_s < 300) s_join_backoff_s *= 2;
            s_next_poll = s_next_join;
            render();
            idle_led();
            return;
        }
    }
    if (g_cfg->role == ROLE_MACHINE) {
        machine_poll();
    } else if (!supplier_poll()) {
        uint8_t hb = PROTO_VERSION;
        roles_uplink(PROTO_PORT_HEARTBEAT, &hb, 1);
    }
    int interval = waiting() ? CONFIG_STEBRITRA_FAST_POLL_S : CONFIG_STEBRITRA_HEARTBEAT_S;
    s_next_poll = roles_now_ms() + interval * 1000LL;
    render();
    idle_led();
}

uint32_t roles_next_poll_ms(void)
{
    int64_t d = s_next_poll - roles_now_ms();
    return d <= 0 ? 0 : (uint32_t)d;
}

void roles_print_status(void)
{
    printf("role: %s", g_cfg->role == ROLE_MACHINE ? "machine" : g_cfg->role == ROLE_SUPPLIER ? "supplier" : "none");
    if (g_cfg->role == ROLE_SUPPLIER) printf(" %u", g_cfg->supplier_id);
    printf("\ndevice id: %lu\n", (unsigned long)g_cfg->device_id);
    if (g_cfg->has_lorawan) {
        printf("DevEUI: ");
        for (int i = 0; i < 8; i++) printf("%02X", g_cfg->dev_eui[i]);
        printf("  JoinEUI: ");
        for (int i = 0; i < 8; i++) printf("%02X", g_cfg->join_eui[i]);
        printf("  AppKey: set\n");
    } else {
        printf("LoRaWAN keys: not set\n");
    }
    printf("LoRaWAN: %s, next poll in %lu s\n", lorawan_joined() ? "joined" : "not joined",
           (unsigned long)(roles_next_poll_ms() / 1000));
    if (g_cfg->role == ROLE_MACHINE) machine_print();
    else if (g_cfg->role == ROLE_SUPPLIER) supplier_print();
}

bool roles_set_counter(uint32_t counter)
{
    bool ok = g_cfg->role == ROLE_MACHINE && machine_set_counter(counter);
    render();
    return ok;
}

void roles_reset_stock(void)
{
    if (g_cfg->role == ROLE_MACHINE) machine_reset_stock();
    render();
}

bool roles_drop_order(uint32_t ref)
{
    bool ok = g_cfg->role == ROLE_MACHINE && machine_drop(ref);
    render();
    return ok;
}

void roles_rejoin(void)
{
    lorawan_forget();
    s_next_join = roles_now_ms();
    s_next_poll = roles_now_ms();
    render();
}
