/*
 * boton_paro.c - La ISR vive en IRAM, no hace trabajo y solo notifica a una
 * tarea de alta prioridad del Core 1, que confirma la pulsacion y aplica PARO.
 * El boton SOLO detiene: nunca reanuda.
 */
#include "boton_paro.h"
#include "actuadores.h"
#include "registro.h"
#include "placa.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_intr_alloc.h"
#include "esp_timer.h"
#include "esp_log.h"

static TaskHandle_t s_tarea;
static volatile int64_t s_isr_us;
static volatile int32_t s_latencia_us = -1;

static void IRAM_ATTR boton_isr(void *arg)
{
    BaseType_t despertar = pdFALSE;
    s_isr_us = esp_timer_get_time();
    vTaskNotifyGiveFromISR(s_tarea, &despertar);
    portYIELD_FROM_ISR(despertar);
}

static void tarea_boton(void *arg)
{
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        int32_t latencia = (int32_t)(esp_timer_get_time() - s_isr_us);
        vTaskDelay(pdMS_TO_TICKS(20));                 /* descarta picos de ruido */
        if (gpio_get_level(PIN_BOTON_PARO) == 0) {
            actuadores_parar();
            s_latencia_us = latencia;
            registro_evento(EV_BOTON_PARO, latencia);
            ESP_LOGW("BOTON", "PARO por boton BOOT (ISR->tarea: %ld us)", (long)latencia);
            while (gpio_get_level(PIN_BOTON_PARO) == 0) vTaskDelay(pdMS_TO_TICKS(50));
        }
        ulTaskNotifyTake(pdTRUE, 0);                   /* limpia rebotes */
    }
}

esp_err_t boton_paro_iniciar(void)
{
    if (xTaskCreatePinnedToCore(tarea_boton, "boton_paro", 3072, NULL, 10, &s_tarea,
                                NUCLEO_CONTROL) != pdPASS) return ESP_ERR_NO_MEM;
    const gpio_config_t io = {
        .pin_bit_mask = 1ULL << PIN_BOTON_PARO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_NEGEDGE,
    };
    esp_err_t e = gpio_config(&io);
    if (e == ESP_OK) e = gpio_install_isr_service(ESP_INTR_FLAG_IRAM);
    if (e == ESP_OK) e = gpio_isr_handler_add(PIN_BOTON_PARO, boton_isr, NULL);
    return e;
}

int32_t boton_paro_latencia_us(void) { return s_latencia_us; }
uint32_t boton_paro_margen_pila(void)
{
    return s_tarea ? (uint32_t)uxTaskGetStackHighWaterMark(s_tarea) : 0;
}
