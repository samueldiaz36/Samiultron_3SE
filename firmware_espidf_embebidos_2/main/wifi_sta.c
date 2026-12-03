#include "wifi_sta.h"
#include "actuadores.h"
#include <string.h>
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_timer.h"
#include "registro.h"

static const char *TAG = "WIFI_STA";
/*
 * Maquina de estados Wi-Fi asincrona, dirigida por eventos de esp_event/esp_netif:
 *   CONECTANDO -> (IP obtenida) -> CONECTADO
 *   CONECTADO/CONECTANDO -> (desconexion) -> PARO + ESPERA -> CONECTANDO
 * La espera crece 0,5 - 1 - 2 - 4 - 8 - 10 s y nunca se abandona.
 */
static EventGroupHandle_t s_wifi_group;
#define WIFI_CONNECTED_BIT BIT0
#define ESPERA_MIN_MS 500
#define ESPERA_MAX_MS 10000
static esp_timer_handle_t s_reintento;
static uint32_t s_espera_ms = ESPERA_MIN_MS;
static volatile uint32_t s_reconexiones;
static esp_ip4_addr_t s_ip;

static void reintentar_cb(void *arg) { esp_wifi_connect(); }

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        /* Fallo del enlace Wi-Fi: detener objetivos de motores inmediatamente. */
        actuadores_parar();
        if (xEventGroupGetBits(s_wifi_group) & WIFI_CONNECTED_BIT) {
            wifi_event_sta_disconnected_t *d = (wifi_event_sta_disconnected_t *)data;
            registro_evento(EV_WIFI_CAIDO, d ? d->reason : 0);
        }
        xEventGroupClearBits(s_wifi_group, WIFI_CONNECTED_BIT);
        ESP_LOGW(TAG, "Wi-Fi caido; nuevo intento en %lu ms", (unsigned long)s_espera_ms);
        esp_timer_stop(s_reintento);
        ESP_ERROR_CHECK(esp_timer_start_once(s_reintento, (uint64_t)s_espera_ms * 1000));
        s_espera_ms = s_espera_ms * 2 > ESPERA_MAX_MS ? ESPERA_MAX_MS : s_espera_ms * 2;
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        s_espera_ms = ESPERA_MIN_MS;
        ip_event_got_ip_t *evt = (ip_event_got_ip_t *)data;
        s_ip = evt->ip_info.ip;
        s_reconexiones++;
        ESP_LOGI(TAG, "IP obtenida: " IPSTR "  ->  panel web: http://" IPSTR "/",
                 IP2STR(&evt->ip_info.ip), IP2STR(&evt->ip_info.ip));
        registro_evento(EV_WIFI_OK, (int32_t)s_reconexiones);
        xEventGroupSetBits(s_wifi_group, WIFI_CONNECTED_BIT);
    }
}

esp_err_t wifi_init_sta(const char *ssid, const char *password)
{
    if (!ssid || !password || strlen(ssid) >= 32 || strlen(password) >= 64) {
        return ESP_ERR_INVALID_ARG;
    }
    /* NVS ya fue inicializada por registro_init(). */
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t config = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&config));
    s_wifi_group = xEventGroupCreate();
    if (!s_wifi_group) return ESP_ERR_NO_MEM;
    const esp_timer_create_args_t t = { .callback = reintentar_cb, .name = "wifi_retry" };
    ESP_ERROR_CHECK(esp_timer_create(&t, &s_reintento));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event_handler, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event_handler, NULL));
    wifi_config_t wifi_cfg = {0};
    strlcpy((char *)wifi_cfg.sta.ssid, ssid, sizeof(wifi_cfg.sta.ssid));
    strlcpy((char *)wifi_cfg.sta.password, password, sizeof(wifi_cfg.sta.password));
    wifi_cfg.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_cfg));
    ESP_ERROR_CHECK(esp_wifi_start());
    /* No bloquea: la conexion avanza sola mediante eventos. */
    return ESP_OK;
}

bool wifi_esta_conectado(void)
{
    return s_wifi_group && (xEventGroupGetBits(s_wifi_group) & WIFI_CONNECTED_BIT);
}

void wifi_get_ip_str(char *out, size_t size)
{
    if (!out || size == 0) return;
    if (!wifi_esta_conectado()) { snprintf(out, size, "-"); return; }
    snprintf(out, size, IPSTR, IP2STR(&s_ip));
}

void wifi_get_mac_str(char *out, size_t size)
{
    if (!out || size == 0) return;
    uint8_t mac[6] = {0};
    if (esp_wifi_get_mac(WIFI_IF_STA, mac) != ESP_OK) { out[0] = '\0'; return; }
    snprintf(out, size, "%02X:%02X:%02X:%02X:%02X:%02X", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

int wifi_get_rssi(void)
{
    wifi_ap_record_t ap = {0};
    return esp_wifi_sta_get_ap_info(&ap) == ESP_OK ? (int)ap.rssi : -127;
}
