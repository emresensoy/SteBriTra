#include "p256.h"

#include <string.h>

// Group order n of P-256 and n / 2, big-endian.
static const uint8_t N[32] = {0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF,
                              0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xBC, 0xE6, 0xFA, 0xAD, 0xA7, 0x17,
                              0x9E, 0x84, 0xF3, 0xB9, 0xCA, 0xC2, 0xFC, 0x63, 0x25, 0x51};
static const uint8_t HALF_N[32] = {0x7F, 0xFF, 0xFF, 0xFF, 0x80, 0x00, 0x00, 0x00, 0x7F, 0xFF, 0xFF,
                                   0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xDE, 0x73, 0x7D, 0x56, 0xD3, 0x8B,
                                   0xCF, 0x42, 0x79, 0xDC, 0xE5, 0x61, 0x7E, 0x31, 0x92, 0xA8};

// Reads one DER INTEGER into a 32-byte big-endian buffer. Advances *p.
static bool read_int(const uint8_t **p, const uint8_t *end, uint8_t out[32])
{
    if (end - *p < 2 || (*p)[0] != 0x02) return false;
    size_t len = (*p)[1];
    const uint8_t *v = *p + 2;
    if (len == 0 || len > 33 || (size_t)(end - v) < len) return false;
    while (len > 0 && v[0] == 0x00) {  // sign byte / leading zeros
        v++;
        len--;
    }
    if (len > 32) return false;
    memset(out, 0, 32);
    memcpy(out + 32 - len, v, len);
    *p = v + len;
    return true;
}

bool p256_der_to_raw(const uint8_t *der, size_t len, uint8_t out[64])
{
    if (len < 8 || der[0] != 0x30 || der[1] != len - 2) return false;
    const uint8_t *p = der + 2, *end = der + len;
    if (!read_int(&p, end, out) || !read_int(&p, end, out + 32)) return false;
    return p == end;
}

static int cmp32(const uint8_t *a, const uint8_t *b)
{
    return memcmp(a, b, 32);
}

bool p256_is_low_s(const uint8_t sig[64])
{
    return cmp32(sig + 32, HALF_N) <= 0;
}

void p256_normalize_low_s(uint8_t sig[64])
{
    if (p256_is_low_s(sig)) return;
    uint8_t *s = sig + 32;
    int borrow = 0;
    for (int i = 31; i >= 0; i--) {
        int d = (int)N[i] - (int)s[i] - borrow;
        borrow = d < 0;
        s[i] = (uint8_t)(d + (borrow ? 256 : 0));
    }
}

bool p256_public_key(const uint8_t *in, size_t len, uint8_t out[65])
{
    if (len < 65) return false;
    const uint8_t *pt = in + len - 65;  // raw point, or the BIT STRING tail of SubjectPublicKeyInfo
    if (pt[0] != 0x04) return false;
    if (len != 65 && !(len == 91 && in[0] == 0x30)) return false;
    memcpy(out, pt, 65);
    return true;
}
