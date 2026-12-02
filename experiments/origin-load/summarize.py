"""Reconcile MiniCDN traces and count origin requests in event-aligned 1 s bins."""

import csv
import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parent
MANIFEST = json.loads((ROOT / "manifest.json").read_text())
WINDOW = MANIFEST["seconds_before_and_after_event"]


def grouped_csv(name):
    groups = defaultdict(list)
    with (ROOT / name).open(newline="") as file:
        for row in csv.DictReader(file):
            groups[row["scenario"], int(row["trial"])].append(row)
    return groups


origin = grouped_csv("origin-events.csv")
clients = grouped_csv("client-requests.csv")
summaries = []
series = []
for trial in MANIFEST["trials"]:
    run = trial["scenario"], trial["trial"]
    samples = origin[run]
    requests = clients[run]
    assert len(samples) == trial["origin_log_requests"]
    assert [int(row["origin_sequence"]) for row in samples] == list(range(1, len(samples) + 1))
    assert len(requests) == 2 * WINDOW * MANIFEST["offered_requests_per_s"]
    assert all(float(row["scheduled_s"]) <= float(row["started_s"]) <= float(row["completed_s"])
               for row in requests)

    warmup = trial["warm_objects"]
    assert all(float(row["observed_s"]) < -WINDOW for row in samples[:warmup])
    measured = samples[warmup:]
    counts = Counter(math.floor(float(row["observed_s"])) for row in measured)
    for second in range(-WINDOW, WINDOW):
        series.append({"scenario": run[0], "trial": run[1], "second_start": second,
                       "origin_requests": counts[second]})

    pre = sum(count for second, count in counts.items() if -WINDOW <= second < 0)
    post = [row for row in measured if 0 <= float(row["observed_s"]) < WINDOW]
    post_keys = Counter(row["key"] for row in post)
    failed_over = [row for row in requests if row["failover"] == "True"]
    schedule_lag = [float(row["started_s"]) - float(row["scheduled_s"]) for row in requests]
    boundaries = [(float(row[field]), change) for row in requests
                  for field, change in (("started_s", 1), ("completed_s", -1))]
    in_flight = peak_in_flight = 0
    for _, change in sorted(boundaries):
        in_flight += change
        peak_in_flight = max(peak_in_flight, in_flight)
    summaries.append({
        "scenario": run[0],
        "trial": run[1],
        "baseline_requests_per_s": pre / WINDOW,
        "first_second_requests": counts[0],
        "peak_post_requests_per_s": max(counts[second] for second in range(WINDOW)),
        "post_window_origin_requests": len(post),
        "post_window_distinct_origin_keys": len(post_keys),
        "post_window_hot_key_origin_requests": post_keys[MANIFEST["hot_key"]],
        "origin_requests_outside_measurement_after_warmup": len(measured) - pre - len(post),
        "client_requests": len(requests),
        "client_errors": sum(row["cache_result"] == "ERROR" for row in requests),
        "client_failovers_to_8001": sum(row["edge_port"] == "8001" for row in failed_over),
        "client_failovers_to_8003": sum(row["edge_port"] == "8003" for row in failed_over),
        "peak_in_flight_client_requests": peak_in_flight,
        "max_client_scheduling_lag_ms": round(max(schedule_lag) * 1000, 2),
    })

for filename, rows in (("per-second.csv", series), ("trial-summary.csv", summaries)):
    with (ROOT / filename).open("w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)

for scenario in ("edge_crash", "hot_expiry"):
    control, *runs = [row for row in summaries if row["scenario"] == scenario]
    peaks = [row["peak_post_requests_per_s"] for row in runs]
    print(f"{scenario}: peak median {statistics.median(peaks)}, range {min(peaks)}–{max(peaks)}, "
          f"control peak {control['peak_post_requests_per_s']}")
