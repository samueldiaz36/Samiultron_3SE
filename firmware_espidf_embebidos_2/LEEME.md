# Samiultrón 3SE - firmware ESP-IDF 6.1.1

Este firmware parte del que ya funciona. Las constantes, pines (ESP32 clásico),
calibración, histéresis EMG, mapeo de codo y muñeca, modos, tópicos MQTT y PARO
inicial son los mismos.

**Estado de la verificación:** el código pasó una revisión de sintaxis y tipos
contra las cabeceras de ESP-IDF 6.1 para ESP32 y ESP32-S3 en un PC. **No se ha
compilado con la cadena de herramientas de Espressif ni probado en hardware.**
Guarda tu proyecto actual como respaldo antes de grabar.

## 1. Compilar y grabar

1. Copia tu `lab_credentials.h` actual a `main/` (sirve sin cambios).
2. En la terminal de ESP-IDF, dentro de esta carpeta:

```
idf.py set-target esp32
idf.py build
idf.py -p COMx flash monitor
```

Cambian la tabla de particiones (`partitions.csv`, aplicación de 2 MB) y el tamaño
de flash (4 MB). No reutilices el `sdkconfig` antiguo.

3. La calibración es igual que antes (EMG y luego giroscopios). Al conectarse,
   el monitor muestra `panel web: http://IP/`.

## 2. Qué se agregó

| Requisito | Dónde |
|---|---|
| Tareas fijadas: Core 1 control, Core 0 red | `placa.h`, `actuadores.c`, `main.c`, `sdkconfig.defaults` |
| ISR en IRAM que delega en una tarea | `boton_paro.c` (botón BOOT = PARO) |
| Cola y mutex entre núcleos | `registro.c` |
| Persistencia NVS (ajustes, bitácora, arranques, calibración) | `registro.c` |
| Wi-Fi asíncrono con reconexión indefinida | `wifi_sta.c` |
| Panel web en la ESP32 | `panel_http.c`, `web/panel.html` |
| MQTT con TLS y verificación de certificado | `mqtt_lab.c`, `tools/generar_certificados.py` |
| Watchdog de tareas y márgenes de pila | `actuadores.c`, `main.c` |

Diferencias de comportamiento respecto a la versión anterior:

- Si el Wi-Fi no está disponible o se cae, ya no se rinde: sigue reintentando (en PARO).
- Si fallan los sensores, la red y el panel arrancan para diagnosticar; los actuadores quedan bloqueados.
- Los deslizadores de umbral de cierre y apertura, tiempo mínimo cerrada, codo,
  amplitud y frecuencia del saludo ahora sí llegan a la ESP32 y se guardan
  (2 s después del último cambio). Sin tocarlos, los valores son los de siempre.
- Si una tarea de control se bloquea, la ESP32 se reinicia (arranca en PARO y recalibra).

El pulso del motor paso a paso sigue en la tarea de `esp_timer` (Core 0), como
antes. Moverla al Core 1 es una opción experimental de ESP-IDF y no se activó.

## 3. MQTT con TLS (para la rúbrica)

Sin tocar nada, MQTT funciona como antes (puerto 1883, sin cifrar). Para cifrarlo:

1. `py -m pip install cryptography`
2. `py tools/generar_certificados.py IP_DE_TU_PC`
3. En `main/lab_credentials.h`: `#define LAB_MQTT_BROKER_TLS_URI "mqtts://IP_DE_TU_PC:8883"`
4. `idf.py reconfigure build`, y graba.
5. Broker, desde esta carpeta: `mosquitto -c broker_setup/mosquitto_mqtt_tls.conf -v`
   (usa el mismo `broker_setup/passwords.txt`; abre el puerto 8883 en el firewall).
6. En `interfaz_python/.env`: `MQTT_PORT=8883`, `MQTT_TLS_ENABLED=1`,
   `MQTT_CA_CERT=../firmware_espidf/broker_setup/certs/ca.crt`

La rúbrica habla de telemetría **en la nube**. Si el docente no acepta un broker
en tu PC, usa uno en la nube con TLS: pon su dirección `mqtts://` y usuario en
`lab_credentials.h`, borra `main/certs/ca.crt`, ejecuta `idf.py reconfigure build`,
y en `.env` usa su host con `MQTT_TLS_ENABLED=1` y `MQTT_CA_CERT=` vacío.

La validación comprueba la cadena y el nombre del certificado; con la configuración
por defecto de ESP-IDF no comprueba las fechas de vigencia.

## 4. ESP32-S3

La materia pide ESP32-S3. `idf.py set-target esp32s3` compila con este mapa
(hay que recablear):

| Señal | ESP32 clásico | ESP32-S3 |
|---|---|---|
| I2C SDA / SCL | 21 / 22 | 8 / 9 |
| Paso a paso IN1-IN4 | 25, 26, 27, 14 | 4, 5, 6, 7 |
| Servos dedos / índice / pulgar / codo | 18 / 19 / 23 / 13 | 15 / 16 / 17 / 18 |
| EMG | GPIO34 | GPIO1 |
| Botón de PARO | BOOT (GPIO0) | BOOT (GPIO0) |

## 5. Pruebas en hardware (anota resultados en EVIDENCIAS.md)

1. Arranca en PARO y calibra como antes.
2. Cada modo (mioeléctrico, espejo, manual, saludo) se mueve igual que antes.
3. Botón BOOT con el brazo activo: se detiene.
4. Apaga el router o punto de acceso: PARO; al volver, reconecta solo.
5. Cambia el umbral de cierre, espera 3 s, corta la energía: al volver se conserva.
6. Abre el panel `http://IP/` desde el celular y pulsa PARO.
