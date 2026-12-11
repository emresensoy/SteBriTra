idf_component_register(SRCS "buttons.c"
                       INCLUDE_DIRS "include"
                       REQUIRES board driver esp_driver_gpio freertos)
