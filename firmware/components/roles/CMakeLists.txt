idf_component_register(SRCS "roles.c" "machine.c" "supplier.c"
                       INCLUDE_DIRS "include"
                       REQUIRES buttons storage stock protocol display lorawan secure-element status-led esp_timer esp_hw_support log)
