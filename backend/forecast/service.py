"""Persistencia, ventanas, emisión, etiquetas y ajuste personal.

Les regles de revisió i entrenament següents corresponen a l'EM. Per a la
resta de patologies es congela un índex del diari i les etiquetes no l'ajusten.

Reglas:
* Una ventana es [start_at, end_at) de 24 h exactas y empieza en la primera emisión con
  datos suficientes y registro del día posterior al cierre de la anterior: nunca se solapan.
* La ventana conserva el vector de características de su primera emisión. Emisiones
  posteriores dentro de la ventana generan revisiones (nuevas filas de predicción) si
  cambian datos, modelo o clima; si nada cambia se devuelve la última revisión.
* Solo se entrena con etiquetas explícitas guardadas tras el cierre. Repetir la misma
  etiqueta no cambia nada; corregirla o retirarla (null) recalcula el ajuste personal
  desde cero de forma determinista. La revisión del modelo es un hash del conjunto de
  etiquetas, así que volver a un estado anterior reproduce su revisión.
* Toda emisión devuelve ``score`` entero 0–100. Sin datos suficientes es una estimación base
  (``data_sufficiency.level = "insufficient"``) con ``target_window = None``: no abre ventana,
  no se persiste y no puede recibir confirmaciones. Con datos suficientes pero sin registro de
  hoy tampoco se abre ventana (la instantánea no tendría los datos del día).
* ``recent_crisis`` avisa de un posible brote marcado en los últimos 7 días. No cambia el score.
* Las instantáneas guardadas no se reescriben; las anteriores pueden carecer de ``type_scope``.
* Ningún módulo hace commit: la transacción pertenece a ``backend.core.db``.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import timedelta

from fastapi import HTTPException

from . import personal
from .episode_types import SCOPE_UNAVAILABLE, TYPE_MODEL_VERSION, diary_counts, episode_types, type_scope
from .features import LABELS, build_features, number
from .model import MIN_PERSONAL_LABELS, MODEL_VERSION, logit_offset, personal_fit, predict, serving_prior
from .timeutil import iso, to_utc
from .weather import missing_weather, normalize_weather, resolve_weather

DISCLAIMER = "Estimació experimental — model simulat, no validat clínicament"
WINDOW = timedelta(hours=24)
PENDING_HORIZON = timedelta(days=14)
FACTOR_LIMIT = 3
FACTOR_MIN = 0.05
CRISIS_HORIZON = timedelta(days=7)

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS forecast_windows (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        features TEXT NOT NULL,
        model_version TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, start_at)
    )""",
    "CREATE INDEX IF NOT EXISTS forecast_windows_user ON forecast_windows (user_id, start_at)",
    """CREATE TABLE IF NOT EXISTS forecast_predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        window_id TEXT NOT NULL REFERENCES forecast_windows(id) ON DELETE CASCADE,
        generated_at TEXT NOT NULL,
        model_revision TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        payload TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS forecast_predictions_user ON forecast_predictions (user_id, generated_at)",
    "CREATE INDEX IF NOT EXISTS forecast_predictions_window ON forecast_predictions (window_id, generated_at)",
    """CREATE TABLE IF NOT EXISTS forecast_outcomes (
        window_id TEXT PRIMARY KEY REFERENCES forecast_windows(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        worsening INTEGER CHECK (worsening IN (0, 1)),
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS forecast_outcomes_user ON forecast_outcomes (user_id)",
    """CREATE TABLE IF NOT EXISTS forecast_models (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        version TEXT NOT NULL,
        revision TEXT NOT NULL,
        label_count INTEGER NOT NULL,
        weights TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS forecast_weather_cache (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        fetched_at TEXT NOT NULL,
        payload TEXT NOT NULL
    )""",
)


def schema(conn) -> None:
    for statement in SCHEMA:
        conn.execute(statement)


# --- Acceso a datos del núcleo (sustituible en pruebas) ----------------------------------

def _read_days(conn, user_id):
    from backend.core import read_days

    data = read_days(conn, user_id)
    if isinstance(data, dict):
        data = data.get("entries", [])
    return list(data or [])


def _read_episodes(conn, user_id):
    from backend.core import read_episodes

    return list(read_episodes(conn, user_id) or [])


# --- Utilidades --------------------------------------------------------------------------

def _canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _digest(value) -> str:
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()[:16]


def _profile(user) -> dict:
    profile = user.get("profile")
    return profile if isinstance(profile, dict) else {}


def is_ms(user) -> bool:
    return (_profile(user).get("disease") or "ms") == "ms"


def _diary_version(user) -> str:
    return personal.MODEL_VERSION + _profile(user)["disease"]


def _window_scope(user):
    """Les finestres anteriors al catàleg de patologies pertanyen a l'EM."""
    if is_ms(user):
        return "w.model_version NOT LIKE ?", personal.MODEL_PREFIX + "%"
    return "w.model_version = ?", _diary_version(user)


def _as_of(value):
    return to_utc(value).replace(microsecond=0)


def _stamp(user, value):
    return iso(value) if is_ms(user) else to_utc(value).isoformat()


def _window(row) -> dict:
    return {"id": row[0], "start_at": row[1], "end_at": row[2]}


def _outcome(row, worsening, updated_at) -> dict:
    return {"id": row[0], "start_at": row[1], "end_at": row[2], "worsening": worsening, "updated_at": updated_at}


# --- Modelo personal persistente ---------------------------------------------------------

def _labelled(conn, user, as_of):
    scope, version = _window_scope(user)
    user_id = user["id"]
    stamp = iso(as_of)
    return conn.execute(
        "SELECT w.id, w.features, o.worsening FROM forecast_outcomes o "
        "JOIN forecast_windows w ON w.id = o.window_id "
        "WHERE o.user_id = ? AND w.user_id = ? AND o.worsening IS NOT NULL "
        f"AND {scope} AND w.end_at <= ? AND o.updated_at <= ? "
        "ORDER BY w.start_at, w.id",
        (user_id, user_id, version, stamp, stamp),
    ).fetchall()


def ensure_model(conn, user, as_of) -> dict:
    """Carga el ajuste personal persistido o lo recalcula si cambió el conjunto de etiquetas."""
    if not is_ms(user):
        version = _diary_version(user)
        return {"version": version, "revision": _digest(version), "label_count": 0}
    user_id = user["id"]
    profile = _profile(user)
    rows = _labelled(conn, user, as_of)
    labels = [[row[0], bool(row[2])] for row in rows]
    revision = _digest([MODEL_VERSION, logit_offset(profile), labels])
    stored = conn.execute(
        "SELECT version, revision, weights FROM forecast_models WHERE user_id = ?", (user_id,),
    ).fetchone()
    weights = None
    if stored is not None and stored[0] == MODEL_VERSION and stored[1] == revision:
        try:
            weights = json.loads(stored[2])
        except (TypeError, ValueError):
            weights = None
    if weights is None:
        samples = [(json.loads(row[1]), bool(row[2])) for row in rows]
        weights = personal_fit(samples, serving_prior(profile))
        conn.execute(
            "INSERT INTO forecast_models (user_id, version, revision, label_count, weights, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, "
            "revision = excluded.revision, label_count = excluded.label_count, "
            "weights = excluded.weights, updated_at = excluded.updated_at",
            (user_id, MODEL_VERSION, revision, len(labels), json.dumps(weights), iso(as_of)),
        )
    return {"version": MODEL_VERSION, "revision": revision, "label_count": len(labels), "weights": weights}


# --- Emisión -----------------------------------------------------------------------------

def _build_prediction(prediction_id, window, as_of, model, features, meta, weather, scope=SCOPE_UNAVAILABLE,
                      episodes=()) -> dict:
    """Predicción servida. ``score`` es siempre un entero 0–100.

    Con datos insuficientes el mismo predictor regularizado (referencia sintética + encuesta +
    ajuste personal si lo hay) puntúa con las entradas disponibles, imputando las ausentes como
    neutras: es una estimación base declarada como ``insufficient`` y no abre ventana.
    """
    label_count = model["label_count"]
    if not meta["sufficient"]:
        level = "insufficient"
    elif label_count >= MIN_PERSONAL_LABELS:
        level = "personal"
    else:
        level = "preliminary"
    probability, contributions = predict(model["weights"], features)
    score = max(0, min(100, int(round(probability * 100))))
    ranked = sorted(
        ((name, value) for name, value in contributions.items() if abs(value) >= FACTOR_MIN),
        key=lambda item: (-abs(item[1]), item[0]),
    )
    factors = [{"id": name, "label": LABELS[name], "contribution": round(value, 2)}
               for name, value in ranked[:FACTOR_LIMIT]]
    types = episode_types(scope, score, episodes, as_of)
    return {
        "id": prediction_id,
        "target_window": window,
        "generated_at": iso(as_of),
        "score": score,
        "model_version": MODEL_VERSION,
        "model_source": "personal_adjusted" if label_count > 0 else "synthetic_population",
        "data_sufficiency": {"level": level, "coverage": meta["coverage"], "label_count": label_count},
        "type_scope": scope,
        "episode_types": types,
        "type_model_version": TYPE_MODEL_VERSION,
        "factors": factors,
        "missing_inputs": list(meta["missing_inputs"]),
        "disclaimer": DISCLAIMER,
        "weather": weather,
    }


def _window_for(conn, user, as_of, features, can_open, version):
    user_id = user["id"]
    stamp = _stamp(user, as_of)
    row = conn.execute(
        "SELECT id, start_at, end_at, model_version FROM forecast_windows "
        "WHERE user_id = ? AND start_at <= ? AND end_at > ? "
        "ORDER BY start_at DESC LIMIT 1",
        (user_id, stamp, stamp),
    ).fetchone()
    if row is not None:
        matches = not row[3].startswith(personal.MODEL_PREFIX) if is_ms(user) else row[3] == version
        return _window(row) if matches else None
    if conn.execute("SELECT 1 FROM forecast_windows WHERE user_id = ? AND start_at > ? LIMIT 1",
                    (user_id, stamp)).fetchone():
        return None  # emisión anterior a una ventana existente: no se crea un solapamiento
    if not can_open:
        return None  # sin registro de hoy
    end = _stamp(user, as_of + WINDOW)
    window_id = str(uuid.uuid4())
    conn.execute(
        "INSERT OR IGNORE INTO forecast_windows (id, user_id, start_at, end_at, features, model_version, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (window_id, user_id, stamp, end, _canonical(features), version, stamp),
    )
    rows = conn.execute(
        "SELECT id, start_at, end_at, model_version FROM forecast_windows "
        "WHERE user_id = ? AND start_at < ? AND end_at > ? "
        "ORDER BY start_at, id",
        (user_id, end, stamp),
    ).fetchall()
    winner = rows[0]
    if winner[0] != window_id:
        # Otra petición creó antes una ventana que se solaparía: se conserva la primera.
        conn.execute("DELETE FROM forecast_windows WHERE id = ? AND user_id = ?", (window_id, user_id))
        if not (winner[1] <= stamp < winner[2] and winner[3] == version):
            return None
    return _window(winner)


def _store_prediction(conn, user_id, prediction, revision, fingerprint):
    conn.execute(
        "INSERT INTO forecast_predictions (id, user_id, window_id, generated_at, model_revision, fingerprint, payload) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (prediction["id"], user_id, prediction["target_window"]["id"], prediction["generated_at"], revision,
         fingerprint, _canonical(prediction)),
    )


def _issue_diary_index(conn, user, as_of):
    user_id = user["id"]
    stamp = _stamp(user, as_of)
    model = ensure_model(conn, user, as_of)
    version = model["version"]
    frozen = conn.execute(
        "SELECT p.payload FROM forecast_windows w JOIN forecast_predictions p ON p.window_id = w.id "
        "WHERE w.user_id = ? AND p.user_id = ? AND w.model_version = ? AND w.start_at <= ? AND w.end_at > ? "
        "AND p.generated_at <= ? ORDER BY p.generated_at, p.rowid LIMIT 1",
        (user_id, user_id, version, stamp, stamp, stamp),
    ).fetchone()
    if frozen is not None:
        return json.loads(frozen[0])

    profile = _profile(user)
    index = personal.build_index(_read_days(conn, user_id), profile, profile["disease"], as_of)
    features = index["features"]
    window = _window_for(conn, user, as_of, features, True, version) if features else None
    prediction = {
        "id": str(uuid.uuid4()) if window else None,
        "generated_at": stamp,
        "target_window": window,
        "score": index["score"],
        "score_kind": "index",
        "model_version": version,
        "model_source": "personal_diary",
        "data_sufficiency": {
            "level": "preliminary" if features else "insufficient",
            "coverage": index["coverage"],
            "label_count": 0,
        },
        "type_scope": SCOPE_UNAVAILABLE,
        "episode_types": [],
        "factors": index["factors"],
        "missing_inputs": index["missing_inputs"],
        "disclaimer": personal.DISCLAIMER,
        "weather": missing_weather(),
    }
    if window:
        _store_prediction(conn, user_id, prediction, model["revision"], _digest([version, features]))
    return prediction


def issue(conn, user, as_of, weather=None) -> dict:
    """Emite (o revisa) la predicción para ``as_of``. Sin llamadas de red."""
    instant = to_utc(as_of)  # precisión real: el diario guarda microsegundos
    if not is_ms(user):
        return _issue_diary_index(conn, user, instant)
    as_of = _as_of(as_of)    # lo que se persiste va truncado al segundo
    user_id = user["id"]
    profile = _profile(user)
    if weather is None:
        weather = resolve_weather(conn, user, as_of, allow_network=False)
    else:
        weather = normalize_weather(weather)
    entries = [entry for entry in _read_days(conn, user_id) if isinstance(entry, dict) and entry.get("disease", "ms") == "ms"]
    features, meta = build_features(entries, profile, weather, instant)
    model = ensure_model(conn, user, as_of)
    scope = type_scope(user)
    episodes = [episode for episode in _read_episodes(conn, user_id) if _known_ms_episode(episode, instant)]
    extra = (scope, episodes)
    if not meta["sufficient"]:
        # Estimación base: score numérico, sin ventana entrenable ni instantánea persistida.
        return _build_prediction(None, None, instant, model, features, meta, weather, *extra)
    window = _window_for(conn, user, as_of, features, meta["today_entry"], MODEL_VERSION)
    if window is None:
        return _build_prediction(None, None, instant, model, features, meta, weather, *extra)
    fingerprint = _digest([features, model["revision"], weather, meta["coverage"],
                           TYPE_MODEL_VERSION, scope, diary_counts(episodes, instant)])
    last = conn.execute(
        "SELECT fingerprint, payload FROM forecast_predictions WHERE window_id = ? AND user_id = ? AND generated_at <= ? "
        "ORDER BY generated_at DESC, rowid DESC LIMIT 1",
        (window["id"], user_id, iso(as_of)),
    ).fetchone()
    if last is not None and last[0] == fingerprint:
        return json.loads(last[1])
    prediction_id = str(uuid.uuid4())
    prediction = _build_prediction(prediction_id, window, instant, model, features, meta, weather, *extra)
    _store_prediction(conn, user_id, prediction, model["revision"], fingerprint)
    return prediction


# --- Etiquetas ---------------------------------------------------------------------------

def save_outcome(conn, user, window_id, worsening, as_of) -> dict:
    """Guarda ``worsening`` (True/False) o lo retira (None) para una ventana cerrada propia."""
    if worsening is not None and not isinstance(worsening, bool):
        raise HTTPException(422, "Cal indicar sí, no o retirar la resposta.")
    as_of = to_utc(as_of)
    user_id = user["id"]
    scope, version = _window_scope(user)
    row = conn.execute(
        "SELECT id, start_at, end_at FROM forecast_windows w "
        f"WHERE id = ? AND user_id = ? AND {scope}",
        (str(window_id), user_id, version),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "No s'ha trobat la finestra de predicció.")
    if as_of < to_utc(row[2]):
        raise HTTPException(409, "La finestra encara no s'ha tancat. Podràs confirmar-la quan acabi.")
    existing = conn.execute(
        "SELECT worsening, updated_at FROM forecast_outcomes WHERE window_id = ? AND user_id = ?",
        (row[0], user_id),
    ).fetchone()
    if existing is not None and as_of < to_utc(existing[1]):
        raise HTTPException(409, "Ja hi ha una resposta més recent per a aquesta finestra.")
    current = None if existing is None or existing[0] is None else bool(existing[0])
    if existing is not None and current == worsening:
        return _outcome(row, current, existing[1])
    if existing is None and worsening is None:
        return _outcome(row, None, _stamp(user, as_of))
    stamp = _stamp(user, as_of)
    conn.execute(
        "INSERT INTO forecast_outcomes (window_id, user_id, worsening, updated_at) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(window_id) DO UPDATE SET worsening = excluded.worsening, updated_at = excluded.updated_at",
        (row[0], user_id, None if worsening is None else int(worsening), stamp),
    )
    ensure_model(conn, user, as_of)
    return _outcome(row, worsening, stamp)


# --- Estado completo ---------------------------------------------------------------------

def _is_crisis(episode) -> bool:
    """Brote marcado por la persona: tipus «relapse» o algún signo de crisis."""
    return episode.get("reported_type") == "relapse" or bool(episode.get("crisis_signs"))


def _known_ms_episode(episode, as_of) -> bool:
    if not isinstance(episode, dict) or episode.get("disease", "ms") != "ms":
        return False
    try:
        return all(not episode.get(key) or to_utc(episode[key]) <= as_of for key in ("recorded_at", "updated_at"))
    except (TypeError, ValueError):
        return False


def _recent_crisis(conn, user_id, as_of) -> bool:
    """Hay un posible brote que empezó en los últimos ``CRISIS_HORIZON``."""
    for episode in _read_episodes(conn, user_id):
        if not _known_ms_episode(episode, as_of) or not _is_crisis(episode):
            continue
        try:
            start = to_utc(episode["start_at"])
        except (KeyError, TypeError, ValueError):
            continue
        if as_of - CRISIS_HORIZON <= start <= as_of:
            return True
    return False


def _qualifying_episodes(conn, user_id, as_of, *, known_only=False):
    episodes = []
    for episode in _read_episodes(conn, user_id):
        if not isinstance(episode, dict) or episode.get("disease", "ms") != "ms":
            continue
        if known_only and not _known_ms_episode(episode, as_of):
            continue
        intensity = number(episode.get("intensity")) or 0.0
        impact = number(episode.get("impact")) or 0.0
        # Un brot marcat pel pacient (tipus «relapse» o signes de crisi) compta sempre, sigui quina sigui la
        # intensitat: suggereix «empitjorament» a les finestres que el cobreixen perquè el pacient ho confirmi.
        if intensity < 2 and impact < 2 and not _is_crisis(episode):
            continue
        try:
            start = to_utc(episode["start_at"])
            end = to_utc(episode["end_at"]) if episode.get("end_at") else as_of
        except (KeyError, TypeError, ValueError):
            continue
        if end <= start:
            end = start + timedelta(seconds=1)
        episodes.append((start, end))
    return episodes


def forecast_state(conn, user, as_of, weather=None) -> dict:
    instant = to_utc(as_of)
    user_id = user["id"]
    current = issue(conn, user, instant, weather)
    model = ensure_model(conn, user, instant)
    stamp = _stamp(user, instant)
    scope, version = _window_scope(user)
    ms = is_ms(user)
    rows = conn.execute(
        "SELECT w.id, w.start_at, w.end_at FROM forecast_windows w "
        "LEFT JOIN forecast_outcomes o ON o.window_id = w.id AND o.user_id = w.user_id AND o.updated_at <= ? "
        "WHERE w.user_id = ? AND w.end_at <= ? AND w.end_at >= ? "
        f"AND {scope} AND o.worsening IS NULL ORDER BY w.start_at, w.id",
        (stamp, user_id, stamp, _stamp(user, instant - PENDING_HORIZON), version),
    ).fetchall()
    episodes = _qualifying_episodes(conn, user_id, instant, known_only=True) if ms and rows else []
    pending = []
    for row in rows:
        start, end = to_utc(row[1]), to_utc(row[2])
        suggested = any(ep_start < end and ep_end > start for ep_start, ep_end in episodes)
        pending.append({**_window(row), "episode_suggested": suggested})
    outcomes = [
        _outcome(row, bool(row[3]), row[4])
        for row in conn.execute(
            "SELECT w.id, w.start_at, w.end_at, o.worsening, o.updated_at FROM forecast_outcomes o "
            "JOIN forecast_windows w ON w.id = o.window_id "
            "WHERE o.user_id = ? AND w.user_id = ? AND o.worsening IS NOT NULL "
            f"AND {scope} AND w.end_at <= ? AND o.updated_at <= ? "
            "ORDER BY w.start_at DESC, w.id",
            (user_id, user_id, version, stamp, stamp),
        ).fetchall()
    ]
    return {
        "current": current,
        "pending": pending,
        "outcomes": outcomes,
        "recent_crisis": ms and _recent_crisis(conn, user_id, instant),
        "model": {"label_count": model["label_count"], "version": model["version"], "revision": model["revision"]},
    }


def export_data(conn, user_id) -> dict:
    windows = [
        {"id": r[0], "start_at": r[1], "end_at": r[2], "features": json.loads(r[3]), "model_version": r[4]}
        for r in conn.execute(
            "SELECT id, start_at, end_at, features, model_version FROM forecast_windows WHERE user_id = ? "
            "ORDER BY start_at", (user_id,)).fetchall()
    ]
    predictions = [
        json.loads(r[0]) for r in conn.execute(
            "SELECT payload FROM forecast_predictions WHERE user_id = ? ORDER BY generated_at, rowid",
            (user_id,)).fetchall()
    ]
    outcomes = [
        {"id": r[0], "worsening": None if r[1] is None else bool(r[1]), "updated_at": r[2]}
        for r in conn.execute(
            "SELECT window_id, worsening, updated_at FROM forecast_outcomes WHERE user_id = ? ORDER BY window_id",
            (user_id,)).fetchall()
    ]
    model = conn.execute(
        "SELECT version, revision, label_count, weights, updated_at FROM forecast_models WHERE user_id = ?",
        (user_id,)).fetchone()
    cache = conn.execute(
        "SELECT latitude, longitude, fetched_at FROM forecast_weather_cache WHERE user_id = ?", (user_id,),
    ).fetchone()
    return {
        "windows": windows,
        "predictions": predictions,
        "outcomes": outcomes,
        "model": None if model is None else {
            "version": model[0], "revision": model[1], "label_count": model[2],
            "weights": json.loads(model[3]), "updated_at": model[4],
        },
        "weather_cache": None if cache is None else {
            "latitude": cache[0], "longitude": cache[1], "fetched_at": cache[2],
        },
    }
