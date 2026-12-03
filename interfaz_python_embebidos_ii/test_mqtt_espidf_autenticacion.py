import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
FW = ROOT / 'firmware_espidf'

class TestAuthenticatedMQTT(unittest.TestCase):
    def test_config_blocks_anonymous_and_has_acl(self):
        s=(FW/'broker_setup/mosquitto_mqtt_auth.conf').read_text()
        self.assertIn('allow_anonymous false',s)
        self.assertIn('password_file broker_setup/passwords.txt',s)
        self.assertIn('acl_file broker_setup/acl.conf',s)
    def test_roles_are_separate(self):
        s=(FW/'broker_setup/acl.conf').read_text()
        self.assertIn('user samiultron_pc',s)
        self.assertIn('user samiultron_esp32',s)
        self.assertIn('topic write samiultron/3se/comandos',s)
        self.assertIn('topic read samiultron/3se/comandos',s)
    def test_firmware_mqtt_credentials(self):
        s=(FW/'main/mqtt_lab.c').read_text()
        self.assertIn('cfg.credentials.username = LAB_MQTT_USER;',s)
        self.assertIn('cfg.credentials.authentication.password = LAB_MQTT_PASSWORD;',s)
        self.assertIn('LAB_MQTT_BROKER_PLAIN_URI',s)
        # TLS opcional: siempre verificando el certificado.
        self.assertIn('cfg.broker.verification.certificate',s)
        self.assertIn('crt_bundle_attach = esp_crt_bundle_attach',s)
        self.assertNotIn('skip_cert_common_name_check',s)
    def test_no_secrets_in_release(self):
        self.assertFalse((FW/'broker_setup/passwords.txt').exists())
        self.assertFalse((ROOT/'interfaz_python/.env').exists())
        self.assertIn('broker_setup/passwords.txt',(FW/'.gitignore').read_text())

if __name__ == '__main__': unittest.main()
