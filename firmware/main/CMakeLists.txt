idf_component_register(SRCS "main.c" "console.c"
                       INCLUDE_DIRS "."
                       REQUIRES board storage secure-element lorawan display status-led buttons roles
                                console nvs_flash esp_system freertos log)
