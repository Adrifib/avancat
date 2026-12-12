"""Població fictícia de demostració: 30 pacients i 10 professionals verificats, tots marcats com a ficticis.

Cada pacient té perfil, diari de 6 setmanes, episodis (alguns brots amb signes), prediccions confirmades,
informes, publicacions al fòrum que encaixen amb el seu perfil i, si té equip, xats amb els seus professionals
que es basen en el seu propi diari i episodis. És determinista (mateixa llavor) i les dates són relatives a avui.

S'activa en arrencar el servidor si ``DEMA_SEED_POPULATION`` no és ``0``. Cap dada és real: els noms d'usuari
són inventats, no hi ha noms, DNI ni correus. Accés per provar-ho: pacients amb l'identificador ``DEMO-PAC01`` …
``DEMO-PAC30`` (EM), ``DEMO-MAL01`` … ``DEMO-MAL07`` (una per cada altra malaltia) i professionals pel nom d'usuari a /pro/, tots amb la contrasenya ``DEMO_PASSWORD``.
"""
import json
import os
import re
import random
import secrets
from datetime import UTC, date, datetime, time, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

DEMO_PASSWORD = "demo1234"
SEED = 2026
TZ = "Europe/Madrid"
DAYS = 42
FIRST_ALIAS = "DEMO-PAC01"

CITIES = ["Barcelona", "Girona", "Lleida", "Tarragona"]

# (username, interès, diagnòstic, sensibilitat a la calor 0–3, fatiga basal 0–2, té un brot recent)
PATIENTS = [
    ("lluna_mar", "platja", "rrms", 2, 1, True), ("pol_runner", "esport", "rrms", 3, 0, False),
    ("aina.tarda", "feina", "rrms", 1, 1, False), ("marc_bcn", "feina", "rrms", 1, 1, True),
    ("nuria_te", "cuina", "spms", 2, 2, False), ("jan.lectures", "estudis", "rrms", 0, 1, False),
    ("carla_ioga", "esport", "rrms", 2, 1, True), ("biel_sk8", "esport", "rrms", 1, 0, False),
    ("rita_cuina", "cuina", "rrms", 3, 1, False), ("oriol.nit", "nit", "rrms", 1, 2, True),
    ("mia_dibuixa", "art", "rrms", 1, 1, False), ("pau_muntanya", "esport", "spms", 2, 1, False),
    ("iris_pintora", "art", "rrms", 2, 1, True), ("eloi.cafe", "feina", "unknown", 1, 1, False),
    ("berta_jardi", "jardi", "ppms", 3, 2, False), ("quim_bici", "esport", "rrms", 2, 0, True),
    ("mar_estudia", "estudis", "rrms", 1, 1, False), ("arnau.musica", "art", "rrms", 0, 1, False),
    ("clara_mare2", "familia", "rrms", 2, 2, True), ("dani_teletreball", "feina", "rrms", 1, 1, False),
    ("judit.platja", "platja", "rrms", 3, 1, False), ("xavi_futbol", "esport", "spms", 1, 1, False),
    ("neus_avia", "familia", "ppms", 2, 2, False), ("roc_programa", "feina", "rrms", 0, 1, True),
    ("alba_dansa", "esport", "rrms", 2, 1, False), ("gerard.cuiner", "cuina", "rrms", 3, 1, False),
    ("emma_llibres", "estudis", "rrms", 1, 1, True), ("sergi_tren", "feina", "spms", 1, 2, False),
    ("ona_natacio", "esport", "rrms", 2, 0, False), ("victor_fotos", "art", "rrms", 1, 1, False),
]

# (username, especialitat, centre)
PROFESSIONALS = [
    ("neuro_vidal", "neurologia", "Unitat d’EM fictícia · Hospital de demostració Nord"),
    ("neuro_soler", "neurologia", "Unitat d’EM fictícia · Hospital de demostració Sud"),
    ("neuro_puig", "neurologia", "Consulta de neurologia fictícia de Girona"),
    ("neuro_ferrer", "neurologia", "Consulta de neurologia fictícia de Lleida"),
    ("neuro_camps", "neurologia", "Consulta de neurologia fictícia de Tarragona"),
    ("infermeria_em_bosch", "infermeria", "Hospital de dia fictici · Nord"),
    ("infermeria_em_riera", "infermeria", "Hospital de dia fictici · Sud"),
    ("infermeria_em_mas", "infermeria", "Atenció primària fictícia"),
    ("fisio_costa", "fisioteràpia", "Centre de rehabilitació fictici"),
    ("psico_vila", "psicologia", "Servei de psicologia clínica fictici"),
]

# Un únic pacient fictici per cada malaltia afegida, amb poques dades i sense brots.
# (codi, username neutre: el perfil públic no ha de revelar la malaltia, professional que el segueix)
DISEASE_PATIENTS = [
    ("alzheimer", "teo_brisa", "neuro_vidal"), ("parkinson", "ines_roure", "neuro_soler"),
    ("als", "hugo_riu", "neuro_puig"), ("huntington", "vera_pi", "neuro_ferrer"),
    ("duchenne", "nil_far", "neuro_camps"), ("mg", "olga_cel", "neuro_vidal"), ("sma", "iu_bosc", "neuro_soler"),
]
COMMON_ITEMS = ("fatigue", "pain", "sleep_quality", "stress", "mood")

# Comptes de professional amb contrasenya pròpia, demanats per a la demo (ficticis, verificats).
# (username, identificador, contrasenya, especialitat, centre, pacients associats)
EXTRA_PROFESSIONALS = [
    ("dr.mijo", "DEMO-DRMIJO", "mijomijo", "neurologia", "Consulta de neurologia fictícia · Demo",
     ["lluna_mar", "pol_runner", "aina.tarda", "marc_bcn"]),
]

SIGNS_BY_DIAGNOSIS = {
    "rrms": [["vision_loss"], ["numbness", "limb_weakness"], ["double_vision", "balance"], ["numbness"],
             ["vision_loss", "numbness"], ["balance", "limb_weakness"], ["hearing_loss", "balance"]],
    "spms": [["limb_weakness", "balance"], ["bladder", "limb_weakness"]],
    "ppms": [["limb_weakness"], ["balance", "bladder"]],
    "unknown": [["numbness"]],
}
SIGN_TEXT = {
    "vision_loss": "la visió borrosa d’un ull", "double_vision": "visió doble", "hearing_loss": "una orella com tapada",
    "speech": "dificultat per parlar", "balance": "mareig i poc equilibri", "numbness": "formigueig a la mà i al braç",
    "limb_weakness": "la cama dreta sense força", "facial": "la cara adormida", "bladder": "urgència per orinar",
    "cognitive": "el cap espès", "other": "coses noves",
}


def enabled():
    return os.environ.get("DEMA_SEED_POPULATION", "1") != "0"


def _stamp(moment):
    return moment.astimezone(UTC).replace(microsecond=0).isoformat()


class Builder:
    def __init__(self, conn):
        from backend.core.auth import derive_password

        self.conn = conn
        self.rng = random.Random(SEED)
        self.zone = ZoneInfo(TZ)
        self.now = datetime.now(UTC).replace(microsecond=0)
        self.today = self.now.astimezone(self.zone).date()
        self.salt = secrets.token_bytes(16)
        self.hash = derive_password(DEMO_PASSWORD, self.salt)
        self.ids = {}
        self.users = {}
        self.crises = {}
        self.diaries = {}

    def at(self, day, hour, minute=0):
        return datetime.combine(day, time(hour, minute), tzinfo=self.zone)

    # --- comptes -------------------------------------------------------------------------------
    def account(self, alias, username, profile, health, role, verification):
        from backend.community import store
        from backend.core.store import user_from_row

        consents = {"health": health, "weather": health, "research": False, "version": "1",
                    "updated_at": _stamp(self.now - timedelta(days=DAYS + 5))}
        row = self.conn.execute("""
            INSERT INTO users (id, alias, name, demo, password_hash, password_salt, profile, consents)
            VALUES (?, ?, ?, 0, ?, ?, ?, ?) RETURNING *
        """, (str(uuid4()), alias, re.split(r"[._]", username)[0].capitalize(), self.hash, self.salt, json.dumps(profile),
              json.dumps(consents))).fetchone()
        store.set_username(self.conn, row["id"], username, validate=False)
        store.set_role(self.conn, row["id"], role, verification, fictitious=True)
        self.ids[username] = row["id"]
        self.users[username] = user_from_row(row)
        return row["id"]

    def patients(self):
        from backend.core.models import Profile

        for index, (username, interest, diagnosis, heat, base, crisis) in enumerate(PATIENTS):
            rng = random.Random(SEED + index)
            favorites = rng.sample(["pain", "concentration", "weakness", "sensory", "vision", "mobility", "spasticity"], 2)
            triggers = (["Calor"] if heat >= 2 else []) + rng.sample(["Dormir poc", "Estrès", "Infeccions", "Esforç físic", "Fred"], 1)
            profile = Profile(
                complete=True, timezone=TZ, diagnosis=diagnosis, favorites=favorites,
                baseline={"fatigue": base, "pain": rng.randint(0, 1), "sleep_quality": 2, "activity": 2,
                          "stress": 1, "concentration": rng.randint(0, 1)},
                heat_sensitivity=heat, cold_sensitivity=rng.randint(0, 2), typical_sleep=rng.randint(1, 3),
                triggers=triggers, prior_frequency=rng.choice(["rare", "monthly", "monthly", "weekly"]),
                prior_impact=rng.randint(1, 3), prior_signs=["Fatiga"],
                location={"mode": "city", "city": CITIES[index % len(CITIES)]},
            ).as_record()
            self.account(f"DEMO-PAC{index + 1:02d}", username, profile, True, "patient", None)
            self.diary(username, index, heat, base, crisis, diagnosis)

    def professionals(self):
        from backend.community.store import set_professional_contact

        for index, (username, specialty, center) in enumerate(PROFESSIONALS):
            user_id = self.account(f"DEMO-DOC{index + 1:02d}", username, {"complete": False, "timezone": TZ},
                                   False, "professional", "verified")
            set_professional_contact(self.conn, user_id, {
                "center": center, "phone": f"+34 900 000 {100 + index:03d}", "email": None,
                "hours": ["Dilluns i dimecres de 9 a 14", "Dimarts i dijous de 15 a 19", "De dilluns a divendres de 8 a 15"][index % 3],
            })

    # --- diari i episodis --------------------------------------------------------------------------
    def diary(self, username, index, heat, base, crisis, diagnosis):
        from backend.core.models import DailyInput, EpisodeInput
        from backend.core.store import insert_episode, write_day
        from backend.forecast import synthetic_weather

        rng = random.Random(SEED * 7 + index)
        user_id = self.ids[username]
        skip = rng.choice([0.05, 0.1, 0.15, 0.25, 0.35])
        crisis_day = self.today - timedelta(days=rng.randint(6, 24)) if crisis else None
        signs = rng.choice(SIGNS_BY_DIAGNOSIS[diagnosis]) if crisis else []
        hot_days = {self.today - timedelta(days=offset) for offset in rng.sample(range(2, DAYS), 4)} if heat >= 2 else set()
        mood = 0.0
        days = {}
        for offset in range(DAYS, 0, -1):
            day = self.today - timedelta(days=offset)
            mood = max(-1.0, min(1.0, mood * 0.7 + rng.uniform(-0.5, 0.5)))
            if rng.random() < skip and not (crisis_day and abs((day - crisis_day).days) <= 2):
                continue
            near = (day - crisis_day).days if crisis_day else 99
            in_crisis = 0 <= near <= 5
            hot = day in hot_days
            fatigue = round(base + mood + (1.5 if in_crisis else 0) + (1 if hot else 0))
            fatigue = max(0, min(3, fatigue))
            values = {
                "fatigue": fatigue, "pain": max(0, min(3, round(rng.uniform(0, 1.4) + (0.6 if in_crisis else 0)))),
                "sleep_quality": max(0, min(3, round(2 - mood - (1 if in_crisis else 0)))),
                "activity": max(0, min(3, round(2 - fatigue / 2 + rng.uniform(-0.5, 0.5)))),
                "stress": max(0, min(3, round(1 + mood * 0.8 + rng.uniform(-0.4, 0.6)))),
                "mood": max(0, min(3, round(2 - mood * 0.8 - (1 if in_crisis else 0)))),
                "concentration": max(0, min(3, round(fatigue / 2 + rng.uniform(-0.3, 0.5)))),
                "vision": (2 if in_crisis and near <= 3 else 1) if in_crisis and ({"vision_loss", "double_vision"} & set(signs)) else 0,
                "sensory": (2 if in_crisis else 0) if "numbness" in signs else (1 if rng.random() < 0.08 else 0),
                "weakness": (2 if in_crisis else 0) if "limb_weakness" in signs else (1 if fatigue >= 3 else 0),
                "mobility": (2 if in_crisis else 0) if {"balance", "limb_weakness"} & set(signs) else 0,
                "urinary": 2 if in_crisis and "bladder" in signs else 0,
                "thermal_exposure": 2 if hot else 0,
                "infection": 1 if rng.random() < 0.03 else 0,
            }
            worsening = fatigue >= base + 2 or in_crisis
            noon = self.at(day, 21).astimezone(UTC)
            write_day(self.conn, user_id, day, TZ, DailyInput(values=values, usual=not worsening and fatigue <= base + 1,
                                                              worsening=worsening),
                      synthetic_weather(noon, profile_key=user_id), noon)
            days[day.isoformat()] = values
        self.diaries[username] = days

        if crisis_day:
            start = self.at(crisis_day, rng.choice([7, 8, 10, 19]))
            clinician = rng.random() < 0.4
            insert_episode(self.conn, user_id, str(uuid4()), EpisodeInput(
                start_at=start.isoformat(), end_at=min(start + timedelta(days=rng.randint(3, 6)), self.now - timedelta(hours=1)).isoformat(),
                symptoms=sorted({"fatigue"} | {"vision" for s in signs if "vision" in s} | {"sensory" for s in signs if s == "numbness"}
                                | {"weakness" for s in signs if s == "limb_weakness"} | {"mobility" for s in signs if s == "balance"}),
                intensity=3, impact=rng.choice([2, 3]), notes=f"Des d’avui noto {', '.join(SIGN_TEXT[s] for s in signs)}.",
                infection=False, classification="pending_review" if not clinician else "self_reported",
                reported_type="relapse", type_source="clinician_reported" if clinician else "suspected", crisis_signs=signs,
            ), start + timedelta(hours=2))
            self.crises[username] = {"start": start, "signs": signs}
        for day in sorted(hot_days):
            if day.isoformat() not in days:
                continue
            start = self.at(day, 16)
            insert_episode(self.conn, user_id, str(uuid4()), EpisodeInput(
                start_at=start.isoformat(), end_at=(start + timedelta(hours=5)).isoformat(),
                symptoms=["fatigue", "weakness"], intensity=2, impact=1,
                notes="Amb la calor de la tarda les cames em pesaven més; al vespre ha passat.",
                infection=False, classification="self_reported", reported_type="pseudo", type_source="suspected",
            ), start + timedelta(hours=6))
            break

    def predictions(self):
        """Tres prediccions recents per pacient, confirmades segons el seu propi diari."""
        from backend.forecast import issue, save_outcome, synthetic_weather

        for username, user_id in list(self.ids.items())[:len(PATIENTS)]:
            user = self.users[username]
            for offset in (4, 3, 2):
                day = self.today - timedelta(days=offset)
                instant = self.at(day, 21, 30).astimezone(UTC)
                result = issue(self.conn, {**user, "today": day.isoformat()}, instant,
                               weather=synthetic_weather(instant, profile_key=user_id))
                window = result.get("target_window")
                if not window:
                    continue
                following = self.diaries[username].get((day + timedelta(days=1)).isoformat())
                if following is None:
                    continue
                base = user["profile"]["baseline"]["fatigue"]
                save_outcome(self.conn, user, window["id"], following["fatigue"] >= base + 2 or following["vision"] >= 2,
                             datetime.fromisoformat(window["end_at"]) + timedelta(hours=1))

    # --- equip sanitari i xats -----------------------------------------------------------------------
    def relation(self, patient, professional, accepted_days_ago, reports=True, status="active", requested_by="professional"):
        requested = self.now - timedelta(days=accepted_days_ago + 1)
        relation_id = str(uuid4())
        permissions = {"daily": False, "episodes": False, "predictions": False, "costs": False, "reports": reports}
        self.conn.execute("""
            INSERT INTO care_relations (id, patient_id, professional_id, status, requested_at, accepted_at, permissions,
                                        requested_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (relation_id, self.ids[patient], self.ids[professional], status, _stamp(requested),
              _stamp(requested + timedelta(hours=5)) if status == "active" else None, json.dumps(permissions), requested_by))
        return relation_id

    def message(self, relation_id, sender, moment, body, read=True):
        self.conn.execute("INSERT INTO care_messages (id, relation_id, sender_id, body, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?)",
                          (str(uuid4()), relation_id, self.ids[sender], body, _stamp(moment),
                           _stamp(moment + timedelta(minutes=40)) if read else None))

    def week_fatigue(self, patient, start, end):
        values = [entry["fatigue"] for day, entry in self.diaries[patient].items() if start <= day <= end]
        return (sum(values) / len(values), len(values)) if values else (None, 0)

    def care(self):
        neuros = [name for name, specialty, _ in PROFESSIONALS if specialty == "neurologia"]
        nurses = [name for name, specialty, _ in PROFESSIONALS if specialty == "infermeria"]
        for index, (patient, interest, diagnosis, heat, base, crisis) in enumerate(PATIENTS):
            rng = random.Random(SEED * 13 + index)
            if index % 10 == 9:
                continue  # alguns pacients encara no tenen equip associat
            neuro = neuros[index % len(neuros)]
            relation = self.relation(patient, neuro, rng.randint(30, 40), reports=index % 7 != 3)
            self.neuro_chat(relation, patient, neuro, index)
            if index % 3 != 2:
                nurse = nurses[index % len(nurses)]
                relation = self.relation(patient, nurse, rng.randint(25, 35), reports=True)
                self.nurse_chat(relation, patient, nurse, heat, index)
            if diagnosis in ("spms", "ppms") or interest == "esport" and index % 2:
                relation = self.relation(patient, "fisio_costa", rng.randint(10, 20), reports=False)
                start = self.now - timedelta(days=9)
                self.message(relation, "fisio_costa", start, "Hola! Tal com vam parlar, et deixo per aquí els exercicis d’equilibri: 3 sèries cada matí.")
                self.message(relation, patient, start + timedelta(hours=3), "Gràcies! Els faré abans d’esmorzar, que és quan tinc més energia.")
            if index % 8 == 4:
                self.relation(patient, "psico_vila", 0, reports=False, status="pending")
            if index % 11 == 5:
                self.relation(patient, neuros[(index + 1) % len(neuros)], 0, status="pending", requested_by="patient")

    def neuro_chat(self, relation, patient, neuro, index):
        start = self.now - timedelta(days=30)
        self.message(relation, neuro, start, f"Hola, {patient}. Ja et tinc associat a la web. Per aquí em pots escriure dubtes no urgents; "
                                              "si tens signes nous de cop, truca al centre o al 112.")
        self.message(relation, patient, start + timedelta(hours=2), "Perfecte, gràcies! Aniré omplint el diari cada dia.")
        crisis = self.crises.get(patient)
        if crisis:
            moment = crisis["start"] + timedelta(hours=3)
            signs = ", ".join(SIGN_TEXT[s] for s in crisis["signs"])
            self.message(relation, patient, moment, f"Bon dia. Des d’aquest matí tinc {signs}. Ho he marcat com a possible brot a l’app.")
            self.message(relation, neuro, moment + timedelta(hours=1, minutes=20),
                         "Gràcies per avisar. He vist l’informe del brot. Tens febre o alguna infecció aquests dies?")
            self.message(relation, patient, moment + timedelta(hours=2), "No, cap febre ni infecció.")
            self.message(relation, neuro, moment + timedelta(hours=2, minutes=30),
                         "D’acord. Et truquen del centre per veure’t demà a primera hora. Si empitjora avui mateix, vés a urgències.")
            later = crisis["start"] + timedelta(days=5)
            if later < self.now - timedelta(hours=2):
                self.message(relation, neuro, later, "Com evolucionen els símptomes des de la visita?")
                self.message(relation, patient, later + timedelta(hours=4), "Bastant millor. Encara noto una mica de cansament, però molt menys.",
                             read=index % 2 == 0)
        else:
            week_end = self.today - timedelta(days=self.today.weekday() + 1)
            mean, count = self.week_fatigue(patient, (week_end - timedelta(days=6)).isoformat(), week_end.isoformat())
            if mean is not None:
                moment = self.at(week_end + timedelta(days=1), 10)
                level = "baixa" if mean < 1 else "moderada" if mean < 2 else "alta"
                self.message(relation, neuro, moment, f"He revisat l’informe de la setmana passada: {count} dies registrats i fatiga mitjana "
                                                      f"{mean:.1f}/3 ({level}). Com et trobes?".replace(".", ",", 1))
                reply = ("Bé, la veritat. Mantinc les rutines." if mean < 1.5 else
                         "Em noto una mica de cansament a les tardes, però anem fent. Intento descansar més.")
                self.message(relation, patient, moment + timedelta(hours=5), reply, read=index % 3 != 0)

    def nurse_chat(self, relation, patient, nurse, heat, index):
        start = self.now - timedelta(days=20)
        self.message(relation, nurse, start, "Hola! Sóc la infermera de referència. Recorda que la propera analítica de control és d’aquí a unes setmanes.")
        self.message(relation, patient, start + timedelta(hours=6), "Gràcies, ho tinc apuntat.")
        if heat >= 2:
            moment = self.now - timedelta(days=6)
            self.message(relation, patient, moment, "Amb la calor d’aquests dies a la tarda les cames em pesen molt. És normal?")
            self.message(relation, nurse, moment + timedelta(hours=2),
                         "Amb sensibilitat a la calor pot passar (pseudobrot): refresca’t, hidrata’t i descansa. "
                         "Si dura més de 24 h o apareix un símptoma nou, avisa’ns.", read=False)
        status = ("accepted", "needs_visit", "pending")[index % 3]
        created = self.now - timedelta(days=4)
        response = {"accepted": "Recepta renovada; la pots recollir a la farmàcia.",
                    "needs_visit": "Abans de renovar-la la neuròloga vol veure’t a la propera visita.", "pending": None}[status]
        self.conn.execute("""
            INSERT INTO medication_requests (id, relation_id, kind, medication, note, status, response, created_at, answered_at)
            VALUES (?, ?, 'renewal', ?, ?, ?, ?, ?, ?)
        """, (str(uuid4()), relation, "Tractament modificador (fictici)", "Em queda medicació per a una setmana.", status, response,
              _stamp(created), _stamp(created + timedelta(hours=20)) if response else None))

    # --- fòrum ---------------------------------------------------------------------------------------------
    def post(self, channel, author, moment, body, reply_to=None):
        post_id = str(uuid4())
        self.conn.execute("INSERT INTO forum_posts (id, channel_id, author_id, body, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                          (post_id, channel, self.ids[author], body, reply_to, _stamp(moment)))
        return post_id

    def forum(self):
        rng = random.Random(SEED * 31)
        by_interest = {}
        for username, interest, *_ in PATIENTS:
            by_interest.setdefault(interest, []).append(username)
        base = self.now - timedelta(days=28)

        def when(day, hour):
            return base + timedelta(days=day, hours=hour)

        threads = [
            ("general", "esport", "Algú fa esport amb calor? Quan corro a l’estiu noto formigueig a les cames i al cap d’una estona passa.",
             ["A mi em passa igual amb la bici. Surto a primera hora i porto una ampolla d’aigua freda al coll.",
              "Jo he passat a nedar: l’aigua fresca em va molt millor que córrer."]),
            ("consells", "cuina", "Truc que em funciona: el diumenge cuino per a tota la setmana i així els dies de fatiga només he d’escalfar.",
             ["Ho copio! Jo congelo racions individuals i ho etiqueto amb la data.", "Molt bona idea, sobretot per als dies de tarda dolenta."]),
            ("general", "estudis", "Tinc exàmens d’aquí a dues setmanes i em costa concentrar-me a la tarda. Com us organitzeu?",
             ["Estudio en blocs de 25 minuts amb pauses i deixo el més difícil per al matí.",
              "A mi m’ajuda molt dormir bé la nit abans; quan dormo poc, l’endemà no hi ha manera."]),
            ("experiencies", "feina", "He demanat adaptar l’horari a la feina: entro més d’hora i plego abans que arribi la fatiga de la tarda. Ha canviat molt el dia a dia.",
             ["Jo faig teletreball dos dies i també ho noto molt.", "Com ho vas plantejar a l’empresa? M’ho estic pensant."]),
            ("consells", "platja", "Per anar a la platja a l’estiu: millor a primera hora o al vespre, para-sol i gorra. I banyar-se sovint!",
             ["Totalment. I evitar les hores centrals, que jo ho pago a la tarda."]),
            ("fora-de-context", "art", "Comparteixo que he acabat la primera aquarel·la del curs. Pintar em relaxa moltíssim 🎨",
             ["Que bonic! Jo he començat a fer fotos de posts de sol.", "Ànims! Jo toco la guitarra quan necessito desconnectar."]),
            ("experiencies", "familia", "Amb criatures petites, els dies de fatiga es fan molt llargs. Hem fet un calendari familiar per repartir tasques.",
             ["Els meus néts m’ajuden a parar taula i així descanso una estona. Molts ànims!"]),
            ("general", "nit", "Algú més treballa de nit? Noto que la fatiga és pitjor la setmana que canvio de torn.",
             ["No treballo de nit però quan dormo poc em passa el mateix. L’app ho marca clarament al diari."]),
            ("consells", "jardi", "Per fer feina al jardí faig servir un tamboret baix i descanso cada 20 minuts. Les plantes no tenen pressa 🌱",
             ["Bona idea el tamboret! Ho provaré al balcó."]),
        ]
        day = 0
        for channel, interest, question, replies in threads:
            authors = by_interest.get(interest, [])
            if not authors:
                continue
            others = [name for name, *_ in PATIENTS if name not in authors[:1]]
            day += rng.randint(1, 3)
            asked = when(day, 8 + rng.randint(0, 4))
            parent = self.post(channel, authors[0], asked, question)
            repliers = (authors[1:] + rng.sample(others, 2))[:len(replies)]
            for offset, (author, body) in enumerate(zip(repliers, replies)):
                self.post(channel, author, asked + timedelta(hours=1 + offset * 3 + rng.randint(0, 2), minutes=rng.randint(0, 50)), body, parent)
            if channel in ("general", "consells") and interest in ("esport", "estudis", "platja"):
                expert = "infermeria_em_bosch" if interest != "estudis" else "psico_vila"
                note = ("Bon consell. Amb sensibilitat a la calor, refrescar-se abans i després de l’esforç ajuda. "
                        "Si el símptoma no marxa en 24 h, parleu-ne amb el vostre equip." if interest != "estudis" else
                        "Les pauses curtes i fer primer les tasques difícils són estratègies útils per a la fatiga cognitiva.")
                self.post(channel, expert, asked + timedelta(hours=9), note, parent)

        for username, crisis in sorted(self.crises.items(), key=lambda item: item[1]["start"])[:5]:
            moment = crisis["start"] + timedelta(days=4)
            if moment > self.now - timedelta(hours=1):
                continue
            signs = ", ".join(SIGN_TEXT[s] for s in crisis["signs"])
            parent = self.post("experiencies", username, moment,
                               f"Fa uns dies vaig tenir un brot: {signs}. Ho vaig marcar a l’app i la neuròloga ho va veure de seguida a l’informe. "
                               "Ara ja em trobo millor.")
            helper = rng.choice([name for name, *_ in PATIENTS if name != username])
            self.post("experiencies", helper, moment + timedelta(hours=3), "Me n’alegro que ja estiguis millor! Cuida’t molt aquests dies.", parent)

        intros = {
            "esport": "Hola a tothom! Intento seguir fent esport encara que sigui més suau. Algú més fa ioga o natació?",
            "cuina": "Hola! M’encanta cuinar i ara busco receptes fàcils per als dies que vaig justa d’energia. Accepto idees!",
            "estudis": "Hola! Estic estudiant i a vegades em costa concentrar-me. Llegeixo els vostres consells amb molt d’interès.",
            "feina": "Hola! Treballo a jornada completa i intento organitzar-me per arribar bé al vespre. Com ho feu vosaltres?",
            "platja": "Hola! Visc a prop del mar i a l’estiu la calor em passa factura. Bon fòrum per compartir trucs!",
            "art": "Hola a tots i totes! Dibuixar i fer música m’ajuda a desconnectar els dies difícils.",
            "familia": "Hola! Entre la família i la feina, els dies de fatiga es fan llargs. Gràcies per aquest espai.",
            "nit": "Hola! Treballo amb torns i el son és el meu cavall de batalla. Encantat de llegir-vos.",
            "jardi": "Hola! Tinc un hortet i m’ajuda moltíssim a estar activa sense forçar. Bon dia a tothom 🌱",
        }
        posted = {row[0] for row in self.conn.execute("SELECT author_id FROM forum_posts")}
        pending = [(name, interest) for name, interest, *_ in PATIENTS if self.ids[name] not in posted]
        for position, (name, interest) in enumerate(pending):
            moment = self.now - timedelta(days=len(pending) - position, hours=rng.randint(1, 10))
            parent = self.post("general", name, moment, intros[interest])
            if position % 2 == 0:
                friend = rng.choice([other for other, other_interest, *_ in PATIENTS if other_interest == interest and other != name]
                                    or [PATIENTS[0][0]])
                self.post("general", friend, moment + timedelta(hours=2), "Benvingut/da! Aquí trobaràs gent que ho entén. 😊", parent)

        self.post("professionals", "neuro_vidal", base + timedelta(days=3, hours=10),
                  "Recordatori: un símptoma nou que dura més de 24 hores, sense febre ni calor que l’expliquin, pot ser un brot. "
                  "Marqueu-lo a l’app i avisa el vostre equip.")
        self.post("professionals", "infermeria_em_riera", base + timedelta(days=10, hours=12),
                  "Amb l’arribada de la calor: hidratació, roba fresca i activitat a primera hora. El fenomen d’Uhthoff és temporal.")
        self.post("professionals", "fisio_costa", base + timedelta(days=17, hours=9),
                  "Exercici suau i regular (caminar, nedar, ioga) ajuda a mantenir la força i l’equilibri. Millor poc i sovint.")
        self.post("professionals", "psico_vila", base + timedelta(days=22, hours=17),
                  "Si l’ansietat o l’ànim baix us acompanyen, també és part del seguiment. Podeu demanar-ne cita al vostre equip.")

    # --- altres malalties ----------------------------------------------------------------------------------
    def disease_patients(self, missing):
        """Funciona amb una base buida o ja poblada, i amb el catàleg per malaltia o sense."""
        from backend.community import store
        from backend.core.models import DailyInput, Profile
        from backend.core.store import write_day
        from backend.forecast import synthetic_weather

        try:
            from backend.core.catalog import catalog_for
        except ImportError:
            catalog_for = None
        for alias, (disease, username, professional) in missing:
            doctor = [name for name, *_ in PROFESSIONALS].index(professional)
            row = self.conn.execute("SELECT id FROM users WHERE alias = ?", (f"DEMO-DOC{doctor + 1:02d}",)).fetchone()
            taken = self.conn.execute("SELECT 1 FROM public_profiles WHERE lower(username) = ?", (username,)).fetchone()
            if not row or taken:
                continue
            self.ids[professional] = row["id"]
            profile = Profile(
                complete=True, timezone=TZ, favorites=[], baseline={"fatigue": 1}, triggers=[], prior_signs=[],
                location={"mode": "city", "city": "Barcelona"},
            ).as_record()
            user_id = self.account(alias, username, {**profile, "disease": disease}, True, "patient", None)
            known = {entry["id"] for entry in catalog_for(disease)} if catalog_for else set()
            items = [item for item in COMMON_ITEMS if item in known] or COMMON_ITEMS
            for offset in (3, 2, 1):
                day = self.today - timedelta(days=offset)
                noon = self.at(day, 21).astimezone(UTC)
                write_day(self.conn, user_id, day, TZ, DailyInput(values={item: 1 for item in items}, usual=True, worsening=False),
                          synthetic_weather(noon, profile_key=user_id), noon)
            relation = self.relation(username, professional, 10)
            start = self.now - timedelta(days=5)
            self.message(relation, professional, start, "Hola! Ja et tinc associat a la web. Per aquí em pots escriure dubtes no urgents.")
            self.message(relation, username, start + timedelta(hours=3), "Gràcies! Aniré omplint el diari.")

    # --- informes llegits ---------------------------------------------------------------------------------
    def reports(self):
        from backend.reports import store as reports

        for patient_id in [self.ids[name] for name, *_ in PATIENTS]:
            reports.ensure(self.conn, patient_id, _stamp(self.now))
        rows = self.conn.execute("""
            SELECT r.id, c.professional_id FROM reports r JOIN care_relations c ON c.patient_id = r.user_id
            WHERE c.status = 'active' AND json_extract(c.permissions, '$.reports') = 1 AND r.period_end < ?
        """, ((self.today - timedelta(days=14)).isoformat(),)).fetchall()
        for row in rows:
            reports.mark_read(self.conn, row[0], row[1])


def extra_professionals(conn):
    """Idempotent: crea els professionals d'EXTRA_PROFESSIONALS que faltin, també en una BD ja poblada."""
    from backend.community.store import set_professional_contact
    from backend.core.auth import derive_password
    from backend.core.store import user_from_row

    builder = Builder(conn)
    rows = conn.execute("SELECT u.*, p.username FROM users u JOIN public_profiles p ON p.user_id = u.id").fetchall()
    for row in rows:
        builder.ids[row["username"]] = row["id"]
        builder.users[row["username"]] = user_from_row(row)
    created = 0
    for index, (username, alias, password, specialty, center, patients) in enumerate(EXTRA_PROFESSIONALS):
        if username in builder.ids or conn.execute("SELECT 1 FROM users WHERE alias = ?", (alias,)).fetchone():
            continue
        builder.salt = secrets.token_bytes(16)
        builder.hash = derive_password(password, builder.salt)
        user_id = builder.account(alias, username, {"complete": False, "timezone": TZ}, False, "professional", "verified")
        set_professional_contact(conn, user_id, {
            "center": center, "phone": f"+34 900 000 {200 + index:03d}", "email": None,
            "hours": ["De dilluns a divendres de 9 a 14"],
        })
        for number, patient in enumerate(name for name in patients if name in builder.ids):
            relation = builder.relation(patient, username, 20 + number * 3, reports=True)
            start = builder.now - timedelta(days=12 - number)
            builder.message(relation, username, start, f"Hola, {patient}. Soc el teu neuròleg a la consulta de demostració. "
                                                       "Per aquí em pots escriure dubtes no urgents; si tens signes nous de cop, "
                                                       "truca al centre o al 112.")
            builder.message(relation, patient, start + timedelta(hours=3), "Gràcies! Aniré omplint el diari cada dia.",
                            read=number % 2 == 0)
        created += 1
    return created


def seed(conn):
    """Idempotent: només crea el que falta (població d’EM, pacients de les altres malalties i professionals extra)."""
    if not enabled():
        return False
    created = _seed_ms(conn)
    missing = [(f"DEMO-MAL{index:02d}", entry) for index, entry in enumerate(DISEASE_PATIENTS, 1)
               if not conn.execute("SELECT 1 FROM users WHERE alias = ?", (f"DEMO-MAL{index:02d}",)).fetchone()]
    if missing:
        Builder(conn).disease_patients(missing)
    extra_professionals(conn)
    return created or bool(missing)


def _seed_ms(conn):
    if conn.execute("SELECT 1 FROM users WHERE alias = ?", (FIRST_ALIAS,)).fetchone():
        return False
    from backend.community import seed as community_seed

    community_seed(conn)
    builder = Builder(conn)
    builder.patients()
    builder.professionals()
    builder.predictions()
    builder.care()
    builder.forum()
    builder.reports()
    return True
