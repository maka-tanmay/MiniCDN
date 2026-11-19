# Client: keeps requesting objects (popular ones more often) and ranks edges per key.
# Run: python3 client.py
import hashlib
import random
import time
import urllib.request

EDGES = ["http://localhost:8001", "http://localhost:8002", "http://localhost:8003"]
KEYS = [f"obj{i}" for i in range(90)]
WEIGHTS = [1 / (rank + 1) for rank in range(len(KEYS))]  # Zipf-like: obj0 is the most popular


def rank_edges(key, edges):
    # Rendezvous hashing gives each key-edge pair a stable score across clients.
    return sorted(edges, key=lambda edge: hashlib.sha256(f"{key}\0{edge}".encode()).digest(),
                  reverse=True)


def get(key):
    ranked = rank_edges(key, EDGES)
    home = ranked[0]
    for edge in ranked:
        start = time.monotonic()
        try:
            with urllib.request.urlopen(edge + "/obj/" + key, timeout=1) as resp:
                resp.read()
                ms = (time.monotonic() - start) * 1000
                note = "" if edge == home else f"failover ({home[-4:]} unavailable)"
                return f"{key:6} -> edge {edge[-4:]}  {resp.headers['X-Cache']:4}  {ms:4.0f} ms  {note}"
        except OSError:  # Down or timed out: try this key's next-ranked edge.
            continue
    return f"{key:6} -> ALL EDGES DOWN"


if __name__ == "__main__":
    while True:
        key = random.choices(KEYS, WEIGHTS)[0]
        print(get(key))
        time.sleep(0.05)  # about 20 requests per second per client
