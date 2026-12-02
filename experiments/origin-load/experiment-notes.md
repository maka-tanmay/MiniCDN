# MiniCDN origin-load experiment · 19 November 2026

Bench record for the IL18105 final deliverable. Source revision [`59389a3`](https://github.com/maka-tanmay/MiniCDN/commit/59389a3ed6c8597be02c6dc829410a5d8d364473).

## Observations

- **Edge crash.** The first one-second bin contained **18, 12, and 18 origin requests** across the three trials. The median peak was **18 requests/s**, up from zero with warm caches. The origin received **30, 26, and 32 requests** over the first four seconds, covering **22, 17, and 22 distinct objects**. Clients failed over to both remaining edges in every trial. The failed edge stayed down throughout the measurement window.
- **Hot-object expiry.** Each trial produced **six origin requests for `obj0`** in the first second, with all six arriving within about **0.21 seconds** of the event marker. Each run saw just that one key at the origin during the four-second post-event window. The burst is consistent with concurrent misses fetching the expired object independently while a refresh is in flight.
- **Controls and errors.** Every four-second warm baseline and both eight-second no-event controls recorded zero origin requests. The client reported zero terminal failures across all **3,840** measured requests. Failed connection attempts followed by successful failover are recorded separately.

## Setup and measurement

- One origin and three edges on the same Mac, using unmodified MiniCDN source. Origin responses include the project's 200 ms simulated delay. Cache capacity is 50 objects per edge. Fresh processes and warmed home caches for every run.
- Open-loop schedule of 60 requests/s with a 16-worker client pool, four seconds before and four seconds after the event. Each scenario has three event trials with reproducible request seeds and one equal-duration control using trial 1's request sequence.
- Crash workload uses MiniCDN's existing Zipf-like weights across its 90-key universe. Edge 8002 is stopped with SIGKILL at the midpoint. TTL is disabled on all edges.
- Expiry workload sends 24 of the 60 requests/s to `obj0`. Background keys map to the other two edges, where TTL is disabled. Only the hot edge uses a four-second TTL, and only `obj0` is warmed there. The hot key is primed last. The event marker is four seconds after the priming response, so it approximates the edge's internal TTL deadline.
- Counts are origin object requests from its unbuffered log, in nonoverlapping one-second bins. Timestamps are recorded when the runner reads each log entry. Origin totals reconcile with `/stats` in every trial. Priming traffic is retained in the raw trace and excluded from the chart and measured peaks.
- The two scenarios have different key mixes. These peaks describe the tested workloads on one machine. The crash trials reached 9, 16, and 9 simultaneous client requests. In crash trial 2 the client pool briefly queued work, with a maximum delay of about 166 ms past the scheduled start. This may contribute to variation in the first-second count.

## Files and replay

- [Figure (PNG)](origin-traffic.png) and [vector version (SVG)](origin-traffic.svg)
- [Trial results](trial-summary.csv) and [one-second chart data](per-second.csv)
- [Origin trace](origin-events.csv), [client trace](client-requests.csv), and [run metadata](manifest.json). Times are seconds relative to the event. Trials numbered `0` are the controls.
- [Test runner](run.py) and [trace summarizer](summarize.py)

From this directory, with ports 8000–8003 free and the MiniCDN checkout at the measured revision:

```sh
output=$(mktemp -d)
python3 -B run.py "$output"
python3 -B summarize.py "$output"
```
