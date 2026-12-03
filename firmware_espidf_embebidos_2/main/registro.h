/* registro.h - Persistencia en NVS (wear leveling nativo) y bitacora de eventos. */
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "cJSON.h"

#define SAMI_CONFIG_VERSION 1
typedef struct {
    uint16_t version;
    uint16_t cerrado_min_ms;
    float umbral_on_pct, umbral_off_pct;
    float saludo_codo, saludo_amp, saludo_hz;
} sami_config_t;

typedef enum {
    EV_ARRANQUE = 0,      /* dato: causa de reinicio (esp_reset_reason) */
    EV_SENSORES_FALLA,    /* dato: codigo esp_err_t */
    EV_CALIBRADO,
    EV_PARO,
    EV_REANUDAR,
    EV_MODO,              /* dato: 0 mio, 1 espejo, 2 manual, 3 saludo */
    EV_WIFI_OK,
    EV_WIFI_CAIDO,        /* dato: motivo de desconexion */
    EV_MQTT_OK,
    EV_MQTT_CAIDO,
    EV_BOTON_PARO,        /* dato: latencia ISR -> tarea en microsegundos */
    EV_CONFIG_GUARDADA,
    EV_TOTAL
} sami_evento_t;

esp_err_t registro_init(void);                      /* llamar antes que todo */
void registro_evento(sami_evento_t tipo, int32_t dato);   /* no bloquea (cola) */
bool registro_leer_config(sami_config_t *out);
void registro_guardar_config(const sami_config_t *c);     /* se escribe 2 s despues */
void registro_guardar_calibracion(int basal_mv, int maximo_mv, float rel0, float elev0);
uint32_t registro_arranques(void);
const char *registro_causa_reinicio(void);
void registro_a_json(cJSON *raiz);                  /* arranques, causa y eventos */
uint32_t registro_margen_pila(void);
