/*
 * panel_http.c - Servidor HTTP local (Core 0).
 *   GET  /            panel adaptable a celular y PC
 *   GET  /api/estado  estado en vivo (JSON)
 *   GET  /api/registro  arranques, causa de reinicio y eventos guardados (JSON)
 *   POST /api/paro    detiene. No existe "reanudar" por HTTP.
 */
#include "panel_http.h"
#include <stdlib.h>
#include <math.h>
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "cJSON.h"
#include "placa.h"
#include "actuadores.h"
#include "registro.h"
#include "boton_paro.h"
#include "wifi_sta.h"
#include "mqtt_lab.h"

extern const char panel_inicio[] asm("_binary_panel_html_start");

static esp_err_t enviar_json(httpd_req_t *r, cJSON *o)
{
    char *txt = o ? cJSON_PrintUnformatted(o) : NULL;
    cJSON_Delete(o);
    if (!txt) return httpd_resp_send_err(r, HTTPD_500_INTERNAL_SERVER_ERROR, "sin memoria");
    httpd_resp_set_type(r, "application/json");
    httpd_resp_set_hdr(r, "Cache-Control", "no-store");
    esp_err_t e = httpd_resp_sendstr(r, txt);
    free(txt);
    return e;
}

static void num(cJSON *o, const char *k, double v)
{
    cJSON_AddNumberToObject(o, k, round(v * 10.0) / 10.0);
}

static esp_err_t get_raiz(httpd_req_t *r)
{
    httpd_resp_set_type(r, "text/html; charset=utf-8");
    return httpd_resp_sendstr(r, panel_inicio);
}

static esp_err_t get_estado(httpd_req_t *r)
{
    actuadores_snapshot_t s = {0};
    actuadores_snapshot(&s);
    sami_config_t c;
    actuadores_config(&c);
    char ip[16];
    wifi_get_ip_str(ip, sizeof(ip));
    cJSON *o = cJSON_CreateObject();
    if (!o) return enviar_json(r, NULL);
    cJSON_AddStringToObject(o, "modo", actuadores_modo());
    cJSON_AddBoolToObject(o, "paro", actuadores_en_paro());
    cJSON_AddBoolToObject(o, "listo", actuadores_listos());
    num(o, "rel_roll", s.rel_roll); num(o, "rel_pitch", s.rel_pitch);
    num(o, "codo", s.codo); num(o, "muneca", s.muneca);
    num(o, "dedos", s.dedos); num(o, "indice", s.indice); num(o, "pulgar", s.pulgar);
    num(o, "emg_mv", s.emg_mv); num(o, "emg_pct", s.emg_pct);
    num(o, "umbral_on", c.umbral_on_pct); num(o, "umbral_off", c.umbral_off_pct);
    cJSON_AddStringToObject(o, "ip", ip);
    cJSON_AddNumberToObject(o, "rssi", wifi_get_rssi());
    cJSON_AddBoolToObject(o, "mqtt", mqtt_lab_is_connected());
    cJSON_AddBoolToObject(o, "tls", mqtt_lab_usa_tls());
    cJSON_AddNumberToObject(o, "activo_s", (double)(esp_timer_get_time() / 1000000));
    cJSON_AddNumberToObject(o, "heap", esp_get_free_heap_size());
    cJSON_AddNumberToObject(o, "heap_min", esp_get_minimum_free_heap_size());
    cJSON_AddNumberToObject(o, "latencia_boton_us", boton_paro_latencia_us());
    cJSON *p = cJSON_AddObjectToObject(o, "pila_libre");
    cJSON_AddNumberToObject(p, "sensores", actuadores_margen_pila_sensores());
    cJSON_AddNumberToObject(p, "emg", actuadores_margen_pila_emg());
    cJSON_AddNumberToObject(p, "boton", boton_paro_margen_pila());
    cJSON_AddNumberToObject(p, "registro", registro_margen_pila());
    cJSON_AddNumberToObject(p, "httpd", uxTaskGetStackHighWaterMark(NULL));
    return enviar_json(r, o);
}

static esp_err_t get_registro(httpd_req_t *r)
{
    cJSON *o = cJSON_CreateObject();
    registro_a_json(o);
    return enviar_json(r, o);
}

static esp_err_t post_paro(httpd_req_t *r)
{
    actuadores_parar();
    cJSON *o = cJSON_CreateObject();
    if (o) cJSON_AddBoolToObject(o, "paro", true);
    return enviar_json(r, o);
}

esp_err_t panel_http_iniciar(void)
{
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.core_id = NUCLEO_RED;
    cfg.stack_size = 6144;
    cfg.lru_purge_enable = true;
    httpd_handle_t srv = NULL;
    esp_err_t e = httpd_start(&srv, &cfg);
    if (e != ESP_OK) return e;
    const httpd_uri_t rutas[] = {
        { .uri = "/",             .method = HTTP_GET,  .handler = get_raiz },
        { .uri = "/api/estado",   .method = HTTP_GET,  .handler = get_estado },
        { .uri = "/api/registro", .method = HTTP_GET,  .handler = get_registro },
        { .uri = "/api/paro",     .method = HTTP_POST, .handler = post_paro },
    };
    for (size_t i = 0; i < sizeof(rutas) / sizeof(rutas[0]); i++) {
        e = httpd_register_uri_handler(srv, &rutas[i]);
        if (e != ESP_OK) return e;
    }
    ESP_LOGI("PANEL", "Panel web activo en el puerto 80");
    return ESP_OK;
}
