# NXP Plug and Trust nano package (SE05x host library), plain session only (no SCP03).
# Vendored from https://github.com/NXPPlugNTrust/nano-package, see README.md.
idf_component_register(
    SRCS "lib/apdu/se05x_APDU_impl.c"
         "lib/apdu/se05x_tlv.c"
         "lib/apdu/smCom.c"
         "lib/t1oi2c/phNxpEse_Api.c"
         "lib/t1oi2c/phNxpEsePal_i2c.c"
         "lib/t1oi2c/phNxpEseProto7816_3.c"
         "port/sm_i2c_esp.c"
         "port/sm_timer_esp.c"
    INCLUDE_DIRS "lib/apdu" "lib/t1oi2c" "port"
    REQUIRES driver board freertos log esp_rom)
target_compile_definitions(${COMPONENT_LIB} PUBLIC T1oI2C T1oI2C_UM11225)
# Upstream code; keep its warnings out of the build output.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-unused-variable -Wno-unused-function -Wno-format)
