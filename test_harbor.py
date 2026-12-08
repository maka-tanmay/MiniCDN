"""Run live Harbor Dispatch checks with MINICDN_INTEGRATION=1 python3 -B -m unittest -v test_harbor."""

import json
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from email.message import Message
from pathlib import Path
from unittest.mock import Mock, patch

from harbor import HarborBoard
from chaos import launch
from relay_offline import GameHandler

ROOT = Path(__file__).resolve().parent


class HarborBoundaryTests(unittest.TestCase):
    def test_reset_blocks_new_actions_until_the_paused_worker_has_been_replaced(self):
        board = HarborBoard()
        board.action("build", {})
        board.state["phase"] = "awaiting_replay"
        board.worker = Mock()
        board.worker.is_alive.return_value = False

        def finish_worker():
            for action in ("reset", "build", "run"):
                with self.assertRaisesRegex(ValueError, "reset is still finishing"):
                    board.action(action, {})

        board.worker.join.side_effect = finish_worker
        board.action("reset", {})
        self.assertFalse(board.snapshot()["tower_built"])
        board.action("build", {})
        self.assertTrue(board.snapshot()["tower_built"])

    def test_only_one_run_can_resume_the_paused_worker(self):
        board = HarborBoard()
        board.worker = Mock()
        board.worker.is_alive.return_value = True
        board.state["phase"] = "awaiting_replay"
        before = board.snapshot()
        for action in ("build", "stage", "undo", "retry", "next"):
            with self.subTest(action=action), self.assertRaises(ValueError):
                board.action(action, {})
            self.assertEqual(board.snapshot(), before)
        worker = board.worker
        board.action("run", {})
        self.assertIs(board.worker, worker)
        self.assertTrue(board.replay.is_set())
        self.assertEqual(board.snapshot()["phase"], "running")
        with self.assertRaises(ValueError):
            board.action("run", {})

    def test_running_wave_starts_in_preparation(self):
        board = HarborBoard()
        board.action("build", {})
        with patch("harbor.threading.Thread"):
            board.action("run", {})
        state = board.snapshot()
        self.assertEqual(state["phase"], "running")
        self.assertFalse(state["live"]["ready"])

    def test_build_places_an_empty_tower_without_starting_servers(self):
        board = HarborBoard()
        before = board.snapshot()
        self.assertFalse(before["tower_built"])
        with patch("harbor.launch") as launch:
            with self.assertRaises(ValueError):
                board.action("run", {})
            self.assertEqual(board.snapshot(), before)
            with self.assertRaises(ValueError):
                board.action("build", {"relay": "B"})
            self.assertEqual(board.snapshot(), before)
            board.action("build", {"relay": "A"})
            built = board.snapshot()
            self.assertTrue(built["tower_built"])
            self.assertEqual(built["slots"], before["slots"])
            self.assertIsNone(built["plan"])
            self.assertIsNone(board.worker)
            launch.assert_not_called()
            with self.assertRaises(ValueError):
                board.action("build", {})
            with self.assertRaises(ValueError):
                board.action("stage", {"clip": "replay", "relay": "A"})
            self.assertEqual(board.snapshot(), built)

    def test_retry_keeps_the_intro_tower_and_reset_removes_it(self):
        board = HarborBoard()
        board.action("build", {})
        board.state.update(phase="error", error="test interruption")
        board.action("retry", {})
        self.assertTrue(board.snapshot()["tower_built"])
        self.assertEqual(board.snapshot()["slots"], {"A": None, "B": None, "C": None})
        board.action("reset", {})
        self.assertFalse(board.snapshot()["tower_built"])

    def test_invalid_actions_and_placements_leave_the_plan_unchanged(self):
        board = HarborBoard()
        before = board.snapshot()
        invalid = [
            ("unknown", {}), (None, {}), ("stage", {}),
            ("stage", {"clip": "unknown", "relay": "A"}),
            ("stage", {"clip": "replay", "relay": "unknown"}),
            ("stage", {"clip": "replay", "relay": "B"}),
            ("stage", {"clip": "camera", "relay": "A"}),
            ("stage", {"clip": "replay", "relay": "A"}),
            ("stage", {"clip": [], "relay": "A"}),
            ("stage", {"clip": {}, "relay": "A"}),
            ("stage", {"clip": "replay", "relay": []}),
            ("stage", None),
        ]
        for action, data in invalid:
            with self.subTest(action=action, data=data), self.assertRaises(ValueError):
                board.action(action, data)
            self.assertEqual(board.snapshot(), before)
            self.assertIsNone(board.worker)

    def test_undo_restores_the_original_slots_after_replacing_a_plan(self):
        board = HarborBoard()
        board.reset(1, {"A": "camera", "B": None, "C": None})
        before = board.snapshot()
        board.action("stage", {"clip": "replay", "relay": "A"})
        self.assertEqual(board.snapshot()["slots"], before["slots"])
        self.assertEqual(board.snapshot()["plan"],
                         {"clip": "replay", "relay": "A", "cost": 1, "replaces": "camera"})
        board.action("stage", {"clip": "replay", "relay": "C"})
        self.assertEqual(board.snapshot()["slots"], before["slots"])
        self.assertEqual(board.snapshot()["plan"],
                         {"clip": "replay", "relay": "C", "cost": 1, "replaces": None})
        board.action("undo", {})
        self.assertEqual(board.snapshot(), before)
        self.assertIsNone(board.worker)

    def test_planning_an_existing_copy_has_no_origin_cost(self):
        board = HarborBoard()
        board.reset(1, {"A": "camera", "B": None, "C": None})
        before = board.snapshot()
        board.action("stage", {"clip": "camera", "relay": "A"})
        planned = board.snapshot()
        self.assertEqual(planned["slots"], before["slots"])
        self.assertEqual(planned["plan"],
                         {"clip": "camera", "relay": "A", "cost": 0, "replaces": None})
        self.assertIsNone(board.worker)

    def test_get_route_returns_the_board_snapshot(self):
        handler = GameHandler.__new__(GameHandler)
        handler.path = "/api/harbor"
        handler.headers = Message()
        handler.headers["Host"] = "127.0.0.1:8765"
        handler.server = Mock(game_host="127.0.0.1:8765")
        expected = HarborBoard().snapshot()
        handler.server.harbor.snapshot.return_value = expected
        handler.send_json = Mock()
        handler.do_GET()
        handler.send_json.assert_called_once_with(expected)

    def test_cross_origin_actions_cannot_change_the_dispatch(self):
        handler = GameHandler.__new__(GameHandler)
        handler.path = "/api/harbor"
        handler.headers = Message()
        handler.headers["Host"] = "127.0.0.1:8765"
        handler.headers["Origin"] = "https://unrelated.example"
        handler.headers["Content-Type"] = "application/json"
        handler.server = Mock(game_host="127.0.0.1:8765")
        handler.send_error = Mock()
        handler.rfile = Mock()
        handler.do_POST()
        handler.send_error.assert_called_once_with(403)
        handler.rfile.read.assert_not_called()


@unittest.skipUnless(os.environ.get("MINICDN_INTEGRATION") == "1",
                     "Set MINICDN_INTEGRATION=1 to run real Harbor Dispatch processes.")
class HarborIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.process = subprocess.Popen(
            [sys.executable, "-uB", "relay_offline.py", "--port", "0"],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        cls.addClassCleanup(cls.stop_server)
        output = queue.Queue()

        def read_output():
            for line in cls.process.stdout:
                output.put(line)

        cls.reader = threading.Thread(target=read_output, daemon=True)
        cls.reader.start()
        deadline = time.monotonic() + 10
        lines = []
        while time.monotonic() < deadline:
            try:
                line = output.get(timeout=0.1)
            except queue.Empty:
                if cls.process.poll() is not None:
                    break
                continue
            lines.append(line)
            match = re.search(r"http://127\.0\.0\.1:\d+", line)
            if match:
                cls.url = match.group()
                return
        raise RuntimeError("The game server did not start. " + "".join(lines))

    @classmethod
    def stop_server(cls):
        if cls.process.poll() is None:
            cls.process.send_signal(signal.SIGINT)
            try:
                cls.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                cls.process.kill()
                cls.process.wait(timeout=5)
        cls.reader.join(timeout=2)
        cls.process.stdout.close()

    def request(self, data=None):
        body = None if data is None else json.dumps(data).encode()
        headers = {"Content-Type": "application/json", "Origin": self.url}
        request = urllib.request.Request(self.url + "/api/harbor", body, headers)
        with urllib.request.urlopen(request, timeout=3) as response:
            return json.load(response)

    def finish_wave(self):
        self.last_live = []
        state = self.request({"action": "run"})
        self.assertIn(state["phase"], {"running", "complete"})
        deadline = time.monotonic() + 60
        while state["phase"] not in {"complete", "error"} and time.monotonic() < deadline:
            time.sleep(0.1)
            state = self.request()
            if state["phase"] in {"running", "awaiting_replay"} and state["live"]["completed"]:
                self.last_live.append(state)
            if state["phase"] == "awaiting_replay":
                self.assertIsNone(state["result"])
                self.assertEqual(state["live"]["completed"], 1)
                time.sleep(.3)
                paused = self.request()
                self.assertEqual(paused, state)
                self.request({"action": "run"})
                with self.assertRaises(urllib.error.HTTPError) as busy:
                    self.request({"action": "run"})
                self.assertEqual(busy.exception.code, 400)
                busy.exception.close()
        self.assertEqual(state["phase"], "complete", state)
        self.assertTrue(state["live"]["ready"])
        return state

    def test_paused_servers_resume_or_close_without_leaking_processes(self):
        for action in ("run", "reset", "shutdown"):
            with self.subTest(action=action):
                owned = []

                def track(*args, **kwargs):
                    process = launch(*args, **kwargs)
                    owned.append(process)
                    return process

                board = HarborBoard()
                try:
                    with patch("harbor.launch", side_effect=track):
                        board.action("build", {})
                        board.action("run", {})
                        worker = board.worker
                        deadline = time.monotonic() + 10
                        while board.snapshot()["phase"] == "running" and time.monotonic() < deadline:
                            time.sleep(.02)
                        paused = board.snapshot()
                        self.assertEqual(paused["phase"], "awaiting_replay", paused)
                        self.assertEqual(len(owned), 2)
                        self.assertTrue(all(process.poll() is None for process in owned))
                        self.assertEqual(paused["live"]["completed"], 1)
                        if action == "shutdown":
                            board.stop.set()
                        elif action == "reset":
                            board.action("reset", {})
                            self.assertEqual(board.snapshot()["phase"], "planning")
                            self.assertFalse(board.snapshot()["tower_built"])
                            self.assertIsNone(board.snapshot()["live"])
                        else:
                            board.action("run", {})
                            self.assertIs(board.worker, worker)
                        worker.join(timeout=5)
                        self.assertFalse(worker.is_alive())
                        if action == "run":
                            self.assertEqual(board.snapshot()["phase"], "complete")
                            self.assert_measured_routes(board.snapshot()["result"], 2, 2, 0, origin=1, hits=1)
                            self.assertEqual(len(owned), 2)
                        self.assertTrue(all(process.poll() is not None for process in owned))
                finally:
                    board.stop.set()
                    if board.worker:
                        board.worker.join(timeout=5)

    def test_placement_changes_real_delivery_and_retry_restores_the_same_workload(self):
        intro = self.request()
        self.assertEqual((intro["phase"], intro["wave"]), ("planning", 0))
        self.assertFalse(intro["tower_built"])
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            self.request({"action": "run"})
        self.assertEqual(rejected.exception.code, 400)
        rejected.exception.close()
        self.assertEqual(self.request(), intro)

        built = self.request({"action": "build", "relay": "A"})
        self.assertTrue(built["tower_built"])
        self.assertEqual(built["slots"], intro["slots"])
        self.assertIsNone(built["plan"])
        intro = self.finish_wave()
        self.assertIsNone(intro["plan"])
        self.assert_measured_routes(intro["result"], 2, 2, 0, origin=1, hits=1)
        self.assertEqual([route["path"] for route in intro["result"]["routes"]],
                         [[{"node": "A", "status": "MISS"}], [{"node": "A", "status": "HIT"}]])
        self.assertEqual(intro["result"]["slots"], {"A": "replay", "B": None, "C": None})
        first = [state for state in self.last_live if state["live"]["completed"] == 1]
        second = [state for state in self.last_live if state["live"]["completed"] == 2]
        self.assertTrue(first, "The first measured request should remain visible while the wave runs.")
        self.assertTrue(second, "The second measured request should remain visible before the debrief.")
        self.assertEqual(first[0]["live"]["route"]["cache"], "MISS")
        self.assertEqual(first[0]["slots"]["A"], "replay")
        self.assertEqual(second[0]["live"]["route"]["cache"], "HIT")
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            self.request({"action": "stage", "clip": "replay", "relay": "A"})
        self.assertEqual(rejected.exception.code, 400)
        rejected.exception.close()

        original = self.request({"action": "next"})
        self.assertEqual(original["wave"], 1)
        self.assertEqual(original["slots"], {"A": "camera", "B": None, "C": None})
        self.assertEqual(original["fault"], {"relay": "B", "origin": True})
        baseline = self.finish_wave()["result"]
        self.assert_measured_routes(baseline, 5, 15, 0)
        self.assert_fault_attempts(baseline, "B")

        self.assert_retry_restores(original, baseline)
        self.request({"action": "stage", "clip": "replay", "relay": "A"})
        on_a = self.finish_wave()["result"]
        self.assert_measured_routes(on_a, 6, 15, 1)
        self.assertEqual(on_a["slots"]["A"], "replay")
        self.assert_fault_attempts(on_a, "B")

        self.assert_retry_restores(original, on_a)
        self.request({"action": "stage", "clip": "replay", "relay": "C"})
        on_c = self.finish_wave()["result"]
        self.assert_measured_routes(on_c, 9, 15, 1)
        self.assertEqual(on_c["slots"], {"A": "camera", "B": None, "C": "replay"})
        self.assert_fault_attempts(on_c, "B")
        self.assertGreater(on_c["delivered"], on_a["delivered"])
        self.assertGreater(on_a["delivered"], baseline["delivered"])
        signatures = [[(route["viewer"], route["clip"]) for route in result["routes"]]
                      for result in (baseline, on_a, on_c)]
        self.assertEqual(signatures[0], signatures[1])
        self.assertEqual(signatures[1], signatures[2])

        changed = self.request({"action": "next"})
        self.assertEqual(changed["wave"], 2)
        self.assertEqual(changed["slots"], on_c["slots"])
        self.assertEqual(changed["fault"], {"relay": "A", "origin": True})
        self.assertNotEqual(changed["demand"], original["demand"])
        self.request({"action": "stage", "clip": "replay", "relay": "B"})
        final = self.finish_wave()["result"]
        self.assert_measured_routes(final, 10, 13, 1)
        self.assertEqual(final["slots"], {"A": None, "B": "replay", "C": "replay"})
        self.assert_fault_attempts(final, "A")

        reset = self.request({"action": "reset"})
        self.assertEqual((reset["wave"], reset["phase"]), (0, "planning"))
        self.assertFalse(reset["tower_built"])
        self.assertEqual(reset["slots"], {"A": None, "B": None, "C": None})
        self.assertIsNone(reset["result"])
        self.assertIsNone(reset["previous"])

    def assert_retry_restores(self, original, previous):
        restored = self.request({"action": "retry"})
        self.assertEqual(restored["phase"], "planning")
        self.assertEqual(restored["slots"], original["slots"])
        self.assertEqual(restored["demand"], original["demand"])
        self.assertEqual(restored["fault"], original["fault"])
        self.assertEqual(restored["previous"], previous)
        self.assertIsNone(restored["plan"])
        self.assertIsNone(restored["result"])

    def assert_measured_routes(self, result, delivered, total, prep, origin=0, hits=None):
        self.assertEqual((result["delivered"], result["total"], result["prep"]),
                         (delivered, total, prep))
        self.assertEqual(result["origin"], origin)
        self.assertEqual(len(result["routes"]), total)
        self.assertEqual(sum(route["served"] is not None for route in result["routes"]), delivered)
        self.assertEqual(sum(route["cache"] == "HIT" for route in result["routes"]), result["hits"])
        self.assertEqual(result["hits"], delivered if hits is None else hits)
        for route in result["routes"]:
            self.assertTrue(route["path"])
            self.assertGreaterEqual(route["ms"], 0)
            if route["served"]:
                self.assertEqual(route["path"][-1], {"node": route["served"], "status": route["cache"]})

    def assert_fault_attempts(self, result, failed_relay):
        attempts = [attempt for route in result["routes"] for attempt in route["path"]]
        self.assertTrue(any(attempt == {"node": failed_relay, "status": "unavailable"}
                            for attempt in attempts))
        self.assertTrue(any(attempt["status"] == "origin unavailable" for attempt in attempts))
        self.assertIsNone(result["slots"][failed_relay])


if __name__ == "__main__":
    unittest.main()
