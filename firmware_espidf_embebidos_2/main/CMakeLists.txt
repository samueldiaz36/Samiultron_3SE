set(archivos_embebidos "web/panel.html")
# Si existe una CA propia para MQTT/TLS se incrusta en el firmware.
if(EXISTS "${CMAKE_CURRENT_LIST_DIR}/certs/ca.crt")
    list(APPEND archivos_embebidos "certs/ca.crt")
    set(tiene_ca TRUE)
endif()

idf_component_register(
    SRCS
        "main.c"
        "wifi_sta.c"
        "mqtt_lab.c"
        "actuadores.c"
        "registro.c"
        "boton_paro.c"
        "panel_http.c"

    INCLUDE_DIRS "."

    EMBED_TXTFILES ${archivos_embebidos}

    REQUIRES
        esp_wifi
        esp_netif
        esp_event
        esp_system
        esp_hw_support
        esp_http_server
        mbedtls
        nvs_flash
        mqtt
        esp_timer
        driver
        esp_adc
        esp_driver_i2c
        esp_driver_gpio
        esp_driver_ledc
)

if(tiene_ca)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE SAMI_TIENE_CA=1)
endif()
