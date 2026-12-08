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
from relay_offline import GameHandler

ROOT = Path(__file__).resolve().parent


class HarborBoundaryTests(unittest.TestCase):
    def test_running_wave_starts_in_preparation(self):
        board = HarborBoard()
        with patch("harbor.threading.Thread"):
            board.action("run", {})
        state = board.snapshot()
        self.assertEqual(state["phase"], "running")
        self.assertFalse(state["live"]["ready"])

    def test_invalid_actions_and_placements_leave_the_plan_unchanged(self):
        board = HarborBoard()
        before = board.snapshot()
        invalid = [
            ("unknown", {}), (None, {}), ("stage", {}),
            ("stage", {"clip": "unknown", "relay": "A"}),
            ("stage", {"clip": "replay", "relay": "unknown"}),
            ("stage", {"clip": "replay", "relay": "B"}),
            ("stage", {"clip": "camera", "relay": "A"}),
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
        state = self.request({"action": "run"})
        self.assertIn(state["phase"], {"running", "complete"})
        deadline = time.monotonic() + 60
        while state["phase"] not in {"complete", "error"} and time.monotonic() < deadline:
            time.sleep(0.1)
            state = self.request()
        self.assertEqual(state["phase"], "complete", state)
        self.assertTrue(state["live"]["ready"])
        return state

    def test_placement_changes_real_delivery_and_retry_restores_the_same_workload(self):
        intro = self.request()
        self.assertEqual((intro["phase"], intro["wave"]), ("planning", 0))
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            self.request({"action": "stage", "clip": "unknown", "relay": "A"})
        self.assertEqual(rejected.exception.code, 400)
        rejected.exception.close()
        self.assertEqual(self.request(), intro)

        first_play = self.finish_wave()
        cold = first_play["result"]
        self.assert_measured_routes(cold, 1, 1, 0, origin=1, hits=0)
        self.assertEqual(cold["routes"][0]["path"], [{"node": "A", "status": "MISS"}])
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            self.request({"action": "stage", "clip": "replay", "relay": "B"})
        self.assertEqual(rejected.exception.code, 400)
        rejected.exception.close()
        self.assertEqual(self.request(), first_play)
        restored = self.request({"action": "stage", "clip": "replay", "relay": "A"})
        self.assertEqual(restored["slots"], intro["slots"])
        self.assertEqual(restored["previous"], cold)
        self.assertEqual(restored["plan"], {"clip": "replay", "relay": "A", "cost": 1, "replaces": None})
        intro = self.finish_wave()
        self.assertIsNone(intro["plan"])
        self.assert_measured_routes(intro["result"], 1, 1, 1)
        self.assertEqual(intro["result"]["routes"][0]["path"], [{"node": "A", "status": "HIT"}])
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
