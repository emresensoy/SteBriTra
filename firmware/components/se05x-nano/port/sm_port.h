/** @file sm_port.h
 *  @brief Platform specific content: ESP-IDF port for SteBriTra.
 *
 * Based on the Linux port of the NXP Plug and Trust nano package (Copyright 2021,2022,2026 NXP).
 * SPDX-License-Identifier: Apache-2.0
 */

#ifndef SM_PORT_H_INC
#define SM_PORT_H_INC

#include <stdbool.h>
#include <stdlib.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#define SMLOG_I(...) ESP_LOGI("se05x", __VA_ARGS__)
#define SMLOG_E(...) ESP_LOGE("se05x", __VA_ARGS__)
#define SMLOG_W(...) ESP_LOGW("se05x", __VA_ARGS__)

#ifdef SMLOG_DEBUG_MESSAGES
#define SMLOG_D(...) ESP_LOGD("se05x", __VA_ARGS__)
#define SMLOG_AU8_D(BUF, LEN) ESP_LOG_BUFFER_HEX_LEVEL("se05x", BUF, LEN, ESP_LOG_DEBUG)
#define SMLOG_MAU8_D(MSG, BUF, LEN) ESP_LOG_BUFFER_HEX_LEVEL("se05x", BUF, LEN, ESP_LOG_DEBUG)
#else
#define SMLOG_D(...)
#define SMLOG_AU8_D(BUF, LEN)
#define SMLOG_MAU8_D(MSG, BUF, LEN)
#endif

#define sm_malloc malloc
#define sm_free free

// The mutex is created once and kept across session close / open.
#define SM_MUTEX_DEFINE(x) SemaphoreHandle_t x = NULL
#define SM_MUTEX_EXTERN_DEFINE(x) extern SemaphoreHandle_t x
#define SM_MUTEX_INIT(x)                               \
    do {                                               \
        if ((x) == NULL) (x) = xSemaphoreCreateMutex(); \
    } while (0)
#define SM_MUTEX_DEINIT(x)
#define SM_MUTEX_LOCK(x) xSemaphoreTake((x), portMAX_DELAY)
#define SM_MUTEX_UNLOCK(x) xSemaphoreGive((x))

#ifndef FALSE
#define FALSE false
#endif

#ifndef TRUE
#define TRUE true
#endif

#endif  // SM_PORT_H_INC
