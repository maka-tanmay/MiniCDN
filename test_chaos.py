"""Run real-process checks with MINICDN_INTEGRATION=1 python3 -B -m unittest -v test_chaos."""

import concurrent.futures
import io
import json
import os
import queue
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from email.message import Message
from pathlib import Path
from unittest.mock import Mock, patch

from chaos import COUNTERS, ChaosLab, run_demo, stable_recovery
from relay_offline import GameHandler


ROOT = Path(__file__).resolve().parent


class ChaosBoundaryTests(unittest.TestCase):
    def test_demo_records_each_configuration_and_propagates_failed_recovery(self):
        def finish(lab, scenario, protect):
            row = dict.fromkeys(COUNTERS, 0)
            lab.state.update(phase="complete", result=dict(
                baseline=row, fault=row, recovery=row, stable=scenario != "partition"))

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "runs.json"
            with (patch.object(ChaosLab, "run", finish), patch("sys.stdout", new_callable=io.StringIO),
                  patch.object(sys, "argv", ["chaos.py", "--save", str(path)])):
                self.assertEqual(run_demo(), 1)
            runs = json.loads(path.read_text())
            self.assertEqual([(r["scenario"], r["protect"]) for r in runs], [
                ("crash", False), ("flaky", False), ("partition", False),
                ("overlap", False), ("overlap", True)])

    def test_only_two_clean_final_samples_count_as_recovered(self):
        healthy = dict(phase="recovery", origin_online=True, relay_b=8, delivered=12, errors=0,
                       failovers=0, origin=0, blocked=0, dropped=0, delayed=0)
        self.assertFalse(stable_recovery([healthy]))
        for field, value in dict(phase="fault", origin_online=False, relay_b=0, delivered=11,
                                 errors=1, failovers=1, origin=1, blocked=1, dropped=1, delayed=1).items():
            with self.subTest(field=field):
                bad = {**healthy, field: value}
                self.assertFalse(stable_recovery([healthy, bad]))
                self.assertFalse(stable_recovery([healthy, bad, healthy]))
                self.assertTrue(stable_recovery([bad, healthy, healthy]))

    def test_invalid_scenarios_do_not_start_a_worker(self):
        lab = ChaosLab()
        before = lab.snapshot()
        for scenario in ("unknown", None, [], {}, 1):
            with self.subTest(scenario=scenario), self.assertRaises(ValueError):
                lab.start(scenario)
            self.assertEqual(lab.snapshot(), before)
            self.assertIsNone(lab.worker)

    def test_invalid_protection_flags_do_not_start_a_worker(self):
        lab = ChaosLab()
        before = lab.snapshot()
        for protect in (None, 0, 1, "true", [], {}):
            with self.subTest(protect=protect), self.assertRaises(ValueError):
                lab.start("overlap", protect=protect)
            self.assertEqual(lab.snapshot(), before)
            self.assertIsNone(lab.worker)

    def test_cross_origin_action_is_rejected_before_it_can_start_processes(self):
        handler = GameHandler.__new__(GameHandler)
        handler.path = "/api/chaos"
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
                     "Set MINICDN_INTEGRATION=1 to run the real local fault scenarios.")
class ChaosIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.process = subprocess.Popen(
            [sys.executable, "-uB", "relay_offline.py", "--port", "0"],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        cls.addClassCleanup(cls.stop_server)
        lines = queue.Queue()

        def capture_output():
            for line in cls.process.stdout:
                lines.put(line)

        cls.reader = threading.Thread(target=capture_output, daemon=True)
        cls.reader.start()
        deadline = time.monotonic() + 10
        output = []
        while time.monotonic() < deadline:
            try:
                line = lines.get(timeout=0.1)
            except queue.Empty:
                if cls.process.poll() is not None:
                    break
                continue
            output.append(line)
            match = re.search(r"http://127\.0\.0\.1:\d+", line)
            if match:
                cls.url = match.group()
                return
        raise RuntimeError("The game server did not start. " + "".join(output))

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

    def request(self, data=None, origin=None):
        body = None if data is None else json.dumps(data).encode()
        headers = {"Content-Type": "application/json", "Origin": origin or self.url}
        request = urllib.request.Request(self.url + "/api/chaos", body, headers)
        with urllib.request.urlopen(request, timeout=3) as response:
            return json.load(response)

    def test_game_serves_simultaneous_asset_requests_before_faults(self):
        barrier = threading.Barrier(20, timeout=10)

        def fetch(_):
            barrier.wait()
            with urllib.request.urlopen(self.url + "/play.css", timeout=5) as response:
                return response.read()

        expected = (ROOT / "relay_offline" / "play.css").read_bytes()
        with concurrent.futures.ThreadPoolExecutor(20) as pool:
            self.assertEqual(list(pool.map(fetch, range(20))), [expected] * 20)

    def test_real_faults_and_recovery(self):
        before = self.request()
        self.assertIn(before["phase"], {"idle", "complete"})
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            self.request({"scenario": "unknown"})
        self.assertEqual(rejected.exception.code, 400)
        rejected.exception.close()
        self.assertEqual(self.request(), before)

        for scenario in ("crash", "flaky", "partition"):
            with self.subTest(scenario=scenario):
                state = self.request({"scenario": scenario})
                self.assertIn(state["phase"], {"starting", "baseline"})
                with self.assertRaises(urllib.error.HTTPError) as busy:
                    self.request({"scenario": scenario})
                self.assertEqual(busy.exception.code, 400)
                busy.exception.close()

                deadline = time.monotonic() + 90
                while state["phase"] not in {"complete", "error"} and time.monotonic() < deadline:
                    time.sleep(0.1)
                    state = self.request()
                self.assertEqual(state["phase"], "complete", state)
                self.assertEqual(state["scenario"], scenario)
                self.assert_scenario_evidence(scenario, state)

    def test_real_overlap_compares_reserved_copies_under_the_same_fault_load(self):
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            self.request({"scenario": "overlap", "protect": "true"})
        self.assertEqual(rejected.exception.code, 400)
        rejected.exception.close()

        runs = {}
        for protect in (False, True):
            with self.subTest(protect=protect):
                state = self.request({"scenario": "overlap", "protect": protect})
                deadline = time.monotonic() + 90
                while state["phase"] not in {"complete", "error"} and time.monotonic() < deadline:
                    time.sleep(0.1)
                    state = self.request()
                self.assertEqual(state["phase"], "complete", state)
                self.assertEqual(state["scenario"], "overlap")
                self.assertIs(state["protect"], protect)
                self.assertEqual(state["reserve_origin"], 4 if protect else 0)
                self.assert_overlap_evidence(state)
                runs[protect] = state["result"]

        self.assertEqual(set(runs), {False, True})
        control, protected = runs[False], runs[True]
        for phase in ("baseline", "fault", "recovery"):
            for kind in ("warm", "cold"):
                control_offered = control[phase][kind + "_delivered"] + control[phase][kind + "_errors"]
                protected_offered = protected[phase][kind + "_delivered"] + protected[phase][kind + "_errors"]
                self.assertEqual(control_offered, protected_offered, (phase, kind))
        self.assertEqual(control["fault"]["warm_delivered"], 16)
        self.assertEqual(protected["fault"]["warm_delivered"], 32)
        self.assertEqual(protected["fault"]["warm_errors"], 0)
        self.assertGreater(protected["fault"]["failovers"], 0)
        self.assertEqual(protected["fault"]["cold_delivered"], 0)
        self.assertEqual(control["fault"]["cold_delivered"], 0)

    def assert_overlap_evidence(self, state):
        samples = state["samples"]
        result = state["result"]
        self.assertEqual(len(samples), 11)
        self.assertEqual([sample["second"] for sample in samples], list(range(1, 12)))
        self.assertEqual(sum(sample["delivered"] + sample["errors"] for sample in samples), 132)
        for sample in samples:
            self.assertEqual(sample["delivered"], sample["warm_delivered"] + sample["cold_delivered"])
            self.assertEqual(sample["errors"], sample["warm_errors"] + sample["cold_errors"])
            self.assertIs(sample["origin_online"], sample["phase"] != "fault")
        for phase, count in (("baseline", 3), ("fault", 4), ("recovery", 4)):
            phase_samples = [sample for sample in samples if sample["phase"] == phase]
            self.assertEqual(len(phase_samples), count)
            for name, value in result[phase].items():
                self.assertGreaterEqual(value, 0)
                self.assertEqual(value, sum(sample[name] for sample in phase_samples))
        fault = result["fault"]
        self.assertEqual(fault["hits"], fault["delivered"])
        self.assertEqual(fault["warm_delivered"] + fault["warm_errors"], 32)
        self.assertEqual(fault["cold_delivered"] + fault["cold_errors"], 16)
        self.assertEqual(fault["relay_b"], 0)
        self.assertEqual(fault["origin"], 0)
        self.assertGreater(fault["cold_errors"], 0)
        self.assertEqual(result["baseline"]["errors"], 0)
        self.assertEqual(result["recovery"]["errors"], 0)
        self.assertTrue(result["stable"], result)
        recovery = [sample for sample in samples if sample["phase"] == "recovery"]
        self.assertTrue(all(sample["failovers"] == 0 and sample["delivered"] == 12
                            and sample["origin"] == 0 and sample["errors"] == 0
                            and sample["relay_b"] > 0 for sample in recovery[-2:]))

    def assert_scenario_evidence(self, scenario, state):
        samples = state["samples"]
        self.assertEqual(len(samples), 11)
        self.assertEqual([sample["second"] for sample in samples], list(range(1, 12)))
        phases = {sample["phase"] for sample in samples}
        self.assertTrue({"baseline", "fault", "recovery"}.issubset(phases), phases)
        fault = [sample for sample in samples if sample["phase"] == "fault"]
        recovery = [sample for sample in samples if sample["phase"] == "recovery"]
        self.assertGreater(sum(sample["failovers"] for sample in fault), 0)
        self.assertGreater(sum(sample["delivered"] for sample in fault), 0)
        self.assertEqual(sum(sample["errors"] for sample in samples), 0)
        self.assertEqual(sum(sample["delivered"] + sample["errors"] for sample in samples), 132)
        self.assertTrue(state["result"]["stable"], state["result"])
        self.assertTrue(all(sample["origin"] >= 0 and sample["p95_ms"] >= 0 for sample in samples))
        self.assertTrue(all(sample["elapsed_s"] > 0 for sample in samples))
        self.assertTrue(all(sample["failovers"] == 0 for sample in recovery[-2:]))
        self.assertTrue(all(sample["hits"] == sample["delivered"] == 12 for sample in recovery[-2:]))
        self.assertTrue(all(sample["origin"] == 0 and sample["relay_b"] > 0 for sample in recovery[-2:]))
        for phase in ("baseline", "fault", "recovery"):
            for name, value in state["result"][phase].items():
                self.assertEqual(value, sum(sample[name] for sample in samples if sample["phase"] == phase))
        if scenario == "crash":
            self.assertTrue(all(sample["relay_b"] == 0 for sample in fault))
        elif scenario == "flaky":
            self.assertGreater(sum(sample["delayed"] for sample in fault), 0)
            self.assertGreater(sum(sample["dropped"] for sample in fault), 0)
        else:
            self.assertGreater(sum(sample["blocked"] for sample in fault), 0)
            self.assertGreater(sum(sample["relay_b"] for sample in fault), 0)


if __name__ == "__main__":
    unittest.main()
