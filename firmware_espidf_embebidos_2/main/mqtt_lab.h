#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
void mqtt_lab_init_topics(void);
esp_err_t mqtt_app_start(void);
void mqtt_publish_telemetry(int rssi, uint32_t uptime_sec, uint32_t free_heap);
void mqtt_publish_heartbeat(void);
bool mqtt_lab_is_connected(void);
bool mqtt_lab_usa_tls(void);
