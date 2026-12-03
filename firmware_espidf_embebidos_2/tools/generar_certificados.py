#!/usr/bin/env python3
"""Crea una CA propia y el certificado del broker Mosquitto para MQTT/TLS.

Uso (desde la carpeta firmware_espidf):
    py -m pip install cryptography
    py tools/generar_certificados.py 192.168.1.50      (IP LAN de tu PC)

Genera:
    main/certs/ca.crt            CA publica (se incrusta en la ESP32)
    broker_setup/certs/ca.crt    la misma CA (Mosquitto y la interfaz)
    broker_setup/certs/server.crt y server.key   certificado y clave del broker
La clave privada de la CA NO se guarda: si cambia la IP, vuelve a ejecutarlo
y recompila la ESP32.
"""
import datetime as dt
import ipaddress
import pathlib
import sys

try:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
except ImportError:
    sys.exit("Falta la libreria 'cryptography': py -m pip install cryptography")

NOMBRE_BROKER = "samiultron-broker"


def nombre(cn):
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])


def clave():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def certificado(sujeto, publica, emisor, firma, firma_publica, es_ca, alternativos=None):
    ahora = dt.datetime.now(dt.timezone.utc)
    b = (x509.CertificateBuilder()
         .subject_name(sujeto).issuer_name(emisor).public_key(publica)
         .serial_number(x509.random_serial_number())
         .not_valid_before(ahora - dt.timedelta(days=1))
         .not_valid_after(ahora + dt.timedelta(days=825))
         .add_extension(x509.BasicConstraints(ca=es_ca, path_length=None), critical=True)
         .add_extension(x509.SubjectKeyIdentifier.from_public_key(publica), critical=False)
         .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(firma_publica), critical=False)
         .add_extension(x509.KeyUsage(
             digital_signature=True, content_commitment=False, key_encipherment=not es_ca,
             data_encipherment=False, key_agreement=False, key_cert_sign=es_ca,
             crl_sign=es_ca, encipher_only=False, decipher_only=False), critical=True))
    if alternativos:
        b = (b.add_extension(x509.SubjectAlternativeName(alternativos), critical=False)
              .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False))
    return b.sign(firma, hashes.SHA256())


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    ip = ipaddress.ip_address(sys.argv[1])
    raiz = pathlib.Path(__file__).resolve().parent.parent
    ca_k, srv_k = clave(), clave()
    ca = certificado(nombre("Samiultron CA"), ca_k.public_key(), nombre("Samiultron CA"),
                     ca_k, ca_k.public_key(), True)
    san = [x509.DNSName(NOMBRE_BROKER), x509.DNSName("localhost"),
           x509.IPAddress(ip), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    srv = certificado(nombre(NOMBRE_BROKER), srv_k.public_key(), ca.subject,
                      ca_k, ca_k.public_key(), False, san)
    pem = lambda c: c.public_bytes(serialization.Encoding.PEM)
    salida = raiz / "broker_setup" / "certs"
    salida.mkdir(parents=True, exist_ok=True)
    (raiz / "main" / "certs").mkdir(parents=True, exist_ok=True)
    (raiz / "main" / "certs" / "ca.crt").write_bytes(pem(ca))
    (salida / "ca.crt").write_bytes(pem(ca))
    (salida / "server.crt").write_bytes(pem(srv))
    (salida / "server.key").write_bytes(srv_k.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
        serialization.NoEncryption()))
    print("Listo. Certificados creados para la IP", ip)
    print("No subas broker_setup/certs/server.key a GitHub.")


if __name__ == "__main__":
    main()
