"""Enviament Web Push: destins permesos, xifratge aes128gcm (RFC 8291) i transport HTTP."""
import ipaddress
import logging
import math
import os
import socket
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .vapid import b64decode, public_bytes

# Serveis de push dels navegadors. Qualsevol altre destí es rebutja: el servidor no ha de poder fer
# peticions a adreces que triï un client (SSRF).
PROVIDERS = ("fcm.googleapis.com",)
PROVIDER_SUFFIXES = (".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com")
TIMEOUT_SECONDS = 5
MAX_ADDRESSES = 2
MAX_WAIT_SECONDS = 24 * 3600  # per sobre, cap avís no tindria sentit; i un número enorme no es podria desar
RECORD_SIZE = 4096


@dataclass(frozen=True)
class Notice:
    """Un avís només porta el seu tipus: els textos són fixos i viuen a frontend/public/sw.js."""
    payload: bytes
    ttl: int
    topic: str  # un avís pendent de lliurar se substitueix, no s'acumula


NOTICES = {
    "checkin": Notice(b'{"type":"checkin"}', 3600, "registre"),
    "message": Notice(b'{"type":"message"}', 12 * 3600, "missatge"),
    "test": Notice(b'{"type":"test"}', 300, "prova"),
}

# A nivell INFO aquestes biblioteques registren la URL sencera, que és l'endpoint privat del dispositiu.
for name in ("httpx", "httpcore"):
    logging.getLogger(name).setLevel(logging.WARNING)


@dataclass(frozen=True)
class Result:
    """sent · gone (subscripció caducada) · retry (segur que no s'ha lliurat) · failed (no es repeteix).

    ``reason`` és per al diagnòstic: un codi curt, mai l'adreça del dispositiu ni la resposta sencera.
    """
    state: str
    retry_after: int | None = None
    reason: str | None = None


def valid_endpoint(value):
    if not value.isascii() or any(char.isspace() or char == "\\" for char in value):
        return False
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return False
    host = url.hostname or ""
    return (
        url.scheme == "https" and port in (None, 443) and "@" not in url.netloc and not url.fragment
        and len(url.path) > 1 and (host in PROVIDERS or host.endswith(PROVIDER_SUFFIXES))
    )


def client_key(p256dh):
    raw = b64decode(p256dh)
    if len(raw) != 65 or raw[0] != 4:
        raise ValueError("Invalid P-256 point")
    return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)


def auth_secret(auth):
    raw = b64decode(auth)
    if len(raw) != 16:
        raise ValueError("Invalid auth secret")
    return raw


def derive(secret, salt, info, length):
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def encrypt(payload, p256dh, auth, *, salt=None, sender=None):
    receiver = client_key(p256dh)
    sender = sender or ec.generate_private_key(ec.SECP256R1())
    salt = salt or os.urandom(16)
    sender_public = public_bytes(sender.public_key())
    info = b"WebPush: info\0" + public_bytes(receiver) + sender_public
    ikm = derive(sender.exchange(ec.ECDH(), receiver), auth_secret(auth), info, 32)
    key = derive(ikm, salt, b"Content-Encoding: aes128gcm\0", 16)
    nonce = derive(ikm, salt, b"Content-Encoding: nonce\0", 12)
    header = salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(sender_public)]) + sender_public
    return header + AESGCM(key).encrypt(nonce, payload + b"\x02", None)


def public_addresses(host):
    """Segona barrera: ni tan sols un proveïdor permès pot resoldre cap a una xarxa privada.

    Es connecta a una d'aquestes IP, sense tornar a preguntar al DNS.
    """
    found = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    addresses = [ipaddress.ip_address(address) for address in dict.fromkeys(entry[4][0] for entry in found)]
    if not all(address.is_global for address in addresses):
        return []
    # Una de cada família si n'hi ha: un contenidor sense IPv6 no s'ha de quedar només amb adreces IPv6.
    first = {address.version: address for address in reversed(addresses)}
    mixed = sorted(first.values(), key=addresses.index)
    return (mixed + [address for address in addresses if address not in mixed])[:MAX_ADDRESSES]


def wait_seconds(header, now):
    """Retry-After en segons o en data HTTP (RFC 9110). None si falta o no s'entén."""
    if not header:
        return None
    if header.isdecimal():
        return min(int(header[:9]), MAX_WAIT_SECONDS)
    try:
        moment = parsedate_to_datetime(header)
    except (ValueError, OverflowError):
        return None
    moment = moment if moment.tzinfo else moment.replace(tzinfo=UTC)
    return min(MAX_WAIT_SECONDS, max(0, math.ceil((moment - datetime.fromtimestamp(now, UTC)).total_seconds())))


def interpret(status, retry_after=None, now=0):
    if 200 <= status < 300:
        return Result("sent")
    reason = f"http_{status}"
    if status in (404, 410):
        return Result("gone", reason=reason)
    # Només rebutjos inequívocs: un 500, 502 o 504 pot arribar quan l'avís ja s'ha acceptat.
    if status in (429, 503):
        return Result("retry", wait_seconds(retry_after, now), reason)
    return Result("failed", reason=reason)


def send(subscription, vapid, now, wanted):
    """Transport real. ``wanted`` torna a mirar, just abans d'enviar, si l'avís encara té sentit.

    Les proves n'injecten un altre amb la mateixa signatura.
    """
    endpoint = subscription["endpoint"]
    if not valid_endpoint(endpoint):
        return Result("failed", reason="endpoint")
    notice = NOTICES[subscription.get("kind", "checkin")]
    host = urlsplit(endpoint).hostname
    try:
        addresses = public_addresses(host)
    except OSError:
        return Result("retry", reason="dns")
    if not addresses:
        return Result("failed", reason="private_address")
    import httpx

    headers = {
        "Host": host,
        "Authorization": vapid.authorization(endpoint, now),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(notice.ttl),
        "Topic": notice.topic,
        # Amb «normal», Android en repòs pot retenir l'avís fins que s'encén la pantalla o caduca.
        "Urgency": "high",
    }
    body = encrypt(notice.payload, subscription["p256dh"], subscription["auth"])
    with httpx.Client(timeout=TIMEOUT_SECONDS, follow_redirects=False, trust_env=False) as client:
        for address in addresses:
            if not wanted():
                return Result("failed", reason="not_needed")
            try:
                # El nom original es manté per al certificat TLS (SNI) i per a Host.
                response = client.post(httpx.URL(endpoint).copy_with(host=str(address)), content=body,
                                       headers=headers, extensions={"sni_hostname": host})
            except (httpx.ConnectError, httpx.ConnectTimeout):
                continue
            except httpx.HTTPError:
                return Result("failed", reason="no_answer")  # podria haver arribat: és millor perdre un avís que repetir-lo
            return interpret(response.status_code, response.headers.get("Retry-After"), now)
    return Result("retry", reason="connection")
