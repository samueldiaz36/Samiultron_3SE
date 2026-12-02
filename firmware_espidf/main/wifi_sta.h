#pragma once
#include <stddef.h>
#include "esp_err.h"
/* Mantiene el esquema wifi_sta del laboratorio: Wi-Fi STA + DHCP. */
esp_err_t wifi_init_sta(const char *ssid, const char *password);
void wifi_get_mac_str(char *out, size_t size);
int wifi_get_rssi(void);
