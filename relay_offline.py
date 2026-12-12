"""Play Relay City against real MiniCDN processes on this machine."""

import argparse
import concurrent.futures
import copy
import json
import mimetypes
import random
import re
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
from chaos import ChaosLab
from harbor import HarborBoard
from local_http import LocalHTTPServer

ROOT = Path(__file__).resolve().parent
ORIGIN = "http://localhost:8000"
TARGET = client.EDGES[1]
RATE = 60
PREP_LIMIT = 3
PEAK_GOAL = 12
EXPIRY_TTL = 1.5
BURST_SIZE = 6
KEY_NAMES = dict(zip(client.KEYS, (
    "Festival replay", "Stage camera", "Crowd highlights", "Opening act", "Fireworks",
    "Encore", "Backstage interview", "River stage", "Closing set", "City montage",
)))
KEY_NAMES["obj13"] = "Harbor crowd"
CANDIDATES = [key for key in client.KEYS if client.rank_edges(key, client.EDGES)[0] == TARGET][:6]
ASSETS = {
    "/": "index.html", "/game.js": "game.js", "/game.css": "game.css",
    "/play": "play.html", "/play.js": "play.js", "/play.css": "play.css",
    "/play-story.js": "play-story.js", "/play-motion.css": "play-motion.css",
    "/play-lessons.js": "play-lessons.js",
    "/play-flow.js": "play-flow.js",
    "/west-tower.webp": "west-tower.webp",
    "/maya-solo.webp": "maya-solo.webp", "/jo-poses.webp": "jo-poses.webp", "/dad.webp": "dad.webp",
    "/chaos": "chaos.html", "/chaos.js": "chaos.js", "/chaos.css": "chaos.css",
    "/dispatch": "dispatch.html", "/dispatch.js": "dispatch.js", "/dispatch.css": "dispatch.css",
    "/shift.js": "shift.js", "/shift.css": "shift.css",
    "/vale.webp": "vale.webp", "/viewers.webp": "viewers.webp",
    "/harbor.webp": "harbor.webp", "/crew.webp": "crew.webp",
    "/vendor/anime.esm.min.js": "vendor/anime.esm.min.js",
}


def read(url):
    with urllib.request.urlopen(url, timeout=1) as response:
        return response.read()


def origin_count():
    return json.loads(read(ORIGIN + "/stats"))["requests"]


def start_node(stack, url, *args, capture=False):
    port = int(url.rsplit(":", 1)[1])
    try:
        with socket.create_connection(("localhost", port), timeout=0.25):
            raise RuntimeError(f"Port {port} is in use. Stop the other MiniCDN demo and retry.")
    except ConnectionRefusedError:
        pass
    process = subprocess.Popen(
        [sys.executable, "-uB", *args], cwd=ROOT, text=True,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
    )

    def stop():
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    stack.callback(stop)
    for _ in range(60):
        if process.poll() is not None:
            break
        try:
            read(url + "/stats")
            return process
        except OSError:
            time.sleep(0.05)
    raise RuntimeError(f"MiniCDN on port {port} could not start. Check the terminal and retry.")


def warm_objects(keys, backup=False):
    rank = 1 if backup else 0
    urls = [client.rank_edges(key, client.EDGES)[rank] + "/obj/" + key for key in keys]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as workers:
        list(workers.map(read, urls))


def deliveries_summary(deliveries):
    return {
        "delivered": sum(delivery is not None for delivery in deliveries),
        "errors": sum(delivery is None for delivery in deliveries),
        "hits": sum(delivery is not None and delivery.cache == "HIT" for delivery in deliveries),
        "misses": sum(delivery is not None and delivery.cache == "MISS" for delivery in deliveries),
    }


class Mission:
    def __init__(self):
        self.lock = threading.Lock()
        self.crash = threading.Event()
        self.stop = threading.Event()
        self.worker = None
        self.run_id = 0
        self.reset("warm")

    def reset(self, mission):
        keys = client.KEYS[:6] if mission == "warm" else CANDIDATES
        if mission == "expiry":
            keys = []
        self.state = {
            "mission": mission, "run": self.run_id, "phase": "briefing", "samples": [], "routes": [],
            "served": 0, "failovers": 0, "errors": 0, "hits": 0, "misses": 0,
            "backups": [], "crash_at": None, "staged": [], "error": "",
            "limit": 0 if mission == "expiry" else PREP_LIMIT, "goal": PEAK_GOAL,
            "prep_requests": 0, "staging_requests": 0, "result": None,
            "ttl_seconds": EXPIRY_TTL, "burst_size": BURST_SIZE,
            "options": [{"key": key, "name": KEY_NAMES.get(key, key),
                         "backup": int(client.rank_edges(key, client.EDGES)[1][-4:])}
                        for key in keys],
        }

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.state)

    def action(self, action, data):
        with self.lock:
            phase = self.state["phase"]
            mission = self.state["mission"]
            idle = phase in {"briefing", "complete", "error"}
            if action == "select" and idle:
                selected = data.get("mission")
                if not isinstance(selected, str) or selected not in {"warm", "outage", "expiry"}:
                    raise ValueError("Choose one of the three missions.")
                self.run_id += 1
                self.reset(selected)
            elif action == "retry" and phase in {"complete", "error"}:
                self.run_id += 1
                self.reset(mission)
            elif phase == "ready" and ((action == "crash" and mission == "outage")
                                       or (action == "burst" and mission == "expiry")):
                self.crash.set()
                self.state["phase"] = "armed"
            elif action == "start" and phase == "briefing":
                keys = data.get("keys", [])
                allowed = {option["key"] for option in self.state["options"]}
                if (not isinstance(keys, list) or len(keys) > self.state["limit"]
                        or any(not isinstance(key, str) or key not in allowed for key in keys)
                        or len(set(keys)) != len(keys)):
                    raise ValueError("Choose up to three distinct clips from the list.")
                self.crash.clear()
                self.state.update(phase="starting", staged=keys)
                self.worker = threading.Thread(target=self.run, args=(mission, keys), daemon=True)
                self.worker.start()
            else:
                raise ValueError("This action is unavailable in the current mission phase.")

    def set_state(self, **values):
        with self.lock:
            self.state.update(values)

    def start_network(self, stack, ttl=0, capture=False):
        origin = start_node(stack, ORIGIN, "origin.py", capture=capture)
        nodes = {}
        for url in client.EDGES:
            nodes[url] = start_node(stack, url, "edge.py", url[-4:], "--ttl", str(ttl))
        return origin, nodes

    def run(self, mission, staged):
        try:
            if mission == "warm":
                result = self.run_warm(staged)
            elif mission == "expiry":
                result = self.run_expiry()
            else:
                result = self.run_outage(staged)
            if not self.stop.is_set():
                self.set_state(phase="complete", result=result)
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
            self.set_state(phase="error", error=str(error))

    def run_warm(self, staged):
        keys = random.Random(20261203).choices(client.KEYS[:6], [8, 5, 3, 2, 1, 1], k=4 * RATE)
        self.set_state(phase="cold")
        with ExitStack() as stack:
            self.start_network(stack)
            baseline = self.play_trace(keys, visible=False)
        if self.stop.is_set():
            return None
        if baseline["errors"]:
            raise RuntimeError("The cold comparison lost deliveries. Retry the mission for a valid comparison.")
        self.set_state(phase="preparing")
        with ExitStack() as stack:
            self.start_network(stack)
            warm_objects(staged)
            preparation = origin_count()
            self.set_state(prep_requests=preparation, staging_requests=preparation, phase="warming")
            selected = self.play_trace(keys)
        if selected is None:
            return None
        selected.update(baseline_origin=baseline["origin"], baseline_hits=baseline["hits"],
                        baseline_delivered=baseline["delivered"], baseline_errors=baseline["errors"],
                        origin_events=[], total_origin=preparation + selected["origin"])
        return selected

    def play_trace(self, keys, visible=True):
        start = time.monotonic()
        previous = origin_count()
        initial = previous
        pending = []
        all_deliveries = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=16) as workers:
            for second in range(len(keys) // RATE):
                for offset, key in enumerate(keys[second * RATE:(second + 1) * RATE]):
                    if self.stop.wait(max(0, start + second + offset / RATE - time.monotonic())):
                        return None
                    pending.append((second * RATE + offset, key, workers.submit(client.fetch, key)))
                if self.stop.wait(max(0, start + second + 1 - time.monotonic())):
                    return None
                if second == len(keys) // RATE - 1:
                    concurrent.futures.wait(future for _, _, future in pending)
                count = origin_count()
                if visible:
                    pending, completed = self.record(second, count - previous, pending, None)
                else:
                    completed = []
                    waiting = []
                    for row in pending:
                        if row[2].done():
                            completed.append(row[2].result())
                        else:
                            waiting.append(row)
                    pending = waiting
                all_deliveries.extend(completed)
                previous = count
        result = deliveries_summary(all_deliveries)
        result["origin"] = previous - initial
        return result

    def run_outage(self, staged):
        with ExitStack() as stack:
            _, nodes = self.start_network(stack)
            warm_objects(client.KEYS)
            initial = origin_count()
            warm_objects(staged, backup=True)
            preparation = origin_count()
            self.set_state(prep_requests=preparation, staging_requests=preparation - initial)
            self.play_outage(nodes[TARGET])
            if self.stop.is_set():
                return None
            state = self.snapshot()
            incident = [sample["origin"] for sample in state["samples"] if sample["second"] > state["crash_at"]]
            return {"origin": sum(incident), "baseline_origin": None,
                    "hits": state["hits"], "misses": state["misses"],
                    "baseline_hits": None, "baseline_delivered": None, "baseline_errors": None,
                    "origin_events": [], "total_origin": preparation + sum(incident)}

    def play_outage(self, target):
        random_source = random.Random(20261119)
        incident_source = random.Random(20261120)
        start = time.monotonic()
        previous = origin_count()
        crash_second = None
        pending = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=16) as workers:
            for second in range(47):
                if self.stop.is_set():
                    return
                if second >= 3 and crash_second is None and (self.crash.is_set() or second == 40):
                    target.kill()
                    target.wait(timeout=2)
                    crash_second = second
                    self.set_state(phase="incident", crash_at=second)
                rng = incident_source if crash_second is not None else random_source
                keys = rng.choices(client.KEYS, client.WEIGHTS, k=RATE)
                for offset, key in enumerate(keys):
                    if self.stop.wait(max(0, start + second + offset / RATE - time.monotonic())):
                        return
                    pending.append((second * RATE + offset, key, workers.submit(client.fetch, key)))
                if self.stop.wait(max(0, start + second + 1 - time.monotonic())):
                    return
                finished = crash_second is not None and second == crash_second + 5
                if finished:
                    concurrent.futures.wait(future for _, _, future in pending)
                count = origin_count()
                pending, _ = self.record(second, count - previous, pending, crash_second)
                previous = count
                if finished:
                    return

    def run_expiry(self):
        logs = []
        log_lock = threading.Lock()

        def observe(stdout):
            for line in stdout:
                match = re.fullmatch(r"request #(\d+): (.+)\n", line)
                if match:
                    with log_lock:
                        logs.append((int(match[1]), time.monotonic(), match[2]))

        def burst():
            barrier = threading.Barrier(BURST_SIZE)

            def fetch():
                barrier.wait(timeout=3)
                return client.fetch("obj0")

            with concurrent.futures.ThreadPoolExecutor(max_workers=BURST_SIZE) as workers:
                futures = [workers.submit(fetch) for _ in range(BURST_SIZE)]
                return [future.result() for future in futures]

        reader = None
        try:
            with ExitStack() as stack:
                origin, _ = self.start_network(stack, ttl=EXPIRY_TTL, capture=True)
                reader = threading.Thread(target=observe, args=(origin.stdout,), daemon=True)
                reader.start()
                self.set_state(phase="preparing")
                warm_objects(["obj0"])
                inserted = time.monotonic()
                preparation = origin_count()
                baseline = deliveries_summary(burst())
                if baseline["errors"]:
                    raise RuntimeError("The warm replay check lost deliveries. Retry the mission.")
                baseline_origin = origin_count() - preparation
                self.set_state(prep_requests=preparation)
                if self.stop.wait(max(0, inserted + EXPIRY_TTL + 0.1 - time.monotonic())):
                    return None
                self.set_state(phase="ready")
                while not self.crash.wait(0.1):
                    if self.stop.is_set():
                        return None
                self.set_state(phase="incident", crash_at=0)
                before = origin_count()
                released = time.monotonic()
                deliveries = burst()
                after = origin_count()
                completed = [(i, "obj0", concurrent.futures.Future()) for i in range(BURST_SIZE)]
                for (_, _, future), delivery in zip(completed, deliveries):
                    future.set_result(delivery)
                self.record(0, after - before, completed, 0)
                result = deliveries_summary(deliveries)
                result.update(origin=after - before, baseline_origin=baseline_origin,
                              baseline_hits=baseline["hits"], baseline_delivered=baseline["delivered"],
                              baseline_errors=baseline["errors"],
                              total_origin=preparation + baseline_origin + after - before)
        finally:
            if reader is not None:
                reader.join(timeout=2)
                origin.stdout.close()
        if reader.is_alive():
            raise RuntimeError("The archive trace could not finish. Retry the mission.")
        with log_lock:
            events = [{"ms": round((observed - released) * 1000, 2), "key": key}
                      for sequence, observed, key in logs if before < sequence <= after]
        if len(events) != result["origin"]:
            raise RuntimeError("The archive trace did not match its request counter. Retry the mission.")
        result.update(origin_events=events, origin_event_clock="log observation after burst release")
        return result

    def record(self, second, origin_delta, pending, crash_second):
        waiting = []
        latest = []
        completed = []
        with self.lock:
            state = self.state
            for sequence, key, future in pending:
                if not future.done():
                    waiting.append((sequence, key, future))
                    continue
                result = future.result()
                completed.append(result)
                if result is None:
                    state["errors"] += 1
                    latest.append({"viewer": sequence % 4, "key": key, "cache": "ERROR"})
                    continue
                state["served"] += 1
                state["hits" if result.cache == "HIT" else "misses"] += 1
                rerouted = result.edge != result.home
                port = int(result.edge[-4:])
                if rerouted:
                    state["failovers"] += 1
                    if port not in state["backups"]:
                        state["backups"].append(port)
                latest.append({"viewer": sequence % 4, "key": key, "edge": port,
                               "cache": result.cache, "rerouted": rerouted})
            routes = []
            for viewer in range(4):
                own = [route for route in latest if route["viewer"] == viewer]
                priority = [route for route in own if route.get("rerouted") or route["cache"] == "ERROR"]
                if own:
                    routes.append((priority or own)[-1])
            state["routes"] = routes
            state["samples"].append({"second": second + 1, "origin": origin_delta})
            if state["mission"] == "outage":
                if state["phase"] == "starting":
                    state["phase"] = "warming"
                if second == 2 and crash_second is None:
                    state["phase"] = "ready"
        return waiting, completed


class GameHandler(BaseHTTPRequestHandler):
    def send_body(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data, status=200):
        self.send_body(json.dumps(data).encode(), "application/json", status)

    def do_GET(self):
        if self.headers.get("Host") != self.server.game_host:
            return self.send_error(403)
        if self.path == "/api/state":
            return self.send_json(self.server.mission.snapshot())
        if self.path == "/api/chaos":
            return self.send_json(self.server.chaos.snapshot())
        if self.path == "/api/harbor":
            return self.send_json(self.server.harbor.snapshot())
        asset = ASSETS.get(self.path.partition("?")[0])
        if asset:
            path = ROOT / "relay_offline" / asset
            if path.is_file():
                return self.send_body(path.read_bytes(), mimetypes.guess_type(path)[0] or "application/octet-stream")
        self.send_error(404)

    def do_POST(self):
        if (self.headers.get("Host") != self.server.game_host
                or self.headers.get("Origin") != "http://" + self.server.game_host
                or self.headers.get_content_type() != "application/json"):
            return self.send_error(403)
        action = self.path.removeprefix("/api/")
        if action not in {"start", "crash", "burst", "retry", "select", "chaos", "harbor"}:
            return self.send_error(404)
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 1024:
                raise ValueError("Invalid request length.")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("Invalid action payload.")
            if action == "chaos":
                self.server.chaos.start(data.get("scenario"), data.get("protect", True))
                return self.send_json(self.server.chaos.snapshot())
            if action == "harbor":
                self.server.harbor.action(data.get("action"), data)
                return self.send_json(self.server.harbor.snapshot())
            self.server.mission.action(action, data)
        except ValueError as error:
            return self.send_json({"error": str(error)}, 400)
        self.send_json(self.server.mission.snapshot())

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    with LocalHTTPServer(("127.0.0.1", args.port), GameHandler) as server:
        server.game_host = f"127.0.0.1:{server.server_port}"
        server.mission = Mission()
        server.chaos = ChaosLab()
        server.harbor = HarborBoard()
        print(f"Play Harbor Dispatch at http://{server.game_host}/play", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            runs = (server.mission, server.chaos, server.harbor)
            for run in runs:
                run.stop.set()
            for run in runs:
                if run.worker:
                    run.worker.join()
