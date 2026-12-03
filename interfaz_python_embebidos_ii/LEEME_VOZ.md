# SAMIULTRON · Asistente de voz para brazo robótico

Esta versión conserva la interfaz y su sistema de simulación, sensores y control existente, pero personaliza la sección **SAMIULTRON** (antes «Guía por voz»).

## Ejecutar en Windows con Microsoft Edge

1. Descomprime el ZIP en una carpeta (no lo abras directamente dentro del ZIP).
2. Abre la carpeta que contiene `index.html` en Visual Studio Code.
3. Abre **Terminal > Nueva terminal** y ejecuta `py -m http.server 8000`.
4. En **Microsoft Edge**, entra a `http://localhost:8000/#voz` y pulsa `Ctrl+F5` para refrescar los archivos.
5. Pulsa una sola vez el botón del micrófono y concede permiso si se solicita.
6. Di: **«Hola, Samiultron»**, **«Oye, Samiultron»**, **«Buenos días, Samiultron»**, **«Buenas noches, Samiultron»**, **«Qué tal, Samiultron»** o simplemente **«Samiultron»**. También acepta una transcripción separada como «Sami Ultrón».
7. Durante unos 20 segundos después de responder, puedes preguntar sin repetir el nombre. También acepta órdenes en una frase: «Samiultron, haz pinza».

No se activa con «Hola, robot» ni con el nombre mencionado en medio de una frase sin saludo.

## Voz de estilo tecnológico grave

La sección SAMIULTRON incorpora:

- **Voz disponible en Edge:** selector con las voces en español expuestas por el navegador; primero prioriza nombres masculinos conocidos cuando los encuentre.
- **Tono (gravedad):** valor inicial `0.65` (menos = más grave).
- **Velocidad:** valor inicial `0.86` (menos = más lento).
- **▶ Probar voz de Samiultron:** escucha una frase sin tener que esperar una pregunta.
- El nombre visible es **Samiultron**, pero se puede pronunciar como **«Sami Ultrón»** para mejorar la dicción del sintetizador.

**Importante:** `SpeechSynthesis` no proporciona una imitación exacta de la voz cinematográfica de Ultrón. El resultado depende de las voces realmente disponibles y algunas voces naturales pueden ignorar controles de tono. Para efectos metálicos o síntesis más cercana habría que integrar un sistema TTS con audio procesable y efectos específicos; no forma parte de este paquete. No se utiliza IA generativa ni se cobra una API de voz.

## Preguntas y comandos disponibles

- «¿Quién eres?» / «¿Cómo te llamas?» / «¿Qué puedes hacer?»
- «¿Qué es la electromiografía?» / «¿Qué es una ESP32?» / «¿Cómo funciona el brazo?» / «¿Qué es un sensor IMU?» / «¿Para qué sirve la calibración?»
- «Haz un puño» / «Haz pinza» / «Abre la mano» / «Pon el codo a 90 grados» / «Saluda»
- «Detente» solicita paro de software. La parada física debe existir de manera independiente.

Para incorporar preguntas, edita la matriz `PREGUNTAS` en `app.js`. Para nuevos comandos, modifica `vintent()` y agrega la acción correspondiente a `vmove()`.

## Comunicación y limitaciones

- **Simulación:** las órdenes solo cambian el estado y el gemelo digital.
- **Hardware:** se usa el enlace **WebSocket** que ya tenía la interfaz; no se agregó MQTT todavía. El firmware debe aplicar límites, validar órdenes y confirmar su ejecución.
- La escucha continua está sujeta a las políticas del navegador y al servicio externo de reconocimiento que pueda utilizar Edge. No hay garantía de escucha permanente ni de uso sin internet.
- No se usa ninguna API de IA de pago. Puede haber tráfico del navegador hacia servicios de reconocimiento/voz según la voz elegida.
- Si Edge no transcribe, usa `diagnostico_microfono.html` para el audio y `diagnostico_voz.html` para el servicio de reconocimiento.

## Validaciones automatizadas

Desde la carpeta del proyecto y con Node.js disponible:

```powershell
node --check app.js
node test_voz.js
node test_integracion_voz.js
```

Las pruebas de lógica son automatizadas con eventos simulados; los permisos, micrófono, voces y movimiento físico real deben verificarse en Edge y en el hardware.
