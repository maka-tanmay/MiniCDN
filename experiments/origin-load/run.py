"""Measure MiniCDN origin traffic from the unmodified project's loopback processes."""

import argparse
import concurrent.futures
import contextlib
import csv
import datetime
import importlib.util
import json
import platform
import random
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

RATE = 60
WORKERS = 16
PHASE_SECONDS = 4
HOT_KEY = "obj0"
ORIGIN = "http://localhost:8000"
ORIGIN_LOG = re.compile(r"request #(\d+): (.+)")


def get(url):
    with urllib.request.urlopen(url, timeout=2) as response:
        return response.read()


def start(stack, repo, url, *args, capture=False):
    port = int(url.rsplit(":", 1)[1])
    try:
        with socket.create_connection(("localhost", port), timeout=0.25):
            raise RuntimeError(f"Port {port} is already in use. Stop the other demo before replaying.")
    except ConnectionRefusedError:
        pass
    process = subprocess.Popen(
        [sys.executable, "-uB", *args], cwd=repo,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL, text=True,
    )

    def stop():
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    stack.callback(stop)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Process exited while starting {url}: {process.returncode}")
        try:
            get(url + "/stats")
        except OSError:
            time.sleep(0.03)
        else:
            if process.poll() is not None:
                raise RuntimeError(f"Process exited while starting {url}: {process.returncode}")
            return process
    raise RuntimeError(f"Startup timed out at {url}")


def trial(repo, client, scenario, repeat):
    rng = random.Random(20261119 + max(1, repeat))
    hot_edge = client.rank_edges(HOT_KEY, client.EDGES)[0]
    expiry = scenario == "hot_expiry"
    control = repeat == 0
    if expiry:
        background = [key for key in client.KEYS if client.rank_edges(key, client.EDGES)[0] != hot_edge]
        keys = [HOT_KEY if i % 5 in (0, 2) else rng.choice(background)
                for i in range(RATE * PHASE_SECONDS * 2)]
    else:
        keys = rng.choices(client.KEYS, client.WEIGHTS, k=RATE * PHASE_SECONDS * 2)

    origin_rows = []

    def record_origin(stdout):
        for line in stdout:
            observed = time.monotonic()
            if match := ORIGIN_LOG.fullmatch(line.rstrip("\n")):
                origin_rows.append((observed, int(match[1]), match[2]))

    with contextlib.ExitStack() as stack:
        origin = start(stack, repo, ORIGIN, "origin.py", capture=True)
        reader = threading.Thread(target=record_origin, args=(origin.stdout,), daemon=True)
        reader.start()
        edges = {}
        for url in client.EDGES:
            ttl = PHASE_SECONDS if expiry and not control and url == hot_edge else 0
            edges[url] = start(stack, repo, url, "edge.py", url.rsplit(":", 1)[1], "--ttl", str(ttl))

        def warm(key):
            home = client.rank_edges(key, client.EDGES)[0]
            get(f"{home}/obj/{key}")

        warm_keys = sorted(set(keys) - ({HOT_KEY} if expiry else set()))
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as warmers:
            list(warmers.map(warm, warm_keys))
        if expiry:
            warm(HOT_KEY)

        with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as workers:
            start_time = time.monotonic()
            event = start_time + PHASE_SECONDS

            def request(key, scheduled):
                began = time.monotonic()
                result = client.get(key).split()
                done = time.monotonic()
                if result[2] == "ALL":
                    return (scheduled - event, began - event, done - event, key, "", "ERROR", False)
                return (scheduled - event, began - event, done - event, key,
                        result[3], result[4], "failover" in result)

            futures = []
            crash_offset = None
            for i, key in enumerate(keys):
                scheduled = start_time + i / RATE
                time.sleep(max(0, scheduled - time.monotonic()))
                if not expiry and not control and i == RATE * PHASE_SECONDS:
                    edges[hot_edge].kill()
                    edges[hot_edge].wait(timeout=2)
                    crash_offset = time.monotonic() - event
                futures.append(workers.submit(request, key, scheduled))
            clients = [future.result() for future in futures]
            time.sleep(max(0, event + PHASE_SECONDS - time.monotonic()))

        total = json.loads(get(ORIGIN + "/stats"))["requests"]
    reader.join(timeout=3)
    origin.stdout.close()
    if reader.is_alive() or [row[1] for row in origin_rows] != list(range(1, total + 1)):
        raise RuntimeError("Origin log did not reconcile with the /stats counter")
    return clients, [(observed - event, count, key) for observed, count, key in origin_rows], {
        "scenario": scenario, "trial": repeat, "control": control,
        "warm_objects": len(warm_keys) + int(expiry), "origin_log_requests": total,
        "crash_completed_offset_s": crash_offset,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo_or_output", type=Path,
                        help="new results directory, or repository path when followed by OUTPUT")
    parser.add_argument("output", type=Path, nargs="?",
                        help="new results directory when supplying a repository path explicitly")
    args = parser.parse_args()
    repo = (Path(__file__).resolve().parents[2] if args.output is None
            else args.repo_or_output.resolve())
    output = args.output or args.repo_or_output
    if subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=repo):
        raise RuntimeError("Run against a clean tracked source tree for reproducibility")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    output.mkdir(parents=True, exist_ok=True)
    spec = importlib.util.spec_from_file_location("minicdn_client", repo / "client.py")
    client = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)
    manifest = {
        "commit": revision, "started_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "platform": platform.platform(), "python": platform.python_version(), "offered_requests_per_s": RATE,
        "workers": WORKERS, "seconds_before_and_after_event": PHASE_SECONDS,
        "hot_key": HOT_KEY, "event_edge": client.rank_edges(HOT_KEY, client.EDGES)[0],
        "trials": [],
    }
    with (output / "origin-events.csv").open("x", newline="") as origin_file, \
         (output / "client-requests.csv").open("x", newline="") as client_file:
        origins, clients = csv.writer(origin_file), csv.writer(client_file)
        origins.writerow(["scenario", "trial", "observed_s", "origin_sequence", "key"])
        clients.writerow(["scenario", "trial", "scheduled_s", "started_s", "completed_s",
                          "key", "edge_port", "cache_result", "failover"])
        for scenario in ("edge_crash", "hot_expiry"):
            for repeat in range(4):
                client_rows, origin_rows, metadata = trial(repo, client, scenario, repeat)
                origins.writerows((scenario, repeat, *row) for row in origin_rows)
                clients.writerows((scenario, repeat, *row) for row in client_rows)
                origin_file.flush()
                client_file.flush()
                manifest["trials"].append(metadata)
                print(f"{scenario} trial {repeat}: {len(client_rows)} client requests, "
                      f"{len(origin_rows)} origin requests including warmup", flush=True)
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
