// Supplier role (Card B coffee, Card C service): shows order and payment notices from the server.
// When an order notice arrives, the card accepts the order automatically: it signs an acceptance
// with its SE050 key and sends it at the next poll. The wallet contract releases the order only with
// this acceptance (if the supplier's card is registered there). Without an acknowledgement the card
// sends the acceptance again every 2 minutes, with a new counter. Nothing on this card moves money.
#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "protocol.h"
#include "roles_internal.h"
#include "status_led.h"

static const char *TAG = "supplier";

#define MAX_ORDERS 5
#define WAIT_MS (30 * 60 * 1000LL)  // poll fast for 30 min while an order is unpaid
#define ACCEPT_RESEND_MS 120000     // acceptance without acknowledgement: send again after 2 min
#define COUNTER_KEY "sup_counter"

typedef struct {
    bool used;
    bool noticed;
    bool paid;
    bool accepted;  // the server acknowledged this card's signed acceptance
    uint32_t ref;
    uint32_t amount;  // escrow total
    uint32_t paid_amount;
    uint8_t n_lines;
    proto_line_t lines[PROTO_MAX_LINES];
    int64_t at_ms;
} supplier_order_t;

static supplier_order_t s_orders[MAX_ORDERS];  // newest first, kept in RAM only
static bool s_se_ok;
static uint32_t s_counter;   // last message counter used by this card (NVS)
static int64_t s_accept_tx;  // last acceptance sent (ms)
static bool s_accept_due;    // a new order needs an acceptance now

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

void supplier_init(bool se_ok)
{
    memset(s_orders, 0, sizeof(s_orders));
    s_se_ok = se_ok;
    s_accept_tx = 0;
    s_accept_due = false;
    if (!storage_load_blob(COUNTER_KEY, &s_counter, sizeof(s_counter))) s_counter = 0;
    if (g_cfg->device_id == 0) roles_message(COLOR_RED, "device-id not set");
    else if (!se_ok) roles_message(COLOR_RED, "SE050 not ready");
}

// Signs and sends one acceptance of every noticed, unpaid order without acknowledgement.
bool supplier_poll(void)
{
    uint32_t refs[PROTO_MAX_LINES];
    size_t n = 0;
    for (int i = MAX_ORDERS - 1; i >= 0 && n < PROTO_MAX_LINES; i--) {
        const supplier_order_t *o = &s_orders[i];
        if (o->used && o->noticed && !o->paid && !o->accepted) refs[n++] = o->ref;
    }
    if (n == 0 || g_cfg->device_id == 0) return false;
    if (!s_accept_due && roles_now_ms() - s_accept_tx < ACCEPT_RESEND_MS) return false;
    uint32_t counter = s_counter + 1;
    uint8_t msg[PROTO_MAX_MESSAGE];
    size_t len = proto_encode_accept(msg, g_cfg->device_id, counter, g_cfg->supplier_id, refs, n);
    s_counter = counter;  // used once, even if the send fails
    if (storage_save_blob(COUNTER_KEY, &s_counter, sizeof(s_counter)) != ESP_OK) roles_message(COLOR_RED, "NVS write failed");
    s_accept_due = false;
    s_accept_tx = roles_now_ms();
    if (len == 0 || !roles_send_signed(msg, len, s_se_ok)) return true;
    ESP_LOGI(TAG, "acceptance of %u order(s) signed and sent (counter %lu)", (unsigned)n, (unsigned long)counter);
    roles_message(COLOR_CYAN, "Accepted %u order(s), signed", (unsigned)n);
    return true;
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
        if (!o->noticed && !o->accepted) s_accept_due = true;
        o->noticed = true;
        o->amount = d->amount;
        o->n_lines = d->n_lines;
        memcpy(o->lines, d->lines, sizeof(o->lines));
        proto_format_usdc(amount, sizeof(amount), d->amount);
        roles_message(COLOR_CYAN, "New order #%lu", (unsigned long)d->order_ref);
        status_led_set(LED_NOTICE);
        if (s_accept_due) roles_fast_poll();
    } else if (d->type == PROTO_TYPE_PAYMENT_NOTICE) {
        supplier_order_t *o = find_or_add(d->order_ref);
        o->paid = true;
        o->accepted = true;  // paid only after the acceptance
        o->paid_amount = d->amount;
        proto_format_usdc(amount, sizeof(amount), d->amount);
        roles_message(COLOR_GREEN, "Paid #%lu %s", (unsigned long)d->order_ref, amount);
        status_led_flash(true);
    } else if (d->type == PROTO_TYPE_ACK && d->result == ACK_SUPPLIER_ACCEPTED) {
        for (int i = 0; i < MAX_ORDERS; i++)
            if (s_orders[i].used && s_orders[i].ref == d->order_ref) s_orders[i].accepted = true;
        roles_message(COLOR_GREEN, "Acceptance #%lu recorded", (unsigned long)d->order_ref);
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
            snprintf(line, sizeof(line), "  escrow %s %s", amount, o->accepted ? "accepted" : "signing");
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
        printf("  #%lu %s escrow %s paid %s %s\n", (unsigned long)o->ref, items, o->noticed ? a : "-", o->paid ? p : "-",
               o->accepted ? "accepted" : "not accepted yet");
    }
    printf("counter: %lu\n", (unsigned long)s_counter);
}
