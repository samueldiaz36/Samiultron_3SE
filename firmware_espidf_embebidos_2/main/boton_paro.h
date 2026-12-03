/* boton_paro.h - PARO por interrupcion (ISR en IRAM) con el boton BOOT. */
#pragma once
#include <stdint.h>
#include "esp_err.h"
esp_err_t boton_paro_iniciar(void);      /* llamar desde el Core 1 */
int32_t boton_paro_latencia_us(void);    /* ultima latencia ISR -> tarea, -1 si no hubo */
uint32_t boton_paro_margen_pila(void);
