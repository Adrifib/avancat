"""Transcripció local amb faster-whisper. L'àudio només viu en memòria: no s'escriu mai a disc."""

import importlib.util
import io
import os
import re
import threading


SAMPLE_RATE = 16_000
# L'assistent és en català: no es detecta l'idioma.
LANGUAGE = "ca"
# Noms dels símptomes del registre perquè Whisper els reconegui millor. Sense intensitats ni negacions.
HOTWORDS = ("fatiga, cansament, dolor, mal de cap, son, estrès, ànim, concentració, debilitat, formigueig, "
            "visió borrosa, mobilitat, equilibri, espasticitat, rampes, orina, febre, infecció, medicació")
_model = None
_model_lock = threading.Lock()


class AudioError(ValueError):
    pass


class AudioTooLong(AudioError):
    pass


def max_seconds():
    return int(os.environ.get("DEMA_VOICE_MAX_SECONDS", "60"))


def available():
    return bool(os.environ.get("DEMA_WHISPER_MODEL")) and importlib.util.find_spec("faster_whisper") is not None


def container_format(data):
    """Només contenidors que graven els navegadors; així FFmpeg no tria demuxers amb referències externes."""
    if data[:4] == b"\x1a\x45\xdf\xa3":
        return "matroska"
    if data[4:8] == b"ftyp":
        return "mov"
    if data[:4] == b"OggS":
        return "ogg"
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "wav"
    raise AudioError("Unsupported container")


def decode(data):
    """Decodifica a 16 kHz mono i para tan bon punt se supera la durada màxima (evita bombes de compressió)."""
    import av
    import numpy

    kind = container_format(data)
    limit = (max_seconds() + 2) * SAMPLE_RATE
    chunks, total = [], 0
    resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
    try:
        with av.open(io.BytesIO(data), mode="r", format=kind) as container:
            for frame in container.decode(audio=0):
                for resampled in resampler.resample(frame):
                    chunk = resampled.to_ndarray().reshape(-1)
                    total += chunk.size
                    if total > limit:
                        raise AudioTooLong("Audio too long")
                    chunks.append(chunk)
    except AudioError:
        raise
    except Exception as error:
        raise AudioError("Unreadable audio") from error
    if not chunks:
        raise AudioError("Empty audio")
    return numpy.concatenate(chunks).astype(numpy.float32) / 32768.0


def load():
    global _model
    with _model_lock:
        if _model is None:
            from faster_whisper import WhisperModel

            threads = int(os.environ.get("DEMA_WHISPER_THREADS") or 0) or min(6, os.cpu_count() or 1)
            _model = WhisperModel(os.environ["DEMA_WHISPER_MODEL"], device="cpu", compute_type="int8", cpu_threads=threads)
    return _model


def transcribe(audio):
    """Retorna el text en català, o buit si no s'ha dit res."""
    from faster_whisper.vad import get_speech_timestamps

    # Sense veu no es transcriu res: amb silenci Whisper s'inventa frases.
    if not get_speech_timestamps(audio):
        return ""
    segments, _ = load().transcribe(
        audio, language=LANGUAGE, hotwords=HOTWORDS, beam_size=5,
        vad_filter=True, condition_on_previous_text=False,
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()
    return "" if echoes_hotwords(text) else text


def echoes_hotwords(text):
    """Amb soroll, Whisper pot repetir la llista de paraules guia: això no ho ha dit la persona."""
    def words(value):
        return re.findall(r"\w+", value.lower())

    listed, said = words(HOTWORDS), words(text)
    runs = {tuple(listed[i:i + 5]) for i in range(len(listed) - 4)}
    return any(tuple(said[i:i + 5]) in runs for i in range(len(said) - 4))
