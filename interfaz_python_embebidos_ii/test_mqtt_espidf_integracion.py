"""Pruebas locales del contrato de estados que envía el ESP-IDF, sin hardware."""
import json
import time
import unittest
from types import SimpleNamespace
from mqtt_bridge import MQTTBridge

class ProtocoloESP32(unittest.TestCase):
    def test_heartbeat_actuadores_bloqueados(self):
        b = MQTTBridge({'MQTT_ENABLED':'1', 'MQTT_TOPIC_BASE':'samiultron/3se'})
        b.connected=True
        msg=SimpleNamespace(topic='samiultron/3se/estado',retain=False,
            payload=json.dumps({'t':'estado','online':True,'actuators_ready':False,'paro':True}).encode())
        b._on_message(None,None,msg)
        st=b.snapshot()
        self.assertTrue(st['esp_online'])
        self.assertFalse(st['actuators_ready'])
        self.assertTrue(st['last_status']['paro'])
        with self.assertRaises(RuntimeError):
            b.publish({'cmd':'servo_manual','val':{'k':'codo','v':45}})

    def test_lwt_baja_la_presencia(self):
        b=MQTTBridge({'MQTT_ENABLED':'1'})
        b.connected=True
        b.last_seen=time.monotonic()
        m=SimpleNamespace(topic='samiultron/3se/estado', retain=True,
            payload=b'{"t":"estado","online":false,"actuators_ready":false}')
        b._on_message(None,None,m)
        self.assertFalse(b.snapshot()['esp_online'])

    def test_ack_recibido(self):
        b=MQTTBridge({'MQTT_ENABLED':'1'})
        m=SimpleNamespace(topic='samiultron/3se/ack',retain=False,
            payload=b'{"id":"p1","cmd":"ping","ok":true,"message":"ESP-IDF activo"}')
        b._on_message(None,None,m)
        self.assertTrue(b.snapshot()['last_ack']['ok'])

if __name__=='__main__':
    unittest.main()
