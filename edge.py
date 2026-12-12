# Edge: a small LRU cache in front of the origin.
# Run: python3 edge.py 8001   (then 8002, 8003 in other terminals)
import argparse
import json
import math
import threading
import urllib.request
from collections import OrderedDict
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler
from time import monotonic

from local_http import LocalHTTPServer

ORIGIN = "http://localhost:8000"
CAPACITY = 50  # max objects this edge keeps
ORIGIN_TIMEOUT = 0.8  # Leave time for the edge to reply before the client times out.

cache = OrderedDict()  # key -> (content, expiry time), least recently used first
hits = 0
misses = 0
lock = threading.Lock()  # guards the cache and counters across handler threads


def discard_expired(now):
    expired = [key for key, (_, expires_at) in cache.items() if expires_at <= now]
    for key in expired:
        del cache[key]


class EdgeHandler(BaseHTTPRequestHandler):
    ttl = 0.0

    def do_GET(self):
        global hits, misses
        if self.path.startswith("/obj/"):
            key = self.path[len("/obj/"):]
            with lock:
                entry = cache.get(key)
                hit = entry is not None and entry[1] > monotonic()
                if hit:
                    cache.move_to_end(key)  # now the most recently used
                    hits += 1
                    content, _ = entry
            if not hit:
                # fetch outside the lock so one slow miss doesn't block every other request;
                # two misses on the same key at once both go to the origin
                try:
                    with urllib.request.urlopen(ORIGIN + "/obj/" + key, timeout=ORIGIN_TIMEOUT) as response:
                        content = response.read()
                except (OSError, HTTPException):
                    self.send_error(503, "Origin unavailable")
                    return
                with lock:
                    now = monotonic()
                    misses += 1
                    discard_expired(now)
                    cache[key] = (content, now + self.ttl if self.ttl else math.inf)
                    cache.move_to_end(key)
                    if len(cache) > CAPACITY:
                        cache.popitem(last=False)  # evict the least recently used
            print(f"HIT   {key}" if hit else f"\033[33mMISS  {key}  -> fetched from origin\033[0m")
            self.reply(content, "HIT" if hit else "MISS")
        elif self.path == "/stats":
            with lock:
                discard_expired(monotonic())
                stats = {"hits": hits, "misses": misses, "cached": list(cache), "capacity": CAPACITY}
            self.reply(json.dumps(stats).encode())
        else:
            self.send_error(404)

    def reply(self, body, cache_result=None):
        self.send_response(200)
        if cache_result:
            self.send_header("X-Cache", cache_result)  # lets the client print HIT or MISS
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # replaced by the HIT/MISS lines above


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run a MiniCDN edge cache.")
    parser.add_argument("port", type=int)
    parser.add_argument("--origin", default=ORIGIN, help="origin URL (defaults to localhost:8000)")
    parser.add_argument("--capacity", type=int, default=CAPACITY, help="maximum cached objects (default 50)")
    parser.add_argument("--ttl", type=float, default=0, metavar="SECONDS",
                        help="expire objects this many seconds after fetching (0 disables expiry)")
    args = parser.parse_args()
    ORIGIN = args.origin
    if args.capacity < 1:
        parser.error("--capacity must be a positive number of objects")
    CAPACITY = args.capacity
    if not math.isfinite(args.ttl) or args.ttl < 0:
        parser.error("--ttl must be a finite, non-negative number of seconds")
    EdgeHandler.ttl = args.ttl
    print(f"edge on port {args.port}")
    # Threaded so hits keep being served while a miss waits on the origin.
    LocalHTTPServer(("localhost", args.port), EdgeHandler).serve_forever()
