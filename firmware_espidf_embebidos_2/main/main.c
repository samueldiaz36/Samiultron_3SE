/*
 * El Samiultron 3SE - ESP-IDF 6.1.1, FreeRTOS SMP.
 *   Core 1 (APP_CPU): calibracion, sensores IMU, EMG, servos y boton de PARO.
 *   Core 0 (PRO_CPU): Wi-Fi, TCP/IP, MQTT, panel web, telemetria y NVS.
 */
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_system.h"
#include "lab_credentials.h"
#include "placa.h"
#include "registro.h"
#include "boton_paro.h"
#include "wifi_sta.h"
#include "mqtt_lab.h"
#include "panel_http.h"
#include "actuadores.h"

static const char *TAG = "SAMI_3SE";
static esp_err_t s_resultado_control;

/* Inicializa el control DESDE el Core 1, para que las interrupciones de I2C,
 * GPIO, etc. queden asignadas a ese nucleo. */
static void tarea_arranque_control(void *arg)
{
    if (boton_paro_iniciar() != ESP_OK)
        ESP_LOGE(TAG, "No se pudo activar el boton de PARO");
    s_resultado_control = actuadores_init();
    xTaskNotifyGive((TaskHandle_t)arg);
    vTaskDelete(NULL);
}

static void tarea_telemetria(void *arg)
{
    TickType_t ultimo = xTaskGetTickCount();
    for (;;) {
        vTaskDelayUntil(&ultimo, pdMS_TO_TICKS(1000));
        if (mqtt_lab_is_connected()) {
            mqtt_publish_heartbeat();
            mqtt_publish_telemetry(wifi_get_rssi(),
                (uint32_t)(esp_timer_get_time() / 1000000ULL),
                esp_get_free_heap_size());
        }
        static unsigned s;
        if (++s % 30 == 0) {
            ESP_LOGI(TAG, "Heap libre %lu (minimo %lu) | pila libre: sensores %lu, emg %lu, boton %lu, registro %lu, telemetria %lu",
                     (unsigned long)esp_get_free_heap_size(),
                     (unsigned long)esp_get_minimum_free_heap_size(),
                     (unsigned long)actuadores_margen_pila_sensores(),
                     (unsigned long)actuadores_margen_pila_emg(),
                     (unsigned long)boton_paro_margen_pila(),
                     (unsigned long)registro_margen_pila(),
                     (unsigned long)uxTaskGetStackHighWaterMark(NULL));
        }
    }
}

void app_main(void)
{
    ESP_LOGI(TAG, "Samiultron 3SE - ESP-IDF %s", esp_get_idf_version());
    ESP_LOGW(TAG, "PARO INICIAL ACTIVO. Calibrar con la alimentacion de motores segura.");
    ESP_ERROR_CHECK(registro_init());

    if (xTaskCreatePinnedToCore(tarea_arranque_control, "arranque", 8192,
                                xTaskGetCurrentTaskHandle(), 1, NULL, NUCLEO_CONTROL) != pdPASS) {
        ESP_LOGE(TAG, "Sin memoria para iniciar el control");
        return;
    }
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);       /* igual que antes: primero calibrar */

    if (s_resultado_control != ESP_OK) {
        /* La red si arranca, para diagnosticar; los actuadores quedan bloqueados. */
        ESP_LOGE(TAG, "Fallo de sensores o inicializacion; actuadores BLOQUEADOS");
        registro_evento(EV_SENSORES_FALLA, s_resultado_control);
        actuadores_parar();
    }

    if (wifi_init_sta(LAB_WIFI_SSID, LAB_WIFI_PASS) != ESP_OK) {
        ESP_LOGE(TAG, "Configuracion Wi-Fi invalida; se mantiene PARO");
        actuadores_parar();
        return;
    }
    if (panel_http_iniciar() != ESP_OK) ESP_LOGE(TAG, "No inicio el panel web");
    mqtt_lab_init_topics();
    if (mqtt_app_start() != ESP_OK) {
        ESP_LOGE(TAG, "No inicio MQTT; PARO activo");
        actuadores_parar();
    }
    if (xTaskCreatePinnedToCore(tarea_telemetria, "telemetria", 6144, NULL, 3, NULL,
                                NUCLEO_RED) != pdPASS) {
        ESP_LOGE(TAG, "No inicio la telemetria");
        actuadores_parar();
    }
}
