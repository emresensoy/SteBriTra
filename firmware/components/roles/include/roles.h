// Card roles. Everything here runs in the app task (main.c); other tasks post events to it.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "buttons.h"
#include "storage.h"

#ifdef __cplusplus
extern "C" {
#endif

// se_ok: the SE050 answered and holds the card key (machine role needs it to sign).
void roles_init(const card_config_t *cfg, bool se_ok);

void roles_button(button_event_t ev);

// Console "sale" (machine role): one sale without a payment, for service and tests.
void roles_sale(void);

// Joins if needed, then sends pending messages or a heartbeat (lets Class A downlinks in).
void roles_poll(void);

// Class C: handles a downlink that arrived between uplinks. Call often (it only checks a flag).
void roles_class_c(void);

// Milliseconds until roles_poll() should run again.
uint32_t roles_next_poll_ms(void);

// Console actions (machine role).
void roles_print_status(void);
bool roles_set_counter(uint32_t counter);
void roles_reset_stock(void);
bool roles_drop_order(uint32_t ref);
void roles_rejoin(void);

#ifdef __cplusplus
}
#endif
