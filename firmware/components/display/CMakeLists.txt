idf_component_register(SRCS "display.c"
                       INCLUDE_DIRS "include"
                       PRIV_INCLUDE_DIRS "."
                       REQUIRES board driver esp_driver_spi esp_driver_gpio heap log freertos)
