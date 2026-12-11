idf_component_register(SRCS "secure_element.c" "p256.c"
                       INCLUDE_DIRS "include"
                       REQUIRES se05x-nano mbedtls log)
