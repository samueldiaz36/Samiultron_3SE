# SAMIULTRÓN 3SE — GUÍA PARA ARRANCAR TODO EL SISTEMA EN WINDOWS

**Arquitectura:** Edge (voz/visualización) → Python `server.py` (Gemini, ElevenLabs, MQTT) → Mosquitto 1883 autenticado → ESP32 ESP-IDF 5.4+ (sensores/actuadores). Todos los comandos motores son validados en Python y en la ESP32. Las API nunca reciben las contraseñas MQTT.

## Qué contiene

- `interfaz_python/`: mantiene `index.html`, `style.css`, `app.js`, `server.py`, `mqtt_bridge.py`, `requirements.txt` y `.env.example`. **Tu `.env` privado anterior NO viene en el ZIP**; conserva tus claves existentes.
- `firmware_espidf/`: `main.c` orquesta, `wifi_sta.c/h` conecta Wi-Fi, `mqtt_lab.c/h` gestiona MQTT y `actuadores.c/h` contiene tu código original de ESP32 (MPU6050, EMG, PWM, paso a paso) adaptado para modos por MQTT. El original también está en `original_usuario/`.
- `firmware_espidf/broker_setup/`: Mosquitto con usuarios y control de permisos sobre tópicos (ACL).

**Requisitos:** Windows, VS Code + extensión ESP-IDF **5.4 o 5.4.x** (no 5.2), Python 3, Microsoft Edge, Mosquitto y una ESP32 clásica (ESP32-WROOM, no S3/C3 sin adaptar). ESP32 y PC en la misma LAN 2.4 GHz (PC también puede estar por Ethernet en la misma red). Todo el hardware y fuentes de alimentación deben respetar masas comunes y especificaciones de corriente.

## 0 — Preparar hardware SIN alimentación de motores

**¡Importante!** El código inicializa PWM de servos al arrancar, aunque el PARO software esté activo. Eso podría producir un pequeño movimiento al conectar alimentación. Para las primeras pruebas deja sin tensión los motores (servos + 28BYJ-48), verifica los sensores y ten a mano un corte físico de alimentación. Evita mantener las personas dentro del recorrido del brazo. Para probar EMG necesitarás alimentar y calibrar el sensor. Nunca alimentes servos de potencia desde el pin 3V3 de la ESP32. Revisa que GND de fuentes y ESP32 estén conectados.

GPIO heredados del código adjunto:

| Elemento | GPIO |
| --- | --- |
| I²C SDA / SCL (MPU6050 0x68 referencia y 0x69 brazo) | 21 / 22 |
| ULN2003 IN1, IN2, IN3, IN4 para motor 28BYJ-48 | 25, 26, 27, 14 |
| Servos dedos SG90 / índice MG996R / pulgar SG90 / codo MG996R | 18 / 19 / 23 / 13 |
| EMG envolvente ADC1_CH6 | 34 |

El codo queda limitado por TU firmware original a **0–135°**; muñeca a **-90° a +90°**. El motor paso a paso trabaja por posición relativa sin sensor absoluto: **NO podemos confirmar el ángulo mecánico real** solo con el número de pasos.

## 1 — Encontrar IP del computador y preparar broker

En PowerShell ejecuta `ipconfig` y anota la **dirección IPv4** del adaptador de tu LAN (ejemplo ficticio `192.168.1.100`). Esa IP **NO es 127.0.0.1** para la ESP32. **No copies las IP antiguas del informe**.

Instala Mosquitto desde https://mosquitto.org/download/. Abre terminal PowerShell **en la carpeta `firmware_espidf/`**. Para crear dos usuarios:

```powershell
& "C:\Program Files\mosquitto\mosquitto_passwd.exe" -c "broker_setup\passwords.txt" samiultron_pc
& "C:\Program Files\mosquitto\mosquitto_passwd.exe" "broker_setup\passwords.txt" samiultron_esp32
```

Se solicita contraseña para ambos. Usa una **distinta para cada uno** y guárdala localmente. **No repitas `-c`** con el segundo usuario porque sobrescribe el archivo. Si el servicio `mosquitto` ya está ejecutándose en el puerto 1883, detén ese servicio antes de iniciar el broker manualmente (PowerShell de administrador: `Stop-Service mosquitto`).

En la misma carpeta `firmware_espidf/` ejecuta, y **deja abierta esta terminal**:

```powershell
& "C:\Program Files\mosquitto\mosquitto.exe" -c "broker_setup\mosquitto_mqtt_auth.conf" -v
```

Debe aparecer `Opening ipv4 listen socket on port 1883`. Si Windows muestra solicitud del firewall, autoriza en **redes privadas solamente** y limita el alcance a los dispositivos de tu LAN. No abras ni redirijas 1883 hacia internet: MQTT con usuario/clave **NO cifra las credenciales ni los comandos**.

## 2 — Configurar y programar ESP32 con ESP-IDF

En **`firmware_espidf/main/lab_credentials.h`** coloca TU SSID de 2.4 GHz, contraseña Wi-Fi, dirección IP del PC y la contraseña de **samiultron_esp32**:

```c
#define LAB_WIFI_SSID "TU_WIFI_2_4_GHZ"
#define LAB_WIFI_PASS "TU_PASSWORD_WIFI"
#define LAB_MQTT_BROKER_PLAIN_URI "mqtt://192.168.1.100:1883"
#define LAB_MQTT_USER "samiultron_esp32"
#define LAB_MQTT_PASSWORD "PASSWORD_CREADO_PARA_ESP32"
```

Abre **solo** `firmware_espidf/` como proyecto en VS Code. Selecciona ESP-IDF 5.4.x y una ESP32 clásica. En el **ESP-IDF PowerShell** ejecuta:

```powershell
idf.py set-target esp32
idf.py build
idf.py -p COM4 flash monitor
```

`COM4` es **ejemplo**. Busca tu COM real en Administrador de dispositivos. Mantén la consola de monitoreo. **Este programa tarda en iniciar MQTT porque antes debe calibrar sensores**: EMG (aviso 3 s, reposo 2 s, contracción 5 s; si falla repite) y luego MPU6050 (aprox. 4 s). No muevas los IMU durante la calibración neutra. Si nunca llega a MQTT, revisa el monitor y calibración, no el broker.

En monitor debes ver `Calibracion correcta`, `Giroscopios listos`, conexión a Wi-Fi, y luego `MQTT conectado`. El estado inicial será **PARO ACTIVO**, aun con sensores calibrados. Esto es intencionado.

## 3 — Configurar Gemini, ElevenLabs y puente MQTT en Python

Abre **otra terminal** en la carpeta `interfaz_python/`. Si tienes un `.env` antiguo funcional, **cópialo a esta nueva carpeta** para conservar Gemini y ElevenLabs. Si no, crea `.env` a partir de `.env.example`. En ambos casos verifica estas variables:

```dotenv
GEMINI_API_KEY=TU_CLAVE_GEMINI
ELEVENLABS_API_KEY=TU_CLAVE_ELEVENLABS
ELEVENLABS_VOICE_ID=TU_ID_DE_VOZ
MQTT_ENABLED=1
MQTT_HOST=127.0.0.1
MQTT_PORT=1883
MQTT_USER=samiultron_pc
MQTT_PASSWORD=PASSWORD_CREADO_PARA_PC
MQTT_TOPIC_BASE=samiultron/3se
```

`MQTT_HOST=127.0.0.1` es correcto en **Python**, porque el broker Mosquitto corre en el mismo PC. Es distinto de la IP que usa la ESP32.

Instala la dependencia del puente y arranca la interfaz:

```powershell
py -m pip install -r requirements.txt
py server.py
```

Deja la terminal abierta. En **Microsoft Edge**, abre **http://localhost:8000/#voz** (Ctrl+F5 tras actualizar). No abras `index.html` con doble clic y no uses `python -m http.server` en lugar de `server.py`, porque se perderían las rutas de Gemini, ElevenLabs y MQTT.

## 4 — Probar correctamente, en orden

1. En la sección Ajustes consulta la conexión **MQTT**. Primero `Broker conectado` y luego `ESP32 detectada` cuando lleguen los mensajes frescos.
2. Utiliza **Probar enlace MQTT** (ping). La ESP32 enviará un `ack` para `ping` al tópico de confirmaciones. Observa el registro y el monitor serie.
3. Mantén activa **Simulación** si todavía no conectaste la alimentación de motores. Verifica en pantalla las posiciones y sensores recibidos cuando estés en control real.
4. Para **habilitar control real**: prepara físicamente el brazo, comprueba topes y trayectorias, conecta alimentación de motores con corte físico disponible. Usa **Conectar control real** (Ajustes). Si los sensores están calibrados, el servidor indicará `actuators_ready: true` (solo significa firmware listo, **no prueba potencia ni posición física**).
5. El firmware arranca en **PARO**. Cuando estés seguro, usa **Reanudar**. Selecciona modo **Manual** y prueba movimientos pequeños (por ejemplo, codo 5°, muñeca 5°, abrir dedos). Mantén el brazo libre de obstáculos. Luego prueba voz: `Samiultrón, levanta el codo diez grados`. La respuesta verbal **no demuestra ejecución mecánica**: verifica telemetría y movimiento real.
6. Para el seguimiento natural de IMU + EMG, cambia a modo **Mioeléctrico**. `Espejo IMU` replica orientación de codo y muñeca, sin cierre EMG. `Saludo` ejecuta un gesto limitado; el modo **Demo** solo existe en simulación.
7. Prueba **PARO** (botón o tecla Escape) y comprueba que no se generen objetivos nuevos. El paro de software mantiene el PWM de servos en la última posición y NO equivale a desconectar potencia: usa siempre un paro físico para seguridad.

## 5 — Diagnóstico rápido

| Problema | Qué revisar |
| --- | --- |
| `ESP32 no responde` | `idf.py monitor`: ¿terminó calibraciones? ¿IP correcta? ¿Wi-Fi 2.4 GHz? ¿PC/ESP32 en misma LAN? ¿firewall? |
| `Not authorised` en Mosquitto | Revisa usuario y contraseñas, que no estén intercambiados y los dos usuarios estén en `passwords.txt` |
| `Puerto 1883 en uso` | Otro servicio Mosquitto; deténlo o cambia configuración (PC, Python y ESP32 deben coincidir) |
| `Paro activo` aunque haya MQTT | Es deliberado: `Reanudar` solo después de calibrar y comprobar entorno físico |
| `Firmware no listo` | EMG no alcanzó el rango mínimo o falló MPU6050; revisa cableado y serial |
| `Sin Gemini/ElevenLabs` | Revisa `.env`, cuenta/créditos y la terminal de `server.py` |
| Voice funciona solo en Edge | Usa Microsoft Edge para Web Speech API, como en las pruebas anteriores |
| `Movimiento rechazado` | Pon modo manual y reanuda; revisa límites codo 135° / muñeca ±90° |
| La muñeca da ángulo incorrecto | Es motor paso a paso abierto, sin encoder; verifica la pose cero, relación y sentido |

## Tópicos MQTT

| Tópico | Emisor → receptor | Contenido |
| --- | --- | --- |
| `samiultron/3se/comandos` | PC → ESP32 | `{"cmd":"servo_manual","val":{"k":"codo","v":10},"id":"..."}` |
| `samiultron/3se/estado` | ESP32 → PC | `online`, `paro`, `modo`, `actuators_ready`, Last Will |
| `samiultron/3se/telemetria` | ESP32 → PC | `estado`, `imu`, `emg_env`, `actuadores` |
| `samiultron/3se/ack` | ESP32 → PC | Confirmación/rechazo de la orden con `id` |

**Qué no está conectado:** botones de calibración dinámica, parámetros avanzados del panel y cambios de montaje no alteran todavía los valores compilados del firmware: la ESP32 responde con `Orden no implementada`. La calibración del código original se realiza en el arranque. Se conservan los botones de la interfaz, pero sus ajustes no deben interpretarse como aplicados en el hardware hasta implementarlos.

**Seguridad:** `allow_anonymous false` y las ACL protegen de clientes no autorizados en el broker, pero **no proporcionan cifrado**. Evita redes compartidas/públicas. No subas `.env`, `passwords.txt`, ni `lab_credentials.h` con secretos a GitHub. Para redes no confiables corresponde migrar a MQTTS/TLS.

**Verificación:** sintaxis de Python y JS y pruebas locales superadas. ESP-IDF **no está instalado en este entorno**, así que el firmware C **NO ha sido compilado ni flasheado aquí**; debes compilar en tu instalación ESP-IDF 5.4.x y validar el montaje real. Si aparece un error de compilación, comparte el log exacto de `idf.py build` (sin credenciales) para corregirlo.
