import importlib.util
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import games
from backend.app import create_app


class GameScores(unittest.TestCase):
    def setUp(self):
        # Scoring tests play many rounds; the daily limit is covered separately.
        self.enterContext(patch("backend.games.BASE_ATTEMPTS", 20))
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.app = create_app(Path(folder) / "scores.db")
        self.first = self.player()
        self.second = self.player()

    def player(self):
        client = self.enterContext(TestClient(self.app, base_url="http://testserver/api/v1/"))
        client.post("auth/demo").raise_for_status()
        return client

    def start(self, player, game="runner"):
        return player.post("games/attempts", json={"game": game})

    def attempts(self, player):
        return player.get("games/overview").json()["attempts"]

    def score(self, player, points, mode="Clàssic"):
        attempt = self.start(player).json()["attempt"]
        body = {"game": "runner", "mode": mode, "attempt": attempt, "score": points}
        player.put("games/scores", json=body).raise_for_status()
        return body

    def board(self, player):
        return player.get("games/board", params={"game": "runner", "mode": "Clàssic"}).json()

    def test_isolation_ties_automatic_ranking_and_account_deletion(self):
        self.assertIsNone(self.board(self.first)["nickname"])
        self.score(self.first, 50)
        self.score(self.first, 21)
        self.score(self.second, 50)
        self.score(self.second, 801, "Tranquil")
        board = self.board(self.second)
        self.assertEqual([row["place"] for row in board["leaders"]], [1, 1])
        self.assertEqual(len(board["recent"]), 1)
        self.assertEqual(set(board["leaders"][0]), {"place", "nickname", "mine", "score"})
        self.assertNotIn("Compte", board["nickname"])
        self.score(self.first, 60)
        self.assertEqual([row["score"] for row in self.board(self.second)["leaders"]], [60, 50])
        self.assertEqual(self.board(self.second)["nickname"], board["nickname"])
        # The opt-in endpoint is gone. With frontend/dist mounted (as on Windows) the static files answer 405.
        before = self.board(self.second)
        self.assertIn(self.first.put("games/participation", json={"enabled": False}).status_code, (404, 405))
        self.assertEqual(self.board(self.second), before)
        self.second.delete("auth/account").raise_for_status()
        self.assertEqual([row["mine"] for row in self.board(self.first)["leaders"]], [1])

    def sql(self, statement):
        with closing(sqlite3.connect(self.app.state.db_path)) as conn, conn:
            conn.execute(statement)

    def test_results_from_before_joining_stay_private(self):
        old = self.score(self.first, 900)
        self.sql("DELETE FROM game_players")  # As left by a player who never opted in.
        self.assertEqual(self.board(self.second)["leaders"], [])
        # Retrying an old result neither joins the board nor publishes it.
        self.first.put("games/scores", json=old).raise_for_status()
        self.assertEqual(self.board(self.second)["leaders"], [])
        self.score(self.first, 10)
        self.first.put("games/scores", json=old).raise_for_status()
        self.assertEqual([row["score"] for row in self.board(self.second)["leaders"]], [10])
        self.assertEqual(self.board(self.first)["best"], 900)

    def test_players_who_had_opted_in_keep_their_history_after_the_migration(self):
        self.score(self.first, 70)
        self.sql("ALTER TABLE game_players DROP COLUMN since")
        with closing(sqlite3.connect(self.app.state.db_path)) as conn, conn:
            games.schema(conn)
            games.schema(conn)
        self.assertEqual([row["score"] for row in self.board(self.second)["leaders"]], [70])

    def test_retry_validation_export_and_revocation(self):
        body = self.score(self.first, 0)
        self.first.put("games/scores", json=body).raise_for_status()
        self.assertEqual(len(self.board(self.first)["recent"]), 1)
        self.assertEqual(self.first.put("games/scores", json={**body, "score": 1}).status_code, 409)
        for fields in [{"score": -1}, {"score": True}, {"game": "pong", "score": 31},
                       {"game": "timer", "score": 10001},
                       {"game": "music", "mode": "Tranquil"}, {"user_id": "someone"}]:
            self.assertEqual(self.first.put("games/scores", json={**body, **fields}).status_code, 422)
        self.assertEqual(len(self.board(self.second)["leaders"]), 1)
        self.first.put("consents", json={"health": False, "weather": False, "research": False}).raise_for_status()
        self.assertEqual(self.first.get("games/overview").status_code, 403)
        self.assertEqual(self.board(self.second)["leaders"], [])
        self.assertEqual(self.first.get("export").json()["games"]["results"][0]["score"], 0)
        # Granting consent again does not republish what was withdrawn.
        self.first.put("consents", json={"health": True, "weather": False, "research": False}).raise_for_status()
        self.assertEqual(self.board(self.second)["leaders"], [])
        self.score(self.first, 3)
        self.assertEqual([row["score"] for row in self.board(self.second)["leaders"]], [3])

    def test_one_attempt_a_day_and_one_more_after_the_journal(self):
        with patch("backend.games.BASE_ATTEMPTS", 1):
            today = self.first.get("auth/session").json()["today"]
            self.first.delete(f"daily/{today}").raise_for_status()
            self.assertEqual(self.attempts(self.first), {"used": 0, "allowed": 1, "remaining": 1, "journal": False})
            first = self.start(self.first)
            self.assertEqual(first.status_code, 201)
            # Leaving without a score does not give the attempt back, and the limit covers every game.
            self.assertEqual(self.start(self.first, "timer").status_code, 429)
            # An incomplete entry is not enough.
            self.first.put(f"daily/{today}", json={"values": {"fatigue": 1}}).raise_for_status()
            self.assertEqual(self.attempts(self.first)["remaining"], 0)
            self.first.put(f"daily/{today}", json={"usual": True}).raise_for_status()
            self.assertEqual(self.attempts(self.first), {"used": 1, "allowed": 2, "remaining": 1, "journal": True})
            self.assertEqual(self.start(self.first, "timer").status_code, 201)
            self.assertEqual(self.start(self.first).status_code, 429)
            # A score needs an attempt of the same game, taken by the same player.
            body = {"game": "runner", "mode": "Clàssic", "attempt": "0" * 32, "score": 5}
            self.assertEqual(self.first.put("games/scores", json=body).status_code, 409)
            body["attempt"] = first.json()["attempt"]
            self.assertEqual(self.second.put("games/scores", json=body).status_code, 409)
            self.assertEqual(self.first.put("games/scores", json={**body, "game": "timer"}).status_code, 409)
            self.first.put("games/scores", json=body).raise_for_status()

    def test_simultaneous_requests_cannot_exceed_the_limit(self):
        with patch("backend.games.BASE_ATTEMPTS", 1):
            today = self.first.get("auth/session").json()["today"]
            self.first.delete(f"daily/{today}").raise_for_status()

            def burst():
                with ThreadPoolExecutor(8) as pool:
                    return sorted(response.status_code for response in pool.map(
                        lambda game: self.start(self.first, game), ["runner", "timer", "tap", "pong"] * 2))

            self.assertEqual(burst(), [201] + [429] * 7)
            self.first.put(f"daily/{today}", json={"usual": True}).raise_for_status()
            self.assertEqual(burst(), [201] + [429] * 7)
            # Redoing the journal does not hand the extra game out again.
            self.first.delete(f"daily/{today}").raise_for_status()
            self.first.put(f"daily/{today}", json={"usual": True}).raise_for_status()
            self.assertEqual(burst(), [429] * 8)

    def test_moving_the_time_zone_back_does_not_give_the_games_again(self):
        def move(timezone):
            self.first.put("profile", json={"complete": True, "timezone": timezone}).raise_for_status()

        with patch("backend.games.BASE_ATTEMPTS", 1):
            move("Pacific/Kiritimati")
            self.assertEqual(self.start(self.first).status_code, 201)
            move("Etc/GMT+12")
            self.first.delete(f"daily/{self.first.get('auth/session').json()['today']}").raise_for_status()
            self.assertEqual(self.attempts(self.first)["remaining"], 0)
            self.assertEqual(self.start(self.first).status_code, 429)

    def test_the_environment_cannot_raise_the_limit(self):
        spec = importlib.util.spec_from_file_location("games_under_demo_env", games.__file__)
        fresh = importlib.util.module_from_spec(spec)
        with patch.dict("os.environ", {"DEMA_GAME_ATTEMPTS": "99"}):
            spec.loader.exec_module(fresh)
        self.assertEqual((fresh.BASE_ATTEMPTS, fresh.JOURNAL_ATTEMPTS), (1, 1))
