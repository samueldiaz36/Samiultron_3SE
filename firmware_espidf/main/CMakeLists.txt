idf_component_register(
    SRCS
        "main.c"
        "wifi_sta.c"
        "mqtt_lab.c"
        "actuadores.c"

    INCLUDE_DIRS "."

    REQUIRES
        esp_wifi
        esp_netif
        esp_event
        nvs_flash
        mqtt
        esp_timer
        driver
        esp_adc
        esp_driver_i2c
        esp_driver_gpio
        esp_driver_ledc
)