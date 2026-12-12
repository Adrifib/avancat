"""Informes mèdics del pacient: setmanals de continuïtat i de crisi, en PDF."""
from .routes import router, sharing
from .store import schema

__all__ = ["router", "schema", "sharing"]
