// Host test driver for the portable firmware code (protocol, stock, p256). Reads commands on stdin,
// prints results; run.mts compares them with the server / simulator TypeScript implementations.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "p256.h"
#include "protocol.h"
#include "stock.h"

static void hex(const uint8_t *b, size_t n)
{
    for (size_t i = 0; i < n; i++) printf("%02x", b[i]);
}

static size_t unhex(const char *s, uint8_t *out, size_t max)
{
    size_t n = strlen(s) / 2;
    if (n > max) return 0;
    for (size_t i = 0; i < n; i++) sscanf(s + 2 * i, "%2hhx", &out[i]);
    return n;
}

static void stock_demo(int sales)
{
    machine_state_t s;
    memset(&s, 0, sizeof(s));
    stock_reset(&s);
    for (int i = 0; i < sales; i++) {
        if (!stock_sell(&s)) {
            printf("refused\n");
            break;
        }
        pending_order_t p[STOCK_ITEMS];
        size_t n = stock_pending_orders(&s, p);
        for (size_t k = 0; k < n; k++) {
            open_order_t *o = &s.open[s.n_open++];
            o->ref = ++s.counter;
            o->supplier_id = p[k].supplier_id;
            o->n_lines = p[k].n_lines;
            memcpy(o->lines, p[k].lines, sizeof(o->lines));
            printf("sale %lu order %lu supplier %u", (unsigned long)s.sales, (unsigned long)o->ref, o->supplier_id);
            for (int l = 0; l < o->n_lines; l++) printf(" %u:%u", o->lines[l].item_id, o->lines[l].quantity);
            printf("\n");
        }
    }
    uint32_t refs[STOCK_MAX_OPEN];
    size_t n = s.n_open;
    for (size_t i = 0; i < n; i++) refs[i] = s.open[i].ref;
    stock_deliver(&s, refs, n);
    printf("stock");
    for (int i = 0; i < STOCK_ITEMS; i++) printf(" %ld", (long)s.stock[i]);
    printf(" open %lu\n", (unsigned long)s.n_open);
}

int main(void)
{
    char line[2048];
    while (fgets(line, sizeof(line), stdin)) {
        line[strcspn(line, "\r\n")] = 0;
        char *argv[40];
        int argc = 0;
        for (char *t = strtok(line, " "); t && argc < 40; t = strtok(NULL, " ")) argv[argc++] = t;
        if (argc == 0) continue;
        uint8_t buf[512], out[64];
        if (!strcmp(argv[0], "order") && argc >= 5) {
            proto_line_t lines[PROTO_MAX_LINES];
            size_t n = 0;
            for (int i = 4; i < argc && n < PROTO_MAX_LINES; i++) {
                unsigned a, b;
                sscanf(argv[i], "%u:%u", &a, &b);
                lines[n++] = (proto_line_t){(uint8_t)a, (uint8_t)b};
            }
            size_t len = proto_encode_order(buf, strtoul(argv[1], 0, 0), strtoul(argv[2], 0, 0), (uint8_t)atoi(argv[3]), lines, n);
            hex(buf, len);
            printf("\n");
        } else if (!strcmp(argv[0], "confirm") && argc >= 4) {
            uint32_t refs[PROTO_MAX_LINES];
            size_t n = 0;
            for (int i = 3; i < argc && n < PROTO_MAX_LINES; i++) refs[n++] = strtoul(argv[i], 0, 0);
            size_t len = proto_encode_confirm(buf, strtoul(argv[1], 0, 0), strtoul(argv[2], 0, 0), refs, n);
            hex(buf, len);
            printf("\n");
        } else if (!strcmp(argv[0], "accept") && argc >= 5) {
            uint32_t refs[PROTO_MAX_LINES];
            size_t n = 0;
            for (int i = 4; i < argc && n < PROTO_MAX_LINES; i++) refs[n++] = strtoul(argv[i], 0, 0);
            size_t len = proto_encode_accept(buf, strtoul(argv[1], 0, 0), strtoul(argv[2], 0, 0), (uint8_t)atoi(argv[3]), refs, n);
            hex(buf, len);
            printf("\n");
        } else if (!strcmp(argv[0], "down") && argc == 2) {
            proto_downlink_t d;
            size_t len = unhex(argv[1], buf, sizeof(buf));
            if (!proto_decode_downlink(buf, len, &d)) {
                printf("invalid\n");
                continue;
            }
            if (d.type == PROTO_TYPE_SALE) {
                printf("%u %08lX\n", d.type, (unsigned long)d.token);
                continue;
            }
            printf("%u %lu %lu %u", d.type, (unsigned long)d.order_ref, (unsigned long)d.amount, d.result);
            for (int i = 0; i < d.n_lines; i++) printf(" %u:%u", d.lines[i].item_id, d.lines[i].quantity);
            char usdc[16];
            proto_format_usdc(usdc, sizeof(usdc), d.amount);
            printf(" %s\n", usdc);
        } else if (!strcmp(argv[0], "der") && argc == 2) {
            size_t len = unhex(argv[1], buf, sizeof(buf));
            if (!p256_der_to_raw(buf, len, out)) {
                printf("invalid\n");
                continue;
            }
            p256_normalize_low_s(out);
            hex(out, 64);
            printf(" %d\n", p256_is_low_s(out));
        } else if (!strcmp(argv[0], "pub") && argc == 2) {
            size_t len = unhex(argv[1], buf, sizeof(buf));
            uint8_t pk[65];
            if (!p256_public_key(buf, len, pk)) {
                printf("invalid\n");
                continue;
            }
            hex(pk, 65);
            printf("\n");
        } else if (!strcmp(argv[0], "stock-demo") && argc == 2) {
            stock_demo(atoi(argv[1]));
        } else {
            printf("unknown\n");
        }
        fflush(stdout);
    }
    return 0;
}
