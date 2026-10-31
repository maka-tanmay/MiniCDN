# Client: keeps requesting objects (popular ones more often), picks an edge by key,
# and fails over to the next edge if that one is down.
# Run: python3 client.py
import random
import time
import urllib.request
import zlib

EDGES = ["http://localhost:8001", "http://localhost:8002", "http://localhost:8003"]
KEYS = [f"obj{i}" for i in range(90)]
WEIGHTS = [1 / (rank + 1) for rank in range(len(KEYS))]  # Zipf-like: obj0 is the most popular


def get(key):
    home = zlib.crc32(key.encode()) % len(EDGES)  # not hash(): it is salted per process, and all clients must agree
    i = home
    for _ in EDGES:
        start = time.time()
        try:
            with urllib.request.urlopen(EDGES[i] + "/obj/" + key, timeout=1) as resp:
                resp.read()
                ms = (time.time() - start) * 1000
                note = "" if i == home else f"failover ({EDGES[home][-4:]} is down)"
                return f"{key:6} -> edge {EDGES[i][-4:]}  {resp.headers['X-Cache']:4}  {ms:4.0f} ms  {note}"
        except OSError:  # down or timed out: try the next edge, so all its keys move to one neighbor
            i = (i + 1) % len(EDGES)
    return f"{key:6} -> ALL EDGES DOWN"


while True:
    key = random.choices(KEYS, WEIGHTS)[0]
    print(get(key))
    time.sleep(0.05)  # about 20 requests per second per client
