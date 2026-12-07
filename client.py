# Client: keeps requesting objects (popular ones more often) and ranks edges per key.
# Run: python3 client.py
import hashlib
import random
import time
import urllib.request
from http.client import IncompleteRead
from typing import NamedTuple

EDGES = ["http://localhost:8001", "http://localhost:8002", "http://localhost:8003"]
KEYS = [f"obj{i}" for i in range(90)]
WEIGHTS = [1 / (rank + 1) for rank in range(len(KEYS))]  # Zipf-like: obj0 is the most popular


def rank_edges(key, edges):
    # Rendezvous hashing gives each key-edge pair a stable score across clients.
    return sorted(edges, key=lambda edge: hashlib.sha256(f"{key}\0{edge}".encode()).digest(),
                  reverse=True)


class Delivery(NamedTuple):
    home: str
    edge: str
    cache: str
    milliseconds: float


def fetch(key, edges=None, *, verify=False, ordered=False, attempts=None):
    candidates = EDGES if edges is None else edges
    ranked = list(candidates) if ordered else rank_edges(key, candidates)
    home = ranked[0]
    start = time.monotonic()
    expected = f"content of {key}".encode() if verify else None
    for edge in ranked:
        try:
            with urllib.request.urlopen(edge + "/obj/" + key, timeout=1) as resp:
                content = resp.read()
                if expected is not None and content != expected:
                    if attempts is not None:
                        attempts.append({"edge": edge, "status": "invalid"})
                    continue
                ms = (time.monotonic() - start) * 1000
                if attempts is not None:
                    attempts.append({"edge": edge, "status": resp.headers['X-Cache']})
                return Delivery(home, edge, resp.headers['X-Cache'], ms)
        except (OSError, IncompleteRead) as error:  # Try the next edge after a failed response.
            if attempts is not None:
                attempts.append({"edge": edge, "status": "origin unavailable"
                                 if getattr(error, "code", None) == 503 else "unavailable"})
            continue


def get(key):
    delivery = fetch(key)
    if delivery is None:
        return f"{key:6} -> ALL EDGES DOWN"
    home, edge, cache, ms = delivery
    note = "" if edge == home else f"failover ({home[-4:]} unavailable)"
    return f"{key:6} -> edge {edge[-4:]}  {cache:4}  {ms:4.0f} ms  {note}"


if __name__ == "__main__":
    while True:
        key = random.choices(KEYS, WEIGHTS)[0]
        print(get(key))
        time.sleep(0.05)  # about 20 requests per second per client
