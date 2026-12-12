"""Validación de nombres de usuario públicos (``docs/forum.md`` §3).

El nombre se guarda tal cual lo escribe la persona y se compara por una clave normalizada
(minúsculas, sin acentos), así ``Marta``, ``marta`` y ``Màrta`` son el mismo nombre.
"""
from __future__ import annotations

import re
import unicodedata

PATTERN = re.compile(r"[a-z][a-z0-9_.]{2,19}")
RESERVED = (
    "admin", "administrador", "moderador", "mod", "suport", "soporte", "staff", "oficial", "official",
    "sistema", "system", "root", "dema", "demamillor", "millor", "doctor", "doctora", "dr", "dra", "metge",
    "metgessa", "medico", "medica", "infermer", "infermera", "enfermero", "enfermera", "neuroleg",
    "neurologo", "professional", "profesional", "anonim", "anonimo", "null", "undefined",
)
DNI = re.compile(r"\d{8}[a-z]")
NIE = re.compile(r"[xyz]\d{7}[a-z]")

MESSAGES = {
    "format": "El nom d’usuari ha de tenir de 3 a 20 caràcters: lletres, números, «_» o «.», i començar per una lletra.",
    "reserved": "Aquest nom d’usuari està reservat. Tria’n un altre.",
    "identifier": "No facis servir el teu nom real, un DNI/NIE ni el teu identificador d’accés com a nom d’usuari.",
    "taken": "Aquest nom d’usuari ja està en ús.",
}


def key(username: str) -> str:
    """Clave de unicidad: minúsculas y sin acentos."""
    decomposed = unicodedata.normalize("NFKD", username.strip().lower())
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def problem(username: object) -> str | None:
    """Código de error de formato o ``None`` si el nombre es válido (sin mirar si está ocupado)."""
    if not isinstance(username, str):
        return "format"
    value = username.strip().lower()
    if not PATTERN.fullmatch(value) or value[-1] in "._" or any(pair in value for pair in ("..", "__", "._", "_.")):
        return "format"
    if value.startswith("demo-") or DNI.search(value) or NIE.fullmatch(value):
        return "identifier"
    words = re.split(r"[._]|(?<=[a-z])(?=\d)", value)
    for reserved in RESERVED:
        if value == reserved or words[0] == reserved or value.startswith(reserved) and len(reserved) >= 4:
            return "reserved"
    return None


def contains_name(username: str, name: str) -> bool:
    """True si el username contiene una palabra del nombre real (de 3 letras o más)."""
    value = key(username).replace(".", "").replace("_", "")
    return any(len(part) >= 3 and part in value for part in re.split(r"[^a-z]+", key(name)))
