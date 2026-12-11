"""Utilidades de tiempo: todos los instantes se comparan y guardan en UTC."""
from __future__ import annotations

from datetime import datetime, timezone

UTC = timezone.utc


def to_utc(value) -> datetime:
    """Convierte un ``datetime`` o una cadena ISO-8601 en un ``datetime`` UTC consciente.

    Un valor sin zona se interpreta como UTC (el contrato exige instantes con offset;
    esto solo evita fallos con entradas antiguas).
    """
    if isinstance(value, str):
        value = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    if not isinstance(value, datetime):
        raise TypeError("Instant no vàlid")
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def iso(value) -> str:
    """Formato uniforme ``YYYY-MM-DDTHH:MM:SS+00:00`` (ordenable como texto)."""
    return to_utc(value).replace(microsecond=0).isoformat()


def floor_hour(value) -> datetime:
    return to_utc(value).replace(minute=0, second=0, microsecond=0)
