"""Claus VAPID (RFC 8292). Només cal configurar la privada: la pública se'n deriva.

``python -m backend.reminders.vapid`` en genera una de nova per a l'entorn del servidor.
"""
import base64
import hashlib
import json
import logging
import os
import re
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

log = logging.getLogger(__name__)
TOKEN_SECONDS = 12 * 3600


def b64encode(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def b64decode(text):
    if not re.fullmatch(r"[A-Za-z0-9_-]+={0,2}", text):
        raise ValueError("Invalid base64url")
    text = text.rstrip("=")
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def public_bytes(key):
    return key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


@dataclass(frozen=True)
class Vapid:
    private_key: ec.EllipticCurvePrivateKey = field(repr=False)
    subject: str

    @property
    def public_key(self):
        return b64encode(public_bytes(self.private_key.public_key()))

    @property
    def key_id(self):
        """Identifica la clau amb què es va crear cada subscripció: si canvia, cal tornar-la a activar."""
        return hashlib.sha256(self.public_key.encode("ascii")).hexdigest()[:16]

    def authorization(self, endpoint, now):
        # valid_endpoint només admet https al port 443, que l'origen serialitzat omet.
        claims = {"aud": f"https://{urlsplit(endpoint).hostname}", "exp": int(now) + TOKEN_SECONDS, "sub": self.subject}
        signed = ".".join(b64encode(json.dumps(part, separators=(",", ":")).encode())
                          for part in ({"typ": "JWT", "alg": "ES256"}, claims))
        r, s = decode_dss_signature(self.private_key.sign(signed.encode("ascii"), ec.ECDSA(hashes.SHA256())))
        token = f"{signed}.{b64encode(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"
        return f"vapid t={token}, k={self.public_key}"


def load():
    """Configuració de l'entorn, o None si falta o no és vàlida. No registra mai cap valor."""
    secret = os.environ.get("DEMA_VAPID_PRIVATE_KEY", "").strip()
    subject = os.environ.get("DEMA_VAPID_SUBJECT", "").strip()
    if not secret and not subject:
        return None
    try:
        if not re.fullmatch(r"(mailto:[^\s@]+@[^\s@]+|https://\S+)", subject):
            raise ValueError("Invalid subject")
        raw = b64decode(secret)
        if len(raw) != 32:
            raise ValueError("Invalid key length")
        return Vapid(ec.derive_private_key(int.from_bytes(raw, "big"), ec.SECP256R1()), subject)
    except ValueError:
        log.warning("Recordatoris desactivats: DEMA_VAPID_PRIVATE_KEY o DEMA_VAPID_SUBJECT no són vàlides.")
        return None


def generate():
    key = ec.generate_private_key(ec.SECP256R1())
    return b64encode(key.private_numbers().private_value.to_bytes(32, "big"))


if __name__ == "__main__":
    print(f"DEMA_VAPID_PRIVATE_KEY={generate()}")
