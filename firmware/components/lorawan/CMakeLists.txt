idf_component_register(SRCS "lorawan.cpp"
                       INCLUDE_DIRS "include"
                       REQUIRES jgromes__radiolib board storage log freertos)
