// NVS storage: card configuration, machine state, LoRaWAN session.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "stock.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum { ROLE_NONE = 0, ROLE_MACHINE = 1, ROLE_SUPPLIER = 2 } card_role_t;

typedef struct {
    uint8_t role;         // card_role_t
    uint8_t supplier_id;  // supplier role: 1 coffee, 2 service (display only)
    uint32_t device_id;   // machine role: device id stored in the wallet contract
    bool has_lorawan;
    uint8_t dev_eui[8];   // big-endian, as shown in the TTN console
    uint8_t join_eui[8];
    uint8_t app_key[16];  // secret; never printed
} card_config_t;

esp_err_t storage_init(void);

void storage_load_config(card_config_t *c);
esp_err_t storage_save_config(const card_config_t *c);

// Returns false if no valid state is stored (first start or layout change).
bool storage_load_machine(machine_state_t *s);
esp_err_t storage_save_machine(const machine_state_t *s);

// Raw blobs (LoRaWAN nonces and session). Returns false if missing or of another size.
bool storage_load_blob(const char *key, void *buf, size_t len);
esp_err_t storage_save_blob(const char *key, const void *buf, size_t len);
esp_err_t storage_erase_key(const char *key);

#ifdef __cplusplus
}
#endif
