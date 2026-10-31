# Status view: once a second, asks every node for /stats and prints a table.
# Also logs origin requests per second to origin_load.csv for the report graph.
# Run: python3 status.py
import json
import time
import urllib.request

ORIGIN = "http://localhost:8000"
EDGES = ["http://localhost:8001", "http://localhost:8002", "http://localhost:8003"]


def stats(url):
    return json.load(urllib.request.urlopen(url + "/stats", timeout=0.5))


last_count = stats(ORIGIN)["requests"]
while True:
    count = stats(ORIGIN)["requests"]
    per_second = count - last_count
    last_count = count
    print("\033[2J\033[H", end="")  # clear the terminal so the table redraws in place
    print(f"{time.strftime('%H:%M:%S')}  ORIGIN  total={count}  last second={per_second} req/s\n")
    for edge in EDGES:
        try:
            s = stats(edge)
            print(f"{edge}  UP    hits={s['hits']} misses={s['misses']} cached={len(s['cached'])}")
            print("    " + " ".join(sorted(s["cached"])))
        except OSError:
            print(f"{edge}  DOWN")
    with open("origin_load.csv", "a") as f:
        f.write(f"{time.time()},{per_second}\n")
    time.sleep(1)
