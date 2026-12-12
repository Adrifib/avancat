"""Assistent de veu: transcripció i reconeixement de símptomes, tot en aquest servidor."""

from .routes import router, schema

__all__ = ["router", "schema"]
