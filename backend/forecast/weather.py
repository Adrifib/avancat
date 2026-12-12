"""Clima: Open-Meteo con consentimiento, fuente sintética determinista o ausencia explícita.

* Solo se envían coordenadas redondeadas a un decimal (≈11 km); ningún otro dato.
* Timeout corto, caché por usuario y coordenadas, y procedencia/vigencia en cada respuesta.
* Las cuentas demo y el modo ``DEMA_WEATHER_MODE=synthetic`` nunca llaman a la red.
* ``issue`` y ``day_weather`` no hacen llamadas de red; solo ``GET /predictions`` y
  ``GET /weather`` pueden consultar Open-Meteo.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import urllib.parse
import urllib.request
from datetime import date, datetime, time, timedelta

from .features import number, zone
from .timeutil import UTC, floor_hour, iso, to_utc

SOURCES = ("forecast", "live", "cache", "synthetic", "missing")
PROVIDER_OPEN_METEO = "Open-Meteo (CC BY 4.0)"
PROVIDER_SYNTHETIC = "Sintètic determinista (demo)"
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
TIMEOUT_S = 4.0
CACHE_TTL = timedelta(hours=1)
CACHE_MAX_AGE = timedelta(hours=12)
WINDOW = timedelta(hours=24)
MAX_RESPONSE_BYTES = 1_000_000

# Coordenadas ya redondeadas a un decimal.
CITIES = {
    "barcelona": (41.4, 2.2),
    "girona": (42.0, 2.8),
    "lleida": (41.6, 0.6),
    "tarragona": (41.1, 1.2),
}

NUMERIC = ("temperature_c", "temperature_max_c", "temperature_min_c", "humidity_pct", "pressure_hpa",
           "temperature_change_c", "temperature_range_c")
STAMPS = ("issued_at", "valid_from", "valid_to")


def missing_weather() -> dict:
    return {
        "source": "missing", "provider": None, "issued_at": None, "valid_from": None, "valid_to": None,
        "temperature_c": None, "temperature_max_c": None, "temperature_min_c": None,
        "humidity_pct": None, "pressure_hpa": None,
        "temperature_change_c": None, "temperature_range_c": None,
    }


def normalize_weather(weather) -> dict:
    """Limita un objeto Weather a las claves del contrato con tipos válidos."""
    out = missing_weather()
    if not isinstance(weather, dict):
        return out
    source = weather.get("source")
    out["source"] = source if source in SOURCES else "missing"
    provider = weather.get("provider")
    out["provider"] = provider if isinstance(provider, str) else None
    for key in STAMPS:
        try:
            out[key] = iso(weather[key]) if weather.get(key) else None
        except (TypeError, ValueError):
            out[key] = None
    for key in NUMERIC:
        out[key] = number(weather.get(key))
    return out


# --- Fuente sintética determinista -------------------------------------------------------

def _unit(key: str) -> float:
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") / 2 ** 64


def _daily_temperature(day: date, key: str) -> float:
    doy = day.timetuple().tm_yday
    seasonal = 16.5 + 10.0 * math.sin(2 * math.pi * (doy - 110) / 365.25)
    return seasonal + (_unit(f"{key}|{day.isoformat()}|t") - 0.5) * 6.0


def synthetic_weather(as_of, profile_key: str = "default") -> dict:
    """Clima ficticio reproducible: depende solo de la hora UTC de ``as_of`` y de la clave."""
    start = floor_hour(as_of)
    day = start.date()
    key = str(profile_key)
    temperature = _daily_temperature(day, key)
    previous = _daily_temperature(day - timedelta(days=1), key)
    stamp = f"{key}|{day.isoformat()}"
    return {
        "source": "synthetic",
        "provider": PROVIDER_SYNTHETIC,
        "issued_at": iso(start),
        "valid_from": iso(start),
        "valid_to": iso(start + WINDOW),
        "temperature_c": round(temperature, 1),
        # El clima sintético es diario: sin ciclo horario, máxima y mínima coinciden.
        "temperature_max_c": round(temperature, 1),
        "temperature_min_c": round(temperature, 1),
        "humidity_pct": float(round(45 + 35 * _unit(stamp + "|h"))),
        "pressure_hpa": round(1006 + 18 * _unit(stamp + "|p"), 1),
        "temperature_change_c": round(temperature - previous, 1),
        "temperature_range_c": round(5 + 7 * _unit(stamp + "|r"), 1),
    }


# --- Ubicación aproximada ----------------------------------------------------------------

def coordinates(location):
    """``(lat, lon)`` redondeadas a un decimal, o ``None``."""
    if not isinstance(location, dict):
        return None
    mode = location.get("mode")
    if mode == "city":
        return CITIES.get(str(location.get("city") or "").strip().lower())
    if mode == "gps":
        lat = number(location.get("latitude"))
        lon = number(location.get("longitude"))
        if lat is None or lon is None or not -90 <= lat <= 90 or not -180 <= lon <= 180:
            return None
        return (round(lat, 1) + 0.0, round(lon, 1) + 0.0)
    return None


# --- Open-Meteo --------------------------------------------------------------------------

def open_meteo_url(coords) -> str:
    lat, lon = coords
    query = urllib.parse.urlencode({
        "latitude": f"{lat:.1f}",
        "longitude": f"{lon:.1f}",
        "hourly": "temperature_2m,relative_humidity_2m,pressure_msl",
        "past_days": 1,
        "forecast_days": 2,
        "timezone": "GMT",
    })
    return f"{OPEN_METEO_URL}?{query}"


def _default_http_get_json(url: str, timeout: float):
    request = urllib.request.Request(url, headers={
        "Accept": "application/json", "User-Agent": "dema-millor-prototype/1",
    })
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 (URL fija)
        if getattr(response, "status", 200) != 200:
            raise OSError("Resposta no vàlida")
        body = response.read(MAX_RESPONSE_BYTES + 1)
    if len(body) > MAX_RESPONSE_BYTES:
        raise OSError("Resposta massa gran")
    return json.loads(body)


# Punto de sustitución para pruebas.
http_get_json = _default_http_get_json


def _series(values, length):
    values = values if isinstance(values, list) else []
    return [number(values[i]) if i < len(values) else None for i in range(length)]


def _minimal_payload(payload):
    hourly = payload.get("hourly") if isinstance(payload, dict) else None
    if not isinstance(hourly, dict) or not isinstance(hourly.get("time"), list):
        return None
    keys = ("time", "temperature_2m", "relative_humidity_2m", "pressure_msl")
    return {"hourly": {key: hourly.get(key) for key in keys if isinstance(hourly.get(key), list)}}


def summarize_open_meteo(payload, as_of, fetched_at, source):
    """Resume la serie horaria en la ventana [hora de as_of, +24 h)."""
    try:
        hourly = payload["hourly"]
        times = [to_utc(t) for t in hourly["time"]]
    except (KeyError, TypeError, ValueError):
        return None
    start = floor_hour(as_of)
    try:
        index = times.index(start)
    except ValueError:
        return None
    temps = _series(hourly.get("temperature_2m"), len(times))
    humidity = _series(hourly.get("relative_humidity_2m"), len(times))
    pressure = _series(hourly.get("pressure_msl"), len(times))
    window = [v for v in temps[index:index + 24] if v is not None]
    previous = [v for v in temps[max(0, index - 24):index] if v is not None]
    last = min(index + 24, len(times)) - 1
    change = None
    if len(window) >= 12 and len(previous) >= 12:
        change = round(sum(window) / len(window) - sum(previous) / len(previous), 1)
    return {
        "source": source,
        "provider": PROVIDER_OPEN_METEO,
        "issued_at": iso(fetched_at),
        "valid_from": iso(start),
        "valid_to": iso(times[last] + timedelta(hours=1)),
        "temperature_c": None if temps[index] is None else round(temps[index], 1),
        "temperature_max_c": round(max(window), 1) if len(window) >= 12 else None,
        "temperature_min_c": round(min(window), 1) if len(window) >= 12 else None,
        "humidity_pct": None if humidity[index] is None else float(round(humidity[index])),
        "pressure_hpa": None if pressure[index] is None else round(pressure[index], 1),
        "temperature_change_c": change,
        "temperature_range_c": round(max(window) - min(window), 1) if len(window) >= 12 else None,
    }


def forget_weather(conn, user_id) -> None:
    """Borra la caché meteorológica del usuario (revocación o cambio de ubicación)."""
    conn.execute("DELETE FROM forecast_weather_cache WHERE user_id = ?", (user_id,))


def _cached(conn, user_id, coords):
    row = conn.execute(
        "SELECT latitude, longitude, fetched_at, payload FROM forecast_weather_cache WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    if row is None:
        return None
    cached = None
    if (round(row[0], 1), round(row[1], 1)) == coords:
        try:
            cached = (to_utc(row[2]), json.loads(row[3]))
        except (TypeError, ValueError):
            cached = None
    if cached is None:
        forget_weather(conn, user_id)
    return cached


def _open_meteo(conn, user_id, coords, as_of, allow_network):
    cached = _cached(conn, user_id, coords)
    if cached and timedelta(0) <= as_of - cached[0] < CACHE_TTL:
        result = summarize_open_meteo(cached[1], as_of, cached[0], "cache")
        if result:
            return result
    if allow_network:
        try:
            payload = _minimal_payload(http_get_json(open_meteo_url(coords), TIMEOUT_S))
        except Exception:  # red, timeout, JSON: el fallo no bloquea nada
            payload = None
        result = summarize_open_meteo(payload, as_of, as_of, "forecast") if payload else None
        if result:
            conn.execute(
                "INSERT INTO forecast_weather_cache (user_id, latitude, longitude, fetched_at, payload) "
                "VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET latitude = excluded.latitude, "
                "longitude = excluded.longitude, fetched_at = excluded.fetched_at, payload = excluded.payload",
                (user_id, coords[0], coords[1], iso(as_of), json.dumps(payload, separators=(",", ":"))),
            )
            return result
    if cached and timedelta(0) <= as_of - cached[0] < CACHE_MAX_AGE:
        result = summarize_open_meteo(cached[1], as_of, cached[0], "cache")
        if result:
            return result
    return missing_weather()


def weather_mode() -> str:
    """``live`` (por defecto), ``synthetic`` (modo local sin red) u ``off``."""
    return os.environ.get("DEMA_WEATHER_MODE", "live").strip().lower()


def resolve_weather(conn, user, as_of, allow_network: bool = True) -> dict:
    as_of = to_utc(as_of)
    mode = weather_mode()
    consents = user.get("consents") if isinstance(user.get("consents"), dict) else {}
    profile = user.get("profile") if isinstance(user.get("profile"), dict) else {}
    coords = coordinates(profile.get("location"))
    # Consentimiento climático y ubicación mandan sobre cualquier fuente (también la sintética).
    if consents.get("weather") is not True or coords is None:
        forget_weather(conn, user["id"])
        return missing_weather()
    # El modo ``off`` manda también sobre las cuentas demo.
    if mode in ("off", "missing", "none"):
        return missing_weather()
    if user.get("demo") or mode == "synthetic":
        return synthetic_weather(as_of, str(user.get("id") or "default"))
    return _open_meteo(conn, user["id"], coords, as_of, allow_network)


def day_weather(conn, user, on=None):
    """Clima ya persistido que cubre el día local ``on`` (por defecto ``user['today']``).

    No hace llamadas de red. Devuelve ``None`` si no hay nada guardado.
    """
    profile = user.get("profile") if isinstance(user.get("profile"), dict) else {}
    tz = zone(profile)
    if on is None:
        on = user.get("today") or datetime.now(tz).date()
    if isinstance(on, str):
        try:
            on = date.fromisoformat(on[:10])
        except ValueError:
            return None
    day_start = datetime.combine(on, time.min, tzinfo=tz).astimezone(UTC)
    day_end = datetime.combine(on + timedelta(days=1), time.min, tzinfo=tz).astimezone(UTC)
    rows = conn.execute(
        "SELECT payload FROM forecast_predictions WHERE user_id = ? ORDER BY generated_at DESC, rowid DESC LIMIT 60",
        (user["id"],),
    ).fetchall()
    for row in rows:
        try:
            weather = json.loads(row[0]).get("weather")
            if not isinstance(weather, dict) or weather.get("source") in (None, "missing"):
                continue
            if to_utc(weather["valid_from"]) < day_end and to_utc(weather["valid_to"]) > day_start:
                return normalize_weather(weather)
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
    if user.get("demo") or weather_mode() == "synthetic":
        return None
    consents = user.get("consents") if isinstance(user.get("consents"), dict) else {}
    coords = coordinates(profile.get("location"))
    if consents.get("weather") is not True or coords is None:
        return None
    cached = _cached(conn, user["id"], coords)
    if cached:
        noon = datetime.combine(on, time(12, 0), tzinfo=tz)
        return summarize_open_meteo(cached[1], noon, cached[0], "cache")
    return None
