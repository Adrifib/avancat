"""Server for the game browser tests that play several rounds, which the real daily limit does not allow.

From the repo root, with a disposable database: DEMA_DB_PATH=/tmp/e2e.db python frontend/tests/gamification/server.py
avui.mjs checks the real limit, so run it against the normal server instead.
"""
import sys
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from backend import games  # noqa: E402
from backend.app import app  # noqa: E402

games.BASE_ATTEMPTS = 50
uvicorn.run(app, host="127.0.0.1", port=8000)
