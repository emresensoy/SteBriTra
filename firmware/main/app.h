// Events for the app task. Buttons and console commands post them; the app task owns all state.
#pragma once
#include <stdint.h>

typedef enum {
    EV_SHORT_PRESS,  // short press on USER
    EV_SALE,      // console "sale": a sale without payment (service and tests)
    EV_CONFIRM,   // long press or console "confirm"
    EV_POLL,      // console "poll": uplink now
    EV_REJOIN,    // console "rejoin"
    EV_STATUS,    // console "status"
    EV_COUNTER,   // console "counter <n>"
    EV_RESET_STOCK,
    EV_DROP,      // console "drop <ref>"
    EV_SIGN_TEST, // console "sign-test"
    EV_SE_REGENERATE,
} app_event_type_t;

typedef struct {
    app_event_type_t type;
    uint32_t arg;
} app_event_t;

void app_post(app_event_type_t type, uint32_t arg);

// 65-byte public key read at start-up; NULL if the SE050 did not answer.
const uint8_t *app_public_key(void);

void console_start(void);
