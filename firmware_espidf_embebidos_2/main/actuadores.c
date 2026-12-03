/*
 * Brazo robotico humanoide (ESP-IDF 6.1.1; ESP32 clasico o ESP32-S3, ver placa.h)
 * Combina:
 *   - Giro de la MUNECA: 2 x MPU6050 (hombro = referencia, brazo = se mueve)
 *                        -> motor paso a paso 28BYJ-48 + ULN2003
 *   - MANO (DEDOS, INDICE, PULGAR): envolvente EMG en GPIO34
 *                        -> los 3 servos cierran/abren de golpe (todo o nada)
 *
 * CALIBRACIONES (se hacen UNA vez al iniciar o reiniciar el ESP32, en este orden):
 *   1) CONTRACCION (EMG): 3 s de aviso, 2 s con el musculo RELAJADO y 5 s con FUERZA MAXIMA.
 *      Si el rango es muy pequeno, repite sola.
 *   2) GIROSCOPIOS (MPU6050): con el brazo QUIETO en la posicion neutra (4 s). Esa pose queda como 0 grados.
 *   Se hace primero la contraccion y al final los giroscopios para que la pose neutra sea
 *   la pose real con la que empiezas a mover el brazo.
 *
 * Sensores (IGUAL montaje en los dos):
 *   - REF   (0x68, AD0 a GND): hombro (no se mueve)       -> referencia
 *   - BRAZO (0x69, AD0 a 3V3): vientre del musculo        -> se mueve
 *   eje X del chip apuntando hacia los dedos, eje Z saliendo hacia arriba
 *   (con la palma hacia abajo). Giro de la muneca = rotacion alrededor de X = "roll".
 *
 * Pines:
 *   I2C SDA 21 / SCL 22 | paso a paso IN1..IN4 = 25, 26, 27, 14
 *   Servos: DEDOS 18 (SG90), INDICE 19 (MG996R), PULGAR 23 (SG90), CODO 13 (MG996R, por la elevacion del brazo con los MPU)
 *   EMG: GPIO34 (ADC1_CH6)
 *
 * MODO_SOLO_SENSORES = 1 -> solo lee y muestra angulos (motor desactivado)
 * MODO_SOLO_SENSORES = 0 -> sensores + motor
 * USAR_MANO_EMG      = 1 -> activa la mano con el EMG | 0 -> desactivada (sin calibracion de EMG)
 *
 * Los pines de arriba corresponden al ESP32 clasico (prototipo montado).
 * Las tareas de sensado y control quedan fijadas al Core 1 (APP_CPU).
 */

#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <stdint.h>
#include <math.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "driver/ledc.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "esp_timer.h"
#include "esp_rom_sys.h"
#include "esp_err.h"
#include "esp_log.h"
#include <string.h>
#include "esp_task_wdt.h"
#include "actuadores.h"
#include "placa.h"
#include "registro.h"

/* =====================  MODOS  ===================== */
#define MODO_SOLO_SENSORES   0
#define USAR_MANO_EMG        1

/* =====================  I2C / MPU6050  ===================== */
#define I2C_FREQ_HZ          100000      // 100 kHz: más robusto con cables largos
#define DIR_REF              0x68
#define DIR_MANO             0x69

#define PERIODO_MS           10          // lectura a 100 Hz
#define K_ACC                0.02f       // peso del acelerómetro (0.01-0.05). Más alto = menos deriva, más ruido
#define TOL_GRAVEDAD         0.15f       // si |a| se aleja más de 0.15 g de 1 g, se ignora el acelerómetro
#define RAD2DEG              57.2957795f

/* =====================  Mapeo ángulo -> base  ===================== */
#define ESCALA_BASE          1.0f        // grados de base por grado de muñeca
#define LIMITE_BASE_DEG      90.0f       // la base nunca pasa de ±90° (protege cables)
#define ZONA_MUERTA_DEG      1.5f        // ignora cambios menores a esto (evita temblor)
#define SENTIDO              1           // pon -1 si la base gira al revés

/* =====================  Motor paso a paso (28BYJ-48 + ULN2003)  ===================== */
// Pines IN1..IN4 definidos en placa.h (ESP32 clasico: 25, 26, 27, 14)

#define PASOS_VUELTA         2048        // pasos por vuelta del eje del motor
#define RELACION_ENGRANAJE   1.0f        // vueltas del motor por vuelta de la base
#define RETARDO_MIN_US       1200        // velocidad máxima (sube a 1500-2000 si se salta pasos)
#define RETARDO_INI_US       4000        // velocidad de arranque
#define PASOS_RAMPA          150         // pasos de frenado antes de llegar al objetivo
#define ACEL_US              20          // cuánto se acorta el retardo en cada paso al acelerar
#define SONDEO_US            5000        // cada cuánto revisa si hay nuevo objetivo estando quieto
#define SOLTAR_BOBINAS       1           // 1: apaga bobinas al llegar (frío, sin torque de sujeción)
                                         // 0: las deja energizadas (sujeta, pero calienta)

#if USAR_MANO_EMG
/* ============================  ADC / EMG  ============================ */
#define ADC_ATENUACION     ADC_ATTEN_DB_12
#define LECTURAS_ADC       8                 // promedio del ADC en cada muestra

// Conversion de lo medido en el pin al voltaje real del sensor:
//   mV_sensor = mV_adc * EMG_ESCALA_NUM / EMG_ESCALA_DEN
// Con divisor 10k/20k (Vadc = 2/3 Vemg):  3 / 2   (como en la prueba del LED)
// Sin divisor (solo R 10k + diodos):       1 / 1
#define EMG_ESCALA_NUM     3
#define EMG_ESCALA_DEN     2

/* ============================  Servos de la mano  ============================ */
#define SERVO_MODO         LEDC_LOW_SPEED_MODE
#define SERVO_TIMER        LEDC_TIMER_0
#define SERVO_FREQ_HZ      50
#define SERVO_BITS         LEDC_TIMER_14_BIT
#define SERVO_PERIODO_US   20000
#define NUM_SERVOS         3

// Pulso (us) que corresponde a 0 y a 180 grados de cada modelo
#define SG90_US_MIN        500
#define SG90_US_MAX        2400
#define MG996R_US_MIN      500
#define MG996R_US_MAX      2500

// Si quieres evitar que los 3 servos arranquen en el mismo instante (menos pico de
// corriente), pon aqui una pequena espera entre uno y otro. 0 = los 3 a la vez.
#define RETARDO_ENTRE_SERVOS_MS  0

// Cada servo: nombre, pin, modelo (rango de pulso), sentido y angulos abierto/cerrado.
// El indice del arreglo es tambien el canal LEDC.
typedef struct {
    const char *nombre;
    gpio_num_t  pin;
    uint16_t    us_min;
    uint16_t    us_max;
    bool        invertido;   // true si el servo gira al reves
    float       ang_abierto; // valor minimo (mano abierta)
    float       ang_cerrado; // valor maximo (mano cerrada)
} servo_t;

static const servo_t servos[NUM_SERVOS] = {
    { "DEDOS",  PIN_SERVO_DEDOS, SG90_US_MIN,   SG90_US_MAX,   false, 0.0f, 100.0f },  // SG90
    { "INDICE", PIN_SERVO_INDICE, MG996R_US_MIN, MG996R_US_MAX, false, 0.0f,  70.0f },  // MG996R
    { "PULGAR", PIN_SERVO_PULGAR, SG90_US_MIN,   SG90_US_MAX,   false, 0.0f, 120.0f },  // SG90
};

/* ============================  CODO (servo MG996R controlado por los MPU6050)  ============================ */
// La elevacion del brazo (pitch del MPU del brazo menos el de referencia) mueve el servo del codo.
#define CODO_CANAL_LEDC     3                // canal LEDC (0,1,2 son los de la mano)
#define CODO_ELEV_INICIO    5.0f             // el servo empieza a girar cuando el brazo sube mas de 5 grados
#define CODO_ELEV_FIN       90.0f            // con el brazo elevado 90 grados el servo llega al maximo
#define CODO_SERVO_MAX      135.0f           // angulo del servo con la elevacion maxima (0 a 135 grados)
#define CODO_ZONA_MUERTA    2.0f             // ignora cambios de elevacion menores a 2 grados
#define CODO_VEL_MAX_DPS    150.0f           // velocidad maxima del servo (grados/s)
#define CODO_SENTIDO        1                // pon -1 si el codo se mueve al reves al subir el brazo

/* ============================  Muestreo y calibracion  ============================ */
#define EMG_PERIODO_MS     10                // aprox. 100 muestras/s
#define AVISO_MS           3000              // aviso antes de calibrar
#define REPOSO_MUESTRAS    200               // aprox. 2 s relajado
#define MAX_MUESTRAS       500               // aprox. 5 s en contraccion maxima
#define RANGO_MINIMO_MV    80                // rechaza calibracion sin contraccion
#define FILTRO_ALPHA       0.30f             // filtro pasa-bajas de la envolvente (0-1)

/* ============================  Umbrales (fraccion del rango calibrado)  ============================ */
#define UMBRAL_ON          0.35f             // al pasar este nivel, cierra
#define UMBRAL_OFF         0.20f             // al bajar de este nivel, abre
#define MUESTRAS_CIERRE    3                 // muestras seguidas sobre UMBRAL_ON (3 = 30 ms)
#define MUESTRAS_APERTURA  2                 // muestras seguidas bajo UMBRAL_OFF (2 = 20 ms)
#define CERRADO_MIN_MS     150               // tiempo minimo cerrado (0 = sin minimo)

#endif  // USAR_MANO_EMG

/* ============================  Saludo (valores por defecto)  ============================ */
#define SALUDO_CODO_DEF      90.0f
#define SALUDO_AMP_DEF       30.0f
#define SALUDO_HZ_DEF        1.0f

/* =========== Coordinador MQTT / sensores / mando manual ===========
 * PARO por defecto: las tareas de lectura arrancan, pero los objetivos
 * de movimiento no se actualizan hasta recibir un reanudar valido.
 * El paro por software NO sustituye un interruptor de corte fisico.
 */
typedef enum { MODE_MIO=0, MODE_ESPEJO=1, MODE_MANUAL=2, MODE_SALUDO=3 } control_mode_t;
static volatile control_mode_t s_mode = MODE_MIO;
static volatile bool s_paro = true;
static volatile bool s_hw_ready = false;
static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;
/* Codo, muneca, dedos, indice, pulgar */
static float s_manual[5] = {0};
static float s_actual[5] = {0};
static float s_ref_roll=0, s_ref_pitch=0, s_brazo_roll=0, s_brazo_pitch=0;
static float s_rel_roll=0, s_rel_pitch=0, s_emg_pct=0;
static int s_emg_mv=0;
static uint64_t s_saludo_inicio_us=0;
/* Parametros ajustables desde la interfaz y persistidos en NVS. Los valores
 * por defecto son EXACTAMENTE las constantes usadas en el prototipo. */
static volatile float s_umbral_on = UMBRAL_ON;
static volatile float s_umbral_off = UMBRAL_OFF;
static volatile uint32_t s_cerrado_min_ms = CERRADO_MIN_MS;
static volatile float s_saludo_codo = SALUDO_CODO_DEF;
static volatile float s_saludo_amp = SALUDO_AMP_DEF;
static volatile float s_saludo_hz = SALUDO_HZ_DEF;
static TaskHandle_t s_tarea_sensores = NULL, s_tarea_emg = NULL;
static const char *mode_name(control_mode_t m) {
    switch(m) {case MODE_MANUAL:return "manual";case MODE_SALUDO:return "saludo";
               case MODE_ESPEJO:return "espejo";default:return "mioelectrico";}
}
static void actual_set(int idx,float deg) {
    portENTER_CRITICAL(&s_mux); s_actual[idx]=deg; portEXIT_CRITICAL(&s_mux);
}
/* ========================================================================= */
/*                          Rescate del bus I2C                               */
/* ========================================================================= */

// Si un MPU6050 quedó a medias de una transacción, puede retener SDA en bajo
// y colgar el arranque del driver. Esto manda 9 pulsos de reloj + STOP para liberarlo.
static void i2c_liberar_bus(void)
{
    const gpio_config_t io = {
        .pin_bit_mask = (1ULL << PIN_SDA) | (1ULL << PIN_SCL),
        .mode = GPIO_MODE_INPUT_OUTPUT_OD,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io);
    gpio_set_level(PIN_SDA, 1);
    gpio_set_level(PIN_SCL, 1);
    esp_rom_delay_us(50);
    printf("Antes del rescate:   SDA=%d SCL=%d (deben ser 1 y 1)\n",
           gpio_get_level(PIN_SDA), gpio_get_level(PIN_SCL));

    for (int i = 0; i < 9; i++) {                       // 9 pulsos de reloj
        gpio_set_level(PIN_SCL, 0); esp_rom_delay_us(10);
        gpio_set_level(PIN_SCL, 1); esp_rom_delay_us(10);
    }
    gpio_set_level(PIN_SDA, 0); esp_rom_delay_us(10);   // condición STOP
    gpio_set_level(PIN_SCL, 1); esp_rom_delay_us(10);
    gpio_set_level(PIN_SDA, 1); esp_rom_delay_us(50);

    printf("Despues del rescate: SDA=%d SCL=%d\n",
           gpio_get_level(PIN_SDA), gpio_get_level(PIN_SCL));

    gpio_reset_pin(PIN_SDA);
    gpio_reset_pin(PIN_SCL);
}

/* ========================================================================= */
/*                               MPU6050                                      */
/* ========================================================================= */

typedef struct {
    i2c_master_dev_handle_t dev;
    float gx_bias, gy_bias;     // °/s
    float roll, pitch;          // °
    uint32_t errores;
} imu_t;

static i2c_master_bus_handle_t g_bus;
static imu_t imu_ref, imu_mano;

static float wrap180(float a)
{
    while (a > 180.0f)  a -= 360.0f;
    while (a < -180.0f) a += 360.0f;
    return a;
}

static float limitar(float v, float lo, float hi)
{
    return (v < lo) ? lo : (v > hi) ? hi : v;
}

static esp_err_t mpu_escribir(i2c_master_dev_handle_t d, uint8_t reg, uint8_t val)
{
    uint8_t b[2] = { reg, val };
    return i2c_master_transmit(d, b, 2, 20);
}

static esp_err_t imu_iniciar(imu_t *s, uint8_t dir, const char *nombre)
{
    i2c_device_config_t cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address  = dir,
        .scl_speed_hz    = I2C_FREQ_HZ,
    };
    ESP_ERROR_CHECK(i2c_master_bus_add_device(g_bus, &cfg, &s->dev));

    uint8_t reg = 0x75, id = 0;
    esp_err_t e = i2c_master_transmit_receive(s->dev, &reg, 1, &id, 1, 50);
    if (e != ESP_OK) {
        printf("[%s] NO responde en 0x%02X. Revisa cableado y pin AD0.\n", nombre, dir);
        return e;
    }
    printf("[%s] 0x%02X responde, WHO_AM_I = 0x%02X %s\n", nombre, dir, id,
           (id == 0x68) ? "(OK)" : "(ojo: no es 0x68, podría ser un clon)");

    mpu_escribir(s->dev, 0x6B, 0x00);      // despertar (sale de sleep)
    vTaskDelay(pdMS_TO_TICKS(100));
    mpu_escribir(s->dev, 0x1A, 0x03);      // filtro pasa-bajas interno ~44 Hz
    mpu_escribir(s->dev, 0x1B, 0x08);      // giroscopio ±500 °/s  (65.5 LSB por °/s)
    mpu_escribir(s->dev, 0x1C, 0x00);      // acelerómetro ±2 g    (16384 LSB por g)
    return ESP_OK;
}

static esp_err_t imu_leer(imu_t *s, float *ax, float *ay, float *az, float *gx, float *gy)
{
    uint8_t reg = 0x3B, b[14];
    esp_err_t e = i2c_master_transmit_receive(s->dev, &reg, 1, b, 14, 20);
    if (e != ESP_OK) return e;

    int16_t r[7];
    for (int i = 0; i < 7; i++) r[i] = (int16_t)((b[2 * i] << 8) | b[2 * i + 1]);

    *ax = r[0] / 16384.0f;
    *ay = r[1] / 16384.0f;
    *az = r[2] / 16384.0f;
    // r[3] = temperatura (no se usa)
    *gx = r[4] / 65.5f;
    *gy = r[5] / 65.5f;
    return ESP_OK;
}

// Con el sensor quieto: mide el sesgo del giroscopio y el ángulo inicial
static void imu_calibrar(imu_t *s)
{
    float sgx = 0, sgy = 0, sax = 0, say = 0, saz = 0;
    int n = 0;
    for (int i = 0; i < 200; i++) {
        float ax, ay, az, gx, gy;
        if (imu_leer(s, &ax, &ay, &az, &gx, &gy) == ESP_OK) {
            sgx += gx; sgy += gy; sax += ax; say += ay; saz += az; n++;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    if (n == 0) return;
    s->gx_bias = sgx / n;
    s->gy_bias = sgy / n;
    float ax = sax / n, ay = say / n, az = saz / n;
    s->roll  = atan2f(ay, az) * RAD2DEG;
    s->pitch = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD2DEG;
}

// Filtro complementario: integra el giroscopio y corrige despacio con la gravedad
static void imu_actualizar(imu_t *s, float dt)
{
    float ax, ay, az, gx, gy;
    if (imu_leer(s, &ax, &ay, &az, &gx, &gy) != ESP_OK) {
        s->errores++;
        return;
    }
    gx -= s->gx_bias;
    gy -= s->gy_bias;

    s->roll  = wrap180(s->roll + gx * dt);
    s->pitch = s->pitch + gy * dt;

    float norma = sqrtf(ax * ax + ay * ay + az * az);
    if (fabsf(norma - 1.0f) < TOL_GRAVEDAD) {      // sólo si el sensor mide "casi sólo gravedad"
        float roll_acc  = atan2f(ay, az) * RAD2DEG;
        float pitch_acc = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD2DEG;
        s->roll  += K_ACC * wrap180(roll_acc - s->roll);
        s->pitch += K_ACC * (pitch_acc - s->pitch);
    }
}

/* ========================================================================= */
/*                    Motor paso a paso (no bloqueante)                       */
/* ========================================================================= */
#if !MODO_SOLO_SENSORES

static const gpio_num_t pines[4] = { IN1, IN2, IN3, IN4 };

static const int secuencia[4][4] = {
    {1, 1, 0, 0},
    {0, 1, 1, 0},
    {0, 0, 1, 1},
    {1, 0, 0, 1}
};

static volatile int32_t g_pos = 0;        // posición actual (pasos), 0 = pose neutra
static volatile int32_t g_objetivo = 0;   // posición deseada (pasos), la escribe la tarea de sensores

static esp_timer_handle_t timer_paso;
static int fase = 0;
static int dir_prev = 0;
static uint32_t retardo_actual = RETARDO_INI_US;

static void configurar_pines(void)
{
    for (int i = 0; i < 4; i++) {
        gpio_reset_pin(pines[i]);
        gpio_set_direction(pines[i], GPIO_MODE_OUTPUT);
        gpio_set_level(pines[i], 0);
    }
}

static void aplicar_paso(int f)
{
    for (int i = 0; i < 4; i++) gpio_set_level(pines[i], secuencia[f][i]);
}

static void apagar_bobinas(void)
{
    for (int i = 0; i < 4; i++) gpio_set_level(pines[i], 0);
}

// Se ejecuta en cada paso. Da UN paso hacia g_objetivo y se reprograma con el retardo
// que corresponde (misma idea de rampa que tu código, pero sin bloquear nada).
static void paso_cb(void *arg)
{
    int32_t err = g_objetivo - g_pos;

    if (err == 0) {
#if SOLTAR_BOBINAS
        if (dir_prev != 0) apagar_bobinas();
#endif
        dir_prev = 0;
        retardo_actual = RETARDO_INI_US;
        esp_timer_start_once(timer_paso, SONDEO_US);
        return;
    }

    int dir = (err > 0) ? 1 : -1;
    if (dir != dir_prev) retardo_actual = RETARDO_INI_US;   // arranque o inversión: empieza lento
    dir_prev = dir;

    // Velocidad permitida según lo que falta (frenado antes de llegar)
    uint32_t falta = (uint32_t)abs(err);
    uint32_t permitido = RETARDO_MIN_US;
    if (falta < PASOS_RAMPA) {
        permitido = RETARDO_INI_US -
                    (RETARDO_INI_US - RETARDO_MIN_US) * falta / PASOS_RAMPA;
    }

    if (retardo_actual > permitido) {                        // acelerar gradualmente
        uint32_t menos = retardo_actual - permitido;
        retardo_actual -= (menos < ACEL_US) ? menos : ACEL_US;
    } else {                                                 // frenar
        retardo_actual = permitido;
    }

    fase = (fase + dir + 4) % 4;
    aplicar_paso(fase);
    g_pos += dir;

    esp_timer_start_once(timer_paso, retardo_actual);
}

#endif  // !MODO_SOLO_SENSORES

/* ========================================================================= */
/*        MANO con EMG: calibracion de contraccion y tarea de control         */
/* ========================================================================= */
#if USAR_MANO_EMG

static const char *TAG = "BRAZO";

static adc_oneshot_unit_handle_t adc_handle;
static adc_cali_handle_t cali_handle;
static int basal_mv = 0;
static int maximo_mv = 0;
static bool calibracion_valida = false;
static bool mano_cerrada = false;

/* ============================  Servos  ============================ */
static uint32_t grados_a_duty(int i, float grados)
{
    if (grados < 0.0f) grados = 0.0f;
    if (grados > 180.0f) grados = 180.0f;
    if (servos[i].invertido) grados = 180.0f - grados;
    float us = servos[i].us_min + (float)(servos[i].us_max - servos[i].us_min) * grados / 180.0f;
    return (uint32_t)(us * (float)(1 << SERVO_BITS) / (float)SERVO_PERIODO_US);
}

static void servo_escribir(int i, float grados)
{
    ESP_ERROR_CHECK(ledc_set_duty(SERVO_MODO, (ledc_channel_t)i, grados_a_duty(i, grados)));
    ESP_ERROR_CHECK(ledc_update_duty(SERVO_MODO, (ledc_channel_t)i));
    actual_set(i+2, grados);
}

// Salto directo de cada servo a su posicion final (sin rampa ni valores intermedios)
static void mano_cerrar(void)
{
    if (mano_cerrada) return;
    for (int i = 0; i < NUM_SERVOS; i++) {
        servo_escribir(i, servos[i].ang_cerrado);
        if (RETARDO_ENTRE_SERVOS_MS > 0 && i < NUM_SERVOS - 1)
            vTaskDelay(pdMS_TO_TICKS(RETARDO_ENTRE_SERVOS_MS));
    }
    mano_cerrada = true;
}

static void mano_abrir(void)
{
    if (!mano_cerrada) return;
    for (int i = 0; i < NUM_SERVOS; i++) {
        servo_escribir(i, servos[i].ang_abierto);
        if (RETARDO_ENTRE_SERVOS_MS > 0 && i < NUM_SERVOS - 1)
            vTaskDelay(pdMS_TO_TICKS(RETARDO_ENTRE_SERVOS_MS));
    }
    mano_cerrada = false;
}

/* ============================  Codo  ============================ */
static uint32_t codo_duty(float grados)
{
    if (grados < 0.0f) grados = 0.0f;
    if (grados > 180.0f) grados = 180.0f;
    float us = MG996R_US_MIN + (float)(MG996R_US_MAX - MG996R_US_MIN) * grados / 180.0f;
    return (uint32_t)(us * (float)(1 << SERVO_BITS) / (float)SERVO_PERIODO_US);
}

static void codo_escribir(float grados)
{
    ESP_ERROR_CHECK(ledc_set_duty(SERVO_MODO, (ledc_channel_t)CODO_CANAL_LEDC, codo_duty(grados)));
    ESP_ERROR_CHECK(ledc_update_duty(SERVO_MODO, (ledc_channel_t)CODO_CANAL_LEDC));
    actual_set(0, grados);
}

/* ============================  Hardware  ============================ */
static void emg_mano_iniciar_hw(void)
{
    // ADC1 en GPIO34 (EMG)
    adc_oneshot_unit_init_cfg_t unit_cfg = {
        .unit_id = ADC_UNIT_1,
        .ulp_mode = ADC_ULP_MODE_DISABLE,
    };
    ESP_ERROR_CHECK(adc_oneshot_new_unit(&unit_cfg, &adc_handle));

    adc_oneshot_chan_cfg_t canal_cfg = {
        .bitwidth = ADC_BITWIDTH_12,
        .atten = ADC_ATENUACION,
    };
    ESP_ERROR_CHECK(adc_oneshot_config_channel(adc_handle, ADC_CANAL, &canal_cfg));

#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    // ESP32-S3: el esquema disponible es curve fitting.
    adc_cali_curve_fitting_config_t cal_cfg = {
        .unit_id = ADC_UNIT_1,
        .chan = ADC_CANAL,
        .atten = ADC_ATENUACION,
        .bitwidth = ADC_BITWIDTH_12,
    };
    ESP_ERROR_CHECK(adc_cali_create_scheme_curve_fitting(&cal_cfg, &cali_handle));
#else
    // En ESP32, line fitting incluye una LUT para la region no lineal a 12 dB.
    adc_cali_line_fitting_config_t cal_cfg = {
        .unit_id = ADC_UNIT_1,
        .atten = ADC_ATENUACION,
        .bitwidth = ADC_BITWIDTH_12,
        .default_vref = 1100, // Respaldo si no hay datos eFuse de calibracion.
    };
    ESP_ERROR_CHECK(adc_cali_create_scheme_line_fitting(&cal_cfg, &cali_handle));
#endif

    // PWM de los servos: 50 Hz, 14 bits, un canal LEDC por servo.
    // Cada uno arranca directamente en su posicion abierta.
    ledc_timer_config_t timer = {
        .speed_mode = SERVO_MODO,
        .duty_resolution = SERVO_BITS,
        .timer_num = SERVO_TIMER,
        .freq_hz = SERVO_FREQ_HZ,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    ESP_ERROR_CHECK(ledc_timer_config(&timer));

    for (int i = 0; i < NUM_SERVOS; i++) {
        ledc_channel_config_t canal = {
            .gpio_num = servos[i].pin,
            .speed_mode = SERVO_MODO,
            .channel = (ledc_channel_t)i,
            .intr_type = LEDC_INTR_DISABLE,
            .timer_sel = SERVO_TIMER,
            .duty = grados_a_duty(i, servos[i].ang_abierto),
            .hpoint = 0,
        };
        ESP_ERROR_CHECK(ledc_channel_config(&canal));
    }
    mano_cerrada = false;

    // Codo: canal LEDC del servo, arranca en 0 grados (codo extendido)
    ledc_channel_config_t canal_codo = {
        .gpio_num = CODO_PIN,
        .speed_mode = SERVO_MODO,
        .channel = (ledc_channel_t)CODO_CANAL_LEDC,
        .intr_type = LEDC_INTR_DISABLE,
        .timer_sel = SERVO_TIMER,
        .duty = codo_duty(0.0f),
        .hpoint = 0,
    };
    ESP_ERROR_CHECK(ledc_channel_config(&canal_codo));
}

/* ============================  EMG  ============================ */
static int leer_emg_mv(void)
{
    int suma_raw = 0;
    for (int i = 0; i < LECTURAS_ADC; ++i) {
        int raw = 0;
        ESP_ERROR_CHECK(adc_oneshot_read(adc_handle, ADC_CANAL, &raw));
        suma_raw += raw;
    }

    int adc_mv = 0;
    ESP_ERROR_CHECK(adc_cali_raw_to_voltage(cali_handle, suma_raw / LECTURAS_ADC, &adc_mv));
    return (adc_mv * EMG_ESCALA_NUM) / EMG_ESCALA_DEN;
}

static bool calibrar_emg(void)
{
    mano_abrir();

    ESP_LOGI(TAG, "Preparate: la calibracion empieza en %d s", AVISO_MS / 1000);
    vTaskDelay(pdMS_TO_TICKS(AVISO_MS));

    ESP_LOGI(TAG, "CALIBRACION 1/2: RELAJA el musculo durante 2 s");
    int64_t suma = 0;
    for (int i = 0; i < REPOSO_MUESTRAS; ++i) {
        suma += leer_emg_mv();
        vTaskDelay(pdMS_TO_TICKS(EMG_PERIODO_MS));
    }
    int nuevo_basal = (int)(suma / REPOSO_MUESTRAS);

    ESP_LOGI(TAG, "CALIBRACION 2/2: haz FUERZA MAXIMA durante 5 s");
    float suavizado = (float)nuevo_basal;
    int nuevo_max = nuevo_basal;
    for (int i = 0; i < MAX_MUESTRAS; ++i) {
        int mv = leer_emg_mv();
        suavizado += FILTRO_ALPHA * ((float)mv - suavizado);
        if ((int)suavizado > nuevo_max) nuevo_max = (int)suavizado;
        vTaskDelay(pdMS_TO_TICKS(EMG_PERIODO_MS));
    }

    basal_mv = nuevo_basal;
    maximo_mv = nuevo_max;
    calibracion_valida = (maximo_mv - basal_mv >= RANGO_MINIMO_MV);
    ESP_LOGI(TAG, "Reposo=%d mV | Max=%d mV | Cierra>=%d mV | Abre<%d mV",
             basal_mv, maximo_mv,
             basal_mv + (int)(s_umbral_on * (maximo_mv - basal_mv)),
             basal_mv + (int)(s_umbral_off * (maximo_mv - basal_mv)));
    if (!calibracion_valida) {
        ESP_LOGW(TAG, "Rango insuficiente. Se repetira la calibracion automaticamente.");
    } else {
        ESP_LOGI(TAG, "Calibracion correcta. Relaja el musculo para empezar.");
    }
    return calibracion_valida;
}

// Devuelve el nivel entre 0.0 (reposo) y 1.0 (maximo calibrado)
static float nivel_normalizado(float mv)
{
    float rango = (float)(maximo_mv - basal_mv);
    if (rango <= 0.0f) return 0.0f;
    float p = (mv - (float)basal_mv) / rango;
    if (p < 0.0f) return 0.0f;
    if (p > 1.0f) return 1.0f;
    return p;
}


typedef enum {
    ESPERAR_REPOSO,   // tras calibrar: exige bajar de UMBRAL_OFF antes de armar
    ABIERTO,          // mano abierta, esperando que la envolvente pase UMBRAL_ON
    CERRADO           // mano cerrada mientras la envolvente siga sobre UMBRAL_OFF
} estado_t;

// Todo o nada: al pasar UMBRAL_ON los 3 servos saltan a su angulo maximo; se mantienen
// mientras la envolvente siga sobre UMBRAL_OFF y vuelven de una a su angulo minimo.
static void tarea_emg(void *arg)
{
    estado_t estado = ESPERAR_REPOSO;
    float emg_filtrada_mv = (float)basal_mv;
    int contador = 0;
    TickType_t t_cierre = 0;
    TickType_t ultimo_tick = xTaskGetTickCount();
    control_mode_t anterior = MODE_MIO;
    float ultimo_manual[3] = {-999, -999, -999};
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));   // vigilancia: el lazo debe seguir vivo
    for (;;) {
        esp_task_wdt_reset();
        int mv = leer_emg_mv();
        emg_filtrada_mv += FILTRO_ALPHA * ((float)mv - emg_filtrada_mv);
        float nivel = nivel_normalizado(emg_filtrada_mv);
        portENTER_CRITICAL(&s_mux);
        s_emg_mv=mv;
        s_emg_pct=nivel*100.0f;
        float man[3]={s_manual[2],s_manual[3],s_manual[4]};
        portEXIT_CRITICAL(&s_mux);
        control_mode_t modo=s_mode;
        if (modo!=anterior) {
            estado=ESPERAR_REPOSO;
            contador=0;
            for(int i=0;i<3;i++) ultimo_manual[i]=-999;
            if(anterior==MODE_MANUAL) mano_cerrada=true; // forzar apertura al regresar a EMG
            anterior=modo;
        }
        if (!s_paro) {
            if (modo==MODE_MANUAL) {
                for(int i=0;i<3;i++) {
                    if(fabsf(man[i]-ultimo_manual[i])>0.01f) {
                        servo_escribir(i,man[i]); ultimo_manual[i]=man[i];
                    }
                }
            } else if(modo==MODE_MIO) {
                switch (estado) {
                    case ESPERAR_REPOSO:
                        mano_abrir();
                        if(nivel<s_umbral_off) { estado=ABIERTO; contador=0; }
                        break;
                    case ABIERTO:
                        if(nivel>=s_umbral_on) {
                            if(++contador>=MUESTRAS_CIERRE) {
                                mano_cerrar();estado=CERRADO;contador=0;t_cierre=xTaskGetTickCount();
                            }
                        } else contador=0;
                        break;
                    case CERRADO:
                        if(nivel<s_umbral_off) {
                            bool tiempo=(xTaskGetTickCount()-t_cierre)>=pdMS_TO_TICKS(s_cerrado_min_ms);
                            if(++contador>=MUESTRAS_APERTURA && tiempo) {
                                mano_abrir();estado=ABIERTO;contador=0;
                            }
                        } else contador=0;
                        break;
                }
            } else {
                /* Espejo/saludo: no cerrar la mano involuntariamente por EMG. */
                mano_abrir();
            }
        }
        vTaskDelayUntil(&ultimo_tick,pdMS_TO_TICKS(EMG_PERIODO_MS));
    }
}

#endif  // USAR_MANO_EMG

/* ========================================================================= */
/*                  Tarea de sensores (giroscopios -> paso a paso)            */
/* ========================================================================= */

static float g_rel0 = 0.0f;     // offset de la pose neutra (lo fija la calibracion de giroscopios)
static float g_elev0 = 0.0f;    // pitch relativo en la pose neutra (brazo colgando) = 0 grados de elevacion

static void tarea_sensores(void *arg)
{
    TickType_t ultimo=xTaskGetTickCount();
    int64_t t_prev=esp_timer_get_time();
    float angulo=0.0f, elev_f=0.0f, codo_ang=0.0f;
    unsigned tick_log=0;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for(;;) {
        // Si el ciclo se atrasa (p. ej. un sensor desconectado), cede 1 tick
        // para no acaparar el Core 1. En operacion normal no cambia nada.
        if(xTaskDelayUntil(&ultimo,pdMS_TO_TICKS(PERIODO_MS))==pdFALSE) vTaskDelay(1);
        esp_task_wdt_reset();
        int64_t t=esp_timer_get_time();
        float dt=(float)(t-t_prev)/1e6f;
        t_prev=t;
        if(dt<=0 || dt>0.20f) dt=PERIODO_MS/1000.0f;
        imu_actualizar(&imu_ref,dt);
        imu_actualizar(&imu_mano,dt);
        float rel=wrap180(imu_mano.roll-imu_ref.roll-g_rel0);
        float elev=CODO_SENTIDO*(imu_mano.pitch-imu_ref.pitch-g_elev0);
        portENTER_CRITICAL(&s_mux);
        s_ref_roll=imu_ref.roll;s_ref_pitch=imu_ref.pitch;
        s_brazo_roll=imu_mano.roll;s_brazo_pitch=imu_mano.pitch;
        s_rel_roll=rel;s_rel_pitch=elev;
        float manual_codo=s_manual[0], manual_mun=s_manual[1];
        portEXIT_CRITICAL(&s_mux);
        if(fabsf(rel-angulo)>ZONA_MUERTA_DEG)angulo=rel;
        if(fabsf(elev-elev_f)>CODO_ZONA_MUERTA)elev_f=elev;
        float codo_obj=limitar((elev_f-CODO_ELEV_INICIO)/(CODO_ELEV_FIN-CODO_ELEV_INICIO),0,1)*CODO_SERVO_MAX;
        float mun_obj=limitar(angulo*ESCALA_BASE,-LIMITE_BASE_DEG,LIMITE_BASE_DEG);
        control_mode_t modo=s_mode;
        if(modo==MODE_MANUAL) { codo_obj=manual_codo;mun_obj=manual_mun; }
        else if(modo==MODE_SALUDO) {
            float elapsed=(float)(t-(int64_t)s_saludo_inicio_us)/1e6f;
            codo_obj=s_saludo_codo; mun_obj=s_saludo_amp*sinf(2.0f*3.14159265f*s_saludo_hz*elapsed);
        }
        if(s_paro || !s_hw_ready) {
#if !MODO_SOLO_SENSORES
            g_objetivo=g_pos;
#endif
        } else {
#if USAR_MANO_EMG
            float paso_max=CODO_VEL_MAX_DPS*dt;
            float dif=limitar(codo_obj-codo_ang,-paso_max,paso_max);
            if(fabsf(dif)>0.01f) {codo_ang+=dif;codo_escribir(codo_ang);}
#endif
#if !MODO_SOLO_SENSORES
            /* Limite ±90°, en pasos relativos al cero calibrado. */
            g_objetivo=(int32_t)lroundf(mun_obj*RELACION_ENGRANAJE*PASOS_VUELTA/360.0f)*SENTIDO;
#endif
        }
        if(++tick_log>=100) {
            tick_log=0;
            long pos_log=0;
#if !MODO_SOLO_SENSORES
            pos_log=(long)g_pos;
#endif
            ESP_LOGI("BRAZO", "modo=%s paro=%d rel=%.1f elev=%.1f codo=%.1f mun_obj=%.1f pos=%ld",
               mode_name(modo),(int)s_paro,(double)rel,(double)elev,(double)codo_ang,(double)mun_obj,pos_log);
        }
    }
}

/* API consumida por mqtt_lab.c; no toca los pines desde el callback MQTT. */
bool actuadores_listos(void) {return s_hw_ready && !MODO_SOLO_SENSORES;}
bool actuadores_en_paro(void) {return s_paro;}
const char *actuadores_modo(void) {return mode_name(s_mode);}
void actuadores_parar(void) {
    bool estaba_activo=!s_paro;
    s_paro=true;
#if !MODO_SOLO_SENSORES
    g_objetivo=g_pos;
#endif
    if(estaba_activo) registro_evento(EV_PARO,0);
}
bool actuadores_reanudar(void) {
    if(!actuadores_listos())return false;
    if(s_paro) registro_evento(EV_REANUDAR,0);
    s_paro=false;return true;
}
bool actuadores_cambiar_modo(const char *m) {
    if(!m||!s_hw_ready)return false;
    control_mode_t siguiente;
    if(strcmp(m,"mioelectrico")==0)siguiente=MODE_MIO;
    else if(strcmp(m,"espejo")==0)siguiente=MODE_ESPEJO;
    else if(strcmp(m,"manual")==0)siguiente=MODE_MANUAL;
    else if(strcmp(m,"saludo")==0)siguiente=MODE_SALUDO;
    else return false; // modo demo no esta calibrado para hardware
    if(siguiente==MODE_MANUAL && s_mode!=MODE_MANUAL) {
        portENTER_CRITICAL(&s_mux);
        for(int i=0;i<5;i++) s_manual[i]=s_actual[i];
#if !MODO_SOLO_SENSORES
        s_manual[1]=(float)g_pos*360.0f/(PASOS_VUELTA*RELACION_ENGRANAJE*SENTIDO);
#endif
        portEXIT_CRITICAL(&s_mux);
    }
    if(siguiente==MODE_SALUDO)s_saludo_inicio_us=(uint64_t)esp_timer_get_time();
    if(s_mode!=siguiente) registro_evento(EV_MODO,(int32_t)siguiente);
    s_mode=siguiente;return true;
}
bool actuadores_mover(const char *k,double grados) {
    if(!s_hw_ready||s_paro||s_mode!=MODE_MANUAL||!k||!isfinite(grados))return false;
    int idx=-1;float min=0,max=0;
    if(strcmp(k,"codo")==0) {idx=0;max=CODO_SERVO_MAX;}
    else if(strcmp(k,"muneca")==0) {idx=1;min=-LIMITE_BASE_DEG;max=LIMITE_BASE_DEG;}
    else if(strcmp(k,"dedos")==0) {idx=2;max=100;}
    else if(strcmp(k,"indice")==0) {idx=3;max=70;}
    else if(strcmp(k,"pulgar")==0) {idx=4;max=120;}
    if(idx<0 || grados<min || grados>max)return false;
    portENTER_CRITICAL(&s_mux);s_manual[idx]=(float)grados;portEXIT_CRITICAL(&s_mux);
    return true;
}
bool actuadores_patron(const char *name) {
    if(!s_hw_ready||s_paro||s_mode!=MODE_MANUAL||!name)return false;
    float d=0,i=0,p=0;
    if(strcmp(name,"puno")==0){d=100;i=70;p=120;}
    else if(strcmp(name,"pinza")==0){i=70;p=120;}
    else if(strcmp(name,"lateral")==0){d=100;i=70;}
    else if(strcmp(name,"senalar")==0){d=100;p=120;}
    else if(strcmp(name,"abrir")!=0)return false;
    portENTER_CRITICAL(&s_mux);
    s_manual[2]=d;s_manual[3]=i;s_manual[4]=p;
    portEXIT_CRITICAL(&s_mux);
    return true;
}
/* ---------- Parametros persistentes ---------- */
static void aplicar_config(const sami_config_t *c) {
    s_umbral_on=c->umbral_on_pct/100.0f;
    s_umbral_off=c->umbral_off_pct/100.0f;
    s_cerrado_min_ms=c->cerrado_min_ms;
    s_saludo_codo=c->saludo_codo;
    s_saludo_amp=c->saludo_amp;
    s_saludo_hz=c->saludo_hz;
}
void actuadores_config(sami_config_t *c) {
    if(!c)return;
    c->version=SAMI_CONFIG_VERSION;
    c->umbral_on_pct=s_umbral_on*100.0f;
    c->umbral_off_pct=s_umbral_off*100.0f;
    c->cerrado_min_ms=(uint16_t)s_cerrado_min_ms;
    c->saludo_codo=s_saludo_codo;
    c->saludo_amp=s_saludo_amp;
    c->saludo_hz=s_saludo_hz;
}
static bool en_rango(double v,double lo,double hi){return v>=lo-1e-4 && v<=hi+1e-4;}
static bool config_valida(const sami_config_t *c) {
    return c->version==SAMI_CONFIG_VERSION &&
           en_rango(c->umbral_on_pct,5,60) && en_rango(c->umbral_off_pct,3,50) &&
           c->umbral_off_pct < c->umbral_on_pct && c->cerrado_min_ms<=500 &&
           en_rango(c->saludo_codo,0,CODO_SERVO_MAX) && en_rango(c->saludo_amp,5,90) &&
           en_rango(c->saludo_hz,0.3,2.5);
}
bool actuadores_parametro(const char *k,double v) {
    if(!k||!isfinite(v))return false;
    sami_config_t c;
    actuadores_config(&c);
    if(strcmp(k,"UMBRAL_ON")==0)c.umbral_on_pct=(float)v;
    else if(strcmp(k,"UMBRAL_OFF")==0)c.umbral_off_pct=(float)v;
    else if(strcmp(k,"CERRADO_MIN_MS")==0){if(v<0||v>500)return false;c.cerrado_min_ms=(uint16_t)lround(v);}
    else if(strcmp(k,"SALUDO_CODO")==0)c.saludo_codo=(float)v;
    else if(strcmp(k,"SALUDO_AMP")==0)c.saludo_amp=(float)v;
    else if(strcmp(k,"SALUDO_HZ")==0)c.saludo_hz=(float)v;
    else return false;
    if(!config_valida(&c))return false;
    aplicar_config(&c);
    registro_guardar_config(&c);
    return true;
}
uint32_t actuadores_margen_pila_sensores(void) {
    return s_tarea_sensores?(uint32_t)uxTaskGetStackHighWaterMark(s_tarea_sensores):0;
}
uint32_t actuadores_margen_pila_emg(void) {
    return s_tarea_emg?(uint32_t)uxTaskGetStackHighWaterMark(s_tarea_emg):0;
}

void actuadores_snapshot(actuadores_snapshot_t *out) {
    if(!out)return;
    portENTER_CRITICAL(&s_mux);
    out->ref_roll=s_ref_roll;out->ref_pitch=s_ref_pitch;
    out->brazo_roll=s_brazo_roll;out->brazo_pitch=s_brazo_pitch;
    out->rel_roll=s_rel_roll;out->rel_pitch=s_rel_pitch;
    out->codo=s_actual[0];out->dedos=s_actual[2];out->indice=s_actual[3];out->pulgar=s_actual[4];
    out->emg_mv=s_emg_mv;out->emg_pct=s_emg_pct;
    portEXIT_CRITICAL(&s_mux);
#if !MODO_SOLO_SENSORES
    out->pasos=g_pos;out->objetivo=g_objetivo;
    out->muneca=(float)g_pos*360.0f/(PASOS_VUELTA*RELACION_ENGRANAJE*SENTIDO);
#else
    out->pasos=0;out->objetivo=0;out->muneca=0;
#endif
}

/* ========================================================================= */
/*                                 app_main                                   */
/* ========================================================================= */

esp_err_t actuadores_init(void)
{
    // Recupera de NVS los ajustes guardados antes del ultimo apagado (si son validos).
    sami_config_t guardada;
    if (registro_leer_config(&guardada) && config_valida(&guardada)) {
        aplicar_config(&guardada);
        ESP_LOGI("BRAZO", "Ajustes recuperados de NVS: cierre %.0f%%, apertura %.0f%%",
                 (double)guardada.umbral_on_pct, (double)guardada.umbral_off_pct);
    }

    // 0) Hardware de la mano (ADC del EMG + PWM de los servos). Los servos arrancan abiertos.
#if USAR_MANO_EMG
    emg_mano_iniciar_hw();
#endif

    // 1) Libera el bus por si un sensor quedo trabado reteniendo SDA
    i2c_liberar_bus();

    // 2) Crea el bus I2C
    i2c_master_bus_config_t bus_cfg = {
        .i2c_port          = I2C_NUM_0,
        .sda_io_num        = PIN_SDA,
        .scl_io_num        = PIN_SCL,
        .clk_source        = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    ESP_ERROR_CHECK(i2c_new_master_bus(&bus_cfg, &g_bus));

    // 3) Inicia los dos sensores
    if (imu_iniciar(&imu_ref, DIR_REF, "REF") != ESP_OK ||
        imu_iniciar(&imu_mano, DIR_MANO, "BRAZO") != ESP_OK) {
        printf("Falla al iniciar los sensores. Detenido.\n");
        return ESP_FAIL;
    }

    // 4) CALIBRACION DE LA CONTRACCION (EMG). Los giroscopios aun no se estan usando.
#if USAR_MANO_EMG
    while (!calibrar_emg()) {
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
#endif

    // 5) CALIBRACION DE LOS GIROSCOPIOS: brazo quieto en la pose neutra (esa pose = 0 grados)
    printf("Calibrando giroscopios... deja el brazo en la posicion neutra, SIN MOVER (4 s)\n");
    imu_calibrar(&imu_ref);
    imu_calibrar(&imu_mano);
    g_rel0 = wrap180(imu_mano.roll - imu_ref.roll);
    g_elev0 = imu_mano.pitch - imu_ref.pitch;
    printf("Giroscopios listos. Offset neutro = %.1f\n", g_rel0);
#if USAR_MANO_EMG
    registro_guardar_calibracion(basal_mv, maximo_mv, g_rel0, g_elev0);
#endif

    // 6) Motor paso a paso (arranca con objetivo 0)
#if !MODO_SOLO_SENSORES
    configurar_pines();
    const esp_timer_create_args_t args = {
        .callback = paso_cb,
        .name     = "paso",
    };
    ESP_ERROR_CHECK(esp_timer_create(&args, &timer_paso));
    ESP_ERROR_CHECK(esp_timer_start_once(timer_paso, SONDEO_US));
#endif

    // 7) El hardware ya esta calibrado. PARO sigue ACTIVO hasta reanudar.
    s_hw_ready=true;
    BaseType_t ok=xTaskCreatePinnedToCore(tarea_sensores,"sensores",6144,NULL,5,&s_tarea_sensores,NUCLEO_CONTROL);
#if USAR_MANO_EMG
    BaseType_t ok_emg=xTaskCreatePinnedToCore(tarea_emg,"emg_mano",4096,NULL,4,&s_tarea_emg,NUCLEO_CONTROL);
    if(ok!=pdPASS || ok_emg!=pdPASS){s_hw_ready=false;return ESP_ERR_NO_MEM;}
#else
    if(ok!=pdPASS){s_hw_ready=false;return ESP_ERR_NO_MEM;}
#endif
    ESP_LOGI("BRAZO","Sensores calibrados; actuadores listos, PARO INICIAL ACTIVO");
    return ESP_OK;
}