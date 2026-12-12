import re
from datetime import UTC, date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
)

import json

from .catalog import (
    CATALOG_IDS,
    COMPLETENESS_IDS,
    CRISIS_SIGN_IDS,
    DEFAULT_DISEASE,
    DISEASES,
    TERNARY_IDS,
    favorites_for,
    ids_for,
    signs_for,
)


DEFAULT_TIMEZONE = "Europe/Madrid"
Ordinal = Annotated[int, Field(strict=True, ge=0, le=3)]
ShortText = Annotated[str, StringConstraints(max_length=100)]
Password = Annotated[str, StringConstraints(min_length=8, max_length=1024)]


def parse_date(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Invalid local date")
    return date.fromisoformat(value)


def parse_timestamp(value):
    if not isinstance(value, str) or "T" not in value:
        raise ValueError("Invalid timestamp")
    instant = datetime.fromisoformat(value)
    if instant.utcoffset() is None:
        raise ValueError("Timestamp must have a UTC offset")
    try:
        return instant.astimezone(UTC)
    except OverflowError as error:
        raise ValueError("Timestamp outside supported range") from error


def validate_alias(value):
    if not isinstance(value, str) or not re.fullmatch(r"DEMO-[A-Z0-9]{4,16}", value):
        raise ValueError("Invalid alias")
    return value


def validate_values(values):
    if not values.keys() <= CATALOG_IDS:
        raise ValueError("Unknown catalog item")
    return values


def check_day(values, disease):
    if not values.keys() <= ids_for(disease):
        raise ValueError("Hi ha símptomes que no són d’aquesta patologia.")


def check_episode(symptoms, signs, reported_type, disease):
    if not set(symptoms) <= ids_for(disease):
        raise ValueError("Hi ha símptomes que no són d’aquesta patologia.")
    if not set(signs or ()) <= dict(signs_for(disease)).keys():
        raise ValueError("Hi ha signes que no són d’aquesta patologia.")
    # Brot i pseudobrot són termes de l'EM: no descriuen una fluctuació ni una progressió.
    if disease != "ms" and reported_type in ("relapse", "pseudo"):
        raise ValueError("Aquest tipus d’episodi només existeix a l’esclerosi múltiple.")


LocalDate = Annotated[date, BeforeValidator(parse_date)]
Timestamp = Annotated[datetime, BeforeValidator(parse_timestamp)]
Alias = Annotated[str, BeforeValidator(validate_alias)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Login(Input):
    alias: Alias
    password: Password


class Register(Login):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    # Nombre público del foro (docs/forum.md). Opcional; no hay ningún campo de rol.
    username: Annotated[str, StringConstraints(max_length=64)] | None = None


class Consents(Input):
    health: StrictBool
    weather: StrictBool
    research: StrictBool


class Location(Input):
    mode: Literal["city", "gps"]
    city: Literal["Barcelona", "Girona", "Lleida", "Tarragona"] | None = None
    latitude: Annotated[float, Field(strict=True, ge=-90, le=90)] | None = None
    longitude: Annotated[float, Field(strict=True, ge=-180, le=180)] | None = None

    @model_validator(mode="after")
    def check_mode(self):
        if self.mode == "city":
            if self.city is None or self.latitude is not None or self.longitude is not None:
                raise ValueError("Invalid city location")
        else:
            if self.city is not None or self.latitude is None or self.longitude is None:
                raise ValueError("Invalid GPS location")
            self.latitude = round(self.latitude, 1)
            self.longitude = round(self.longitude, 1)
        return self


class Profile(Input):
    complete: StrictBool
    timezone: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    # Patologia del perfil. PUT /profile l'exigeix en completar l'enquesta i després no deixa canviar-la.
    disease: Literal[tuple(DISEASES)] | None = None
    # Subtipus d'esclerosi múltiple: no s'ha de confondre amb ``disease``.
    diagnosis: Literal["rrms", "spms", "ppms", "unknown"] | None = None
    favorites: Annotated[list[str], Field(max_length=2)] | None = None
    baseline: dict[str, Ordinal | None] | None = None
    heat_sensitivity: Ordinal | None = None
    cold_sensitivity: Ordinal | None = None
    typical_sleep: Ordinal | None = None
    triggers: Annotated[list[ShortText], Field(max_length=30)] | None = None
    prior_frequency: Literal["never", "rare", "monthly", "weekly", "unknown"] | None = None
    prior_impact: Ordinal | None = None
    prior_signs: Annotated[list[ShortText], Field(max_length=30)] | None = None
    last_worsening: LocalDate | None = None
    location: Location | None = None

    @field_validator("timezone")
    @classmethod
    def check_timezone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError) as error:
            raise ValueError("Unknown time zone") from error
        return value

    @field_validator("favorites")
    @classmethod
    def check_favorites(cls, values):
        if values is not None and (len(set(values)) != len(values) or not set(values) <= CATALOG_IDS):
            raise ValueError("Invalid favorites")
        return values

    @field_validator("baseline")
    @classmethod
    def check_baseline(cls, values):
        return validate_values(values) if values is not None else None

    @model_validator(mode="after")
    def check_own_disease(self):
        if self.disease is not None:
            self.check_disease(self.disease)
        return self

    def check_disease(self, disease):
        if self.diagnosis is not None and disease != "ms":
            raise ValueError("El subtipus només existeix a l’esclerosi múltiple.")
        if not set(self.favorites or ()) <= favorites_for(disease):
            raise ValueError("Els símptomes preferits no són d’aquesta patologia.")
        if not (self.baseline or {}).keys() <= ids_for(disease):
            raise ValueError("Els valors habituals no són d’aquesta patologia.")

    def as_record(self):
        profile = self.model_dump(mode="json", exclude_none=True)
        # Un perfil complet desat sempre indica la patologia. PUT /profile ja ha rebutjat abans els que no en porten.
        if self.complete:
            profile.setdefault("disease", DEFAULT_DISEASE)
        profile.setdefault("favorites", [])
        profile.setdefault("baseline", {})
        profile.setdefault("triggers", [])
        profile.setdefault("prior_signs", [])
        profile.setdefault("location", None)
        return profile


class DailyInput(Input):
    values: dict[str, Ordinal | None] = Field(default_factory=dict)
    usual: StrictBool | None = None
    worsening: StrictBool | None = None

    @field_validator("values")
    @classmethod
    def check_values(cls, values):
        validate_values(values)
        if any(values[key] not in (0, 1, None) for key in values.keys() & TERNARY_IDS):
            raise ValueError("Invalid context value")
        return values

    def check_disease(self, disease):
        check_day(self.values, disease)

    @property
    def complete(self):
        return self.usual is not None or sum(self.values.get(key) is not None for key in COMPLETENESS_IDS) >= 4


PROVENANCE_FIELDS = ("symptom_change", "reported_type", "type_source", "crisis_signs")
SERVER_EPISODE_FIELDS = ("recorded_at", "updated_at")


class EpisodeInput(Input):
    start_at: Timestamp
    end_at: Timestamp | None = None
    symptoms: Annotated[list[str], Field(max_length=len(CATALOG_IDS))]
    intensity: Annotated[int, Field(strict=True, ge=1, le=3)]
    impact: Ordinal
    notes: Annotated[str, StringConstraints(max_length=4000)] = ""
    infection: StrictBool | None = None
    classification: Literal["self_reported", "pending_review"]
    # Procedencia opcional (contrato «Revisión del predictor tras PR #4»). Omitir un campo en PUT
    # conserva el valor guardado; enviarlo como null lo borra. Ningún campo se infiere de los síntomas.
    symptom_change: Literal["new", "usual_worse", "unknown"] | None = None
    reported_type: Literal["relapse", "pseudo", "fatigue", "other"] | None = None
    type_source: Literal["suspected", "self_reported", "clinician_reported"] | None = None
    # Signes d'una possible crisi (pèrdua de visió, d'audició...). Llista buida o null: cap. Ometre'l en un
    # PUT conserva el valor guardat.
    crisis_signs: list[Literal[CRISIS_SIGN_IDS]] | None = None
    # Atributos de servidor. Se aceptan para que un cliente pueda reenviar el Episode leído, pero se
    # ignoran: el servidor genera siempre los timestamps UTC.
    recorded_at: Annotated[str | None, Field(exclude=True)] = None
    updated_at: Annotated[str | None, Field(exclude=True)] = None

    @field_validator("crisis_signs")
    @classmethod
    def check_crisis_signs(cls, values):
        if values is not None and len(set(values)) != len(values):
            raise ValueError("Invalid crisis signs")
        return values or None

    @field_validator("symptoms")
    @classmethod
    def check_symptoms(cls, values):
        if len(set(values)) != len(values) or not set(values) <= CATALOG_IDS:
            raise ValueError("Invalid symptoms")
        return values

    @model_validator(mode="after")
    def check_interval(self):
        if self.end_at is not None and self.end_at < self.start_at:
            raise ValueError("Invalid episode interval")
        return self

    @model_validator(mode="after")
    def check_type_pair(self):
        sent = {"reported_type", "type_source"} & self.model_fields_set
        if sent and len(sent) != 2:
            raise ValueError("Type and its source must be sent together")
        if (self.reported_type is None) != (self.type_source is None):
            raise ValueError("Type and its source must both be set or both be null")
        return self

    def check_disease(self, disease):
        check_episode(self.symptoms, self.crisis_signs, self.reported_type, disease)

    def provenance(self):
        """Campos de procedencia presentes en la petición (los omitidos se conservan al editar)."""
        values = {name: getattr(self, name) for name in PROVENANCE_FIELDS if name in self.model_fields_set}
        if values.get("crisis_signs") is not None:
            values["crisis_signs"] = json.dumps(values["crisis_signs"])
        return values

    def as_record(self):
        record = self.model_dump(exclude=set(PROVENANCE_FIELDS))
        record["start_at"] = self.start_at.isoformat()
        record["end_at"] = self.end_at.isoformat() if self.end_at is not None else None
        return record
