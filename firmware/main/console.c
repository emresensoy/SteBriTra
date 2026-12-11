// Serial console on the native USB (USB Serial/JTAG). Type "help" for the commands.
// Configuration commands save to NVS and take effect after "reboot".
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app.h"
#include "esp_console.h"
#include "esp_log.h"
#include "esp_system.h"
#include "storage.h"

static bool parse_hex(const char *s, uint8_t *out, size_t n)
{
    if (strlen(s) != 2 * n) return false;
    for (size_t i = 0; i < n; i++) {
        char b[3] = {s[2 * i], s[2 * i + 1], 0};
        char *end;
        long v = strtol(b, &end, 16);
        if (*end) return false;
        out[i] = (uint8_t)v;
    }
    return true;
}

static bool parse_u32(const char *s, uint32_t *out)
{
    char *end;
    unsigned long v = strtoul(s, &end, 0);
    if (*s == 0 || *end) return false;
    *out = (uint32_t)v;
    return true;
}

static int save(const card_config_t *c)
{
    if (storage_save_config(c) != ESP_OK) {
        printf("saving failed\n");
        return 1;
    }
    printf("saved; type \"reboot\" to apply\n");
    return 0;
}

static int cmd_role(int argc, char **argv)
{
    card_config_t c;
    storage_load_config(&c);
    if (argc != 2) goto usage;
    if (!strcmp(argv[1], "machine")) {
        c.role = ROLE_MACHINE;
        c.supplier_id = 0;
    } else if (!strcmp(argv[1], "supplier1") || !strcmp(argv[1], "supplier2")) {
        c.role = ROLE_SUPPLIER;
        c.supplier_id = (uint8_t)(argv[1][8] - '0');
    } else if (!strcmp(argv[1], "none")) {
        c.role = ROLE_NONE;
        c.supplier_id = 0;
    } else {
        goto usage;
    }
    return save(&c);
usage:
    printf("usage: role machine | supplier1 | supplier2 | none\n");
    return 1;
}

static int cmd_device_id(int argc, char **argv)
{
    card_config_t c;
    storage_load_config(&c);
    if (argc != 2 || !parse_u32(argv[1], &c.device_id) || c.device_id == 0) {
        printf("usage: device-id <n>   (the device id registered in the wallet contract, e.g. 160 or 0xa0)\n");
        return 1;
    }
    return save(&c);
}

static int cmd_lorawan(int argc, char **argv)
{
    card_config_t c;
    storage_load_config(&c);
    if (argc != 4 || !parse_hex(argv[1], c.dev_eui, 8) || !parse_hex(argv[2], c.join_eui, 8) ||
        !parse_hex(argv[3], c.app_key, 16)) {
        printf("usage: lorawan <DevEUI 16 hex> <JoinEUI 16 hex> <AppKey 32 hex>   (MSB first, as in the TTN console)\n");
        return 1;
    }
    c.has_lorawan = true;
    return save(&c);
}

static int post(app_event_type_t t, uint32_t arg)
{
    app_post(t, arg);
    return 0;
}

static int cmd_sale(int argc, char **argv) { return post(EV_SALE, 0); }
static int cmd_confirm(int argc, char **argv) { return post(EV_CONFIRM, 0); }
static int cmd_poll(int argc, char **argv) { return post(EV_POLL, 0); }
static int cmd_rejoin(int argc, char **argv) { return post(EV_REJOIN, 0); }
static int cmd_status(int argc, char **argv) { return post(EV_STATUS, 0); }
static int cmd_stock_reset(int argc, char **argv) { return post(EV_RESET_STOCK, 0); }
static int cmd_sign_test(int argc, char **argv) { return post(EV_SIGN_TEST, 0); }

static int cmd_pubkey(int argc, char **argv)
{
    const uint8_t *k = app_public_key();
    if (!k) {
        printf("PUBKEY unavailable (SE050 not ready)\n");
        return 1;
    }
    printf("PUBKEY ");
    for (int i = 0; i < 65; i++) printf("%02x", k[i]);
    printf("\n");
    return 0;
}

static int cmd_counter(int argc, char **argv)
{
    uint32_t v;
    if (argc != 2 || !parse_u32(argv[1], &v)) {
        printf("usage: counter <n>   (sets the last used message counter; it can only go up)\n");
        return 1;
    }
    return post(EV_COUNTER, v);
}

static int cmd_drop(int argc, char **argv)
{
    uint32_t v;
    if (argc != 2 || !parse_u32(argv[1], &v)) {
        printf("usage: drop <order ref>   (removes an open order without changing stock)\n");
        return 1;
    }
    return post(EV_DROP, v);
}

static int cmd_se_regenerate(int argc, char **argv)
{
    if (argc != 2 || strcmp(argv[1], "yes") != 0) {
        printf("usage: se-regenerate yes   (replaces the card key; the wallet contract must be provisioned again)\n");
        return 1;
    }
    return post(EV_SE_REGENERATE, 0);
}

static int cmd_reboot(int argc, char **argv)
{
    esp_restart();
    return 0;
}

static void reg(const char *name, const char *help, esp_console_cmd_func_t fn)
{
    const esp_console_cmd_t c = {.command = name, .help = help, .func = fn};
    ESP_ERROR_CHECK(esp_console_cmd_register(&c));
}

void console_start(void)
{
    esp_console_repl_t *repl = NULL;
    esp_console_repl_config_t rc = ESP_CONSOLE_REPL_CONFIG_DEFAULT();
    rc.prompt = "stebritra>";
    esp_console_dev_usb_serial_jtag_config_t hw = ESP_CONSOLE_DEV_USB_SERIAL_JTAG_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_console_new_repl_usb_serial_jtag(&hw, &rc, &repl));
    esp_console_register_help_command();
    reg("status", "Configuration, LoRaWAN state, stock and orders", cmd_status);
    reg("pubkey", "Print the card public key (65 bytes hex)", cmd_pubkey);
    reg("sign-test", "Sign a fixed test message with the SE050", cmd_sign_test);
    reg("role", "role machine | supplier1 | supplier2 | none", cmd_role);
    reg("device-id", "device-id <n>: device id in the wallet contract (machine)", cmd_device_id);
    reg("lorawan", "lorawan <DevEUI> <JoinEUI> <AppKey>: TTN OTAA keys", cmd_lorawan);
    reg("sale", "Machine: one sale without payment (service and tests)", cmd_sale);
    reg("confirm", "Same as a long press on USER", cmd_confirm);
    reg("poll", "Send an uplink now (receives queued downlinks)", cmd_poll);
    reg("rejoin", "Drop the LoRaWAN session and join again", cmd_rejoin);
    reg("counter", "counter <n>: set the last used message counter", cmd_counter);
    reg("stock-reset", "Full stock, no open orders (counter kept)", cmd_stock_reset);
    reg("drop", "drop <ref>: remove an open order", cmd_drop);
    reg("se-regenerate", "se-regenerate yes: new card key in the SE050", cmd_se_regenerate);
    reg("reboot", "Restart the card", cmd_reboot);
    ESP_ERROR_CHECK(esp_console_start_repl(repl));
}
