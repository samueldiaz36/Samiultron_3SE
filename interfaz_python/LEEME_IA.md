> **Actualización MQTT/voz (30 nov 2026):** consulta primero `GUIA_MQTT_Y_VOZ.md`. Esta versión incorpora selector de voces ElevenLabs y conexión MQTT mediante `server.py`; las referencias a WebSocket de las notas anteriores son históricas.

# Samiultrón 3SE · Modelo de lenguaje (Gemini) y voz (ElevenLabs)

Samiultrón ahora puede **conversar libremente sobre sí mismo**: cómo funciona, sus sensores, sus creadores, su calibración y su **estado en vivo** (ángulo del codo, modo, señal EMG…).

## Cómo ejecutarlo (Windows)

1. Doble clic en `iniciar_samiultron.bat`, o desde esta carpeta: `py server.py`
2. Abrir en Edge: `http://localhost:8000/#voz` y pulsar `Ctrl+F5`.
3. Activar el micrófono y decir «Hola, Samiultrón». También puedes escribir en el chat.

> Ya **no** hay que usar `py -m http.server`: ese servidor no tiene el módulo de IA.
> Si se usa, todo sigue funcionando, pero solo con las respuestas programadas y la voz de Edge.

## Cómo funciona

```
Navegador (app.js) ──/api/chat──► server.py ──► Gemini
                  ──/api/tts───► server.py ──► ElevenLabs
```

- Las **claves** viven solo en `.env` y las usa `server.py`. El navegador nunca las ve, y el servidor no publica `.env` ni ningún archivo oculto.
- El servidor solo escucha en `127.0.0.1` (este equipo).
- Orden de prioridad al hablar con Samiultrón:
  1. **Órdenes de movimiento y PARO** → siguen siendo las reglas programadas (`vintent`/`vmove`), con sus límites y comprobaciones de seguridad. **El modelo de lenguaje no puede mover el brazo.**
  2. **Preguntas programadas** (nombre, creadores en orden aleatorio, versión…) → respuesta inmediata local.
  3. **Cualquier otra pregunta** → Gemini, con el conocimiento del proyecto y la telemetría actual.
- Si Gemini falla → aviso y continúa con los comandos. Si ElevenLabs falla → voz de Edge automáticamente.

## Personalizar el conocimiento

Edita `conocimiento_samiultron.md`. Se relee en cada pregunta (no hace falta reiniciar). Ahí están la personalidad, los datos técnicos y las reglas de seguridad.

## Configuración (`.env`)

| Variable | Uso |
| --- | --- |
| `GEMINI_API_KEY` | Clave de Google AI Studio |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` (≈1 s por respuesta; los modelos «flash» completos tardaban 30–60 s) |
| `GEMINI_FALLBACK_MODELS` | Modelos que se prueban si el principal está saturado |
| `ELEVENLABS_API_KEY` | Clave de ElevenLabs |
| `ELEVENLABS_VOICE_ID` | Voz elegida (Murdock) |
| `ELEVENLABS_FALLBACK_VOICE_ID` | Voz *premade* (Brian) usada si la principal no está permitida |
| `ELEVENLABS_MODEL` | `eleven_multilingual_v2` (mejor español) o `eleven_flash_v2_5` (más rápido) |

**Importante sobre la voz:** «Murdock» es una voz de la biblioteca de ElevenLabs. Con la cuenta **gratuita** ElevenLabs no permite usarla por API (error 402), así que el servidor usa automáticamente «Brian». Para usar Murdock hay que tener un plan de pago (Starter o superior); no hace falta cambiar código.

## Seguridad de las claves

- **No compartas** `.env` ni el archivo `SAMIULTRON API KEY.txt` (ni en ZIP, ni en GitHub, ni en Classroom). `.gitignore` ya excluye `.env`.
- Si alguna clave se compartió, regenérala en Google AI Studio / ElevenLabs y actualiza `.env`.
- Gemini y ElevenLabs reciben el texto de la conversación y el estado del brazo (ángulos, modo, % EMG). **No se envía** el ID del sujeto ni las sesiones grabadas. Aun así, no digas datos personales o de salud reales en el chat.

## Pruebas

```powershell
node --check app.js
node test_voz.js
node test_integracion_voz.js
node test_comandos_seguridad.js
py -m py_compile server.py
```
