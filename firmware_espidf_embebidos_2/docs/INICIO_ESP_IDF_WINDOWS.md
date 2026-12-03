# Compilación y carga en ESP-IDF 5.4+ (ESP32 clásico)

Para ejecutar **todo el sistema**, consulta `GUIA_EJECUCION_WINDOWS.md` en la raíz.

Tu código del brazo emplea `driver/i2c_master.h`, ADC oneshot y calibración moderna, por lo que hay que seleccionar **ESP-IDF 5.4 o posterior de la rama 5.x**, en lugar del 5.2.1 usado en el laboratorio de MQTT. Conservamos los módulos `main.c`, `wifi_sta.c/h`, `mqtt_lab.c/h` y `lab_credentials.h`, con el hardware en `actuadores.c/h`.

Desde una terminal de ESP-IDF en `firmware_espidf`:

```powershell
idf.py set-target esp32
idf.py build
idf.py -p COM4 flash monitor
```

Configura primero `main/lab_credentials.h` y Mosquitto. `COM4` es un ejemplo.

Al arrancar, la ESP32 ejecuta la **calibración EMG (si está habilitada) y la de los MPU6050 ANTES de conectarse a Wi-Fi/MQTT**. Si falla la EMG, repite hasta calibrarse. El **PARO software está activo inicialmente**. La interfaz debe recibir telemetría, y luego se autoriza por separado reanudar y seleccionar manual/mioeléctrico.

**No se ha compilado este proyecto con ESP-IDF en el entorno de entrega.** No energices motores hasta completar la prueba de seguridad, especialmente porque la inicialización PWM puede provocar movimiento al encender. Para pruebas sin motores corta la alimentación de potencia (mantén el circuito lógico correctamente alimentado) y utiliza un paro físico.
