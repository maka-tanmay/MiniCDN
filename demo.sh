#!/bin/bash
# Opens one Terminal window per process: origin, 3 edges, status view, clients.
# Run: ./demo.sh   (stop everything with: pkill -f 'python3 (origin|edge|client|status).py')
cd "$(dirname "$0")"
run() { osascript -e "tell application \"Terminal\" to do script \"cd '$PWD' && $1\"" > /dev/null; }

run "python3 origin.py"
for port in 8001 8002 8003; do run "python3 edge.py $port"; done
sleep 1
run "python3 status.py"
run "python3 client.py & python3 client.py & python3 client.py"
