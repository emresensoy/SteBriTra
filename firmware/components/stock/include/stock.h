// Stock rules of the machine role (ARCHITECTURE.md section 6.2). Portable C: also built by test/host.
// Reference implementation: tools/simulate/src/stock.ts. Both must give the same demo sequence.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "protocol.h"

#ifdef __cplusplus
extern "C" {
#endif

#define STOCK_ITEMS 5
#define STOCK_MAX_OPEN 8

typedef struct {
    uint8_t item_id;
    uint8_t supplier_id;
    int32_t per_sale;   // used by one sale (portions, pieces, ml; cleaning: +1 on the counter)
    int32_t full;       // full stock; 0 for the cleaning counter
    int32_t threshold;  // order when stock <= threshold (cleaning: counter >= threshold)
    int32_t per_unit;   // stock added by one ordered unit
    uint8_t order_quantity;
    bool counter;  // cleaning: counts sales since the last service
} stock_item_t;

extern const stock_item_t STOCK_TABLE[STOCK_ITEMS];

typedef enum {
    ORDER_UNSENT = 0,  // signed message not transmitted yet; retried on the next poll
    ORDER_SENT,        // transmitted, no answer yet
    ORDER_ACCEPTED,    // server: funds in escrow
} order_status_t;

typedef struct {
    uint32_t ref;  // the message counter of the order
    uint8_t supplier_id;
    uint8_t n_lines;
    uint8_t status;  // order_status_t
    uint8_t reserved;
    proto_line_t lines[STOCK_ITEMS];
} open_order_t;

// Persistent machine state (NVS blob). Bump MACHINE_STATE_VERSION when the layout changes.
#define MACHINE_STATE_VERSION 1
typedef struct {
    uint32_t version;
    uint32_t counter;  // last used message counter; strictly increasing
    uint32_t sales;
    int32_t stock[STOCK_ITEMS];  // index = item_id - 1
    uint32_t n_open;
    open_order_t open[STOCK_MAX_OPEN];
} machine_state_t;

// Full stock, no open orders, counter kept.
void stock_reset(machine_state_t *s);

// One sale. Returns false (and changes nothing) if any item cannot cover the sale.
bool stock_sell(machine_state_t *s);

typedef struct {
    uint8_t supplier_id;
    uint8_t n_lines;
    proto_line_t lines[STOCK_ITEMS];
} pending_order_t;

// Orders to place now: items at threshold without an open order, grouped per supplier, in
// supplier order. Returns the number written to out (at most STOCK_ITEMS).
size_t stock_pending_orders(const machine_state_t *s, pending_order_t *out);

// Delivery confirmed: stock rises by the ordered quantity; the cleaning counter returns to zero;
// the orders leave the open list.
void stock_deliver(machine_state_t *s, const uint32_t *refs, size_t n);

// Removes an open order without changing stock (rejected or expired). Returns false if not found.
bool stock_drop_order(machine_state_t *s, uint32_t ref);

open_order_t *stock_find_order(machine_state_t *s, uint32_t ref);

#ifdef __cplusplus
}
#endif
