#!/bin/bash
# Opens one tiled Terminal window per process: 3 edges on top; origin, status view, clients below.
# Run: ./demo.sh          (kill/restart an edge yourself)
#      ./demo.sh --auto   (kills edge 8002 after 100 s, restarts it 60 s later)
# Stop everything: pkill -f 'python3 (origin|edge|client|status).py'
cd "$(dirname "$0")"

# run "<command>" "<left, top, right, bottom>" opens a Terminal window at that position
run() {
    osascript -e "tell application \"Terminal\"
        do script \"cd '$PWD'; $1\"
        delay 0.5
        set bounds of front window to {$2}
    end tell" > /dev/null
}

run "python3 edge.py 8001" "0, 40, 576, 560"
run "python3 edge.py 8002" "576, 40, 1152, 560"
run "python3 edge.py 8003" "1152, 40, 1728, 560"
run "python3 origin.py" "0, 560, 576, 1117"
sleep 1
run "python3 status.py" "576, 560, 1152, 1117"
run "python3 client.py & python3 client.py & python3 client.py" "1152, 560, 1728, 1117"

if [ "$1" = "--auto" ]; then
    sleep 100
    pkill -9 -f "edge.py 8002"
    sleep 60
    run "python3 edge.py 8002" "576, 40, 1152, 560"
fi
