#!/bin/bash
# Opens one tiled Terminal window per process: 3 edges on top; origin, status view, clients below.
# Run: ./demo.sh          (kill/restart an edge yourself)
#      ./demo.sh --auto   (kills edge 8002 after 100 s, restarts it 60 s later)
# Stop everything: pkill -f 'python3 (origin|edge|client|status).py'
cd "$(dirname "$0")"

# run "<title>" "<command>" "<left, top, right, bottom>" opens a titled Terminal window there
run() {
    osascript -e "tell application \"Terminal\"
        set t to do script \"cd '$PWD'; clear; $2\"
        delay 0.5
        set custom title of t to \"$1\"
        set bounds of (first window whose tabs contains t) to {$3}
    end tell" > /dev/null
}

run "EDGE 8001" "python3 edge.py 8001" "0, 40, 576, 560"
run "EDGE 8002" "python3 edge.py 8002" "576, 40, 1152, 560"
run "EDGE 8003" "python3 edge.py 8003" "1152, 40, 1728, 560"
run "ORIGIN 8000" "python3 origin.py" "0, 560, 576, 1117"
sleep 1
run "STATUS VIEW" "python3 status.py" "576, 560, 1152, 1117"
run "3 CLIENTS" "python3 client.py & python3 client.py & python3 client.py" "1152, 560, 1728, 1117"

if [ "$1" = "--auto" ]; then
    sleep 100
    pkill -9 -f "edge.py 8002"
    sleep 60
    run "EDGE 8002 (restarted)" "python3 edge.py 8002" "576, 40, 1152, 560"
fi
