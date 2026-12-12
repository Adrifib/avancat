import io
import os
import sys
import tempfile
import types
import unittest
import wave
from importlib.util import find_spec
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.assistant import routes, rules, transcribe
from backend.core.catalog import CATALOG
from backend.core.models import DailyInput
from tests.voice_phrases import PHRASES


class RulesTests(unittest.TestCase):
    def test_phrases_in_catalan_and_spanish(self):
        for text, values, mentioned, usual, worsening in PHRASES:
            with self.subTest(text):
                result = rules.extract(text)
                self.assertEqual(result["values"], values)
                self.assertEqual(set(result["mentioned"]), mentioned)
                self.assertEqual((result["usual"], result["worsening"]), (usual, worsening))
                DailyInput(values=result["values"])

    def test_every_catalogue_name_is_recognised(self):
        spanish = {
            "fatigue": "Fatiga", "pain": "Dolor", "sleep_quality": "Calidad del sueño", "activity": "Actividad",
            "stress": "Estrés", "mood": "Estado de ánimo", "concentration": "Dificultad para concentrarse",
            "weakness": "Debilidad", "sensory": "Alteraciones sensitivas", "vision": "Problemas de visión",
            "mobility": "Dificultad de movilidad", "spasticity": "Espasticidad", "urinary": "Síntomas urinarios",
            "infection": "Fiebre o infección", "thermal_exposure": "Exposición a temperaturas extremas",
            "medication_change": "Cambio de medicación",
        }
        for item in CATALOG:
            for name in (item["label"], spanish[item["id"]]):
                with self.subTest(name):
                    result = rules.extract(name)
                    self.assertIn(item["id"], [*result["values"], *result["mentioned"]])


class TranscriptionSettingsTests(unittest.TestCase):
    def test_echoed_hotwords_are_discarded(self):
        self.assertTrue(transcribe.echoes_hotwords(transcribe.HOTWORDS))
        self.assertFalse(transcribe.echoes_hotwords("Tinc fatiga, dolor i febre"))

    def test_language_is_fixed_to_catalan(self):
        model = MagicMock()
        model.transcribe.return_value = ([types.SimpleNamespace(text=" Tinc febre ")], None)
        vad = types.SimpleNamespace(get_speech_timestamps=lambda audio: [{}])
        with patch.dict(sys.modules, {"faster_whisper": types.ModuleType("faster_whisper"), "faster_whisper.vad": vad}), \
                patch.object(transcribe, "load", return_value=model):
            self.assertEqual(transcribe.transcribe(b""), "Tinc febre")
        self.assertEqual(model.transcribe.call_args.kwargs["language"], "ca")
        model.detect_language.assert_not_called()


class ApiTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "dema.db"
        self.enterContext(patch.object(transcribe, "available", return_value=True))
        self.enterContext(patch.object(transcribe, "decode", return_value=b""))
        self.speech = self.enterContext(patch.object(
            transcribe, "transcribe", return_value="Estic molt cansada i no tinc febre"))
        self.client = self.open_client()

    def open_client(self):
        return self.enterContext(TestClient(create_app(self.path)))

    def register(self, alias="DEMO-TEST01", health=True, client=None):
        client = client or self.client
        client.post("/api/v1/auth/register", json={"alias": alias, "password": "contrasenya", "name": "Prova"})
        if health:
            client.put("/api/v1/consents", json={"health": True, "weather": False, "research": False})
        return client

    def voice(self, client=None, data=b"audio", status=200, headers=None):
        result = (client or self.client).post(
            "/api/v1/assistant/voice", content=data, headers={"Content-Type": "audio/webm", **(headers or {})})
        self.assertEqual(result.status_code, status, result.text)
        self.assertEqual(result.headers["Cache-Control"], "no-store")
        return result.json()

    def test_auth_health_consent_and_origin(self):
        self.voice(status=401)
        self.register(health=False)
        self.voice(status=403)
        self.assertEqual(self.client.get("/api/v1/assistant").status_code, 403)
        self.client.put("/api/v1/consents", json={"health": True, "weather": False, "research": False})
        self.voice(status=403, headers={"Origin": "https://evil.example"})
        self.voice(status=403, headers={"Sec-Fetch-Site": "cross-site"})
        self.speech.assert_not_called()

    def test_result_is_not_saved(self):
        self.register()
        body = self.voice()
        self.assertEqual(body["transcript"], "Estic molt cansada i no tinc febre")
        self.assertEqual(body["values"], {"fatigue": 3, "infection": 0})
        self.assertEqual(self.client.get("/api/v1/daily").json()["entries"], [])

    def test_upload_and_audio_errors(self):
        self.register()
        self.voice(status=422, data=b"")
        self.voice(status=422, headers={"Content-Type": "application/json"})
        self.voice(status=413, data=b"0" * (routes.MAX_BYTES + 1))
        for error, status in ((transcribe.AudioTooLong(), 413), (transcribe.AudioError(), 422)):
            with patch.object(transcribe, "decode", side_effect=error):
                self.voice(status=status)
        self.speech.return_value = ""
        self.voice(status=422)

    def test_voice_limit_per_user_survives_restart(self):
        self.register()
        with patch.dict(os.environ, {"DEMA_VOICE_USER_PER_MINUTE": "2"}):
            self.voice()
            self.voice()
            self.voice(status=429)
            restarted = self.open_client()
            restarted.cookies = self.client.cookies
            self.voice(restarted, status=429)
        self.assertEqual(self.speech.call_count, 2)

    def test_voice_limit_per_ip_and_global(self):
        first = self.register()
        second = self.register("DEMO-TEST02", client=self.open_client())
        with patch.dict(os.environ, {"DEMA_VOICE_IP_PER_DAY": "1"}):
            self.voice(first, headers={"X-Forwarded-For": "1.1.1.1"})
            # Inventar-se entrades anteriors no esquiva el límit: compta l'última.
            self.voice(second, status=429, headers={"X-Forwarded-For": "9.9.9.9, 1.1.1.1"})
            self.voice(second, headers={"X-Forwarded-For": "2.2.2.2"})
        with patch.dict(os.environ, {"DEMA_VOICE_GLOBAL_PER_DAY": "2"}):
            self.voice(first, status=429, headers={"X-Forwarded-For": "3.3.3.3"})

    def test_full_queue_is_rejected(self):
        self.register()
        with patch.object(routes, "MAX_WAITING", 0):
            self.voice(status=503)


@unittest.skipUnless(find_spec("av"), "PyAV no instal·lat")
class DecodeTests(unittest.TestCase):
    def wav(self, seconds):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(8000)
            output.writeframes(bytes(16000 * seconds))
        return buffer.getvalue()

    def test_duration_limit_and_formats(self):
        with patch.dict(os.environ, {"DEMA_VOICE_MAX_SECONDS": "3"}):
            self.assertAlmostEqual(len(transcribe.decode(self.wav(2))) / transcribe.SAMPLE_RATE, 2, places=1)
            with self.assertRaises(transcribe.AudioTooLong):
                transcribe.decode(self.wav(30))
        for data in (b"#EXTM3U\nfile:///etc/passwd", b"ffconcat version 1.0", b"\x1a\x45\xdf\xa3 broken"):
            with self.assertRaises(transcribe.AudioError):
                transcribe.decode(data)


if __name__ == "__main__":
    unittest.main()
