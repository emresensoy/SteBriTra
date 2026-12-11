#include "protocol.h"

#include <stdio.h>

static void put_u32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)v;
}

static uint32_t get_u32(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3];
}

static void header(uint8_t *out, uint8_t type, uint32_t device_id, uint32_t counter)
{
    out[0] = PROTO_VERSION;
    out[1] = type;
    put_u32(out + 2, device_id);
    put_u32(out + 6, counter);
}

size_t proto_encode_order(uint8_t *out, uint32_t device_id, uint32_t counter, uint8_t supplier_id,
                          const proto_line_t *lines, size_t n)
{
    if (n < 1 || n > PROTO_MAX_LINES) return 0;
    header(out, PROTO_TYPE_ORDER, device_id, counter);
    out[10] = supplier_id;
    out[11] = (uint8_t)n;
    for (size_t i = 0; i < n; i++) {
        out[12 + 2 * i] = lines[i].item_id;
        out[13 + 2 * i] = lines[i].quantity;
    }
    return 12 + 2 * n;
}

size_t proto_encode_confirm(uint8_t *out, uint32_t device_id, uint32_t counter, const uint32_t *order_refs, size_t n)
{
    if (n < 1 || n > PROTO_MAX_LINES) return 0;
    header(out, PROTO_TYPE_CONFIRM, device_id, counter);
    out[10] = (uint8_t)n;
    for (size_t i = 0; i < n; i++) put_u32(out + 11 + 4 * i, order_refs[i]);
    return 11 + 4 * n;
}

size_t proto_encode_accept(uint8_t *out, uint32_t device_id, uint32_t counter, uint8_t supplier_id,
                           const uint32_t *order_refs, size_t n)
{
    if (n < 1 || n > PROTO_MAX_LINES) return 0;
    header(out, PROTO_TYPE_ACCEPT, device_id, counter);
    out[10] = supplier_id;
    out[11] = (uint8_t)n;
    for (size_t i = 0; i < n; i++) put_u32(out + 12 + 4 * i, order_refs[i]);
    return 12 + 4 * n;
}

bool proto_decode_downlink(const uint8_t *buf, size_t len, proto_downlink_t *out)
{
    if (len < 2 || buf[0] != PROTO_VERSION) return false;
    *out = (proto_downlink_t){.type = buf[1]};
    switch (buf[1]) {
    case PROTO_TYPE_ORDER_NOTICE: {
        if (len < 11) return false;
        size_t n = buf[10];
        if (n > PROTO_MAX_LINES || len != 11 + 2 * n) return false;
        out->order_ref = get_u32(buf + 2);
        out->amount = get_u32(buf + 6);
        out->n_lines = (uint8_t)n;
        for (size_t i = 0; i < n; i++) {
            out->lines[i].item_id = buf[11 + 2 * i];
            out->lines[i].quantity = buf[12 + 2 * i];
        }
        return true;
    }
    case PROTO_TYPE_PAYMENT_NOTICE:
        if (len != 10) return false;
        out->order_ref = get_u32(buf + 2);
        out->amount = get_u32(buf + 6);
        return true;
    case PROTO_TYPE_ACK:
        if (len != 7) return false;
        out->order_ref = get_u32(buf + 2);
        out->result = buf[6];
        return true;
    case PROTO_TYPE_SALE:
        if (len != 6) return false;
        out->token = get_u32(buf + 2);
        return true;
    default:
        return false;
    }
}

const char *proto_item_name(uint8_t item_id)
{
    switch (item_id) {
    case ITEM_COFFEE: return "coffee";
    case ITEM_CUPS: return "cups";
    case ITEM_MILK: return "milk";
    case ITEM_WATER: return "water";
    case ITEM_CLEANING: return "cleaning";
    default: return "item?";
    }
}

void proto_format_usdc(char *buf, size_t size, uint32_t amount)
{
    snprintf(buf, size, "%lu.%04lu", (unsigned long)(amount / 10000000UL), (unsigned long)((amount % 10000000UL) / 1000UL));
}
