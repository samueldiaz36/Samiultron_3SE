#!/usr/bin/env python3
"""Servidor local de Samiultrón 3SE.

Sirve la interfaz (index.html, app.js, style.css) y actúa como intermediario
seguro con Gemini (modelo de lenguaje) y ElevenLabs (voz). Las claves se leen
del archivo .env y NUNCA se envían al navegador.

Uso (desde esta carpeta):   py server.py
Luego abrir en Edge:        http://localhost:8000/#voz

Solo usa la biblioteca estándar de Python 3.8+ (no hay que instalar nada).
"""
import json
import re
import time
from mqtt_bridge import MQTTBridge
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
HOST = os.environ.get("SAMI_HOST", "127.0.0.1")  # solo este equipo: las claves no quedan expuestas en la red
PORT = int(os.environ.get("SAMI_PORT", "8000"))
KNOWLEDGE_FILE = os.path.join(BASE, "conocimiento_samiultron.md")

MAX_HISTORY = 16       # mensajes de conversación que se envían a Gemini
MAX_MSG_CHARS = 1500   # longitud máxima de cada mensaje
MAX_TTS_CHARS = 900    # protege los créditos de ElevenLabs
TIMEOUT_S = 30
CHAT_TIMEOUT_S = 15    # por modelo: en una conversación por voz no se puede esperar más


def load_env():
    """Lee .env (CLAVE=valor). Las variables de entorno del sistema tienen prioridad."""
    env = {}
    path = os.path.join(BASE, ".env")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    for k in ("GEMINI_API_KEY", "GEMINI_MODEL", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID",
              "ELEVENLABS_FALLBACK_VOICE_ID", "ELEVENLABS_MODEL", "GEMINI_FALLBACK_MODELS",
              "MQTT_ENABLED", "MQTT_HOST", "MQTT_PORT", "MQTT_USER", "MQTT_PASSWORD", "MQTT_TOPIC_BASE",
              "MQTT_TLS_ENABLED", "MQTT_CA_CERT", "MQTT_CLIENT_CERT", "MQTT_CLIENT_KEY"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    env.setdefault("GEMINI_MODEL", "gemini-flash-lite-latest")  # rápido: importante para conversar por voz
    env.setdefault("ELEVENLABS_MODEL", "eleven_multilingual_v2")
    return env


ENV = load_env()
BRIDGE = MQTTBridge(ENV)
VOICE_CACHE = {"at":0,"voices":[]}


def knowledge():
    """Se relee en cada consulta: los alumnos pueden editar el archivo sin reiniciar el servidor."""
    try:
        with open(KNOWLEDGE_FILE, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return "Eres Samiultrón, el asistente de voz de un prototipo académico de brazo robótico mioeléctrico."


def build_system_prompt(state):
    prompt = knowledge()
    if isinstance(state, dict) and state:
        prompt += (
            "\n\n## Estado en vivo del brazo (telemetría de la interfaz en este momento)\n"
            "Usa estos datos solo si te preguntan por tu estado actual. No los inventes ni los recites si no hace falta.\n"
            + json.dumps(state, ensure_ascii=False, indent=1)[:3000]
        )
    return prompt


def http_json(url, payload, headers, timeout=TIMEOUT_S):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"Content-Type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers.get("Content-Type", "")


def api_error_text(e):
    try:
        body = e.read().decode("utf-8", "replace")
        j = json.loads(body)
        err = j.get("error") or j.get("detail") or j
        if isinstance(err, dict):
            return str(err.get("message") or err.get("status") or err)[:300]
        return str(err)[:300]
    except Exception:
        return str(e)[:300]


def gemini_chat(messages, state):
    key = ENV.get("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("Falta GEMINI_API_KEY en .env")
    contents = []
    for m in messages[-MAX_HISTORY:]:
        if not isinstance(m, dict):
            continue
        text = str(m.get("text", "")).strip()[:MAX_MSG_CHARS]
        if not text:
            continue
        role = "model" if m.get("role") in ("model", "assistant", "a") else "user"
        if contents and contents[-1]["role"] == role:  # Gemini exige alternar turnos
            contents[-1]["parts"][0]["text"] += "\n" + text
        else:
            contents.append({"role": role, "parts": [{"text": text}]})
    while contents and contents[0]["role"] != "user":
        contents.pop(0)
    if not contents:
        raise ValueError("No hay mensaje del usuario")
    payload = {
        "system_instruction": {"parts": [{"text": build_system_prompt(state)}]},
        "contents": contents,
        "generationConfig": {"temperature": 0.6, "maxOutputTokens": 1024},
    }
    # Modelo principal y, si está saturado (429/503) o tarda demasiado, los de respaldo.
    models = [ENV["GEMINI_MODEL"]] + [m.strip() for m in ENV.get("GEMINI_FALLBACK_MODELS", "").split(",") if m.strip()]
    last_err = None
    for i, name in enumerate(dict.fromkeys(models)):
        model = urllib.parse.quote(name, safe="-._")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        try:
            raw, _ = http_json(url, payload, {"x-goog-api-key": key}, timeout=CHAT_TIMEOUT_S)
            break
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 503, 504):
                raise
            last_err = e
            sys.stderr.write(f"[gemini] {name} respondió {e.code}; probando el siguiente modelo…\n")
        except (urllib.error.URLError, TimeoutError) as e:
            last_err = e
            sys.stderr.write(f"[gemini] {name} no respondió a tiempo; probando el siguiente modelo…\n")
    else:
        raise last_err
    data = json.loads(raw)
    cands = data.get("candidates") or []
    if not cands:
        reason = (data.get("promptFeedback") or {}).get("blockReason", "sin respuesta")
        raise RuntimeError("Gemini no devolvió respuesta (" + str(reason) + ")")
    parts = (cands[0].get("content") or {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()
    if not text:
        raise RuntimeError("Gemini devolvió una respuesta vacía")
    return text


def available_voices(force=False):
    """Consulta las voces del usuario en ElevenLabs sin compartir la clave con el cliente."""
    key = ENV.get("ELEVENLABS_API_KEY", "")
    if not key:
        return []
    if not force and time.monotonic() - VOICE_CACHE["at"] < 300:
        return VOICE_CACHE["voices"]
    result, token = [], None
    for _ in range(3):  # como máximo 300 voces por consulta
        params = {"page_size":"100"}
        if token:
            params["next_page_token"] = token
        url = "https://api.elevenlabs.io/v2/voices?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers={"xi-api-key":key})
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = json.load(resp)
        for v in data.get("voices", []):
            voice_id = v.get("voice_id", "")
            if re.fullmatch(r"[A-Za-z0-9]{12,48}", voice_id):
                result.append({"id":voice_id,"name":v.get("name", "Voz"),
                               "category":v.get("category", ""),
                               "labels":v.get("labels", {})})
        if not data.get("has_more") or not data.get("next_page_token"):
            break
        token = data["next_page_token"]
    # Incluir la voz configurada localmente aunque no aparezca en el listado.
    primary = ENV.get("ELEVENLABS_VOICE_ID", "")
    if re.fullmatch(r"[A-Za-z0-9]{12,48}", primary) and not any(v["id"] == primary for v in result):
        result.insert(0,{"id":primary,"name":"Voz predeterminada del proyecto","category":"configurada","labels":{}})
    VOICE_CACHE.update(at=time.monotonic(),voices=result)
    return result


def eleven_tts(text, options=None):
    options = options if isinstance(options, dict) else {}
    key = ENV.get("ELEVENLABS_API_KEY")
    default_voice = ENV.get("ELEVENLABS_VOICE_ID")
    if not key or not default_voice:
        raise RuntimeError("Faltan ELEVENLABS_API_KEY o ELEVENLABS_VOICE_ID en .env")
    requested = str(options.get("voice_id") or default_voice)
    if not re.fullmatch(r"[A-Za-z0-9]{12,48}", requested):
        raise ValueError("ID de voz inválido")
    # Evita que el navegador utilice identificadores arbitrarios o de otras cuentas.
    if requested != default_voice:
        ids = {v["id"] for v in available_voices()}
        if requested not in ids:
            raise ValueError("La voz seleccionada no figura entre las voces de tu cuenta")
    settings = {"stability":0.55,"similarity_boost":0.8,"style":0.10,
                "speed":0.90,"use_speaker_boost":True}
    for field, bounds in {"stability":(0.0,1.0),"similarity_boost":(0.0,1.0),
                          "style":(0.0,1.0),"speed":(0.7,1.2)}.items():
        value = options.get(field)
        if type(value) in (int,float) and value == value and bounds[0] <= value <= bounds[1]:
            settings[field]=value
    try:
        return eleven_tts_voice(text,key,requested,settings)
    except urllib.error.HTTPError as e:
        # Solo si la voz por defecto no está permitida; la voz elegida por usuario
        # nunca cambia silenciosamente a otra.
        fallback = ENV.get("ELEVENLABS_FALLBACK_VOICE_ID", "")
        if requested == default_voice and e.code in (401,402,403) and fallback and fallback != requested:
            sys.stderr.write("[tts] Voz predeterminada no disponible, usando respaldo.\n")
            return eleven_tts_voice(text,key,fallback,settings)
        raise


def eleven_tts_voice(text,key,voice,settings):
    url = ("https://api.elevenlabs.io/v1/text-to-speech/" + urllib.parse.quote(voice,safe="")
           + "?output_format=mp3_44100_128")
    payload = {"text":text[:MAX_TTS_CHARS],"model_id":ENV["ELEVENLABS_MODEL"],
               "language_code":"es","voice_settings":settings}
    try:
        return http_json(url,payload,{"xi-api-key":key,"Accept":"audio/mpeg"})
    except urllib.error.HTTPError as e:
        if e.code in (400,422):
            payload.pop("language_code",None)
            return http_json(url,payload,{"xi-api-key":key,"Accept":"audio/mpeg"})
        raise


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=BASE, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            sys.stderr.write("[api] " + (fmt % args) + "\n")

    def _blocked(self):
        path = urllib.parse.urlparse(self.path).path
        parts = [p for p in urllib.parse.unquote(path).split("/") if p]
        # Nunca servir .env ni archivos ocultos, ni el código del servidor.
        return (any(p.startswith(".") or p.lower() in {"certs", "broker_setup", "__pycache__"} for p in parts)
                or path.lower().endswith((".py", ".key", ".crt", ".pem", ".conf", ".pfx", ".p12")))

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self._blocked():
            self.send_error(404)
            return
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/mqtt/status":
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                since = max(0,int((query.get("since") or [0])[0]))
            except ValueError:
                since = 0
            self._json(200,BRIDGE.snapshot(since))
            return
        if path == "/api/voices":
            try:
                return self._json(200,{"voices":available_voices()})
            except urllib.error.HTTPError as e:
                return self._json(502,{"error":"ElevenLabs: "+api_error_text(e)})
            except (urllib.error.URLError,TimeoutError) as e:
                return self._json(504,{"error":"No se pudieron consultar las voces"})
        if path == "/api/status":
            self._json(200, {
                "ok": True,
                "llm": bool(ENV.get("GEMINI_API_KEY")),
                "llm_model": ENV.get("GEMINI_MODEL"),
                "tts": bool(ENV.get("ELEVENLABS_API_KEY") and ENV.get("ELEVENLABS_VOICE_ID")),
            })
            return
        super().do_GET()

    def do_HEAD(self):
        if self._blocked():
            self.send_error(404)
            return
        super().do_HEAD()

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 200_000:
                return self._json(413, {"error": "Solicitud demasiado grande"})
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self._json(400, {"error": "JSON inválido"})
        try:
            if path == "/api/mqtt/command":
                try:
                    return self._json(202,BRIDGE.publish(body))
                except ValueError as e:
                    return self._json(400,{"error":str(e)})
                except RuntimeError as e:
                    return self._json(503,{"error":str(e)})
            if path == "/api/chat":
                msgs = body.get("messages")
                if not isinstance(msgs, list):
                    return self._json(400, {"error": "Falta 'messages'"})
                return self._json(200, {"text": gemini_chat(msgs, body.get("state"))})
            if path == "/api/tts":
                text = str(body.get("text", "")).strip()
                if not text:
                    return self._json(400, {"error": "Texto vacío"})
                audio, ctype = eleven_tts(text,body.get("voice"))
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(audio)))
                self.end_headers()
                self.wfile.write(audio)
                return
            return self._json(404, {"error": "Ruta desconocida"})
        except urllib.error.HTTPError as e:
            msg = api_error_text(e)
            sys.stderr.write(f"[api] {path} -> HTTP {e.code}: {msg}\n")
            return self._json(502, {"error": f"El servicio externo respondió {e.code}: {msg}"})
        except (urllib.error.URLError, TimeoutError) as e:
            return self._json(504, {"error": "Sin conexión con el servicio externo: " + str(getattr(e, 'reason', e))})
        except (RuntimeError, ValueError) as e:
            return self._json(500, {"error": str(e)})


def main():
    BRIDGE.start()
    print("Samiultrón 3SE · servidor local")
    print("  Gemini     :", "listo (" + ENV["GEMINI_MODEL"] + ")" if ENV.get("GEMINI_API_KEY") else "SIN CLAVE (.env)")
    print("  ElevenLabs :", "listo" if ENV.get("ELEVENLABS_API_KEY") and ENV.get("ELEVENLABS_VOICE_ID") else "SIN CLAVE (.env) -> se usará la voz de Edge")
    print("  MQTT       :", "habilitado ("+BRIDGE.host+":"+str(BRIDGE.port)+")" if BRIDGE.enabled else "desactivado (.env)")
    if BRIDGE.error: print("  MQTT aviso :", BRIDGE.error)
    print(f"  Abre en Edge: http://localhost:{PORT}/#voz   (Ctrl+C para detener)")
    try:
        ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido.")
    except OSError as e:
        print(f"No se pudo abrir el puerto {PORT}: {e}. Cierra el otro servidor o usa: set SAMI_PORT=8001")


if __name__ == "__main__":
    main()
