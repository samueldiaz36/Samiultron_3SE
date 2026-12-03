/*
 * registro.c - Persistencia local resistente a cortes de energia.
 *
 * - NVS: escrituras atomicas por entrada y nivelado de desgaste propio.
 * - Las demas tareas solo envian eventos a una COLA; una unica tarea (Core 0)
 *   escribe en flash. El estado en RAM se protege con un MUTEX.
 * - Los ajustes se escriben 2 s despues del ultimo cambio para no gastar flash
 *   mientras se mueve un deslizador.
 */
#include "registro.h"
#include "placa.h"
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "nvs.h"

static const char *TAG = "REGISTRO";
#define ESPACIO          "sami"
#define N_EVENTOS        24
#define ESPERA_CONFIG_US 2000000LL

typedef struct { uint32_t arranque, ms; int32_t dato; uint32_t tipo; } entrada_t;
typedef struct { uint32_t total; entrada_t e[N_EVENTOS]; } bitacora_t;
typedef struct { int32_t basal_mv, maximo_mv; float rel0, elev0; } calibracion_t;
typedef struct { sami_evento_t tipo; int32_t dato; uint32_t ms; } mensaje_t;

static const char *const NOMBRES[EV_TOTAL] = {
    "arranque", "falla_sensores", "calibrado", "paro", "reanudar", "modo",
    "wifi_ok", "wifi_caido", "mqtt_ok", "mqtt_caido", "boton_paro", "config_guardada"
};

static nvs_handle_t s_nvs;
static QueueHandle_t s_cola;
static SemaphoreHandle_t s_mutex;
static TaskHandle_t s_tarea;
static bitacora_t s_log;
static uint32_t s_arranques;
static sami_config_t s_config;
static bool s_config_ok, s_config_sucia;
static int64_t s_config_cambio_us;

static void agregar(const mensaje_t *m)     /* llamar con el mutex tomado */
{
    entrada_t *e = &s_log.e[s_log.total % N_EVENTOS];
    e->arranque = s_arranques; e->ms = m->ms; e->dato = m->dato; e->tipo = m->tipo;
    s_log.total++;
}

static void escribir(const char *clave, const void *dato, size_t n)
{
    esp_err_t e = nvs_set_blob(s_nvs, clave, dato, n);
    if (e == ESP_OK) e = nvs_commit(s_nvs);
    if (e != ESP_OK) ESP_LOGE(TAG, "No se pudo guardar %s: %s", clave, esp_err_to_name(e));
}

static void tarea_registro(void *arg)
{
    mensaje_t m;
    for (;;) {
        bool hay = xQueueReceive(s_cola, &m, pdMS_TO_TICKS(500)) == pdTRUE;
        xSemaphoreTake(s_mutex, portMAX_DELAY);
        if (hay) {
            do { agregar(&m); } while (xQueueReceive(s_cola, &m, 0) == pdTRUE);
            escribir("log", &s_log, sizeof(s_log));
        }
        if (s_config_sucia && esp_timer_get_time() - s_config_cambio_us >= ESPERA_CONFIG_US) {
            s_config_sucia = false;
            escribir("cfg", &s_config, sizeof(s_config));
            mensaje_t g = { EV_CONFIG_GUARDADA, 0, (uint32_t)(esp_timer_get_time() / 1000) };
            agregar(&g);
            escribir("log", &s_log, sizeof(s_log));
            ESP_LOGI(TAG, "Ajustes guardados en NVS");
        }
        xSemaphoreGive(s_mutex);
    }
}

esp_err_t registro_init(void)
{
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        e = nvs_flash_init();
    }
    ESP_ERROR_CHECK(e);
    ESP_ERROR_CHECK(nvs_open(ESPACIO, NVS_READWRITE, &s_nvs));

    if (nvs_get_u32(s_nvs, "arranques", &s_arranques) != ESP_OK) s_arranques = 0;
    s_arranques++;
    ESP_ERROR_CHECK(nvs_set_u32(s_nvs, "arranques", s_arranques));
    ESP_ERROR_CHECK(nvs_commit(s_nvs));

    size_t n = sizeof(s_log);
    if (nvs_get_blob(s_nvs, "log", &s_log, &n) != ESP_OK || n != sizeof(s_log))
        memset(&s_log, 0, sizeof(s_log));
    n = sizeof(s_config);
    s_config_ok = nvs_get_blob(s_nvs, "cfg", &s_config, &n) == ESP_OK && n == sizeof(s_config);

    calibracion_t c; n = sizeof(c);
    if (nvs_get_blob(s_nvs, "cal", &c, &n) == ESP_OK && n == sizeof(c))
        ESP_LOGI(TAG, "Calibracion anterior: reposo %ld mV, maximo %ld mV (se vuelve a calibrar)",
                 (long)c.basal_mv, (long)c.maximo_mv);

    s_cola = xQueueCreate(16, sizeof(mensaje_t));
    s_mutex = xSemaphoreCreateMutex();
    if (!s_cola || !s_mutex) return ESP_ERR_NO_MEM;
    if (xTaskCreatePinnedToCore(tarea_registro, "registro", 4096, NULL, 2, &s_tarea,
                                NUCLEO_RED) != pdPASS) return ESP_ERR_NO_MEM;
    ESP_LOGI(TAG, "Arranque numero %lu, causa: %s", (unsigned long)s_arranques,
             registro_causa_reinicio());
    registro_evento(EV_ARRANQUE, (int32_t)esp_reset_reason());
    return ESP_OK;
}

void registro_evento(sami_evento_t tipo, int32_t dato)
{
    if (!s_cola || tipo >= EV_TOTAL) return;
    mensaje_t m = { tipo, dato, (uint32_t)(esp_timer_get_time() / 1000) };
    xQueueSend(s_cola, &m, 0);
}

bool registro_leer_config(sami_config_t *out)
{
    if (!out || !s_mutex) return false;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool ok = s_config_ok;
    if (ok) *out = s_config;
    xSemaphoreGive(s_mutex);
    return ok;
}

void registro_guardar_config(const sami_config_t *c)
{
    if (!c || !s_mutex) return;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    s_config = *c;
    s_config_ok = true;
    s_config_sucia = true;
    s_config_cambio_us = esp_timer_get_time();
    xSemaphoreGive(s_mutex);
}

void registro_guardar_calibracion(int basal_mv, int maximo_mv, float rel0, float elev0)
{
    if (!s_mutex) return;
    calibracion_t c = { basal_mv, maximo_mv, rel0, elev0 };
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    escribir("cal", &c, sizeof(c));
    xSemaphoreGive(s_mutex);
    registro_evento(EV_CALIBRADO, maximo_mv - basal_mv);
}

uint32_t registro_arranques(void) { return s_arranques; }

const char *registro_causa_reinicio(void)
{
    switch (esp_reset_reason()) {
        case ESP_RST_POWERON:  return "encendido";
        case ESP_RST_EXT:      return "reset externo";
        case ESP_RST_SW:       return "reinicio por software";
        case ESP_RST_PANIC:    return "error (panic)";
        case ESP_RST_INT_WDT:
        case ESP_RST_TASK_WDT:
        case ESP_RST_WDT:      return "watchdog";
        case ESP_RST_BROWNOUT: return "caida de voltaje (brownout)";
        default:               return "otra";
    }
}

void registro_a_json(cJSON *raiz)
{
    if (!raiz || !s_mutex) return;
    cJSON_AddNumberToObject(raiz, "arranques", s_arranques);
    cJSON_AddStringToObject(raiz, "causa_reinicio", registro_causa_reinicio());
    cJSON *a = cJSON_AddArrayToObject(raiz, "eventos");
    if (!a) return;
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    uint32_t n = s_log.total < N_EVENTOS ? s_log.total : N_EVENTOS;
    for (uint32_t i = 0; i < n; i++) {             /* del mas reciente al mas antiguo */
        const entrada_t *e = &s_log.e[(s_log.total - 1 - i) % N_EVENTOS];
        cJSON *o = cJSON_CreateObject();
        if (!o) break;
        cJSON_AddNumberToObject(o, "arranque", e->arranque);
        cJSON_AddNumberToObject(o, "ms", e->ms);
        cJSON_AddStringToObject(o, "evento", e->tipo < EV_TOTAL ? NOMBRES[e->tipo] : "?");
        cJSON_AddNumberToObject(o, "dato", e->dato);
        cJSON_AddItemToArray(a, o);
    }
    xSemaphoreGive(s_mutex);
}

uint32_t registro_margen_pila(void)
{
    return s_tarea ? (uint32_t)uxTaskGetStackHighWaterMark(s_tarea) : 0;
}
