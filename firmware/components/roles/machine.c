// Machine role (Card A): sales use stock; low stock creates signed orders; a long press confirms
// delivery of the orders the server reported as escrowed. The card signs only messages it builds.
// A sale comes from a QR code: the display shows a one-time token, the customer pays for it from a
// wallet, and the server passes the token back in a sale request downlink. The card accepts a token
// once; a sale request can only cause one sale. The USER button only confirms deliveries (long press).
#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "esp_random.h"
#include "sdkconfig.h"
#include "lorawan.h"
#include "protocol.h"
#include "roles_internal.h"
#include "secure_element.h"
#include "status_led.h"
#include "stock.h"

static const char *TAG = "machine";
static machine_state_t s;
static bool s_se_ok;
static uint32_t s_token;     // sale token in the QR code; RAM only, new after every QR sale and boot
static uint32_t s_qr_shown;  // token currently drawn (0: none)

static void new_token(void)
{
    do s_token = esp_random();
    while (s_token == 0);
}

static void save(void)
{
    if (storage_save_machine(&s) != ESP_OK) roles_message(COLOR_RED, "NVS write failed");
}

void machine_init(bool se_ok)
{
    s_se_ok = se_ok;
    new_token();
    s_qr_shown = 0;
    if (!storage_load_machine(&s)) {
        memset(&s, 0, sizeof(s));
        stock_reset(&s);
        save();
        ESP_LOGW(TAG, "no stored state: full stock, counter 0");
    }
    if (g_cfg->device_id == 0) roles_message(COLOR_RED, "device-id not set");
    else if (!se_ok) roles_message(COLOR_RED, "SE050 not ready");
}

static const char *status_text(uint8_t st)
{
    switch (st) {
    case ORDER_UNSENT: return "unsent";
    case ORDER_SENT: return "sent";
    case ORDER_ACCEPTED: return "escrow";
    default: return "?";
    }
}

static void order_items(const open_order_t *o, char *buf, size_t size)
{
    buf[0] = 0;
    for (int i = 0; i < o->n_lines; i++) {
        size_t n = strlen(buf);
        snprintf(buf + n, size - n, "%s%s", i ? "+" : "", proto_item_name(o->lines[i].item_id));
    }
}

// Signs message || signature and transmits it on the signed port.
static bool send_signed(const uint8_t *msg, size_t len)
{
    if (!s_se_ok) {
        roles_message(COLOR_RED, "SE050 not ready");
        return false;
    }
    uint8_t payload[PROTO_MAX_MESSAGE + PROTO_SIGNATURE_LEN];
    memcpy(payload, msg, len);
    status_led_set(LED_BUSY);
    if (se_sign(msg, len, payload + len) != ESP_OK) {
        roles_message(COLOR_RED, "SE050 sign failed");
        status_led_flash(false);
        return false;
    }
    return roles_uplink(PROTO_PORT_SIGNED, payload, len + PROTO_SIGNATURE_LEN);
}

// Sends unsent orders in counter order. Stops at the first failure so that counters reach the
// server in increasing order.
static void flush_unsent(void)
{
    for (uint32_t i = 0; i < s.n_open; i++) {
        open_order_t *o = &s.open[i];
        if (o->status != ORDER_UNSENT) continue;
        if (!lorawan_joined() || g_cfg->device_id == 0) return;
        uint32_t ref = o->ref;
        char items[40];
        order_items(o, items, sizeof(items));
        uint8_t msg[PROTO_MAX_MESSAGE];
        size_t len = proto_encode_order(msg, g_cfg->device_id, ref, o->supplier_id, o->lines, o->n_lines);
        if (len == 0 || !send_signed(msg, len)) return;
        ESP_LOGI(TAG, "order %lu (%s) sent", (unsigned long)ref, items);
        // The downlink of this uplink may have removed an order: look the order up again.
        o = stock_find_order(&s, ref);
        if (o && o->status == ORDER_UNSENT) {
            o->status = ORDER_SENT;
            roles_message(COLOR_GREEN, "Order #%lu sent", (unsigned long)ref);
        }
        save();
        i = (uint32_t)-1;  // restart: indices may have shifted
    }
}

static bool has_unsent(void)
{
    for (uint32_t i = 0; i < s.n_open; i++)
        if (s.open[i].status == ORDER_UNSENT) return true;
    return false;
}

static void sale(bool qr)
{
    if (!stock_sell(&s)) {
        roles_message(COLOR_RED, "Sale refused: empty");
        status_led_flash(false);
        return;
    }
    pending_order_t p[STOCK_ITEMS];
    size_t n = stock_pending_orders(&s, p);
    for (size_t k = 0; k < n && s.n_open < STOCK_MAX_OPEN; k++) {
        open_order_t *o = &s.open[s.n_open++];
        memset(o, 0, sizeof(*o));
        o->ref = ++s.counter;  // counter is saved before anything is signed
        o->supplier_id = p[k].supplier_id;
        o->n_lines = p[k].n_lines;
        memcpy(o->lines, p[k].lines, sizeof(o->lines));
        o->status = ORDER_UNSENT;
    }
    save();
    roles_message(COLOR_WHITE, "%s %lu", qr ? "QR sale" : "Sale", (unsigned long)s.sales);
    status_led_flash(true);
    machine_render();
    flush_unsent();
}

static void confirm(void)
{
    if (has_unsent()) flush_unsent();
    if (has_unsent()) {
        roles_message(COLOR_YELLOW, "Orders not sent yet");
        status_led_flash(false);
        return;
    }
    uint32_t refs[PROTO_MAX_LINES];
    size_t n = 0;
    for (uint32_t i = 0; i < s.n_open && n < PROTO_MAX_LINES; i++)
        if (s.open[i].status == ORDER_ACCEPTED) refs[n++] = s.open[i].ref;
    if (n == 0) {
        roles_message(COLOR_YELLOW, "%s", s.n_open ? "Wait: no escrow yet" : "No open orders");
        status_led_flash(false);
        return;
    }
    if (!lorawan_joined() || g_cfg->device_id == 0) {
        roles_message(COLOR_RED, "No LoRaWAN: not sent");
        status_led_flash(false);
        return;
    }
    uint32_t counter = ++s.counter;
    save();
    uint8_t msg[PROTO_MAX_MESSAGE];
    size_t len = proto_encode_confirm(msg, g_cfg->device_id, counter, refs, n);
    if (!send_signed(msg, len)) return;
    stock_deliver(&s, refs, n);
    save();
    roles_message(COLOR_GREEN, "Delivery sent (%u)", (unsigned)n);
    status_led_flash(true);
}

void machine_button(bool long_press)
{
    if (long_press) confirm();
    // A short press does nothing: sales are paid through the QR code.
}

void machine_sale(void)
{
    sale(false);
}

// Sale request downlink: one sale if the token is the one on the display.
static void qr_sale(uint32_t token)
{
    if (token != s_token) {
        ESP_LOGW(TAG, "sale request with an old token %08lX ignored", (unsigned long)token);
        roles_message(COLOR_YELLOW, "Old QR code: no sale");
        return;
    }
    new_token();  // before the sale: the same request cannot sell twice
    sale(true);
}

void machine_downlink(const proto_downlink_t *d)
{
    if (d->type == PROTO_TYPE_SALE) {
        qr_sale(d->token);
        return;
    }
    if (d->type != PROTO_TYPE_ACK) return;
    unsigned long ref = (unsigned long)d->order_ref;
    open_order_t *o = stock_find_order(&s, d->order_ref);
    switch (d->result) {
    case ACK_ACCEPTED:
        if (o) o->status = ORDER_ACCEPTED;
        roles_message(COLOR_GREEN, "#%lu in escrow", ref);
        break;
    case ACK_REJECTED:
        stock_drop_order(&s, d->order_ref);
        roles_message(COLOR_RED, "#%lu rejected", ref);
        break;
    case ACK_RELEASED:
        roles_message(COLOR_GREEN, "#%lu paid out", ref);
        break;
    case ACK_EXPIRED:
        stock_drop_order(&s, d->order_ref);
        roles_message(COLOR_YELLOW, "#%lu expired", ref);
        break;
    default:
        return;
    }
    save();
}

void machine_poll(void)
{
    if (has_unsent()) {
        flush_unsent();
        return;
    }
    uint8_t hb = PROTO_VERSION;
    roles_uplink(PROTO_PORT_HEARTBEAT, &hb, 1);
}

bool machine_waiting(void)
{
    for (uint32_t i = 0; i < s.n_open; i++)
        if (s.open[i].status != ORDER_ACCEPTED) return true;
    return false;
}

// Rows 2 to 10: QR code for a sale. Rows 11 to 14: stock and orders. Row 15: messages.
#define QR_TOP 21
#define QR_MAX_H 88

static void render_qr(void)
{
    if (s_qr_shown == s_token) return;  // redraw only when the token changes (no flicker)
    for (int r = 2; r <= 10; r++) display_row(r, "", COLOR_BLACK, COLOR_BLACK);
    if (g_cfg->device_id == 0) {
        display_row(5, " device-id not set", COLOR_RED, COLOR_BLACK);
        return;
    }
    char url[80];
    snprintf(url, sizeof(url), "%s%lu/%08lX", CONFIG_STEBRITRA_BUY_URL, (unsigned long)g_cfg->device_id,
             (unsigned long)s_token);
    if (display_qr(url, QR_TOP, QR_MAX_H) == 0) display_row(5, " QR code failed", COLOR_RED, COLOR_BLACK);
    s_qr_shown = s_token;
}

static bool is_low(int i)
{
    const stock_item_t *it = &STOCK_TABLE[i];
    return it->counter ? s.stock[i] >= it->threshold : s.stock[i] <= it->threshold;
}

void machine_render(void)
{
    char line[80];
    render_qr();
    machine_state_t probe = s;
    bool can_sell = stock_sell(&probe);
    display_row(11, can_sell ? "Scan to buy a coffee" : "Sold out", can_sell ? COLOR_CYAN : COLOR_RED, COLOR_BLACK);
    snprintf(line, sizeof(line), "Cof%3ld Cup%3ld Mlk%4ld", (long)s.stock[ITEM_COFFEE - 1], (long)s.stock[ITEM_CUPS - 1],
             (long)s.stock[ITEM_MILK - 1]);
    display_row(12, line, is_low(0) || is_low(1) || is_low(2) ? COLOR_YELLOW : COLOR_WHITE, COLOR_BLACK);
    snprintf(line, sizeof(line), "Wtr%5ld  Clean %ld/%ld", (long)s.stock[ITEM_WATER - 1], (long)s.stock[ITEM_CLEANING - 1],
             (long)STOCK_TABLE[ITEM_CLEANING - 1].threshold);
    display_row(13, line, is_low(3) || is_low(4) ? COLOR_YELLOW : COLOR_WHITE, COLOR_BLACK);
    uint32_t escrow = 0;
    for (uint32_t i = 0; i < s.n_open; i++)
        if (s.open[i].status == ORDER_ACCEPTED) escrow++;
    snprintf(line, sizeof(line), "Sales %-4lu Orders %lu/%lu", (unsigned long)s.sales, (unsigned long)escrow,
             (unsigned long)s.n_open);
    display_row(14, line, s.n_open == 0 ? COLOR_GREY : escrow == s.n_open ? COLOR_GREEN : COLOR_YELLOW, COLOR_BLACK);
}

void machine_print(void)
{
    printf("sales: %lu  counter: %lu\n", (unsigned long)s.sales, (unsigned long)s.counter);
    printf("QR code: %s%lu/%08lX\n", CONFIG_STEBRITRA_BUY_URL, (unsigned long)g_cfg->device_id, (unsigned long)s_token);
    for (int i = 0; i < STOCK_ITEMS; i++) printf("  %-9s %ld\n", proto_item_name(STOCK_TABLE[i].item_id), (long)s.stock[i]);
    printf("open orders: %lu\n", (unsigned long)s.n_open);
    for (uint32_t i = 0; i < s.n_open; i++) {
        char items[40];
        order_items(&s.open[i], items, sizeof(items));
        printf("  #%lu supplier %u %s: %s\n", (unsigned long)s.open[i].ref, s.open[i].supplier_id, items,
               status_text(s.open[i].status));
    }
}

bool machine_set_counter(uint32_t counter)
{
    if (counter < s.counter) return false;  // never go back: the contract refuses old counters
    s.counter = counter;
    save();
    return true;
}

void machine_reset_stock(void)
{
    stock_reset(&s);
    save();
    roles_message(COLOR_WHITE, "Stock reset");
}

bool machine_drop(uint32_t ref)
{
    if (!stock_drop_order(&s, ref)) return false;
    save();
    roles_message(COLOR_YELLOW, "#%lu dropped", (unsigned long)ref);
    return true;
}
