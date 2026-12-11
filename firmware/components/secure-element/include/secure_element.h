// SE050C1 on the card: the machine's signing key (P-256) never leaves the chip.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

// Object id of the card key inside the SE050.
#define SE_KEY_ID 0x5B7E0001u

// Opens a plain session and creates the key pair if the object does not exist yet.
// An existing key is never replaced here.
esp_err_t se_init(void);

// 65-byte uncompressed public key (0x04 || X || Y).
esp_err_t se_public_key(uint8_t out[65]);

// Signs SHA-256(msg) with the card key. out = r || s with s in low form.
esp_err_t se_sign(const uint8_t *msg, size_t len, uint8_t out[64]);

// Deletes and regenerates the key. The wallet contract must then be provisioned again.
esp_err_t se_regenerate_key(void);

#ifdef __cplusplus
}
#endif
