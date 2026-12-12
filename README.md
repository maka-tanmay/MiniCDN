# MiniCDN

A small content delivery network that runs as separate Python processes on one laptop: one origin server, three caching edges, clients and a status view. Course project for IL18105 Distributed Systems.

## Relay City

```sh
python3 -B relay_offline.py
```

[Play Harbor Dispatch](http://127.0.0.1:8765/play) · [Campaign](http://127.0.0.1:8765/) · [Chaos lab](http://127.0.0.1:8765/chaos) · [Dispatch log](http://127.0.0.1:8765/dispatch) · [Campaign screenshots](https://github.com/maka-tanmay/MiniCDN/pull/1)

## [Live outage and recovery](http://127.0.0.1:8765/chaos#recovery-demo)

```sh
python3 -B chaos.py
```

[Five recorded runs](experiments/chaos/runs.json) · [Faults and recovery](experiments/chaos/recovery.png) · [`python3 -B chaos.py --save runs.json`](chaos.py)

![Origin and Relay B offline, with and without backup copies](experiments/chaos/reserves.png)

## Tests

```sh
python3 -B -m unittest -v
MINICDN_INTEGRATION=1 python3 -B -m unittest -v
```

## Origin load benchmark

```sh
benchmark_dir=$(mktemp -d)
python3 -B experiments/origin-load/run.py "$benchmark_dir"
python3 -B experiments/origin-load/summarize.py "$benchmark_dir"
```

[Experiment methods and results](experiments/origin-load/experiment-notes.md) · [Separate dispatch playtest](experiments/dispatch-playtest/index.html)

## Terminal demo

You need Python 3 (standard library only). `demo.sh` uses macOS Terminal to open the windows; on other systems, run each process by hand.

```
./demo.sh          # opens 6 windows; you kill and restart an edge yourself
./demo.sh --auto   # also kills edge 8002 after 100 s and restarts it 60 s later
```

Or open six terminals in this folder and run one command in each, origin first:

```
python3 origin.py
python3 edge.py 8001
python3 edge.py 8002
python3 edge.py 8003
python3 status.py
python3 client.py
```

To stop everything:

```
pkill -f 'python3 (origin|edge|client|status).py'
```

## What you'll see

| Window | Shows |
|---|---|
| ORIGIN 8000 | One line per request that reached the origin |
| EDGE 8001 / 8002 / 8003 | `HIT` or `MISS` for each request the edge serves |
| STATUS VIEW | Origin requests per second, and each edge's UP/DOWN state, hits, misses and cached keys |
| 3 CLIENTS | Each request: key, edge that answered, HIT/MISS, latency, and a note when it failed over |

## The failure demo

Kill an edge with Ctrl-C in its window or `pkill -9 -f 'edge.py 8002'` from another terminal, or let `--auto` do it. The status view marks it DOWN and clients print `failover` as they move to the next edge. That edge has never cached the dead edge's objects, so it misses on them and the origin load jumps. Restart the edge with `python3 edge.py 8002`. It comes back with an empty cache, so the origin load jumps again until it warms up.

![Origin load](docs/origin_load.png)

Origin requests per second during one `--auto` run. With warm caches the origin got 0 req/s. It peaked at 7 req/s right after the crash and at 6 req/s after the restart.

## How it works

- [Rendezvous routing and failover](client.py)
- Each edge is an LRU cache of 50 objects (`OrderedDict`). On a miss it fetches from the origin, which waits 200 ms to act like a distant server.
- [Cache expiration and eviction](edge.py)
- `status.py` polls every node's `/stats` once a second and appends the origin's requests per second to `origin_load.csv`.

## Files

| File | What it does |
|---|---|
| `origin.py` | Origin server on port 8000: serves `/obj/<key>`, counts requests, reports them at `/stats` |
| `edge.py` | Edge cache on the port you give it: LRU cache, fetches misses from the origin |
| `client.py` | Sends Zipf-like requests over 90 keys to their home edge, with failover |
| `status.py` | Live status table and the `origin_load.csv` log |
| `demo.sh` | Opens the six windows on macOS; `--auto` runs the failure demo |
| `docs/origin_load.png` | Origin load chart from a recorded run |
| `docs/proposal.pdf` | Original project proposal |
