# Origin: the authoritative server. Slow on purpose, and counts every request it serves.
# Run: python3 origin.py
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8000
DELAY = 0.2  # fake network distance to the origin, in seconds

request_count = 0
lock = threading.Lock()  # handler threads share request_count; without it += can lose counts


class OriginHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        global request_count
        if self.path.startswith("/obj/"):
            key = self.path[len("/obj/"):]
            with lock:
                request_count += 1
                print(f"request #{request_count}: {key}")
            time.sleep(DELAY)
            self.reply(f"content of {key}")
        elif self.path == "/stats":
            self.reply(json.dumps({"requests": request_count}))
        else:
            self.send_error(404)

    def reply(self, body):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass  # replaced by the request # lines above


print(f"origin on port {PORT}")
# one thread per request, so concurrent misses each wait 200 ms instead of queueing
ThreadingHTTPServer(("localhost", PORT), OriginHandler).serve_forever()
