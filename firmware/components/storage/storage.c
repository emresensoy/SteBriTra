#include "storage.h"

#include <string.h>

#include "esp_log.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "storage";
static const char *NS = "stebritra";

esp_err_t storage_init(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "NVS partition was reformatted (%s)", esp_err_to_name(err));
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    return err;
}

bool storage_load_blob(const char *key, void *buf, size_t len)
{
    nvs_handle_t h;
    if (nvs_open(NS, NVS_READONLY, &h) != ESP_OK) return false;
    size_t got = len;
    esp_err_t err = nvs_get_blob(h, key, buf, &got);
    nvs_close(h);
    return err == ESP_OK && got == len;
}

esp_err_t storage_save_blob(const char *key, const void *buf, size_t len)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_set_blob(h, key, buf, len);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    if (err != ESP_OK) ESP_LOGE(TAG, "saving %s failed: %s", key, esp_err_to_name(err));
    return err;
}

esp_err_t storage_erase_key(const char *key)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_erase_key(h, key);
    if (err == ESP_ERR_NVS_NOT_FOUND) err = ESP_OK;
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

#define CONFIG_VERSION 1
typedef struct {
    uint32_t version;
    card_config_t config;
} stored_config_t;

void storage_load_config(card_config_t *c)
{
    stored_config_t s;
    if (storage_load_blob("config", &s, sizeof(s)) && s.version == CONFIG_VERSION) {
        *c = s.config;
        return;
    }
    memset(c, 0, sizeof(*c));
}

esp_err_t storage_save_config(const card_config_t *c)
{
    stored_config_t s = {.version = CONFIG_VERSION, .config = *c};
    return storage_save_blob("config", &s, sizeof(s));
}

bool storage_load_machine(machine_state_t *s)
{
    return storage_load_blob("machine", s, sizeof(*s)) && s->version == MACHINE_STATE_VERSION &&
           s->n_open <= STOCK_MAX_OPEN;
}

esp_err_t storage_save_machine(const machine_state_t *s)
{
    return storage_save_blob("machine", s, sizeof(*s));
}
