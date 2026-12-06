#!/bin/zsh
cd "$(dirname "$0")"
lsof -ti :5050 | xargs kill -9 2>/dev/null
nohup ./venv/bin/python app.py > /tmp/cricket_auction.log 2>&1 &
echo $! > /tmp/cricket_auction.pid
sleep 1
echo "Auction floor:   http://127.0.0.1:5050"
echo "ASK Captain Desk: http://127.0.0.1:5050/ask"
echo "PID $(cat /tmp/cricket_auction.pid)"
