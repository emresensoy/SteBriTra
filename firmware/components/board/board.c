#include "board.h"

#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_log.h"

static const char *TAG = "board";

esp_err_t board_init(void)
{
    // Relays have pull-downs; drive them low explicitly so they never click at boot.
    gpio_config_t relays = {
        .pin_bit_mask = (1ULL << BOARD_RELAY1) | (1ULL << BOARD_RELAY2),
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&relays));
    gpio_set_level(BOARD_RELAY1, 0);
    gpio_set_level(BOARD_RELAY2, 0);

    // Both SPI chip selects high before the bus starts.
    gpio_config_t cs = {
        .pin_bit_mask = (1ULL << BOARD_LORA_NSS) | (1ULL << BOARD_TFT_CS),
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&cs));
    gpio_set_level(BOARD_LORA_NSS, 1);
    gpio_set_level(BOARD_TFT_CS, 1);

    // RadioLib's HAL accepts an already initialised bus (shared bus); initialising it here sets a
    // transfer size large enough for display writes.
    spi_bus_config_t bus = {
        .mosi_io_num = BOARD_SPI_MOSI,
        .miso_io_num = BOARD_SPI_MISO,
        .sclk_io_num = BOARD_SPI_SCK,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 4096,
    };
    esp_err_t err = spi_bus_initialize(BOARD_SPI_HOST, &bus, SPI_DMA_CH_AUTO);
    if (err != ESP_OK) ESP_LOGE(TAG, "SPI bus init failed: %s", esp_err_to_name(err));
    return err;
}
