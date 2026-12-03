# Evidencias (completar con mediciones reales)

## Memoria
```
idf.py size
idf.py size-components
```

| Región | Usado | Disponible | % |
|---|---|---|---|
| IRAM | | | |
| DRAM | | | |
| Binario / partición de 2 MB | | | |

## Pilas y heap (monitor serie cada 30 s, o panel web)
| Tarea | Núcleo | Prioridad | Pila (B) | Margen libre (B) |
|---|---|---|---|---|
| sensores | 1 | 5 | 6144 | |
| emg_mano | 1 | 4 | 4096 | |
| boton_paro | 1 | 10 | 3072 | |
| registro | 0 | 2 | 4096 | |
| telemetria | 0 | 3 | 6144 | |
| httpd | 0 | por defecto | 6144 | |

## Pruebas de fallo
| Prueba | Resultado esperado | Resultado observado | Fecha / evidencia |
|---|---|---|---|
| Caída de Wi-Fi | PARO y reconexión sola | | |
| Caída del broker | PARO y reconexión | | |
| Corte de energía tras cambiar umbral | Ajuste conservado, arranque en PARO | | |
| Botón BOOT | PARO; latencia registrada | | |
| Certificado de otra CA | Conexión rechazada | | |
| Sensor IMU desconectado al arrancar | Actuadores bloqueados, panel disponible | | |

## JTAG
- ESP32-S3: USB-JTAG integrado. `idf.py openocd` en una terminal e `idf.py gdb` en otra.
- ESP32 clásico: requiere sonda externa (p. ej. ESP-Prog).
- Capturas sugeridas: `info threads` y un punto de parada en `tarea_sensores`.
