/*
 * El Samiultron 3SE: basado en la organizacion de Wifi_MQTT/lab-mqtt-resultados.
 * Mantiene: esp-mqtt, event handler, cJSON, telemetria, QoS 1 y Last Will.
 * Se adapta el protocolo al puente Python existente (samiultron/3se).
 * Actuadores reales (MPU/EMG/PWM/pasos) con PARO inicial y límites físicos.
 */
#include "mqtt_lab.h"
#include "lab_credentials.h"
#include "wifi_sta.h"
#include "actuadores.h"
#include "registro.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "mqtt_client.h"
#include "cJSON.h"
#include "esp_crt_bundle.h"

/* TLS opcional: se activa definiendo LAB_MQTT_BROKER_TLS_URI en lab_credentials.h */
#ifndef LAB_MQTT_BROKER_TLS_URI
#define LAB_MQTT_BROKER_TLS_URI ""
#endif
#ifndef LAB_MQTT_TLS_COMMON_NAME
#define LAB_MQTT_TLS_COMMON_NAME "samiultron-broker"
#endif
#ifdef SAMI_TIENE_CA
extern const char ca_crt_inicio[] asm("_binary_ca_crt_start");
#endif

static const char *TAG = "MQTT_LAB";
static esp_mqtt_client_handle_t s_client = NULL;
static volatile bool s_connected = false;
static char s_topic_cmd[96], s_topic_estado[96], s_topic_telemetria[96], s_topic_ack[96];
static const char *LWT = "{\"t\":\"estado\",\"online\":false,\"actuators_ready\":false,\"status\":\"offline_unexpected\"}";
#define RX_CAP 768
static char s_rx_buf[RX_CAP], s_rx_topic[96];
static int s_rx_total = 0, s_rx_size = 0;
/* QoS 1 puede repetir mensajes: recordamos identificadores. */
#define ID_HISTORY 12
static char s_ids[ID_HISTORY][40];
static unsigned s_id_index = 0;

bool mqtt_lab_is_connected(void) { return s_connected; }
bool mqtt_lab_usa_tls(void) { return LAB_MQTT_BROKER_TLS_URI[0] != '\0'; }

void mqtt_lab_init_topics(void)
{
    snprintf(s_topic_cmd, sizeof(s_topic_cmd), "%s/comandos", LAB_TOPIC_PREFIX);
    snprintf(s_topic_estado, sizeof(s_topic_estado), "%s/estado", LAB_TOPIC_PREFIX);
    snprintf(s_topic_telemetria, sizeof(s_topic_telemetria), "%s/telemetria", LAB_TOPIC_PREFIX);
    snprintf(s_topic_ack, sizeof(s_topic_ack), "%s/ack", LAB_TOPIC_PREFIX);
    ESP_LOGI(TAG, "[SUB] %s", s_topic_cmd);
    ESP_LOGI(TAG, "[PUB] %s | %s | %s", s_topic_estado, s_topic_telemetria, s_topic_ack);
}

static void publish_json(const char *topic, cJSON *root, int retain)
{
    if (!root) return;
    char *serialized = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!serialized) return;
    if (s_client && s_connected) {
        esp_mqtt_client_publish(s_client, topic, serialized, 0, 1, retain);
    }
    free(serialized);
}

static cJSON *make_status(bool online)
{
    cJSON *o = cJSON_CreateObject();
    if (!o) return NULL;
    cJSON_AddStringToObject(o, "t", "estado");
    cJSON_AddBoolToObject(o, "online", online);
    cJSON_AddBoolToObject(o, "actuators_ready", actuadores_listos());
    cJSON_AddBoolToObject(o, "paro", actuadores_en_paro());
    cJSON_AddStringToObject(o, "modo", actuadores_modo());
    cJSON_AddStringToObject(o, "firmware", "esp-idf-3se-brazo-6.1");
    return o;
}

void mqtt_publish_heartbeat(void)
{
    /* No retained: Python utiliza la recepcion fresca para comprobar presencia. */
    publish_json(s_topic_estado, make_status(true), 0);
}

void mqtt_publish_telemetry(int rssi, uint32_t uptime_sec, uint32_t free_heap)
{
    actuadores_snapshot_t st={0};
    actuadores_snapshot(&st);
    cJSON *o=cJSON_CreateObject();
    if(!o)return;
    cJSON_AddStringToObject(o,"t","estado");
    cJSON_AddStringToObject(o,"modo",actuadores_modo());
    cJSON_AddBoolToObject(o,"paro",actuadores_en_paro());
    cJSON_AddNumberToObject(o,"rssi_dbm",rssi);
    cJSON_AddNumberToObject(o,"uptime_sec",uptime_sec);
    cJSON_AddNumberToObject(o,"free_heap",free_heap);
    cJSON_AddStringToObject(o,"student_id",LAB_STUDENT_ID);
    sami_config_t c;
    actuadores_config(&c);
    cJSON *p=cJSON_AddObjectToObject(o,"params");
    cJSON_AddNumberToObject(p,"UMBRAL_ON",lroundf(c.umbral_on_pct));
    cJSON_AddNumberToObject(p,"UMBRAL_OFF",lroundf(c.umbral_off_pct));
    cJSON_AddNumberToObject(p,"CERRADO_MIN_MS",c.cerrado_min_ms);
    cJSON_AddNumberToObject(p,"SALUDO_CODO",lroundf(c.saludo_codo));
    cJSON_AddNumberToObject(p,"SALUDO_AMP",lroundf(c.saludo_amp));
    cJSON_AddNumberToObject(p,"SALUDO_HZ",round(c.saludo_hz*100.0)/100.0);
    publish_json(s_topic_telemetria,o,0);

    o=cJSON_CreateObject();if(!o)return;
    cJSON_AddStringToObject(o,"t","imu");
    cJSON *r=cJSON_AddObjectToObject(o,"ref");
    cJSON_AddNumberToObject(r,"roll",st.ref_roll);cJSON_AddNumberToObject(r,"pitch",st.ref_pitch);
    cJSON *b=cJSON_AddObjectToObject(o,"brazo");
    cJSON_AddNumberToObject(b,"roll",st.brazo_roll);cJSON_AddNumberToObject(b,"pitch",st.brazo_pitch);
    cJSON *rel=cJSON_AddObjectToObject(o,"rel");
    cJSON_AddNumberToObject(rel,"roll",st.rel_roll);cJSON_AddNumberToObject(rel,"pitch",st.rel_pitch);
    publish_json(s_topic_telemetria,o,0);

    o=cJSON_CreateObject();if(!o)return;
    cJSON_AddStringToObject(o,"t","actuadores");
    cJSON_AddNumberToObject(o,"codo",st.codo);
    cJSON_AddNumberToObject(o,"muneca",st.muneca);
    cJSON_AddNumberToObject(o,"pasos",st.pasos);
    cJSON_AddNumberToObject(o,"objetivo",st.objetivo);
    cJSON_AddNumberToObject(o,"dedos",st.dedos);
    cJSON_AddNumberToObject(o,"indice",st.indice);
    cJSON_AddNumberToObject(o,"pulgar",st.pulgar);
    publish_json(s_topic_telemetria,o,0);

    o=cJSON_CreateObject();if(!o)return;
    cJSON_AddStringToObject(o,"t","emg_env");
    cJSON_AddNumberToObject(o,"mv",st.emg_mv);
    cJSON_AddNumberToObject(o,"pct",st.emg_pct);
    sami_config_t cfg_emg;
    actuadores_config(&cfg_emg);
    cJSON_AddStringToObject(o,"estado",st.emg_pct>=cfg_emg.umbral_on_pct-0.01f?"cierre":"reposo");
    cJSON_AddStringToObject(o,"calidad",actuadores_listos()?"Calibrada":"Pendiente");
    publish_json(s_topic_telemetria,o,0);
}

static void publish_ack(const char *id, const char *command, bool ok, const char *message)
{
    cJSON *o = cJSON_CreateObject();
    if (!o) return;
    cJSON_AddStringToObject(o, "id", id ? id : "");
    cJSON_AddStringToObject(o, "cmd", command ? command : "");
    cJSON_AddBoolToObject(o, "ok", ok);
    cJSON_AddStringToObject(o, "message", message ? message : "");
    publish_json(s_topic_ack, o, 0);
}

static bool was_seen(const char *id)
{
    if (!id || !*id) return false;
    for (size_t i = 0; i < ID_HISTORY; ++i) {
        if (strcmp(s_ids[i], id) == 0) return true;
    }
    snprintf(s_ids[s_id_index++ % ID_HISTORY], sizeof(s_ids[0]), "%s", id);
    return false;
}

static bool numeric_joint(const char *k, double value)
{
    if (!isfinite(value) || !k) return false;
    if (strcmp(k, "codo") == 0) return value >= 0 && value <= 135;
    if (strcmp(k, "muneca") == 0) return value >= -90 && value <= 90;
    if (strcmp(k, "dedos") == 0) return value >= 0 && value <= 100;
    if (strcmp(k, "indice") == 0) return value >= 0 && value <= 70;
    if (strcmp(k, "pulgar") == 0) return value >= 0 && value <= 120;
    return false;
}

static void mqtt_process_incoming_command(const char *topic, const char *payload)
{
    if (strcmp(topic, s_topic_cmd) != 0) return;
    ESP_LOGI(TAG, "COMANDO: %.150s", payload);
    cJSON *root = cJSON_Parse(payload);
    if (!cJSON_IsObject(root)) {
        ESP_LOGW(TAG, "Mensaje JSON invalido");
        cJSON_Delete(root);
        return;
    }
    cJSON *cmd = cJSON_GetObjectItemCaseSensitive(root, "cmd");
    cJSON *id_field = cJSON_GetObjectItemCaseSensitive(root, "id");
    const char *id = cJSON_IsString(id_field) && id_field->valuestring && strlen(id_field->valuestring) < 40 ? id_field->valuestring : "";
    const char *action = cJSON_IsString(cmd) && cmd->valuestring ? cmd->valuestring : "";
    if (!*action) {
        publish_ack(id, "", false, "Campo cmd ausente");
        cJSON_Delete(root);
        return;
    }
    if (strcmp(action, "paro") != 0 && !*id) {
        publish_ack(id, action, false, "Se requiere identificador id");
        cJSON_Delete(root);
        return;
    }
    if (was_seen(id)) {
        publish_ack(id, action, false, "ID duplicado: no se ejecuta nuevamente");
        cJSON_Delete(root);
        return;
    }
    if (strcmp(action, "ping") == 0) {
        publish_ack(id, action, true, "ESP-IDF activo, enlace MQTT operativo");
    } else if (strcmp(action, "paro") == 0) {
        actuadores_parar();
        publish_ack(id, action, true, "PARO aplicado en firmware");
        mqtt_publish_heartbeat();
    } else if (strcmp(action, "reanudar") == 0) {
        bool accepted=actuadores_reanudar();
        publish_ack(id, action, accepted,
            accepted?"Actuadores reanudados; paro fisico independiente obligatorio":"Falta calibracion; no se reanuda");
        mqtt_publish_heartbeat();
    } else if (strcmp(action, "modo") == 0) {
        cJSON *v=cJSON_GetObjectItemCaseSensitive(root,"val");
        bool ok=cJSON_IsString(v) && actuadores_cambiar_modo(v->valuestring);
        publish_ack(id, action, ok, ok?"Modo activado":"Modo no disponible o falta calibracion");
        mqtt_publish_heartbeat();
    } else if (strcmp(action, "patron") == 0) {
        cJSON *v=cJSON_GetObjectItemCaseSensitive(root,"val");
        bool ok=cJSON_IsString(v) && actuadores_patron(v->valuestring);
        publish_ack(id, action, ok, ok?"Patron aceptado":"Patron rechazado: usa modo manual sin PARO");
    } else if (strcmp(action, "servo_manual") == 0) {
        cJSON *v = cJSON_GetObjectItemCaseSensitive(root, "val");
        cJSON *k = cJSON_IsObject(v) ? cJSON_GetObjectItemCaseSensitive(v, "k") : NULL;
        cJSON *grados = cJSON_IsObject(v) ? cJSON_GetObjectItemCaseSensitive(v, "v") : NULL;
        if (!cJSON_IsString(k) || !cJSON_IsNumber(grados) ||
            !numeric_joint(k->valuestring, grados->valuedouble)) {
            publish_ack(id, action, false, "Articulacion o angulo fuera de rango");
        } else if (actuadores_en_paro() || !actuadores_listos()) {
            publish_ack(id, action, false, "Paro activo o calibracion pendiente");
        } else {
            bool accepted = actuadores_mover(k->valuestring, grados->valuedouble);
            publish_ack(id, action, accepted, accepted ? "Objetivo aceptado; movimiento no confirmado" : "Driver rechazo el movimiento");
        }
    } else if (strcmp(action, "parametro") == 0) {
        cJSON *v = cJSON_GetObjectItemCaseSensitive(root, "val");
        cJSON *k = cJSON_IsObject(v) ? cJSON_GetObjectItemCaseSensitive(v, "k") : NULL;
        cJSON *n = cJSON_IsObject(v) ? cJSON_GetObjectItemCaseSensitive(v, "v") : NULL;
        bool ok = cJSON_IsString(k) && cJSON_IsNumber(n) &&
                  actuadores_parametro(k->valuestring, n->valuedouble);
        publish_ack(id, action, ok, ok ? "Ajuste aplicado; se guarda en NVS"
                                       : "Parametro no ajustable o fuera de rango");
    } else {
        /* Mantiene la interfaz protegida: ningun comando no implementado activa motores. */
        publish_ack(id, action, false, "Orden no implementada: no se ejecuta");
    }
    cJSON_Delete(root);
}

static void handle_payload(esp_mqtt_event_handle_t event)
{
    /* MQTT_EVENT_DATA puede venir fragmentado y NO contiene NUL de cierre. */
    if (event->current_data_offset == 0) {
        s_rx_total = 0; s_rx_size = 0;
        if (event->topic_len <= 0 || event->topic_len >= (int)sizeof(s_rx_topic) ||
            event->total_data_len <= 0 || event->total_data_len >= RX_CAP) {
            ESP_LOGW(TAG, "Topic/payload demasiado grande");
            return;
        }
        memcpy(s_rx_topic, event->topic, event->topic_len);
        s_rx_topic[event->topic_len] = '\0';
        if (strcmp(s_rx_topic, s_topic_cmd) != 0) return;
        s_rx_total = event->total_data_len;
    }
    if (s_rx_total == 0 || event->current_data_offset != s_rx_size ||
        event->data_len < 0 || s_rx_size + event->data_len > s_rx_total) {
        s_rx_total = 0; s_rx_size = 0;
        return;
    }
    memcpy(s_rx_buf + s_rx_size, event->data, event->data_len);
    s_rx_size += event->data_len;
    if (s_rx_size == s_rx_total) {
        s_rx_buf[s_rx_size] = '\0';
        mqtt_process_incoming_command(s_rx_topic, s_rx_buf);
        s_rx_total = 0; s_rx_size = 0;
    }
}

static void mqtt_event_handler(void *handler_args, esp_event_base_t base, int32_t id, void *data)
{
    (void)handler_args; (void)base;
    esp_mqtt_event_handle_t e = (esp_mqtt_event_handle_t)data;
    switch (id) {
        case MQTT_EVENT_CONNECTED:
            s_connected = true;
            registro_evento(EV_MQTT_OK, mqtt_lab_usa_tls());
            ESP_LOGI(TAG, "MQTT conectado; suscripcion y birth message");
            esp_mqtt_client_subscribe(s_client, s_topic_cmd, 1);
            publish_json(s_topic_estado, make_status(true), 1);
            mqtt_publish_heartbeat();
            break;
        case MQTT_EVENT_DATA:
            /* Nunca ejecutar una orden MQTT retenida (puede ser antigua). */
            if (e && e->retain) {
                ESP_LOGW(TAG, "Comando retenido descartado");
                break;
            }
            handle_payload(e);
            break;
        case MQTT_EVENT_DISCONNECTED:
            if (s_connected) registro_evento(EV_MQTT_CAIDO, 0);
            s_connected = false;
            actuadores_parar();  /* fail-safe: no seguir moviendo si se pierde el broker */
            ESP_LOGW(TAG, "MQTT desconectado");
            break;
        case MQTT_EVENT_ERROR:
            ESP_LOGE(TAG, "MQTT_EVENT_ERROR");
            if (e && e->error_handle && e->error_handle->error_type == MQTT_ERROR_TYPE_TCP_TRANSPORT) {
                ESP_LOGE(TAG, "Error de transporte TCP/MQTT: 0x%x",
                         e->error_handle->esp_tls_last_esp_err);
            }
            break;
        default: break;
    }
}

/*
 * MQTT con usuario y contrasena.
 *  - LAB_MQTT_BROKER_TLS_URI definido (mqtts://...): TLS con verificacion del
 *    certificado. Con main/certs/ca.crt se valida contra esa CA propia; sin el
 *    archivo se usa el paquete de CA publicas de ESP-IDF (broker en la nube).
 *    No hay vuelta automatica a texto plano.
 *  - Sin TLS_URI: igual que antes (mqtt://, solo para la red local).
 */
esp_err_t mqtt_app_start(void)
{
    if (!LAB_MQTT_USER[0] || !LAB_MQTT_PASSWORD[0]) {
        ESP_LOGE(TAG, "Configura las credenciales MQTT en lab_credentials.h");
        return ESP_ERR_INVALID_ARG;
    }
    esp_mqtt_client_config_t cfg = {0};
    if (mqtt_lab_usa_tls()) {
        if (strncmp(LAB_MQTT_BROKER_TLS_URI, "mqtts://", 8) != 0) {
            ESP_LOGE(TAG, "LAB_MQTT_BROKER_TLS_URI debe empezar por mqtts://");
            return ESP_ERR_INVALID_ARG;
        }
        cfg.broker.address.uri = LAB_MQTT_BROKER_TLS_URI;
#ifdef SAMI_TIENE_CA
        cfg.broker.verification.certificate = ca_crt_inicio;
        cfg.broker.verification.common_name = LAB_MQTT_TLS_COMMON_NAME;
        ESP_LOGI(TAG, "MQTT/TLS: verificando con la CA propia (nombre %s)", LAB_MQTT_TLS_COMMON_NAME);
#else
        cfg.broker.verification.crt_bundle_attach = esp_crt_bundle_attach;
        ESP_LOGI(TAG, "MQTT/TLS: verificando con el paquete de CA publicas");
#endif
    } else {
        cfg.broker.address.uri = LAB_MQTT_BROKER_PLAIN_URI;
        ESP_LOGW(TAG, "MQTT sin cifrado (solo red local)");
    }
    cfg.credentials.username = LAB_MQTT_USER;
    cfg.credentials.authentication.password = LAB_MQTT_PASSWORD;
    cfg.session.last_will.topic = s_topic_estado;
    cfg.session.last_will.msg = LWT;
    cfg.session.last_will.qos = 1;
    cfg.session.last_will.retain = 1;
    cfg.session.keepalive = 15;
    s_client = esp_mqtt_client_init(&cfg);
    if (!s_client) return ESP_FAIL;
    ESP_ERROR_CHECK(esp_mqtt_client_register_event(s_client, ESP_EVENT_ANY_ID, mqtt_event_handler, NULL));
    return esp_mqtt_client_start(s_client);
}
