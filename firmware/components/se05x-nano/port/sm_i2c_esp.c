/** @file sm_i2c_esp.c
 *  @brief I2C interface of the NXP Plug and Trust nano package on ESP-IDF (legacy I2C driver).
 *
 * The SE050 NACKs its address while it is busy; T=1 over I2C polls until it answers. The legacy
 * driver reports a NACK as an error without logging, which suits that polling.
 * SPDX-License-Identifier: Apache-2.0
 */

#include <stdbool.h>

#include "board_pins.h"
#include "driver/i2c.h"
#include "sm_i2c.h"

#define SE_I2C_PORT I2C_NUM_0
#define SE_I2C_HZ 400000
#define SE_I2C_TIMEOUT pdMS_TO_TICKS(100)

static bool s_installed;

i2c_error_t axI2CInit(void **conn_ctx, const char *pDevName)
{
    (void)conn_ctx;
    (void)pDevName;
    if (s_installed) return I2C_OK;
    i2c_config_t cfg = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = BOARD_I2C_SDA,
        .scl_io_num = BOARD_I2C_SCL,
        .sda_pullup_en = GPIO_PULLUP_DISABLE,  // 4.7 k on the board
        .scl_pullup_en = GPIO_PULLUP_DISABLE,
        .master.clk_speed = SE_I2C_HZ,
    };
    if (i2c_param_config(SE_I2C_PORT, &cfg) != ESP_OK) return I2C_FAILED;
    if (i2c_driver_install(SE_I2C_PORT, I2C_MODE_MASTER, 0, 0, 0) != ESP_OK) return I2C_FAILED;
    s_installed = true;
    return I2C_OK;
}

void axI2CTerm(void *conn_ctx, int mode)
{
    // The driver stays installed; the session can be opened again.
    (void)conn_ctx;
    (void)mode;
}

i2c_error_t axI2CWrite(void *conn_ctx, unsigned char bus, unsigned char addr, unsigned char *pTx, unsigned short txLen)
{
    (void)conn_ctx;
    (void)bus;
    (void)addr;  // 8-bit form (0x90); the board has one SE050 at 0x48
    if (pTx == NULL || txLen == 0) return I2C_FAILED;
    esp_err_t err = i2c_master_write_to_device(SE_I2C_PORT, BOARD_SE050_ADDR, pTx, txLen, SE_I2C_TIMEOUT);
    return err == ESP_OK ? I2C_OK : I2C_NACK_ON_ADDRESS;
}

i2c_error_t axI2CRead(void *conn_ctx, unsigned char bus, unsigned char addr, unsigned char *pRx, unsigned short rxLen)
{
    (void)conn_ctx;
    (void)bus;
    (void)addr;
    if (pRx == NULL || rxLen == 0) return I2C_FAILED;
    esp_err_t err = i2c_master_read_from_device(SE_I2C_PORT, BOARD_SE050_ADDR, pRx, rxLen, SE_I2C_TIMEOUT);
    return err == ESP_OK ? I2C_OK : I2C_NACK_ON_ADDRESS;
}
