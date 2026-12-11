// LoRaWAN 1.0.x Class A or C on the SX1262 (RadioLib), EU868, OTAA. Call only from one task.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define LORAWAN_MAX_DOWNLINK 256

typedef struct {
    uint8_t port;
    size_t len;
    uint8_t data[LORAWAN_MAX_DOWNLINK];
} lorawan_downlink_t;

// Starts the radio. Needs board_init() first (shared SPI bus).
esp_err_t lorawan_init(void);

// EUIs big-endian as shown in the TTN console; app_key is the LoRaWAN 1.0 AppKey.
void lorawan_set_credentials(const uint8_t dev_eui[8], const uint8_t join_eui[8], const uint8_t app_key[16]);

// Restores the stored session or joins (one attempt). Returns 0 on success, else a RadioLib code.
int lorawan_join(void);

bool lorawan_joined(void);

// Sends an unconfirmed uplink and listens in RX1 / RX2. Waits for the duty cycle first.
// Returns 1 if an application downlink was received (written to down), 0 if none, < 0 on error.
int lorawan_send(uint8_t port, const uint8_t *data, size_t len, lorawan_downlink_t *down);

// Class C: the receiver stays open between uplinks (RX2 settings), so the network server can send a
// downlink at any time. The TTN device must have "supports Class C" set. Applied at every join.
void lorawan_set_class_c(bool on);

bool lorawan_class_c(void);

// Class C only: returns 1 if an application downlink arrived since the last call (written to down),
// 0 if none, < 0 on error. Cheap; call it often.
int lorawan_poll_class_c(lorawan_downlink_t *down);

// Drops the session (RAM and NVS); the next lorawan_join() sends a new join request.
// The DevNonce counter is kept. Stored buffers of other credentials are refused by RadioLib.
void lorawan_forget(void);

// Text for a RadioLib status code.
const char *lorawan_strerror(int code);

#ifdef __cplusplus
}
#endif
