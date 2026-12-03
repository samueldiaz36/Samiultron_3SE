# MQTT con usuario y contraseña — inicio de Mosquitto en Windows

Consulta `GUIA_EJECUCION_WINDOWS.md` para los pasos completos de compilación, Gemini, ElevenLabs, interfaz y pruebas.

Desde `firmware_espidf` en PowerShell, con Mosquitto instalado:

```powershell
& "C:\Program Files\mosquitto\mosquitto_passwd.exe" -c "broker_setup\passwords.txt" samiultron_pc
& "C:\Program Files\mosquitto\mosquitto_passwd.exe" "broker_setup\passwords.txt" samiultron_esp32
& "C:\Program Files\mosquitto\mosquitto.exe" -c "broker_setup\mosquitto_mqtt_auth.conf" -v
```

La primera orden crea el archivo; la segunda **no** debe llevar `-c`. Se piden contraseñas distintas. La configuración usa `listener 1883`, `allow_anonymous false`, `password_file` y `acl_file`. No abras este puerto a internet: la contraseña se transmite sin TLS.

ESP32: Wi-Fi + `mqtt://IP_LOCAL_DEL_PC:1883`, usuario `samiultron_esp32`.
Python `.env`: `MQTT_HOST=127.0.0.1`, usuario `samiultron_pc`.

Asegúrate de que no haya otro servicio Mosquitto usando 1883. Si lo hay, puedes detenerlo desde PowerShell de administrador con `Stop-Service mosquitto` antes de iniciar la configuración local.
