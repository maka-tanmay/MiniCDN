#!/bin/bash
# Opens one tiled Terminal window per process: 3 edges on top; origin, status view, clients below.
# Run: ./demo.sh          (kill/restart an edge yourself)
#      ./demo.sh --auto   (kills edge 8002 after 100 s, restarts it 60 s later)
# Stop everything: pkill -f 'python3 (origin|edge|client|status).py'
cd "$(dirname "$0")"

# run "<title>" "<command>" "<left, top, right, bottom>" opens a titled Terminal window there
run() {
    osascript -e "tell application \"Terminal\"
        activate
        set t to do script \"cd '$PWD'; clear; $2\"
        delay 0.5
        set custom title of t to \"$1\"
        set bounds of (first window whose tabs contains t) to {$3}
    end tell" > /dev/null
}

run "EDGE 8001" "python3 edge.py 8001" "0, 38, 576, 530"
run "EDGE 8002" "python3 edge.py 8002" "576, 38, 1152, 530"
run "EDGE 8003" "python3 edge.py 8003" "1152, 38, 1728, 530"
run "ORIGIN 8000" "python3 origin.py" "0, 530, 576, 1020"
sleep 1  # status.py reads the origin as soon as it starts
run "STATUS VIEW" "python3 status.py" "576, 530, 1152, 1020"
run "3 CLIENTS" "python3 client.py & python3 client.py & python3 client.py" "1152, 530, 1728, 1020"

if [ "$1" = "--auto" ]; then
    sleep 100
    pkill -9 -f "edge.py 8002"  # SIGKILL: a crash-stop failure, not a clean shutdown
    sleep 60
    # comes back with an empty cache, so its keys miss again
    run "EDGE 8002 (restarted)" "python3 edge.py 8002" "576, 38, 1152, 530"
fi
