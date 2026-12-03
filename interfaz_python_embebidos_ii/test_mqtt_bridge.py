import unittest
from mqtt_bridge import MQTTBridge, validate_command

class Commands(unittest.TestCase):
    def test_allowed(self):
        self.assertEqual(validate_command({'cmd':'servo_manual','val':{'k':'codo','v':45}})['val']['v'],45)
        self.assertEqual(validate_command({'cmd':'paro'}),{'cmd':'paro'})
        self.assertEqual(validate_command({'cmd':'patron','val':'pinza'})['val'],'pinza')
    def test_denied(self):
        bad = [
            {'cmd':'voz','val':'salto'},
            {'cmd':'servo_manual','val':{'k':'codo','v':181}},
            {'cmd':'servo_manual','val':{'k':'muneca','v':-91}},
            {'cmd':'servo_manual','val':{'k':'codo','v':'90'}},
            {'cmd':'servo_manual','val':{'k':'codo','v':True}},
            {'cmd':'servo_manual','val':{'k':'codo','v':float('nan')}},
            {'cmd':'modo','val':'saltar'},
            {'cmd':'parametro','val':{'k':'LIMITE_BASE_DEG','v':180}},
        ]
        for b in bad:
            with self.subTest(b=b), self.assertRaises(ValueError):validate_command(b)
    def test_disabled_and_status(self):
        bridge=MQTTBridge({'MQTT_ENABLED':'0'})
        bridge.start()
        self.assertFalse(bridge.snapshot()['esp_online'])
        self.assertFalse(bridge.snapshot()['actuators_ready'])
        with self.assertRaises(RuntimeError):bridge.publish({'cmd':'servo_manual','val':{'k':'codo','v':45}})

if __name__ == '__main__':unittest.main()
