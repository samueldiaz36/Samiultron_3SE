# El Samiultrón 3SE: IA, voz y brazo robotico real por MQTT + ESP-IDF

- `GUIA_EJECUCION_WINDOWS.md`: instrucciones desde cero para poner en marcha Mosquitto, ESP32 y la interfaz con Gemini/ElevenLabs.
- `INICIO_MQTT_WINDOWS.md`: creación de usuarios del broker y arranque.
- `INICIO_ESP_IDF_WINDOWS.md`: firmware ESP-IDF 5.4+.
- `PROTOCOLO_MQTT_3SE.md`: comando, límites y telemetría.
- `firmware_espidf/original_usuario/brazo_original_espidf_5_4.c`: copia intacta del código original adjunto.
- `firmware_espidf/main/actuadores.c`: mismo hardware adaptado para modos manual/EMG/IMU, reportes MQTT y PARO inicial.
- `interfaz_python/`: página web + servidor Python Gemini, ElevenLabs y MQTT.

El fichero `.env` con tus claves de Gemini/ElevenLabs y `passwords.txt` no se distribuyen. NO se ha realizado compilación en ESP-IDF ni pruebas en ESP32 real en este entorno.
