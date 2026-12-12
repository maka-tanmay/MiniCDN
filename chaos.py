"""Bounded local network experiments against independent MiniCDN processes."""

import argparse
import concurrent.futures
import copy
import json
import math
import random
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler
from pathlib import Path

import client
from local_http import LocalHTTPServer

ROOT = Path(__file__).resolve().parent
SCENARIOS = {"crash", "flaky", "partition", "overlap"}
REQUESTS_PER_SAMPLE = 12
COUNTERS = ("delivered", "errors", "failovers", "origin", "relay_b", "hits", "delayed", "dropped", "blocked",
            "warm_delivered", "warm_errors", "cold_delivered", "cold_errors")


def stable_recovery(samples):
    """Require two consecutive, fully delivered samples on normal routes."""
    return len(samples) >= 2 and all(
        row["phase"] == "recovery" and row["origin_online"] and row["relay_b"] > 0
        and row["delivered"] == REQUESTS_PER_SAMPLE
        and not any(row[k] for k in ("errors", "failovers", "origin", "blocked", "delayed", "dropped"))
        for row in samples[-2:]
    )


def read(url):
    with urllib.request.urlopen(url, timeout=2) as response:
        return response.read()


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def launch(stack, script, port, *options):
    process = subprocess.Popen([sys.executable, "-uB", str(ROOT / script), *options],
                               cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def close():
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    stack.callback(close)
    for _ in range(60):
        if process.poll() is not None:
            break
        try:
            read(f"http://127.0.0.1:{port}/stats")
            return process
        except OSError:
            time.sleep(.05)
    raise RuntimeError(f"The lab could not start {script} on port {port}.")


class Link:
    """An owned loopback HTTP hop with reversible, request-scoped faults."""

    def __init__(self, stack, target, stop):
        self.target = target
        self.stop = stop
        self.mode = "healthy"
        self.lock = threading.Lock()
        self.random = random.Random(20261207)
        self.counts = {"delayed": 0, "dropped": 0, "blocked": 0}
        link = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                with link.lock:
                    mode = link.mode
                    choice = link.random.random() if mode == "flaky" else 1
                    drop = mode == "blocked" or choice < .3
                    delay = mode == "flaky" and .3 <= choice < .7
                    if mode == "blocked":
                        link.counts["blocked"] += 1
                    elif drop:
                        link.counts["dropped"] += 1
                    elif delay:
                        link.counts["delayed"] += 1
                if drop:
                    self.close_connection = True
                    return
                if delay and link.stop.wait(.3):
                    self.close_connection = True
                    return
                try:
                    with urllib.request.urlopen(link.target + self.path, timeout=1) as response:
                        body = response.read()
                        cache = response.headers.get("X-Cache")
                    self.send_response(200)
                    if cache:
                        self.send_header("X-Cache", cache)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except OSError:
                    self.close_connection = True

            def log_message(self, *_):
                pass

        self.server = LocalHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        worker.start()

        def close():
            self.server.shutdown()
            self.server.server_close()
            worker.join()

        stack.callback(close)

    def set_mode(self, mode):
        with self.lock:
            self.mode = mode

    def snapshot(self):
        with self.lock:
            return dict(self.counts)


class ChaosLab:
    def __init__(self):
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.worker = None
        self.state = {"scenario": None, "phase": "idle", "error": "", "samples": [], "result": None,
                      "protect": True, "reserve_origin": 0}

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.state)

    def start(self, scenario, protect=True):
        if not isinstance(scenario, str) or scenario not in SCENARIOS:
            raise ValueError("Choose crash, flaky, partition or overlap.")
        if not isinstance(protect, bool):
            raise ValueError("Backup protection must be true or false.")
        with self.lock:
            if self.worker and self.worker.is_alive():
                raise ValueError("A lab run is already active. Wait for its recovery.")
            if self.stop.is_set():
                raise ValueError("The lab is shutting down.")
            self.state = {"scenario": scenario, "phase": "starting", "error": "", "samples": [], "result": None,
                          "protect": protect, "reserve_origin": 0}
            self.worker = threading.Thread(target=self.run, args=(scenario, protect), daemon=True)
            self.worker.start()

    def phase(self, phase):
        with self.lock:
            self.state["phase"] = phase

    def run(self, scenario, protect):
        try:
            with ExitStack() as stack:
                origin_port = free_port()
                origin = f"http://127.0.0.1:{origin_port}"
                origin_process = launch(stack, "origin.py", origin_port, "--port", str(origin_port))
                upstream = Link(stack, origin, self.stop)
                ports = []
                while len(ports) < 3:
                    port = free_port()
                    if port not in ports and port != origin_port:
                        ports.append(port)
                nodes = []
                for index, port in enumerate(ports):
                    source = upstream.url if index == 1 else origin
                    nodes.append(launch(stack, "edge.py", port, str(port), "--origin", source))
                ingress = Link(stack, f"http://127.0.0.1:{ports[1]}", self.stop)
                edges = [f"http://127.0.0.1:{port}" for port in ports]
                edges[1] = ingress.url
                b_keys = [f"lab{i}" for i in range(200)
                          if client.rank_edges(f"lab{i}", edges)[0] == edges[1]][:8]
                other_keys = [f"lab{i}" for i in range(200)
                              if client.rank_edges(f"lab{i}", edges)[0] != edges[1]][:4]
                warm_keys = b_keys[:4] + other_keys
                for key in warm_keys:
                    read(client.rank_edges(key, edges)[0] + "/obj/" + key)
                if scenario == "overlap" and protect:
                    before_reserve = json.loads(read(origin + "/stats"))["requests"]
                    for key in b_keys[:4]:
                        read(client.rank_edges(key, edges)[1] + "/obj/" + key)
                    reserve_origin = json.loads(read(origin + "/stats"))["requests"] - before_reserve
                    with self.lock:
                        self.state["reserve_origin"] = reserve_origin
                self.measure("baseline", 3, warm_keys, edges, origin, ingress, upstream,
                             origin_process, warm_keys)
                if self.stop.is_set():
                    return
                if scenario in {"crash", "overlap"}:
                    nodes[1].terminate()
                    nodes[1].wait(timeout=2)
                    if scenario == "overlap":
                        origin_process.terminate()
                        origin_process.wait(timeout=2)
                elif scenario == "flaky":
                    ingress.set_mode("flaky")
                else:
                    upstream.set_mode("blocked")
                # Cold B keys make the one-link partition observable alongside warm hits.
                keys = warm_keys + b_keys[4:] if scenario in {"partition", "overlap"} else warm_keys
                self.measure("fault", 4, keys, edges, origin, ingress, upstream,
                             origin_process, warm_keys)
                if self.stop.is_set():
                    return
                ingress.set_mode("healthy")
                upstream.set_mode("healthy")
                if scenario == "overlap":
                    origin_process = launch(stack, "origin.py", origin_port, "--port", str(origin_port))
                if scenario in {"crash", "overlap"}:
                    launch(stack, "edge.py", ports[1], str(ports[1]), "--origin", upstream.url)
                self.measure("recovery", 4, keys, edges, origin, ingress, upstream,
                             origin_process, warm_keys)
                if self.stop.is_set():
                    return
                with self.lock:
                    samples = self.state["samples"]
                    result = {phase: {name: sum(row[name] for row in samples if row["phase"] == phase)
                                      for name in COUNTERS} for phase in ("baseline", "fault", "recovery")}
                    result["stable"] = stable_recovery(samples)
                    self.state["result"] = result
            self.phase("complete")
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
            with self.lock:
                self.state.update(phase="error", error=str(error))

    def measure(self, phase, seconds, keys, edges, origin, ingress, upstream, origin_process, warm_keys):
        self.phase(phase)
        for second in range(seconds):
            if self.stop.is_set():
                return
            started = time.monotonic()
            origin_online = origin_process.poll() is None
            previous = json.loads(read(origin + "/stats"))["requests"] if origin_online else 0
            before = {**ingress.snapshot(), "blocked": upstream.snapshot()["blocked"]}
            with concurrent.futures.ThreadPoolExecutor(max_workers=REQUESTS_PER_SAMPLE) as workers:
                futures = []
                requested_keys = []
                for index in range(REQUESTS_PER_SAMPLE):
                    if self.stop.wait(max(0, started + index / REQUESTS_PER_SAMPLE - time.monotonic())):
                        return
                    key = keys[(second * REQUESTS_PER_SAMPLE + index) % len(keys)]
                    requested_keys.append(key)
                    futures.append(workers.submit(client.fetch, key, edges, verify=True))
                results = [future.result() for future in futures]
            self.stop.wait(max(0, started + 1 - time.monotonic()))
            after = {**ingress.snapshot(), "blocked": upstream.snapshot()["blocked"]}
            delivered = [result for result in results if result is not None]
            times = sorted(result.milliseconds for result in delivered)
            sample = {"phase": phase, "second": 0, "delivered": len(delivered),
                      "hits": sum(result.cache == "HIT" for result in delivered),
                      "errors": len(results) - len(delivered),
                      "failovers": sum(result.edge != result.home for result in delivered),
                      "origin": json.loads(read(origin + "/stats"))["requests"] - previous if origin_online else 0,
                      "origin_online": origin_online,
                      "p95_ms": round(times[math.ceil(.95 * len(times)) - 1], 1) if times else 0,
                      "relay_b": sum(result.edge == edges[1] for result in delivered),
                      "elapsed_s": round(time.monotonic() - started, 3),
                      **{name: after[name] - before[name] for name in ("delayed", "dropped", "blocked")}}
            for label, is_warm in (("warm", True), ("cold", False)):
                classified = [result for key, result in zip(requested_keys, results)
                              if (key in warm_keys) == is_warm]
                sample[label + "_delivered"] = sum(result is not None for result in classified)
                sample[label + "_errors"] = sum(result is None for result in classified)
            with self.lock:
                sample["second"] = len(self.state["samples"]) + 1
                self.state["samples"].append(sample)


def run_demo():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--save", type=Path, help="write all five runs to a new JSON file")
    output = parser.parse_args().save
    if output and (output.exists() or not output.parent.is_dir()):
        parser.error("Choose a new file in an existing directory.")
    runs = []
    for scenario, protect in (("crash", False), ("flaky", False), ("partition", False),
                              ("overlap", False), ("overlap", True)):
        label = scenario if scenario != "overlap" else ("overlap + reserves" if protect else "overlap")
        print(f"\n{label}\nPhase      Served    Failed    Rerouted    Relay B    Origin    Hits", flush=True)
        lab = ChaosLab()
        lab.start(scenario, protect)
        try:
            lab.worker.join()
        except KeyboardInterrupt:
            lab.stop.set()
            lab.worker.join()
            raise
        state = lab.snapshot()
        if state["phase"] != "complete":
            raise SystemExit(state["error"] or "Run interrupted")
        runs.append(state)
        for phase in ("baseline", "fault", "recovery"):
            row = state["result"][phase]
            online = all(s["origin_online"] for s in state["samples"] if s["phase"] == phase)
            origin = row["origin"] if online else "offline"
            print(f"{phase:10} {row['delivered']:6} {row['errors']:9} {row['failovers']:11} "
                  f"{row['relay_b']:10} {origin:>9} {row['hits']:7}")
        fault = state["result"]["fault"]
        if scenario == "flaky":
            print(f"Delayed {fault['delayed']}   Dropped {fault['dropped']}")
        if scenario == "partition":
            print(f"Blocked origin requests from B {fault['blocked']}")
        if scenario == "overlap":
            warm = fault["warm_delivered"] + fault["warm_errors"]
            cold = fault["cold_delivered"] + fault["cold_errors"]
            print(f"Extra origin fetches {state['reserve_origin']}   "
                  f"Saved {fault['warm_delivered']}/{warm}   Uncached {fault['cold_delivered']}/{cold}")
        print("Stable in both final samples" if state["result"]["stable"] else "Recovery check failed", flush=True)
    if output:
        with output.open("x", encoding="utf-8") as file:
            json.dump(runs, file, indent=2)
            file.write("\n")
    return 0 if all(run["result"]["stable"] for run in runs) else 1


if __name__ == "__main__":
    sys.exit(run_demo())
