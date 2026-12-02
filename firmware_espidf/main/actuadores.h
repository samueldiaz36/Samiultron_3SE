#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
/* Driver de actuadores y sensores ESP-IDF 5.4+, con PARO al encender. */
typedef struct {
  float ref_roll,ref_pitch,brazo_roll,brazo_pitch,rel_roll,rel_pitch;
  float codo,muneca,dedos,indice,pulgar;
  int32_t pasos,objetivo;
  int emg_mv;
  float emg_pct;
} actuadores_snapshot_t;
esp_err_t actuadores_init(void); // calibra EMG y las IMU antes de permitir comandos
bool actuadores_listos(void);
bool actuadores_en_paro(void);
void actuadores_parar(void);
bool actuadores_reanudar(void);
const char *actuadores_modo(void);
bool actuadores_cambiar_modo(const char *mode);
bool actuadores_mover(const char *articulacion,double grados);
bool actuadores_patron(const char *pattern);
void actuadores_snapshot(actuadores_snapshot_t *out);
