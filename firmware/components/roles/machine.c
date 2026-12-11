// Machine role (Card A): sales use stock; low stock creates signed orders; a long press confirms
// delivery of the orders the server reported as escrowed. The card signs only messages it builds.
// An order without an acknowledgement is sent again every 2 minutes (downlinks can be lost).
// A sale is paid from a wallet: the display shows the machine wallet address as a QR code and the
// price. The server sees each payment of exactly the price and sends a sale request downlink with
// the payment's sale id. The card records one sale per sale id; a sale request never moves money.
// After a sale the display shows the stock for a few seconds. The USER button only confirms
// deliveries (long press).
#include <stdio.h>
#include <string.h>

#include "esp_log.h"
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
static uint32_t s_last_sale_id;  // last paid sale request; the same id never sells twice
static bool s_pay_shown;         // the payment screen is on the display
static int64_t s_stock_until;    // show the stock screen until this time (ms)
static int64_t s_order_tx;       // last time an order was transmitted (ms)

#define STOCK_SCREEN_MS 10000
// An order without an acknowledgement is sent again after this time: downlinks can be lost, and the
// server answers a repeated order with the order's current state.
#define ORDER_RESEND_MS 120000

static void save(void)
{
    if (storage_save_machine(&s) != ESP_OK) roles_message(COLOR_RED, "NVS write failed");
}

void machine_init(bool se_ok)
{
    s_se_ok = se_ok;
    s_pay_shown = false;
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

// Builds, signs and transmits an order. The message depends only on the order, so a repeated
// order is the same message.
static bool send_order(const open_order_t *o)
{
    char items[40];
    order_items(o, items, sizeof(items));
    uint8_t msg[PROTO_MAX_MESSAGE];
    size_t len = proto_encode_order(msg, g_cfg->device_id, o->ref, o->supplier_id, o->lines, o->n_lines);
    unsigned long ref = (unsigned long)o->ref;
    bool again = o->status != ORDER_UNSENT;
    if (len == 0 || !send_signed(msg, len)) return false;
    s_order_tx = roles_now_ms();
    ESP_LOGI(TAG, "order %lu (%s) sent%s", ref, items, again ? " again (no acknowledgement yet)" : "");
    return true;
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
        if (!send_order(o)) return;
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
    roles_message(COLOR_WHITE, "%s %lu", qr ? "Paid sale" : "Sale", (unsigned long)s.sales);
    s_stock_until = roles_now_ms() + STOCK_SCREEN_MS;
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

// Sale request downlink: the server saw a payment of the price. One sale per sale id.
static void paid_sale(uint32_t sale_id)
{
    if (sale_id == s_last_sale_id) {
        ESP_LOGW(TAG, "sale request %lu repeated: ignored", (unsigned long)sale_id);
        return;
    }
    s_last_sale_id = sale_id;
    ESP_LOGI(TAG, "paid sale %lu", (unsigned long)sale_id);
    sale(true);
}

void machine_downlink(const proto_downlink_t *d)
{
    if (d->type == PROTO_TYPE_SALE) {
        paid_sale(d->token);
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

// Sends the oldest order that is still waiting for its acknowledgement, at most every ORDER_RESEND_MS.
static bool resend_unacknowledged(void)
{
    if (roles_now_ms() - s_order_tx < ORDER_RESEND_MS || g_cfg->device_id == 0) return false;
    for (uint32_t i = 0; i < s.n_open; i++)
        if (s.open[i].status == ORDER_SENT) return send_order(&s.open[i]);
    return false;
}

void machine_poll(void)
{
    if (has_unsent()) {
        flush_unsent();
        return;
    }
    if (resend_unacknowledged()) return;
    uint8_t hb = PROTO_VERSION;
    roles_uplink(PROTO_PORT_HEARTBEAT, &hb, 1);
}

bool machine_waiting(void)
{
    for (uint32_t i = 0; i < s.n_open; i++)
        if (s.open[i].status != ORDER_ACCEPTED) return true;
    return false;
}

// Two screens. Payment (default): rows 2 to 11 QR code of the machine wallet address, rows 12 and 13
// the price in double size, row 14 the network. Stock (for a few seconds after a sale): sales, stock
// and open orders. Row 15: messages (both).
#define QR_TOP 20
#define QR_MAX_H 100

static void render_pay(void)
{
    if (s_pay_shown) return;  // static: draw once (no flicker)
    for (int r = 2; r <= 14; r++) display_row(r, "", COLOR_BLACK, COLOR_BLACK);
    if (display_qr(CONFIG_STEBRITRA_PAY_ADDRESS, QR_TOP, QR_MAX_H) == 0) display_row(5, " QR code failed", COLOR_RED, COLOR_BLACK);
    display_big(12, "Pay " CONFIG_STEBRITRA_PRICE_TEXT, COLOR_CYAN, COLOR_BLACK);
    display_row(14, "  USDC, Stellar testnet", COLOR_GREY, COLOR_BLACK);
    s_pay_shown = true;
}

static void render_stock(void)
{
    char line[80];
    s_pay_shown = false;
    snprintf(line, sizeof(line), "Sales %-4lu  Msg #%lu", (unsigned long)s.sales, (unsigned long)s.counter);
    display_row(2, line, COLOR_WHITE, COLOR_BLACK);
    display_row(3, "Stock", COLOR_CYAN, COLOR_BLACK);
    for (int i = 0; i < STOCK_ITEMS; i++) {
        const stock_item_t *it = &STOCK_TABLE[i];
        int32_t v = s.stock[i];
        bool low = it->counter ? v >= it->threshold : v <= it->threshold;
        snprintf(line, sizeof(line), " %-9s%4ld/%ld", proto_item_name(it->item_id), (long)v,
                 (long)(it->counter ? it->threshold : it->full));
        display_row(4 + i, line, low ? COLOR_YELLOW : COLOR_WHITE, COLOR_BLACK);
    }
    display_row(9, "Open orders", COLOR_CYAN, COLOR_BLACK);
    for (int r = 0; r < 5; r++) {
        if ((uint32_t)r < s.n_open) {
            const open_order_t *o = &s.open[r];
            char items[40];
            order_items(o, items, sizeof(items));
            items[10] = 0;
            snprintf(line, sizeof(line), "#%-3lu %-10s%s", (unsigned long)o->ref, items, status_text(o->status));
            display_row(10 + r, line, o->status == ORDER_ACCEPTED ? COLOR_GREEN : COLOR_YELLOW, COLOR_BLACK);
        } else {
            display_row(10 + r, r == 0 && s.n_open == 0 ? " none" : "", COLOR_GREY, COLOR_BLACK);
        }
    }
}

void machine_render(void)
{
    if (roles_now_ms() < s_stock_until) render_stock();
    else render_pay();
}

bool machine_tick(void)
{
    // Back to the payment screen when the stock screen time is over.
    if (s_stock_until && roles_now_ms() >= s_stock_until) {
        s_stock_until = 0;
        return true;
    }
    return false;
}

void machine_print(void)
{
    printf("sales: %lu  counter: %lu\n", (unsigned long)s.sales, (unsigned long)s.counter);
    printf("pay: %s to %s\n", CONFIG_STEBRITRA_PRICE_TEXT, CONFIG_STEBRITRA_PAY_ADDRESS);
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
