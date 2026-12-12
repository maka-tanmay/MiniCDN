# MiniCDN

A small content delivery network (CDN) that runs as separate Python processes on one laptop. One origin server, three caching edges, clients and a status view.

> Gamification was not part of the original plan, but I kept working on it, and now here we are.

[Play Harbor Dispatch](#play-harbor-dispatch) · [Chaos lab](#chaos-lab) · [Origin load](#origin-load) · [Tests](#tests) · [Terminal demo](#terminal-demo)

## Play Harbor Dispatch

You need Python 3 (standard library only).

```sh
git clone https://github.com/maka-tanmay/MiniCDN.git
cd MiniCDN
python3 -B relay_offline.py
```

**[Open Harbor Dispatch](http://127.0.0.1:8765/play)** · `http://127.0.0.1:8765/play` · **Ctrl+C** to stop

> **You’re Jo, Maya’s brother.** Dad texts from his shift at East Pier. “I missed Maya’s first solo. Can you send me the video?”

![Jo at West Pier on the left, Dad at East Pier on the right, and the video library above Dad](docs/review/harbor-family-map-desktop.jpg)

**Find Maya’s video → Build West Tower → Play on my phone → Follow the library trip → Play again**

The video library holds the original. A tower can keep a copy close to the people watching.

| On your phone | Request route | West Tower | Trips to the library |
|---|---|---|---:|
| Play on my phone | Jo → West Tower → video library | `MISS` | 1 |
| Play again | Jo → West Tower | `HIT` | 0 |

**See Dad’s route** · The saved copy worked without the library. Dad’s phone can’t reach West Tower from East Pier.

| The first storm | First stop | Backup |
|---|---|---|
| West Pier | Central Tower (B) | West Tower (A) |
| East Pier | Central Tower (B) | East Tower (C) |

**Maya’s solo** or **Full-stage video**? Each tower holds one video.

[Placement and routes](harbor.py) · [How it works](relay_offline/play-lessons.js) · [Campaign](http://127.0.0.1:8765/) · [Dispatch log](http://127.0.0.1:8765/dispatch)

## Chaos lab

**[Run the live storm test](http://127.0.0.1:8765/chaos#recovery-demo) → Try the outage** · `relay_offline.py`

**Central Tower (Relay B) + video library (origin)**

Will the saved videos keep playing while the library is down?

### Five tests from the terminal

```sh
python3 -B chaos.py
```

| Five recorded runs | Delivered during fault | Rerouted | Delivered after recovery |
|---|---:|---:|---:|
| Crash & restart · Relay B | 48/48 | 24 | 48/48 |
| Delay & loss · connections to B | 48/48 | 8 | 48/48 |
| Partition & heal · B to origin | 48/48 | 16 | 48/48 |
| Origin + B offline · no reserves | 16/48 | 0 | 48/48 |
| Origin + B offline · with reserves | 32/48 | 16 | 48/48 |

**Origin and Relay B offline** · Reserve copies cost 4 extra origin fetches before the outage.

![Without reserves, 16 of 32 previously saved requests succeeded. With reserves, 32 of 32 succeeded. Both runs delivered 0 of 16 uncached requests.](experiments/chaos/reserves.png)

**Recovery** · In both final samples, the origin must be online and idle, Relay B must serve requests, and delivery errors must be zero.

| Final two samples in each run | Delivered | Failovers | Origin requests | Blocked, delayed or dropped |
|---|---:|---:|---:|---:|
| First | 12/12 | 0 | 0 | 0 |
| Second | 12/12 | 0 | 0 | 0 |

[Recorded samples](experiments/chaos/runs.json) · [Faults and recovery](experiments/chaos/recovery.png) · [Recovery checks](chaos.py) · [Fault tools and reserve copies](http://127.0.0.1:8765/chaos)

<details>
<summary>Save a new run</summary>

```sh
python3 -B chaos.py --save runs.json
```

</details>

## Origin load

The client reported zero terminal failures across all **3,840** measured requests.

| Origin requests in the first second | Trial 1 | Trial 2 | Trial 3 |
|---|---:|---:|---:|
| Edge crash | 18 | 12 | 18 |
| Hot-object expiry | 6 | 6 | 6 |

Every four-second warm baseline and both eight-second no-event controls recorded zero origin requests. These peaks describe the tested workloads on one machine.

[Origin traffic](experiments/origin-load/origin-traffic.png) · [Experiment methods and results](experiments/origin-load/experiment-notes.md) · [Trial results](experiments/origin-load/trial-summary.csv)

<details>
<summary>Origin load benchmark · ports 8000–8003 free</summary>

```sh
benchmark_dir=$(mktemp -d)
python3 -B experiments/origin-load/run.py "$benchmark_dir"
python3 -B experiments/origin-load/summarize.py "$benchmark_dir"
```

</details>

## Tests

```sh
python3 -B -m unittest -v
MINICDN_INTEGRATION=1 python3 -B -m unittest -v
```

[Cache and routing](test_minicdn.py) · [Harbor Dispatch](test_harbor.py) · [Chaos lab](test_chaos.py) · [Campaign](test_relay_city.py)

## Terminal demo

<details>
<summary>One origin, three caching edges, clients and a status view</summary>

`demo.sh` uses macOS Terminal to open the windows. On other systems, run each process by hand.

```
./demo.sh          # opens 6 windows, you kill and restart an edge yourself
./demo.sh --auto   # also kills edge 8002 after 100 s and restarts it 60 s later
```

Or open six terminals in this folder and run one command in each, origin first.

```
python3 origin.py
python3 edge.py 8001
python3 edge.py 8002
python3 edge.py 8003
python3 status.py
python3 client.py
```

**Ctrl+C** in each manual terminal to stop.

### What you'll see

| Window | Shows |
|---|---|
| ORIGIN 8000 | One line per request that reached the origin |
| EDGE 8001 / 8002 / 8003 | `HIT` or `MISS` for each request the edge serves |
| STATUS VIEW | Origin requests per second, and each edge's UP/DOWN state, hits, misses and cached keys |
| 3 CLIENTS | Each request: key, edge that answered, HIT/MISS, latency, and a note when it failed over |

### The failure demo

Kill an edge with Ctrl-C in its window, or let `--auto` do it. The status view marks it DOWN and clients print `failover` as they move to the next edge. That edge has never cached the dead edge's objects, so it misses on them and the origin load jumps. Restart the edge with `python3 edge.py 8002`. It comes back with an empty cache, so the origin load jumps again until it warms up.

![Origin load](docs/origin_load.png)

Origin requests per second during one `--auto` run. With warm caches the origin got 0 req/s. It peaked at 7 req/s right after the crash and at 6 req/s after the restart.

### How it works

- [Rendezvous routing and failover](client.py)
- Each edge is an LRU cache of 50 objects (`OrderedDict`). On a miss it fetches from the origin, which waits 200 ms to act like a distant server.
- [Cache expiration and eviction](edge.py)
- `status.py` polls every node's `/stats` once a second and appends the origin's requests per second to `origin_load.csv`.

</details>

[Original project proposal](docs/proposal.pdf) · [Separate dispatch playtest](experiments/dispatch-playtest/index.html) · IL18105.02 Distributed Systems
