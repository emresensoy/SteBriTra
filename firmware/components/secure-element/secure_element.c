#include "secure_element.h"

#include <string.h>

#include "esp_log.h"
#include "mbedtls/sha256.h"
#include "p256.h"
#include "se05x_APDU_apis.h"

static const char *TAG = "se";
static Se05xSession_t s_session;
static bool s_open;

static esp_err_t open_session(void)
{
    if (s_open) return ESP_OK;
    memset(&s_session, 0, sizeof(s_session));  // plain session: no SCP03 keys
    smStatus_t st = Se05x_API_SessionOpen(&s_session);
    if (st != SM_OK) {
        ESP_LOGE(TAG, "session open failed (0x%04x)", (unsigned)st);
        return ESP_FAIL;
    }
    s_open = true;
    return ESP_OK;
}

static esp_err_t generate(void)
{
    smStatus_t st = Se05x_API_WriteECKey(&s_session, NULL, 0, SE_KEY_ID, kSE05x_ECCurve_NIST_P256, NULL, 0, NULL, 0,
                                         kSE05x_INS_NA, kSE05x_KeyPart_Pair);
    if (st != SM_OK) {
        ESP_LOGE(TAG, "key generation failed (0x%04x)", (unsigned)st);
        return ESP_FAIL;
    }
    ESP_LOGW(TAG, "new key pair generated in the SE050 (object 0x%08lx)", (unsigned long)SE_KEY_ID);
    return ESP_OK;
}

esp_err_t se_init(void)
{
    esp_err_t err = open_session();
    if (err != ESP_OK) return err;
    SE05x_Result_t exists = kSE05x_Result_NA;
    smStatus_t st = Se05x_API_CheckObjectExists(&s_session, SE_KEY_ID, &exists);
    if (st != SM_OK) {
        ESP_LOGE(TAG, "CheckObjectExists failed (0x%04x)", (unsigned)st);
        return ESP_FAIL;
    }
    return exists == kSE05x_Result_SUCCESS ? ESP_OK : generate();
}

esp_err_t se_public_key(uint8_t out[65])
{
    if (!s_open) return ESP_ERR_INVALID_STATE;
    uint8_t buf[128];
    size_t len = sizeof(buf);
    smStatus_t st = Se05x_API_ReadObject(&s_session, SE_KEY_ID, 0, 0, buf, &len);
    if (st != SM_OK) {
        ESP_LOGE(TAG, "ReadObject failed (0x%04x)", (unsigned)st);
        return ESP_FAIL;
    }
    if (!p256_public_key(buf, len, out)) {
        ESP_LOGE(TAG, "unexpected public key format (%u bytes)", (unsigned)len);
        return ESP_FAIL;
    }
    return ESP_OK;
}

esp_err_t se_sign(const uint8_t *msg, size_t len, uint8_t out[64])
{
    if (!s_open) return ESP_ERR_INVALID_STATE;
    uint8_t digest[32];
    if (mbedtls_sha256(msg, len, digest, 0) != 0) return ESP_FAIL;
    uint8_t der[80];
    size_t der_len = sizeof(der);
    smStatus_t st =
        Se05x_API_ECDSASign(&s_session, SE_KEY_ID, kSE05x_ECSignatureAlgo_SHA_256, digest, sizeof(digest), der, &der_len);
    if (st != SM_OK) {
        ESP_LOGE(TAG, "ECDSASign failed (0x%04x)", (unsigned)st);
        return ESP_FAIL;
    }
    if (!p256_der_to_raw(der, der_len, out)) {
        ESP_LOGE(TAG, "malformed DER signature (%u bytes)", (unsigned)der_len);
        return ESP_FAIL;
    }
    p256_normalize_low_s(out);
    return ESP_OK;
}

esp_err_t se_regenerate_key(void)
{
    esp_err_t err = open_session();
    if (err != ESP_OK) return err;
    SE05x_Result_t exists = kSE05x_Result_NA;
    if (Se05x_API_CheckObjectExists(&s_session, SE_KEY_ID, &exists) == SM_OK && exists == kSE05x_Result_SUCCESS) {
        smStatus_t st = Se05x_API_DeleteSecureObject(&s_session, SE_KEY_ID);
        if (st != SM_OK) {
            ESP_LOGE(TAG, "DeleteSecureObject failed (0x%04x)", (unsigned)st);
            return ESP_FAIL;
        }
    }
    return generate();
}
