# Comandos de voz y límites en el brazo físico

La versión integrada de Samiultrón 3SE conserva activación por nombre y el chat de Gemini/ElevenLabs. Las órdenes de movimientos conocidas se validan localmente y se publican por MQTT cuando la simulación está desactivada.

**Límites del firmware real:** codo 0–135°, muñeca −90° a 90°, dedos 0–100°, índice 0–70°, pulgar 0–120°.

La ESP32 debe estar online, calibrada, sin paro y en modo `manual` para ejecutar movimientos individualizados; `mioelectrico` permite seguimiento natural de IMU/EMG. El firmware no implementa calibraciones dinámicas ni parámetros del panel de Ajustes.

Lee `../PROTOCOLO_MQTT_3SE.md` y `../GUIA_EJECUCION_WINDOWS.md`.
