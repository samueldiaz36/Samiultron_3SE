# Samiultrón — versión 3SE

Se actualizaron las respuestas programadas. **Novedad:** modelo de lenguaje Gemini y voz ElevenLabs; ver `LEEME_IA.md`.

- Nombre: Samiultrón / El Samiultrón.
- Creadores: Samuel Diaz, Sebastian Salazar, Sofia Echeverry y Eliana Acevedo.
- El orden cambia en cada consulta consecutiva, pero siempre se mencionan los cuatro.
- Versión: 3SE.
- El saludo, «¿cómo te llamas?», «¿qué modelo eres?» y «¿qué versión eres?» ya reflejan los datos.
- Conserva los comandos de movimiento, el reconocimiento de voz y el modo simulación.

## Ejecutar (Windows)

Desde esta carpeta: `py server.py` (o doble clic en `iniciar_samiultron.bat`) y abrir en Edge `http://localhost:8000/#voz`. Pulsa `Ctrl+F5` para actualizar y activa el micrófono.

## Seguridad

Las pruebas automáticas no reemplazan la validación física. Los comandos al brazo conservan el enlace WebSocket; MQTT no está implementado todavía.
