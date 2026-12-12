import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.app import create_app


class GameScores(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.app = create_app(Path(folder) / "scores.db")
        self.first = self.player()
        self.second = self.player()

    def player(self):
        client = self.enterContext(TestClient(self.app, base_url="http://testserver/api/v1/"))
        client.post("auth/demo").raise_for_status()
        return client

    def score(self, player, points, mode="Clàssic"):
        body = {"game": "runner", "mode": mode, "attempt": uuid4().hex, "score": points}
        player.put("games/scores", json=body).raise_for_status()
        return body

    def board(self, player):
        return player.get("games/board", params={"game": "runner", "mode": "Clàssic"}).json()

    def test_isolation_ties_opt_out_and_account_deletion(self):
        self.score(self.first, 50)
        self.score(self.first, 21)
        self.score(self.second, 50)
        self.score(self.second, 801, "Tranquil")
        self.assertEqual(self.board(self.second)["leaders"], [])
        for player in [self.first, self.second]:
            player.put("games/participation", json={"enabled": True}).raise_for_status()
        board = self.board(self.second)
        self.assertEqual([row["place"] for row in board["leaders"]], [1, 1])
        self.assertEqual(len(board["recent"]), 1)
        self.assertEqual(set(board["leaders"][0]), {"place", "nickname", "mine", "score"})
        self.score(self.first, 60)
        self.assertEqual([row["score"] for row in self.board(self.second)["leaders"]], [60, 50])
        self.first.put("games/participation", json={"enabled": False}).raise_for_status()
        self.assertEqual(len(self.board(self.second)["leaders"]), 1)
        self.second.delete("auth/account").raise_for_status()
        self.assertEqual(self.board(self.first)["leaders"], [])

    def test_retry_validation_export_and_revocation(self):
        body = self.score(self.first, 0)
        self.first.put("games/scores", json=body).raise_for_status()
        self.assertEqual(len(self.board(self.first)["recent"]), 1)
        self.assertEqual(self.first.put("games/scores", json={**body, "score": 1}).status_code, 409)
        for fields in [{"score": -1}, {"score": True}, {"game": "pong", "score": 31},
                       {"game": "timer", "score": 10001},
                       {"game": "music", "mode": "Tranquil"}, {"user_id": "someone"}]:
            self.assertEqual(self.first.put("games/scores", json={**body, **fields}).status_code, 422)
        self.first.put("games/participation", json={"enabled": True}).raise_for_status()
        self.assertEqual(len(self.board(self.second)["leaders"]), 1)
        self.first.put("consents", json={"health": False, "weather": False, "research": False}).raise_for_status()
        self.assertEqual(self.first.get("games/overview").status_code, 403)
        self.assertEqual(self.board(self.second)["leaders"], [])
        self.assertEqual(self.first.get("export").json()["games"]["results"][0]["score"], 0)
