// Shared by roles.c, machine.c and supplier.c.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "display.h"
#include "lorawan.h"
#include "protocol.h"
#include "storage.h"

extern const card_config_t *g_cfg;

int64_t roles_now_ms(void);

// Bottom status line (row 15) and the serial log.
void roles_message(uint16_t color, const char *fmt, ...) __attribute__((format(printf, 2, 3)));

// Sends an uplink; any downlink is handed to the role. Extends fast polling. Returns true if transmitted.
bool roles_uplink(uint8_t port, const uint8_t *buf, size_t len);

void roles_fast_poll(void);

// Signs `msg` with the card's SE050 key and sends message || signature on the signed port.
bool roles_send_signed(const uint8_t *msg, size_t len, bool se_ok);

// Hands a received downlink to the role (Class A after an uplink, or Class C at any time).
void roles_downlink(const lorawan_downlink_t *down);

void machine_init(bool se_ok);
void machine_button(bool long_press);
void machine_sale(void);
void machine_downlink(const proto_downlink_t *d);
void machine_poll(void);  // sends pending orders; returns after at most one heartbeat
bool machine_waiting(void);
void machine_render(void);
bool machine_tick(void);  // true if the display needs a redraw
void machine_print(void);
bool machine_set_counter(uint32_t counter);
void machine_reset_stock(void);
bool machine_drop(uint32_t ref);

void supplier_init(bool se_ok);
bool supplier_poll(void);  // sends a pending signed acceptance; false if there is none
void supplier_button(bool long_press);
void supplier_downlink(const proto_downlink_t *d);
bool supplier_waiting(void);
void supplier_render(void);
void supplier_print(void);
