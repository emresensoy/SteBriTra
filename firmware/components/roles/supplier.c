// Supplier role (Card B coffee, Card C service): shows order and payment notices from the server.
// Sends only heartbeats; nothing on this card moves money.
#include <stdio.h>
#include <string.h>

#include "protocol.h"
#include "roles_internal.h"
#include "status_led.h"

#define MAX_ORDERS 5
#define WAIT_MS (30 * 60 * 1000LL)  // poll fast for 30 min while an order is unpaid

typedef struct {
    bool used;
    bool noticed;
    bool paid;
    uint32_t ref;
    uint32_t amount;  // escrow total
    uint32_t paid_amount;
    uint8_t n_lines;
    proto_line_t lines[PROTO_MAX_LINES];
    int64_t at_ms;
} supplier_order_t;

static supplier_order_t s_orders[MAX_ORDERS];  // newest first, kept in RAM only

static supplier_order_t *find_or_add(uint32_t ref)
{
    for (int i = 0; i < MAX_ORDERS; i++)
        if (s_orders[i].used && s_orders[i].ref == ref) return &s_orders[i];
    memmove(&s_orders[1], &s_orders[0], sizeof(s_orders[0]) * (MAX_ORDERS - 1));
    memset(&s_orders[0], 0, sizeof(s_orders[0]));
    s_orders[0].used = true;
    s_orders[0].ref = ref;
    s_orders[0].at_ms = roles_now_ms();
    return &s_orders[0];
}

void supplier_init(void)
{
    memset(s_orders, 0, sizeof(s_orders));
}

void supplier_button(bool long_press)
{
    (void)long_press;
    // Seen: stop the notice blink by marking old unpaid orders as not waiting.
    for (int i = 0; i < MAX_ORDERS; i++) s_orders[i].at_ms -= WAIT_MS;
    status_led_set(LED_IDLE);
}

void supplier_downlink(const proto_downlink_t *d)
{
    char amount[16];
    if (d->type == PROTO_TYPE_ORDER_NOTICE) {
        supplier_order_t *o = find_or_add(d->order_ref);
        o->noticed = true;
        o->amount = d->amount;
        o->n_lines = d->n_lines;
        memcpy(o->lines, d->lines, sizeof(o->lines));
        proto_format_usdc(amount, sizeof(amount), d->amount);
        roles_message(COLOR_CYAN, "New order #%lu", (unsigned long)d->order_ref);
        status_led_set(LED_NOTICE);
    } else if (d->type == PROTO_TYPE_PAYMENT_NOTICE) {
        supplier_order_t *o = find_or_add(d->order_ref);
        o->paid = true;
        o->paid_amount = d->amount;
        proto_format_usdc(amount, sizeof(amount), d->amount);
        roles_message(COLOR_GREEN, "Paid #%lu %s", (unsigned long)d->order_ref, amount);
        status_led_flash(true);
    }
}

bool supplier_waiting(void)
{
    int64_t now = roles_now_ms();
    for (int i = 0; i < MAX_ORDERS; i++)
        if (s_orders[i].used && !s_orders[i].paid && now - s_orders[i].at_ms < WAIT_MS) return true;
    return false;
}

static void items_text(const supplier_order_t *o, char *buf, size_t size)
{
    buf[0] = 0;
    for (int i = 0; i < o->n_lines; i++) {
        size_t n = strlen(buf);
        snprintf(buf + n, size - n, "%s%ux%s", i ? " " : "", o->lines[i].quantity, proto_item_name(o->lines[i].item_id));
    }
    if (o->n_lines == 0) snprintf(buf, size, "(items unknown)");
}

void supplier_render(void)
{
    char line[64];
    snprintf(line, sizeof(line), "Supplier %u: %s", g_cfg->supplier_id,
             g_cfg->supplier_id == PROTO_SUPPLIER_COFFEE ? "coffee" : "service");
    display_row(2, line, COLOR_WHITE, COLOR_BLACK);
    display_row(3, "Orders", COLOR_CYAN, COLOR_BLACK);
    for (int i = 0; i < MAX_ORDERS; i++) {
        const supplier_order_t *o = &s_orders[i];
        int row = 4 + 2 * i;
        if (!o->used) {
            display_row(row, i == 0 ? " none yet" : "", COLOR_GREY, COLOR_BLACK);
            display_row(row + 1, "", COLOR_GREY, COLOR_BLACK);
            continue;
        }
        char items[48], amount[16];
        items_text(o, items, sizeof(items));
        snprintf(line, sizeof(line), "#%lu %s", (unsigned long)o->ref, items);
        display_row(row, line, COLOR_WHITE, COLOR_BLACK);
        if (o->paid) {
            proto_format_usdc(amount, sizeof(amount), o->paid_amount);
            snprintf(line, sizeof(line), "  PAID %s USDC", amount);
            display_row(row + 1, line, COLOR_GREEN, COLOR_BLACK);
        } else {
            proto_format_usdc(amount, sizeof(amount), o->amount);
            snprintf(line, sizeof(line), "  escrow %s USDC", amount);
            display_row(row + 1, line, COLOR_YELLOW, COLOR_BLACK);
        }
    }
    display_row(14, "", COLOR_BLACK, COLOR_BLACK);
}

void supplier_print(void)
{
    for (int i = 0; i < MAX_ORDERS; i++) {
        const supplier_order_t *o = &s_orders[i];
        if (!o->used) continue;
        char items[48], a[16], p[16];
        items_text(o, items, sizeof(items));
        proto_format_usdc(a, sizeof(a), o->amount);
        proto_format_usdc(p, sizeof(p), o->paid_amount);
        printf("  #%lu %s escrow %s paid %s\n", (unsigned long)o->ref, items, o->noticed ? a : "-", o->paid ? p : "-");
    }
}
