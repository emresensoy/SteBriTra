#include "lorawan.h"

#include <RadioLib.h>
#include <string.h>

#include "board_pins.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/ESP-IDF/EspHal.h"
#include "sdkconfig.h"
#include "storage.h"

static const char *TAG = "lorawan";

static EspHal *s_hal;
static SX1262 *s_radio;
static LoRaWANNode *s_node;
static bool s_has_creds;
static bool s_joined;
static bool s_class_c;
static uint64_t s_dev_eui, s_join_eui;
static uint8_t s_app_key[16];

static uint64_t eui(const uint8_t b[8])
{
    uint64_t v = 0;
    for (int i = 0; i < 8; i++) v = (v << 8) | b[i];
    return v;
}

esp_err_t lorawan_init(void)
{
    s_hal = new EspHal(BOARD_SPI_SCK, BOARD_SPI_MISO, BOARD_SPI_MOSI, BOARD_SPI_HOST, 8000000);
    s_radio = new SX1262(new Module(s_hal, BOARD_LORA_NSS, BOARD_LORA_DIO1, BOARD_LORA_RST, BOARD_LORA_BUSY));
    // DIO3 is not connected on the board: TCXO voltage 0 = crystal setting (board-pins.md).
    float tcxo = CONFIG_STEBRITRA_LORA_TCXO_MV / 1000.0f;
    int16_t st = s_radio->begin(868.1, 125.0, 9, 7, RADIOLIB_SX126X_SYNC_WORD_PRIVATE, 14, 8, tcxo, false);
    if (st != RADIOLIB_ERR_NONE) {
        ESP_LOGE(TAG, "SX1262 init failed: %d (%s)", st, lorawan_strerror(st));
        return ESP_FAIL;
    }
    // DIO2 is not connected: the MCU drives the antenna switch.
    s_radio->setRfSwitchPins(BOARD_LORA_RXEN, BOARD_LORA_TXEN);
    s_node = new LoRaWANNode(s_radio, &EU868);
    ESP_LOGI(TAG, "SX1262 ready");
    return ESP_OK;
}

void lorawan_set_credentials(const uint8_t dev_eui[8], const uint8_t join_eui[8], const uint8_t app_key[16])
{
    if (!s_node) return;
    s_dev_eui = eui(dev_eui);
    s_join_eui = eui(join_eui);
    memcpy(s_app_key, app_key, sizeof(s_app_key));
    // LoRaWAN 1.0.x: no NwkKey; the AppKey derives both session keys.
    s_node->beginOTAA(s_join_eui, s_dev_eui, NULL, s_app_key);
    s_has_creds = true;
    s_joined = false;
}

static void save_nonces(void)
{
    storage_save_blob("lw_nonces", s_node->getBufferNonces(), RADIOLIB_LORAWAN_NONCES_BUF_SIZE);
}

static void save_session(void)
{
    storage_save_blob("lw_session", s_node->getBufferSession(), RADIOLIB_LORAWAN_SESSION_BUF_SIZE);
}

int lorawan_join(void)
{
    if (!s_node || !s_has_creds) return RADIOLIB_ERR_NETWORK_NOT_JOINED;
    static uint8_t nonces[RADIOLIB_LORAWAN_NONCES_BUF_SIZE];
    static uint8_t session[RADIOLIB_LORAWAN_SESSION_BUF_SIZE];
    // The buffers carry a checksum of the credentials; RadioLib refuses them after a key change.
    if (storage_load_blob("lw_nonces", nonces, sizeof(nonces))) {
        s_node->setBufferNonces(nonces);
        if (storage_load_blob("lw_session", session, sizeof(session))) s_node->setBufferSession(session);
    }
    int16_t st = s_node->activateOTAA();
    // DevNonce advanced even if the join failed; TTN refuses a reused DevNonce.
    save_nonces();
    if (st != RADIOLIB_LORAWAN_NEW_SESSION && st != RADIOLIB_LORAWAN_SESSION_RESTORED) {
        ESP_LOGW(TAG, "join failed: %d (%s)", st, lorawan_strerror(st));
        return st;
    }
    if (st == RADIOLIB_LORAWAN_NEW_SESSION) save_session();
    s_node->setADR(false);
    s_node->setDatarate(CONFIG_STEBRITRA_LORA_DR);  // signed uplinks need SF7 to SF9
    s_node->setDutyCycle(true);
    if (s_class_c) {
        int16_t c = s_node->setClass(RADIOLIB_LORAWAN_CLASS_C);
        if (c != RADIOLIB_ERR_NONE) ESP_LOGW(TAG, "Class C failed: %d (%s)", c, lorawan_strerror(c));
    }
    s_joined = true;
    ESP_LOGI(TAG, "%s, DR%d, Class %c", st == RADIOLIB_LORAWAN_NEW_SESSION ? "joined" : "session restored",
             CONFIG_STEBRITRA_LORA_DR, s_class_c ? 'C' : 'A');
    return 0;
}

bool lorawan_joined(void)
{
    return s_joined;
}

int lorawan_send(uint8_t port, const uint8_t *data, size_t len, lorawan_downlink_t *down)
{
    if (!s_joined) return RADIOLIB_ERR_NETWORK_NOT_JOINED;
    RadioLibTime_t wait = s_node->timeUntilUplink();
    if (wait > 0) {
        ESP_LOGI(TAG, "duty cycle: waiting %lu ms", (unsigned long)wait);
        vTaskDelay(pdMS_TO_TICKS(wait) + 1);
    }
    static uint8_t rx[LORAWAN_MAX_DOWNLINK];
    size_t rx_len = 0;
    LoRaWANEvent_t up = {}, dn = {};
    int16_t st = s_node->sendReceive(data, len, port, rx, &rx_len, false, &up, &dn);
    if (st < 0) {
        ESP_LOGW(TAG, "uplink failed: %d (%s)", st, lorawan_strerror(st));
        return st;
    }
    save_session();  // frame counters
    ESP_LOGI(TAG, "uplink port %u, %u bytes, fCnt %lu", port, (unsigned)len, (unsigned long)up.fCnt);
    if (st == 0 || rx_len == 0 || dn.fPort == 0) return 0;  // nothing, or MAC commands only
    if (down) {
        down->port = dn.fPort;
        down->len = rx_len < sizeof(down->data) ? rx_len : sizeof(down->data);
        memcpy(down->data, rx, down->len);
    }
    ESP_LOGI(TAG, "downlink port %u, %u bytes, RSSI %d", dn.fPort, (unsigned)rx_len, dn.power);
    return 1;
}

void lorawan_set_class_c(bool on)
{
    s_class_c = on;
    if (s_joined) s_node->setClass(on ? RADIOLIB_LORAWAN_CLASS_C : RADIOLIB_LORAWAN_CLASS_A);
}

bool lorawan_class_c(void)
{
    return s_class_c && s_joined;
}

int lorawan_poll_class_c(lorawan_downlink_t *down)
{
    if (!s_class_c || !s_joined) return 0;
    static uint8_t rx[LORAWAN_MAX_DOWNLINK];
    size_t rx_len = 0;
    LoRaWANEvent_t dn = {};
    int16_t st = s_node->getDownlinkClassC(rx, &rx_len, &dn);
    if (st < 0) {
        ESP_LOGW(TAG, "Class C downlink failed: %d (%s)", st, lorawan_strerror(st));
        return st;
    }
    if (st == 0) return 0;
    save_session();  // downlink frame counter
    if (rx_len == 0 || dn.fPort == 0) return 0;  // MAC commands only
    if (down) {
        down->port = dn.fPort;
        down->len = rx_len < sizeof(down->data) ? rx_len : sizeof(down->data);
        memcpy(down->data, rx, down->len);
    }
    ESP_LOGI(TAG, "Class C downlink port %u, %u bytes", dn.fPort, (unsigned)rx_len);
    return 1;
}

void lorawan_forget(void)
{
    // The nonces stay: TTN refuses a DevNonce that was used before.
    storage_erase_key("lw_session");
    if (s_node && s_has_creds) s_node->beginOTAA(s_join_eui, s_dev_eui, NULL, s_app_key);
    s_joined = false;
}

const char *lorawan_strerror(int code)
{
    switch (code) {
    case RADIOLIB_ERR_NONE: return "ok";
    case RADIOLIB_ERR_CHIP_NOT_FOUND: return "radio not found";
    case RADIOLIB_ERR_PACKET_TOO_LONG: return "payload too long for this data rate";
    case RADIOLIB_ERR_NETWORK_NOT_JOINED: return "not joined";
    case RADIOLIB_ERR_DOWNLINK_MALFORMED: return "malformed downlink";
    case RADIOLIB_ERR_UPLINK_UNAVAILABLE: return "uplink not allowed now (duty cycle)";
    case RADIOLIB_ERR_NO_JOIN_ACCEPT: return "no join accept (gateway range, keys or TTN device)";
    case RADIOLIB_ERR_DWELL_TIME_EXCEEDED: return "dwell time exceeded";
    default: return "see RadioLib TypeDef.h";
    }
}
