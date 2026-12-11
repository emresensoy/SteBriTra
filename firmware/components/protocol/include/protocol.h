// LoRa message format, version 1 (docs/message-format.md). Portable C: also built by test/host.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PROTO_VERSION 0x01
#define PROTO_TYPE_ORDER 0x01
#define PROTO_TYPE_CONFIRM 0x02
#define PROTO_TYPE_ACCEPT 0x03  // supplier card accepts orders of its supplier
#define PROTO_TYPE_ORDER_NOTICE 0x81
#define PROTO_TYPE_PAYMENT_NOTICE 0x82
#define PROTO_TYPE_ACK 0x83
#define PROTO_TYPE_SALE 0x84

#define PROTO_HEADER_LEN 10
#define PROTO_SIGNATURE_LEN 64
#define PROTO_MAX_LINES 8
#define PROTO_MAX_MESSAGE (PROTO_HEADER_LEN + 2 + 4 * PROTO_MAX_LINES)  // largest: acceptance of 8 orders

// LoRaWAN ports
#define PROTO_PORT_SIGNED 1     // signed order / confirmation (machine), acceptance (supplier)
#define PROTO_PORT_DOWNLINK 2   // server notices and acknowledgements
#define PROTO_PORT_HEARTBEAT 3  // unsigned keep-alive so Class A downlinks can be delivered

#define PROTO_SUPPLIER_COFFEE 1
#define PROTO_SUPPLIER_SERVICE 2

enum { ITEM_COFFEE = 1, ITEM_CUPS = 2, ITEM_MILK = 3, ITEM_WATER = 4, ITEM_CLEANING = 5 };

enum { ACK_ACCEPTED = 0, ACK_REJECTED = 1, ACK_RELEASED = 2, ACK_EXPIRED = 3, ACK_SUPPLIER_ACCEPTED = 4 };

typedef struct {
    uint8_t item_id;
    uint8_t quantity;  // order units, never prices
} proto_line_t;

// Builds the order message (without signature). Returns its length, or 0 if the input is invalid.
size_t proto_encode_order(uint8_t *out, uint32_t device_id, uint32_t counter, uint8_t supplier_id,
                          const proto_line_t *lines, size_t n);

// Builds the delivery confirmation message (without signature). Returns its length, or 0 if invalid.
size_t proto_encode_confirm(uint8_t *out, uint32_t device_id, uint32_t counter, const uint32_t *order_refs, size_t n);

// Builds a supplier card's acceptance of orders (without signature). Returns its length, or 0 if invalid.
size_t proto_encode_accept(uint8_t *out, uint32_t device_id, uint32_t counter, uint8_t supplier_id,
                           const uint32_t *order_refs, size_t n);

typedef struct {
    uint8_t type;  // PROTO_TYPE_ORDER_NOTICE, PROTO_TYPE_PAYMENT_NOTICE, PROTO_TYPE_ACK or PROTO_TYPE_SALE
    uint32_t order_ref;
    uint32_t token;   // sale request: the token of the QR code the customer scanned
    uint32_t amount;  // USDC, 7 decimals (order and payment notice)
    uint8_t result;   // ACK_* (acknowledgement)
    uint8_t n_lines;  // order notice
    proto_line_t lines[PROTO_MAX_LINES];
} proto_downlink_t;

// Parses a downlink. Returns false for an unknown or malformed message.
bool proto_decode_downlink(const uint8_t *buf, size_t len, proto_downlink_t *out);

// Short English item name ("coffee"), or "item?" for an unknown id.
const char *proto_item_name(uint8_t item_id);

// Formats a 7-decimal USDC amount with 4 decimals ("0.8137"). buf needs 16 bytes.
void proto_format_usdc(char *buf, size_t size, uint32_t amount);

#ifdef __cplusplus
}
#endif
