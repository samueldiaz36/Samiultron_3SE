# Protocolo MQTT — brazo físico Samiultrón 3SE

Todos los mensajes son JSON, QoS 1, **comandos NO retenidos**. El puente Python agrega `id` único y `ts`. La ESP32 evita reejecutar `id` duplicados recientes y rechaza comandos retenidos.

| Tópico | Función |
| --- | --- |
| `samiultron/3se/comandos` | PC → ESP32 |
| `samiultron/3se/estado` | ESP32 → PC, nacimiento online y LWT offline |
| `samiultron/3se/telemetria` | ESP32 → PC: `t:estado`, `t:imu`, `t:emg_env`, `t:actuadores` |
| `samiultron/3se/ack` | ESP32 → PC: `{id,cmd,ok,message}` |

**Comandos implementados en hardware:**

- `{ "cmd":"ping", "id":"001" }` → `ack`.
- `{ "cmd":"paro", "id":"002" }` → detiene nuevos objetivos y deja PARO activo.
- `{ "cmd":"reanudar", "id":"003" }` → solo tras completar calibraciones. **Por seguridad esta orden debe darse manualmente tras revisar entorno.**
- `{ "cmd":"modo", "val":"manual", "id":"004" }` → `manual`, `mioelectrico`, `espejo` o `saludo`.
- `{ "cmd":"servo_manual", "val":{"k":"codo","v":10}, "id":"005" }` → solo modo manual y sin PARO.
- `{ "cmd":"patron", "val":"pinza", "id":"006" }` → en modo manual y sin PARO.

**Límites:** codo 0..135°, muñeca -90..90°, dedos 0..100°, índice 0..70°, pulgar 0..120°. La función `servo_manual` mueve el **objetivo de muñeca** en grados; físicamente se convierte a pasos del 28BYJ-48 + ULN2003 (no hay encoder, puede perder pasos). `modo:demo`, `parametro`, calibraciones remotas y configuraciones de montaje responden NACK hasta que se implementen con seguridad.

**Telemetría:** cada segundo se publican registros `estado`, `imu`, `actuadores` y `emg_env`. El objeto `actuadores` informa posiciones estimadas/objetivos, no lectura de encoder ni feedback de los servos. `actuators_ready:true` significa rutinas inicializadas y calibración terminada, **no significa que la fuente de motores esté encendida ni que una acción física terminó**.

**Control de modos:**

- `mioelectrico`: IMU de referencia y brazo controla codo/muñeca y EMG abre/cierra dedos.
- `espejo`: las IMU controlan codo/muñeca, mano abierta.
- `manual`: órdenes MQTT de codo, muñeca y dedos; toma las posiciones medidas/estimadas al entrar, para evitar saltos grandes.
- `saludo`: codo a ~90° y oscilación ±30° de muñeca mientras dure el modo; la interfaz vuelve al modo anterior tras unos 4 segundos.

**Seguridad:** PARO al arrancar y al perder el broker. Durante el PARO los servos se quedan en el último PWM y el paso a paso detiene nuevos pasos, **no es un corte físico de potencia**. Agrega botón de paro eléctrico y valida topes antes de probar con personas cerca. MQTT con usuario y contraseña sin TLS no cifra mensajes; red local privada exclusivamente.
