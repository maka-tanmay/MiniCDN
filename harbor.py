"""Harbor Dispatch runs placement choices against real one-slot MiniCDN edges."""

import copy
import json
import subprocess
import threading
import time
from contextlib import ExitStack

import client
from chaos import free_port, launch, read

CLIPS = [{"id": "replay", "name": "Encore"}, {"id": "camera", "name": "Stage camera"}]
WAVES = [
    {"title": "Get the festival video to Jo", "goal": "Jo is watching from the harbor.",
     "legal": ["A"], "fault": {"relay": None, "origin": False},
     "demand": [{"id": "harbor-replay", "clip": "replay", "viewer": "Jo", "region": "Harbor", "count": 2, "path": ["A"]}]},
    {"title": "The first storm", "goal": "Relay B and the archive will go offline. One copy can reach only the viewers whose backup can find it.",
     "legal": ["A", "C"], "fault": {"relay": "B", "origin": True},
     "demand": [
         {"id": "west-replay", "clip": "replay", "viewer": "Jo", "region": "West", "count": 6, "path": ["B", "A"]},
         {"id": "west-camera", "clip": "camera", "viewer": "Amir", "region": "West", "count": 5, "path": ["B", "A"]},
         {"id": "east-replay", "clip": "replay", "viewer": "Luz", "region": "East", "count": 4, "path": ["B", "C"]},
     ]},
    {"title": "The storm changes course", "goal": "Relay A and the archive will go offline. Keep the surviving copies and choose one replacement before the next crowd arrives.",
     "legal": ["B", "C"], "fault": {"relay": "A", "origin": True},
     "demand": [
         {"id": "west-replay", "clip": "replay", "viewer": "Jo", "region": "West", "count": 8, "path": ["A", "B"]},
         {"id": "west-camera", "clip": "camera", "viewer": "Amir", "region": "West", "count": 3, "path": ["A", "B"]},
         {"id": "east-replay", "clip": "replay", "viewer": "Luz", "region": "East", "count": 2, "path": ["C"]},
     ]},
]


class HarborBoard:
    def __init__(self):
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.replay = threading.Event()
        self.cancel = threading.Event()
        self.resetting = False
        self.worker = None
        self.reset(0, {"A": None, "B": None, "C": None})

    def reset(self, wave, slots, previous=None, tower_built=None):
        self.initial_slots = dict(slots)
        self.state = {"phase": "planning", "wave": wave, "wave_count": len(WAVES),
                      "budget": 1, "clips": copy.deepcopy(CLIPS[:1] if wave == 0 else CLIPS), "slots": dict(slots),
                      "plan": None, "result": None, "live": None,
                      "tower_built": wave != 0 if tower_built is None else tower_built,
                      "previous": copy.deepcopy(previous), "error": "",
                      **copy.deepcopy(WAVES[wave])}

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.state)

    def action(self, action, data):
        if not isinstance(data, dict):
            raise ValueError("An action needs a JSON object.")
        if action == "reset":
            with self.lock:
                if self.resetting:
                    raise ValueError("The previous reset is still finishing.")
                if self.stop.is_set():
                    raise ValueError("Harbor Dispatch is shutting down.")
                paused_worker = self.worker if self.state["phase"] == "awaiting_replay" else None
                if paused_worker:
                    self.resetting = True
                    self.state["phase"] = "running"
                    self.cancel.set()
                    self.replay.set()
            if paused_worker:
                paused_worker.join()
                with self.lock:
                    self.reset(0, {"A": None, "B": None, "C": None})
                    self.resetting = False
                return
        with self.lock:
            if self.resetting:
                raise ValueError("The previous reset is still finishing.")
            if self.stop.is_set():
                raise ValueError("Harbor Dispatch is shutting down.")
            if action == "run" and self.state["phase"] == "awaiting_replay":
                self.state["phase"] = "running"
                self.replay.set()
                return
            if self.worker and self.worker.is_alive():
                raise ValueError("Wait for the current wave to finish.")
            phase = self.state["phase"]
            wave = self.state["wave"]
            if action == "reset":
                self.reset(0, {"A": None, "B": None, "C": None})
            elif action == "retry" and phase in {"complete", "error"}:
                self.reset(wave, self.initial_slots, self.state["result"] or self.state["previous"],
                           self.state["tower_built"])
            elif action == "next" and phase == "complete" and wave < len(WAVES) - 1:
                slots = {"A": "camera", "B": None, "C": None} if wave == 0 else self.state["result"]["slots"]
                self.reset(wave + 1, slots)
            elif (action == "build" and wave == 0 and phase == "planning"
                  and not self.state["tower_built"] and not any(self.state["slots"].values())):
                if data.get("relay", "A") != "A":
                    raise ValueError("West Tower belongs at site A.")
                self.state["tower_built"] = True
            elif action == "stage" and wave > 0 and phase == "planning":
                relay, clip = data.get("relay"), data.get("clip")
                if (not isinstance(relay, str) or not isinstance(clip, str)
                        or relay not in self.state["legal"] or clip not in {item["id"] for item in self.state["clips"]}):
                    raise ValueError("Choose a listed clip and an available relay.")
                existing = self.initial_slots[relay]
                self.state["plan"] = {"relay": relay, "clip": clip, "cost": int(existing != clip),
                                      "replaces": existing if existing != clip else None}
            elif action == "undo" and phase == "planning":
                self.state["slots"] = dict(self.initial_slots)
                self.state["plan"] = None
            elif action == "run" and phase == "planning":
                if wave == 0 and not self.state["tower_built"]:
                    raise ValueError("Place West Tower before Jo plays the video.")
                self.state["phase"] = "running"
                self.replay.clear()
                self.cancel.clear()
                self.state["live"] = {"total": sum(group["count"] for group in self.state["demand"]),
                                      "ready": False, "completed": 0, "delivered": 0, "route": None}
                self.worker = threading.Thread(target=self.run,
                                               args=(wave, copy.deepcopy(self.state["plan"]), dict(self.initial_slots)),
                                               daemon=True)
                self.worker.start()
            else:
                raise ValueError("This action is unavailable during the current wave.")

    def run(self, wave, plan, initial_slots):
        try:
            with ExitStack() as stack:
                origin_port = free_port()
                origin = f"http://127.0.0.1:{origin_port}"
                origin_process = launch(stack, "origin.py", origin_port, "--port", str(origin_port))
                edges, nodes = {}, {}
                for relay in (("A",) if wave == 0 else ("A", "B", "C")):
                    port = free_port()
                    edges[relay] = f"http://127.0.0.1:{port}"
                    nodes[relay] = launch(stack, "edge.py", port, str(port), "--origin", origin, "--capacity", "1")
                for relay, clip in initial_slots.items():
                    if clip:
                        read(edges[relay] + "/obj/" + clip)
                before = json.loads(read(origin + "/stats"))["requests"]
                if plan:
                    read(edges[plan["relay"]] + "/obj/" + plan["clip"])
                prepared = json.loads(read(origin + "/stats"))["requests"]
                actual_slots = dict(initial_slots)
                if plan:
                    actual_slots[plan["relay"]] = plan["clip"]
                fault = WAVES[wave]["fault"]
                if fault["relay"]:
                    nodes[fault["relay"]].terminate()
                    nodes[fault["relay"]].wait(timeout=2)
                if fault["origin"]:
                    origin_process.terminate()
                    origin_process.wait(timeout=2)
                if fault["relay"]:
                    actual_slots[fault["relay"]] = None
                with self.lock:
                    self.state["slots"] = actual_slots
                    self.state["live"]["ready"] = True
                result = {"delivered": 0, "total": sum(group["count"] for group in WAVES[wave]["demand"]),
                          "origin": 0, "prep": prepared - before, "hits": 0, "routes": [],
                          "slots": {"A": None, "B": None, "C": None},
                          "placement": {**plan, "cost": prepared - before} if plan else None}
                relay_names = {url: relay for relay, url in edges.items()}
                for group in WAVES[wave]["demand"]:
                    for _ in range(group["count"]):
                        if self.stop.is_set():
                            return
                        attempts = []
                        started = time.monotonic()
                        delivery = client.fetch(group["clip"], [edges[relay] for relay in group["path"]],
                                                verify=True, ordered=True, attempts=attempts)
                        result["routes"].append({"viewer": group["viewer"], "clip": group["clip"],
                                                 "path": [{"node": relay_names[item["edge"]], "status": item["status"]}
                                                          for item in attempts],
                                                 "served": relay_names[delivery.edge] if delivery else None,
                                                 "cache": delivery.cache if delivery else None,
                                                 "ms": round((time.monotonic() - started) * 1000, 1)})
                        if delivery:
                            result["delivered"] += 1
                            result["hits"] += delivery.cache == "HIT"
                        with self.lock:
                            if delivery:
                                self.state["slots"][relay_names[delivery.edge]] = group["clip"]
                            self.state["live"].update(completed=len(result["routes"]), delivered=result["delivered"],
                                                      route=copy.deepcopy(result["routes"][-1]))
                            if wave == 0 and len(result["routes"]) == 1:
                                self.state["phase"] = "awaiting_replay"
                        if wave == 0 and len(result["routes"]) == 1:
                            while not self.replay.wait(.05):
                                if self.stop.is_set() or self.cancel.is_set():
                                    return
                            if self.stop.is_set() or self.cancel.is_set():
                                return
                        elif self.stop.wait(.55 if wave == 0 else .07):
                            return
                if not fault["origin"]:
                    result["origin"] = json.loads(read(origin + "/stats"))["requests"] - prepared
                for relay, url in edges.items():
                    if nodes[relay].poll() is not None:
                        result["slots"][relay] = None
                    else:
                        cached = json.loads(read(url + "/stats"))["cached"]
                        result["slots"][relay] = cached[0] if cached else None
            with self.lock:
                self.state.update(phase="complete", result=result, slots=dict(result["slots"]), plan=None)
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
            with self.lock:
                self.state.update(phase="error", error=str(error))
