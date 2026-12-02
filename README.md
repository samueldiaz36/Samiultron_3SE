Samiultrón 3SE

Brazo robótico controlado mediante señales musculares, sensores inerciales e inteligencia artificial

Descripción

Samiultrón 3SE es un proyecto de brazo robótico desarrollado con una ESP32, que integra sensores EMG y MPU6050 para interpretar señales musculares y movimientos del usuario.

El sistema cuenta con una interfaz web que permite monitorear los sensores, controlar los actuadores e interactuar mediante comandos de voz e inteligencia artificial.

Componentes principales

* ESP32 DevKit V1.
* 2 sensores MPU6050.
* Sensor EMG.
* 2 servomotores SG90.
* 2 servomotores MG996R.
* Motor paso a paso 28BYJ-48 con controlador ULN2003.

Tecnologías utilizadas

* ESP-IDF 6.1.1: desarrollo del firmware.
* Python: servidor local y procesamiento de solicitudes.
* HTML, CSS y JavaScript: desarrollo de la interfaz web.
* MQTT y Mosquitto: comunicación entre la ESP32 y el computador.
* Google Gemini: procesamiento de lenguaje natural.
* ElevenLabs: síntesis de voz.

Funcionamiento

El sistema integra diferentes modalidades de control:

* Control mioeléctrico: utiliza señales EMG para controlar la mano robótica.
* Control inercial: emplea sensores MPU6050 para detectar movimientos y orientar las articulaciones.
* Control manual: permite enviar instrucciones a los actuadores desde la interfaz.
* Interacción por voz: permite realizar consultas y enviar comandos mediante reconocimiento de voz e inteligencia artificial.

La comunicación entre la ESP32 y la interfaz se realiza mediante MQTT, permitiendo transmitir comandos, estados y datos de los sensores.


Ejecución

1. Compilar y cargar el firmware

Desde la carpeta firmware_espidf:

idf.py build
idf.py -p COM4 flash monitor

2. Iniciar el broker MQTT

Ejecutar Mosquitto con la configuración y las credenciales correspondientes al proyecto.

3. Ejecutar la interfaz

Desde la carpeta interfaz_python:

py -m pip install -r requirements.txt
py server.py

Acceder desde Microsoft Edge a:

http://localhost:8000

Nota: antes de ejecutar el sistema, es necesario configurar las credenciales de Wi-Fi, MQTT, Gemini y ElevenLabs.

Integrantes

* Samuel Díaz
* Sebastián Salazar

⸻

Samiultrón 3SE — Proyecto académico de robótica, sistemas embebidos e inteligencia artificial.