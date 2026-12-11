// P-256 signature helpers. Portable C: also built by test/host.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// DER ECDSA signature (SEQUENCE of two INTEGERs) to 64-byte r || s. Returns false if malformed.
bool p256_der_to_raw(const uint8_t *der, size_t len, uint8_t out[64]);

// True if s <= n/2 (the form the Soroban host accepts).
bool p256_is_low_s(const uint8_t sig[64]);

// Replaces s with n - s when s > n/2. The signature stays valid for the same key and digest.
void p256_normalize_low_s(uint8_t sig[64]);

// Extracts the 65-byte uncompressed point (0x04 || X || Y) from raw or SubjectPublicKeyInfo form.
bool p256_public_key(const uint8_t *in, size_t len, uint8_t out[65]);

#ifdef __cplusplus
}
#endif
