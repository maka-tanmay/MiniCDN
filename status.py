# Status view: once a second, asks every node for /stats and prints a table.
# Also logs origin requests per second to origin_load.csv for the report graph.
# Run: python3 status.py
import json
import textwrap
import time
import urllib.request

ORIGIN = "http://localhost:8000"
EDGES = ["http://localhost:8001", "http://localhost:8002", "http://localhost:8003"]
BOLD, GREEN, RED, RESET = "\033[1m", "\033[32m", "\033[31m", "\033[0m"


def stats(url):
    return json.load(urllib.request.urlopen(url + "/stats", timeout=0.5))  # a dead edge must not stall the refresh


last_count = stats(ORIGIN)["requests"]
while True:
    count = stats(ORIGIN)["requests"]
    per_second = count - last_count  # origin requests in the last ~1 s, i.e. edge misses
    last_count = count
    print("\033[2J\033[H", end="")  # clear the terminal so the table redraws in place
    print(f"{BOLD}MiniCDN status{RESET}   {time.strftime('%H:%M:%S')}\n")
    print(f"{BOLD}ORIGIN 8000{RESET}  total requests {count}")
    print(f"             last second {per_second:3} req/s  {'█' * per_second}\n")
    for edge in EDGES:
        name = f"{BOLD}EDGE {edge[-4:]}{RESET}"
        try:
            s = stats(edge)
        except OSError:
            print(f"{name}  {RED}DOWN{RESET}\n")
            continue
        print(f"{name}  {GREEN}UP{RESET}   hits {s['hits']}   misses {s['misses']}"
              f"   cached {len(s['cached'])}/{s['capacity']}")
        keys = " ".join(sorted(s["cached"], key=lambda k: (len(k), k)))  # obj2 before obj10
        print(textwrap.fill(keys, 74, initial_indent="    ", subsequent_indent="    ") + "\n")
    with open("origin_load.csv", "a") as f:
        f.write(f"{time.time()},{per_second}\n")
    time.sleep(1)
