#include "stock.h"

#include <string.h>

const stock_item_t STOCK_TABLE[STOCK_ITEMS] = {
    {ITEM_COFFEE, PROTO_SUPPLIER_COFFEE, 1, 20, 10, 10, 1, false},
    {ITEM_CUPS, PROTO_SUPPLIER_SERVICE, 1, 20, 10, 10, 1, false},
    {ITEM_MILK, PROTO_SUPPLIER_SERVICE, 100, 2000, 1000, 1000, 1, false},
    {ITEM_WATER, PROTO_SUPPLIER_SERVICE, 150, 4000, 2000, 2000, 1, false},
    {ITEM_CLEANING, PROTO_SUPPLIER_SERVICE, 1, 0, 20, 0, 1, true},
};

void stock_reset(machine_state_t *s)
{
    uint32_t counter = s->counter;
    memset(s, 0, sizeof(*s));
    s->version = MACHINE_STATE_VERSION;
    s->counter = counter;
    for (int i = 0; i < STOCK_ITEMS; i++) s->stock[i] = STOCK_TABLE[i].counter ? 0 : STOCK_TABLE[i].full;
}

static int index_of(uint8_t item_id)
{
    for (int i = 0; i < STOCK_ITEMS; i++)
        if (STOCK_TABLE[i].item_id == item_id) return i;
    return -1;
}

bool stock_sell(machine_state_t *s)
{
    for (int i = 0; i < STOCK_ITEMS; i++)
        if (!STOCK_TABLE[i].counter && s->stock[i] < STOCK_TABLE[i].per_sale) return false;
    for (int i = 0; i < STOCK_ITEMS; i++)
        s->stock[i] += STOCK_TABLE[i].counter ? 1 : -STOCK_TABLE[i].per_sale;
    s->sales++;
    return true;
}

static bool is_ordered(const machine_state_t *s, uint8_t item_id)
{
    for (uint32_t o = 0; o < s->n_open; o++)
        for (int l = 0; l < s->open[o].n_lines; l++)
            if (s->open[o].lines[l].item_id == item_id) return true;
    return false;
}

static bool needs_order(const stock_item_t *it, int32_t level)
{
    return it->counter ? level >= it->threshold : level <= it->threshold;
}

size_t stock_pending_orders(const machine_state_t *s, pending_order_t *out)
{
    size_t n = 0;
    for (int i = 0; i < STOCK_ITEMS; i++) {
        const stock_item_t *it = &STOCK_TABLE[i];
        if (is_ordered(s, it->item_id) || !needs_order(it, s->stock[i])) continue;
        pending_order_t *p = NULL;
        for (size_t k = 0; k < n; k++)
            if (out[k].supplier_id == it->supplier_id) p = &out[k];
        if (!p) {
            p = &out[n++];
            p->supplier_id = it->supplier_id;
            p->n_lines = 0;
        }
        p->lines[p->n_lines++] = (proto_line_t){it->item_id, it->order_quantity};
    }
    return n;
}

static void remove_at(machine_state_t *s, uint32_t idx)
{
    for (uint32_t k = idx + 1; k < s->n_open; k++) s->open[k - 1] = s->open[k];
    s->n_open--;
    memset(&s->open[s->n_open], 0, sizeof(open_order_t));
}

open_order_t *stock_find_order(machine_state_t *s, uint32_t ref)
{
    for (uint32_t o = 0; o < s->n_open; o++)
        if (s->open[o].ref == ref) return &s->open[o];
    return NULL;
}

void stock_deliver(machine_state_t *s, const uint32_t *refs, size_t n)
{
    for (size_t r = 0; r < n; r++) {
        open_order_t *o = stock_find_order(s, refs[r]);
        if (!o) continue;
        for (int l = 0; l < o->n_lines; l++) {
            int i = index_of(o->lines[l].item_id);
            if (i < 0) continue;
            const stock_item_t *it = &STOCK_TABLE[i];
            s->stock[i] = it->counter ? 0 : s->stock[i] + o->lines[l].quantity * it->per_unit;
        }
        remove_at(s, (uint32_t)(o - s->open));
    }
}

bool stock_drop_order(machine_state_t *s, uint32_t ref)
{
    open_order_t *o = stock_find_order(s, ref);
    if (!o) return false;
    remove_at(s, (uint32_t)(o - s->open));
    return true;
}
