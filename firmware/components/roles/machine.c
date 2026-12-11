// Machine role (Card A): sales use stock; low stock creates signed orders; a long press confirms
// delivery of the orders the server reported as escrowed. The card signs only messages it builds.
#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "lorawan.h"
#include "protocol.h"
#include "roles_internal.h"
#include "secure_element.h"
#include "status_led.h"
#include "stock.h"

static const char *TAG = "machine";
static machine_state_t s;
static bool s_se_ok;

static void save(void)
{
    if (storage_save_machine(&s) != ESP_OK) roles_message(COLOR_RED, "NVS write failed");
}

void machine_init(bool se_ok)
{
    s_se_ok = se_ok;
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

static void sale(void)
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
    roles_message(COLOR_WHITE, "Sale %lu", (unsigned long)s.sales);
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
    else sale();
}

void machine_downlink(const proto_downlink_t *d)
{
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

void machine_render(void)
{
    char line[80];
    snprintf(line, sizeof(line), "Sales %-4lu  Msg #%lu", (unsigned long)s.sales, (unsigned long)s.counter);
    display_row(2, line, COLOR_WHITE, COLOR_BLACK);
    display_row(3, "Stock", COLOR_CYAN, COLOR_BLACK);
    for (int i = 0; i < STOCK_ITEMS; i++) {
        const stock_item_t *it = &STOCK_TABLE[i];
        int32_t v = s.stock[i];
        bool low = it->counter ? v >= it->threshold : v <= it->threshold;
        if (it->counter) snprintf(line, sizeof(line), " %-9s%4ld/%ld", proto_item_name(it->item_id), (long)v, (long)it->threshold);
        else snprintf(line, sizeof(line), " %-9s%4ld/%ld", proto_item_name(it->item_id), (long)v, (long)it->full);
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

void machine_print(void)
{
    printf("sales: %lu  counter: %lu\n", (unsigned long)s.sales, (unsigned long)s.counter);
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
