"""Puente local y validado HTTP ↔ MQTT para Samiultrón 3SE.

No controla actuadores por sí mismo. La ESP32 debe implementar las órdenes,
confirmaciones, límites y el PARO en el firmware real.
"""
import json
import os
import threading
import time
import uuid
from collections import deque

try:
    import paho.mqtt.client as mqtt
except ImportError:
    mqtt = None

JOINT_LIMITS = {
    "codo": (0, 135), "muneca": (-90, 90),
    "dedos": (0, 100), "indice": (0, 70), "pulgar": (0, 120)
}
MODES = {"mioelectrico", "espejo", "manual", "demo", "saludo"}
PATTERNS = {"puno", "pinza", "lateral", "senalar", "abrir"}
PARAM_RANGES = {
    "K_ACC": (0.01,0.05), "TOL_GRAVEDAD":(0.05,0.3), "ESCALA_BASE":(0.5,2),
    "LIMITE_BASE_DEG":(10,90),"ZONA_MUERTA_DEG":(0,5),"SENTIDO":(-1,1),
    "RETARDO_MIN_US":(1000,3000),"ACEL_US":(5,100),"PASOS_RAMPA":(50,400),
    "CODO_ANG_FLEXIONADO":(90,180),"CODO_INICIO_DEG":(0,30),
    "CODO_ENTRADA_MAX_DEG":(30,120),"CODO_ZONA_MUERTA_DEG":(0,5),
    "CODO_VEL_MAX_DPS":(30,300),"CODO_SENTIDO":(-1,1),
    "UMBRAL_ON":(5,60),"UMBRAL_OFF":(3,50),"FILTRO_ALPHA":(0.05,0.9),
    "CERRADO_MIN_MS":(0,500),"SALUDO_CODO":(0,180),"SALUDO_AMP":(5,90),
    "SALUDO_HZ":(0.3,2.5)
}


def finite_number(value):
    return type(value) in (int, float) and value == value and abs(value) < 1e9


def validate_command(body):
    if not isinstance(body, dict):
        raise ValueError("El comando debe ser un objeto")
    kind = body.get("cmd")
    value = body.get("val")
    simple = {"paro", "reanudar", "ping", "calibrar_imu", "calibrar_emg"}
    if kind in simple:
        return {"cmd": kind}
    if kind == "modo" and isinstance(value,str) and value in MODES:
        return {"cmd": kind, "val": value}
    if kind == "patron" and isinstance(value,str) and value in PATTERNS:
        return {"cmd": kind, "val": value}
    if kind in {"servo_manual", "parametro"} and isinstance(value, dict):
        k, v = value.get("k"), value.get("v")
        bounds = JOINT_LIMITS if kind == "servo_manual" else PARAM_RANGES
        if isinstance(k,str) and k in bounds and finite_number(v) and bounds[k][0] <= v <= bounds[k][1]:
            return {"cmd": kind, "val": {"k": k, "v": v}}
    if kind == "calibrar_codo" and isinstance(value, dict):
        a,b = value.get("a"),value.get("b")
        if finite_number(a) and finite_number(b) and -180 <= a <= 180 and -180 <= b <= 180:
            return {"cmd": kind, "val": {"a":a,"b":b}}
    if kind == "montaje" and isinstance(value, dict) and value.get("eje") in ("X","Y","Z"):
        return {"cmd":kind,"val":{"eje":value["eje"],"invCodo":value.get("invCodo") is True,"invMun":value.get("invMun") is True}}
    if kind == "calibrar_servo":
        if value == "sensores_ok":
            return {"cmd":kind,"val":value}
        if isinstance(value,dict) and isinstance(value.get("id"),str) and value.get("id") in JOINT_LIMITS:
            mi,ma=value.get("min"),value.get("max")
            if finite_number(mi) and finite_number(ma) and 0<=mi<ma<=180:
                return {"cmd":kind,"val":{"id":value["id"],"min":mi,"max":ma,"inv":value.get("inv") is True}}
    if kind == "probar_servo" and isinstance(value,str) and value in JOINT_LIMITS:
        return {"cmd":kind,"val":value}
    raise ValueError("Comando no autorizado o fuera de rango: " + str(kind)[:36])


class MQTTBridge:
    def __init__(self, env):
        self.enabled = env.get("MQTT_ENABLED", "0") == "1"
        self.host = env.get("MQTT_HOST", "127.0.0.1")
        self.port = int(env.get("MQTT_PORT", "1883"))
        self.user = env.get("MQTT_USER", "")
        self.password = env.get("MQTT_PASSWORD", "")
        # TLS opcional: MQTT_TLS_ENABLED=1 (puerto 8883 normalmente).
        self.tls_enabled = env.get("MQTT_TLS_ENABLED", "0") == "1"
        self.ca_cert = env.get("MQTT_CA_CERT", "")
        self.base = env.get("MQTT_TOPIC_BASE", "samiultron/3se").strip("/")
        self.base = self.base if self.base and all(c.isalnum() or c in '/_-' for c in self.base) else "samiultron/3se"
        self.lock = threading.Lock()
        self.connected = False
        self.last_seen = 0
        self.last_status = None
        self.last_ack = None
        self.latest = {}
        self.events = deque(maxlen=80)
        self.seq = 0
        self.client = None
        self.error = ''

    def start(self):
        if not self.enabled:
            self.error = 'Activa MQTT_ENABLED=1 en .env'
            return
        if mqtt is None:
            self.error = 'Falta paho-mqtt. Instala: py -m pip install -r requirements.txt'
            return
        try:
            client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id='samiultron-pc-' + uuid.uuid4().hex[:8])
            if self.user:
                client.username_pw_set(self.user, self.password)
            if self.tls_enabled:
                # Verifica cadena y nombre. Sin MQTT_CA_CERT usa las CA del sistema.
                ca = self.ca_cert
                if ca and not os.path.isabs(ca):
                    ca = os.path.join(os.path.dirname(os.path.abspath(__file__)), ca)
                client.tls_set(ca_certs=ca or None)
            if not self.user or not self.password:
                raise RuntimeError('Configura MQTT_USER y MQTT_PASSWORD en .env')
            client.on_connect = self._on_connect
            client.on_disconnect = self._on_disconnect
            client.on_message = self._on_message
            self.client = client
            client.connect_async(self.host, self.port, 30)
            client.loop_start()
        except Exception as e:
            self.error = str(e)[:160]

    def _on_connect(self, client, userdata, flags, reason_code, properties):
        ok = not reason_code.is_failure
        with self.lock:
            self.connected = ok
            self.error = '' if ok else 'Conexión MQTT rechazada: ' + str(reason_code)
        if ok:
            for topic in ('estado', 'telemetria', 'ack'):
                client.subscribe(f'{self.base}/{topic}', qos=1)

    def _on_disconnect(self, client, userdata, disconnect_flags, reason_code, properties):
        with self.lock:
            self.connected = False
            self.error = 'Broker desconectado'

    def _on_message(self, client, userdata, msg):
        if len(msg.payload) > 12000:
            return
        try:
            data = json.loads(msg.payload.decode('utf-8'))
            if not isinstance(data, dict):
                return
        except (ValueError, UnicodeDecodeError):
            return
        tail = msg.topic.rsplit('/', 1)[-1]
        with self.lock:
            # Las publicaciones retained de online no prueban que el ESP esté presente.
            if tail == 'estado' and data.get('online') is False:
                self.last_seen = 0
            elif tail in ('estado', 'telemetria') and not msg.retain:
                self.last_seen = time.monotonic()
            if tail == 'estado':
                self.last_status = data
            elif tail == 'ack':
                self.last_ack = data
            elif tail == 'telemetria':
                # Solo los tipos usados por applyMessage, sin ejecutar contenido remoto.
                if data.get('t') in ('estado','imu','actuadores','emg_env','evento'):
                    self.latest[data['t']] = data
                    self.seq += 1
                    self.events.append({'seq':self.seq,'data':data})

    def snapshot(self, since=0):
        with self.lock:
            online = self.connected and self.last_seen > 0 and time.monotonic()-self.last_seen < 9
            ready = bool(online and isinstance(self.last_status,dict) and self.last_status.get('actuators_ready') is True)
            return {
                'enabled':self.enabled,
                'broker_connected':self.connected,
                'esp_online':bool(online),
                'actuators_ready':ready,
                'broker_host':self.host,
                'broker_port':self.port,
                'topic_base':self.base,
                'last_status':self.last_status,
                'last_ack':self.last_ack,
                'seq':self.seq,
                'events':[x for x in self.events if x['seq'] > since][-25:],
                'error':self.error if not self.connected else ''
            }

    def publish(self, obj):
        command = validate_command(obj)
        with self.lock:
            if not self.connected or self.client is None:
                raise RuntimeError('Sin conexión con el broker MQTT')
            if command['cmd'] != 'paro' and (not self.last_seen or time.monotonic()-self.last_seen >= 9):
                raise RuntimeError('ESP32 sin telemetría reciente: orden bloqueada')
            if command['cmd'] not in ('paro','ping') and not (isinstance(self.last_status,dict) and self.last_status.get('actuators_ready') is True):
                raise RuntimeError('Firmware ESP32 en modo diagnóstico: actuadores no habilitados')
            client = self.client
        command['id'] = uuid.uuid4().hex[:12]
        command['ts'] = int(time.time()*1000)
        info = client.publish(self.base+'/comandos', json.dumps(command,ensure_ascii=False),qos=1,retain=False)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            raise RuntimeError('El broker rechazó la publicación MQTT')
        return {'queued':True,'id':command['id'],'detail':'Publicado hacia el broker; pendiente de confirmación física'}
