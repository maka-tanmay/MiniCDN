# Edge: a small LRU cache in front of the origin.
# Run: python3 edge.py 8001   (then 8002, 8003 in other terminals)
import json
import sys
import threading
import urllib.request
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ORIGIN = "http://localhost:8000"
CAPACITY = 50  # max objects this edge keeps

cache = OrderedDict()  # key -> content, least recently used first
hits = 0
misses = 0
lock = threading.Lock()  # guards the cache and counters across handler threads


class EdgeHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        global hits, misses
        if self.path.startswith("/obj/"):
            key = self.path[len("/obj/"):]
            with lock:
                hit = key in cache
                if hit:
                    cache.move_to_end(key)  # now the most recently used
                    hits += 1
                    content = cache[key]
            if not hit:
                # fetch outside the lock so one slow miss doesn't block every other request;
                # two misses on the same key at once both go to the origin
                content = urllib.request.urlopen(ORIGIN + "/obj/" + key).read()
                with lock:
                    misses += 1
                    cache[key] = content
                    if len(cache) > CAPACITY:
                        cache.popitem(last=False)  # evict the least recently used
            print(f"HIT   {key}" if hit else f"\033[33mMISS  {key}  -> fetched from origin\033[0m")
            self.reply(content, "HIT" if hit else "MISS")
        elif self.path == "/stats":
            with lock:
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


port = int(sys.argv[1])
print(f"edge on port {port}")
# threaded so hits keep being served while a miss waits on the origin
ThreadingHTTPServer(("localhost", port), EdgeHandler).serve_forever()
