#include "display.h"

#include <stdbool.h>

#include <string.h>

#include "board_pins.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "qrcode.h"
#include "sdkconfig.h"
#include "font6x10.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "display";
static spi_device_handle_t s_dev;
static uint16_t *s_buf;  // one text row: 128 x 10 pixels, big-endian RGB565

#define ROW_PIXELS (BOARD_TFT_WIDTH * FONT_H)

static void send(bool data, const void *buf, size_t len)
{
    if (len == 0) return;
    gpio_set_level(BOARD_TFT_DC, data);
    spi_transaction_t t = {.length = len * 8, .tx_buffer = buf};
    spi_device_polling_transmit(s_dev, &t);
}

static void cmd(uint8_t c, const uint8_t *args, size_t n)
{
    send(false, &c, 1);
    send(true, args, n);
}

// Controller memory is 132 x 162; the visible 128 x 160 starts at the configured offset.
#define GRAM_W 132
#define GRAM_H 162

static void window_raw(int x0, int y0, int x1, int y1)
{
    uint8_t ca[4] = {0, (uint8_t)x0, 0, (uint8_t)x1};
    uint8_t ra[4] = {0, (uint8_t)y0, 0, (uint8_t)y1};
    cmd(0x2A, ca, 4);  // CASET
    cmd(0x2B, ra, 4);  // RASET
    cmd(0x2C, NULL, 0);  // RAMWR
}

static void window(int x0, int y0, int x1, int y1)
{
    window_raw(x0 + CONFIG_STEBRITRA_TFT_X_OFFSET, y0 + CONFIG_STEBRITRA_TFT_Y_OFFSET,
               x1 + CONFIG_STEBRITRA_TFT_X_OFFSET, y1 + CONFIG_STEBRITRA_TFT_Y_OFFSET);
}

esp_err_t display_init(void)
{
    gpio_config_t out = {
        .pin_bit_mask = (1ULL << BOARD_TFT_DC) | (1ULL << BOARD_TFT_RST) | (1ULL << BOARD_TFT_BL),
        .mode = GPIO_MODE_OUTPUT,
    };
    gpio_config(&out);
    gpio_set_level(BOARD_TFT_BL, 0);

    spi_device_interface_config_t dev = {
        .mode = 0,
        .clock_speed_hz = 16 * 1000 * 1000,
        .spics_io_num = BOARD_TFT_CS,
        .queue_size = 1,
    };
    esp_err_t err = spi_bus_add_device(BOARD_SPI_HOST, &dev, &s_dev);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "spi_bus_add_device: %s", esp_err_to_name(err));
        return err;
    }
    s_buf = heap_caps_malloc(ROW_PIXELS * 2, MALLOC_CAP_DMA);
    if (!s_buf) return ESP_ERR_NO_MEM;

    gpio_set_level(BOARD_TFT_RST, 0);
    vTaskDelay(pdMS_TO_TICKS(10));
    gpio_set_level(BOARD_TFT_RST, 1);
    vTaskDelay(pdMS_TO_TICKS(120));

    spi_device_acquire_bus(s_dev, portMAX_DELAY);
    cmd(0x01, NULL, 0);  // SWRESET
    vTaskDelay(pdMS_TO_TICKS(150));
    cmd(0x11, NULL, 0);  // SLPOUT
    vTaskDelay(pdMS_TO_TICKS(150));
    cmd(0x3A, (const uint8_t[]){0x05}, 1);  // COLMOD: 16-bit
    cmd(0x36, (const uint8_t[]){0x00}, 1);  // MADCTL: portrait, RGB order (verified on the board)
    cmd(0x20, NULL, 0);                     // INVOFF
    cmd(0x13, NULL, 0);                     // NORON
    cmd(0x29, NULL, 0);                     // DISPON
    // Clear the whole controller memory, also the rows and columns outside the visible area.
    for (int i = 0; i < ROW_PIXELS; i++) s_buf[i] = 0;
    window_raw(0, 0, GRAM_W - 1, GRAM_H - 1);
    for (int left = GRAM_W * GRAM_H; left > 0; left -= ROW_PIXELS)
        send(true, s_buf, (size_t)(left < ROW_PIXELS ? left : ROW_PIXELS) * 2);
    spi_device_release_bus(s_dev);
    vTaskDelay(pdMS_TO_TICKS(20));

    display_clear(COLOR_BLACK);
    gpio_set_level(BOARD_TFT_BL, 1);
    ESP_LOGI(TAG, "ST7735 ready");
    return ESP_OK;
}

void display_clear(uint16_t bg)
{
    if (!s_dev) return;
    uint16_t px = (uint16_t)((bg >> 8) | (bg << 8));
    for (int i = 0; i < ROW_PIXELS; i++) s_buf[i] = px;
    spi_device_acquire_bus(s_dev, portMAX_DELAY);
    window(0, 0, BOARD_TFT_WIDTH - 1, BOARD_TFT_HEIGHT - 1);
    for (int y = 0; y < BOARD_TFT_HEIGHT; y += FONT_H) send(true, s_buf, ROW_PIXELS * 2);
    spi_device_release_bus(s_dev);
}

void display_row(int row, const char *text, uint16_t fg, uint16_t bg)
{
    if (!s_dev || row < 0 || row >= DISPLAY_ROWS) return;
    uint16_t f = (uint16_t)((fg >> 8) | (fg << 8)), b = (uint16_t)((bg >> 8) | (bg << 8));
    size_t n = text ? strlen(text) : 0;
    for (int col = 0; col < DISPLAY_COLS; col++) {
        char c = col < (int)n ? text[col] : ' ';
        const uint8_t *g = FONT6X10[(c >= 32 && c <= 126) ? c - 32 : '?' - 32];
        for (int y = 0; y < FONT_H; y++)
            for (int x = 0; x < FONT_W; x++)
                s_buf[y * BOARD_TFT_WIDTH + col * FONT_W + x] = (g[y] & (1 << (FONT_W - 1 - x))) ? f : b;
    }
    // 21 x 6 = 126 columns; the last two stay background.
    for (int y = 0; y < FONT_H; y++)
        for (int x = DISPLAY_COLS * FONT_W; x < BOARD_TFT_WIDTH; x++) s_buf[y * BOARD_TFT_WIDTH + x] = b;
    spi_device_acquire_bus(s_dev, portMAX_DELAY);
    window(0, row * FONT_H, BOARD_TFT_WIDTH - 1, row * FONT_H + FONT_H - 1);
    send(true, s_buf, ROW_PIXELS * 2);
    spi_device_release_bus(s_dev);
}

static int s_qr_y, s_qr_max_h, s_qr_drawn;

static void draw_qr(esp_qrcode_handle_t qr)
{
    const int quiet = 2;
    int size = esp_qrcode_get_size(qr);
    int total = size + 2 * quiet;
    int scale = s_qr_max_h / total;
    if (BOARD_TFT_WIDTH / total < scale) scale = BOARD_TFT_WIDTH / total;
    if (scale < 1 || scale > FONT_H) return;
    int w = total * scale, x0 = (BOARD_TFT_WIDTH - w) / 2;
    const uint16_t black = 0x0000, white = 0xFFFF;  // byte order does not matter for these two
    spi_device_acquire_bus(s_dev, portMAX_DELAY);
    window(x0, s_qr_y, x0 + w - 1, s_qr_y + w - 1);
    for (int my = -quiet; my < size + quiet; my++) {
        // One module row: scale identical pixel lines of w pixels.
        for (int mx = -quiet; mx < size + quiet; mx++) {
            bool dark = my >= 0 && my < size && mx >= 0 && mx < size && esp_qrcode_get_module(qr, mx, my);
            for (int i = 0; i < scale; i++) s_buf[(mx + quiet) * scale + i] = dark ? black : white;
        }
        for (int line = 1; line < scale; line++) memcpy(s_buf + line * w, s_buf, w * sizeof(uint16_t));
        send(true, s_buf, (size_t)w * scale * 2);
    }
    spi_device_release_bus(s_dev);
    s_qr_drawn = w;
}

int display_qr(const char *text, int y, int max_height)
{
    if (!s_dev || y < 0 || y + max_height > BOARD_TFT_HEIGHT) return 0;
    s_qr_y = y;
    s_qr_max_h = max_height;
    s_qr_drawn = 0;
    esp_qrcode_config_t cfg = {.display_func = draw_qr, .max_qrcode_version = 4, .qrcode_ecc_level = ESP_QRCODE_ECC_LOW};
    if (esp_qrcode_generate(&cfg, text) != ESP_OK) ESP_LOGW(TAG, "QR code: text too long");
    return s_qr_drawn;
}

void display_big(int row, const char *text, uint16_t fg, uint16_t bg)
{
    if (!s_dev || row < 0 || row + 1 >= DISPLAY_ROWS) return;
    uint16_t f = (uint16_t)((fg >> 8) | (fg << 8)), b = (uint16_t)((bg >> 8) | (bg << 8));
    int n = text ? (int)strlen(text) : 0;
    if (n > BOARD_TFT_WIDTH / (2 * FONT_W)) n = BOARD_TFT_WIDTH / (2 * FONT_W);
    int x0 = (BOARD_TFT_WIDTH - n * 2 * FONT_W) / 2;
    spi_device_acquire_bus(s_dev, portMAX_DELAY);
    for (int half = 0; half < 2; half++) {
        for (int y = 0; y < FONT_H; y++) {
            int gy = (half * FONT_H + y) / 2;  // glyph row
            for (int x = 0; x < BOARD_TFT_WIDTH; x++) {
                int cx = x - x0, col = cx / (2 * FONT_W), gx = (cx % (2 * FONT_W)) / 2;
                bool on = false;
                if (cx >= 0 && col < n) {
                    char c = text[col];
                    const uint8_t *g = FONT6X10[(c >= 32 && c <= 126) ? c - 32 : '?' - 32];
                    on = g[gy] & (1 << (FONT_W - 1 - gx));
                }
                s_buf[y * BOARD_TFT_WIDTH + x] = on ? f : b;
            }
        }
        window(0, (row + half) * FONT_H, BOARD_TFT_WIDTH - 1, (row + half) * FONT_H + FONT_H - 1);
        send(true, s_buf, ROW_PIXELS * 2);
    }
    spi_device_release_bus(s_dev);
}

