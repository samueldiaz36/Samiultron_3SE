/*
 * placa.h - Asignacion de pines segun el chip.
 * ESP32 clasico (DevKit V1): MISMOS pines del prototipo que ya funciona.
 * ESP32-S3: mapa propuesto (requiere recablear). Se activa solo con
 *   idf.py set-target esp32s3
 */
#pragma once
#include "sdkconfig.h"

#if CONFIG_IDF_TARGET_ESP32S3
#define PIN_SDA              GPIO_NUM_8
#define PIN_SCL              GPIO_NUM_9
#define IN1                  GPIO_NUM_4
#define IN2                  GPIO_NUM_5
#define IN3                  GPIO_NUM_6
#define IN4                  GPIO_NUM_7
#define PIN_SERVO_DEDOS      GPIO_NUM_15
#define PIN_SERVO_INDICE     GPIO_NUM_16
#define PIN_SERVO_PULGAR     GPIO_NUM_17
#define CODO_PIN             GPIO_NUM_18
#define ADC_CANAL            ADC_CHANNEL_0     /* GPIO1 = ADC1_CH0 */
#else
#define PIN_SDA              GPIO_NUM_21
#define PIN_SCL              GPIO_NUM_22
#define IN1                  GPIO_NUM_25
#define IN2                  GPIO_NUM_26
#define IN3                  GPIO_NUM_27
#define IN4                  GPIO_NUM_14
#define PIN_SERVO_DEDOS      GPIO_NUM_18
#define PIN_SERVO_INDICE     GPIO_NUM_19
#define PIN_SERVO_PULGAR     GPIO_NUM_23
#define CODO_PIN             GPIO_NUM_13
#define ADC_CANAL            ADC_CHANNEL_6     /* GPIO34 = ADC1_CH6 */
#endif

/* Boton BOOT de la tarjeta (ambos chips): PARO por interrupcion. Sin cableado extra. */
#define PIN_BOTON_PARO       GPIO_NUM_0

/* Reparto SMP: Core 0 (PRO_CPU) red; Core 1 (APP_CPU) sensado y control. */
#define NUCLEO_RED           0
#define NUCLEO_CONTROL       1
