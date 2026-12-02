/* El Samiultron 3SE: BRAZO ORIGINAL + Wifi_MQTT ESP-IDF 5.4+ */
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_system.h"
#include "lab_credentials.h"
#include "wifi_sta.h"
#include "mqtt_lab.h"
#include "actuadores.h"
static const char *TAG="SAMI_3SE";
void app_main(void) {
    ESP_LOGI(TAG,"Samiultron 3SE ESP-IDF 5.4+ - MQTT con usuario/clave");
    ESP_LOGW(TAG,"PARO INICIAL ACTIVO. Calibrar con la alimentacion de motores segura.");
    if(actuadores_init()!=ESP_OK) {
        ESP_LOGE(TAG,"Fallo calibracion o inicializacion; MQTT no iniciara");return;
    }
    if(wifi_init_sta(LAB_WIFI_SSID,LAB_WIFI_PASS)!=ESP_OK) {
        ESP_LOGE(TAG,"Wi-Fi no disponible; se mantiene PARO");actuadores_parar();return;
    }
    mqtt_lab_init_topics();
    if(mqtt_app_start_plaintext()!=ESP_OK) {
        ESP_LOGE(TAG,"No inicio MQTT; PARO activo");actuadores_parar();return;
    }
    for(;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        if(mqtt_lab_is_connected()) {
            mqtt_publish_heartbeat();
            mqtt_publish_telemetry(wifi_get_rssi(),
                (uint32_t)(esp_timer_get_time()/1000000ULL),
                esp_get_free_heap_size());
        }
    }
}
