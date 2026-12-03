#pragma once
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"
/* Wi-Fi STA + DHCP: maquina de estados asincrona con reconexion indefinida. */
esp_err_t wifi_init_sta(const char *ssid, const char *password);
bool wifi_esta_conectado(void);
void wifi_get_ip_str(char *out, size_t size);
void wifi_get_mac_str(char *out, size_t size);
int wifi_get_rssi(void);
