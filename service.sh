#!/bin/zsh
# Background auction service — no Terminal window required after start.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
PID_FILE="$ROOT/data/auction.pid"
LOG_FILE="$ROOT/data/auction.log"
PYTHON="$ROOT/venv/bin/python"
PORT="${AUCTION_PORT:-5050}"

mkdir -p "$ROOT/data"

is_running() {
  if [[ -f "$PID_FILE" ]]; then
    local pid
    pid="$(cat "$PID_FILE")"
    if kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

start() {
  if is_running; then
    echo "Already running (PID $(cat "$PID_FILE"))"
    echo "Open http://127.0.0.1:$PORT"
    return 0
  fi
  if [[ ! -x "$PYTHON" ]]; then
    echo "Missing venv. Run: python3 -m venv venv && ./venv/bin/pip install -r requirements.txt"
    exit 1
  fi
  # free port if a stale process holds it
  if command -v lsof >/dev/null 2>&1; then
    lsof -ti ":$PORT" | xargs kill -9 2>/dev/null || true
  fi
  nohup "$PYTHON" serve.py >>"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"
  sleep 1
  if is_running; then
    echo "Started in background (PID $(cat "$PID_FILE"))"
    echo "Auction:  http://127.0.0.1:$PORT"
    echo "ASK Desk: http://127.0.0.1:$PORT/ask"
    echo "Access:   http://127.0.0.1:$PORT/access"
    echo "Logs:     $LOG_FILE"
    echo "Stop with: ./service.sh stop"
  else
    echo "Failed to start — see $LOG_FILE"
    exit 1
  fi
}

stop() {
  if is_running; then
    kill "$(cat "$PID_FILE")" 2>/dev/null || true
    rm -f "$PID_FILE"
    echo "Stopped"
  else
    rm -f "$PID_FILE"
    if command -v lsof >/dev/null 2>&1; then
      lsof -ti ":$PORT" | xargs kill -9 2>/dev/null || true
    fi
    echo "Not running"
  fi
}

status() {
  if is_running; then
    echo "Running (PID $(cat "$PID_FILE")) — http://127.0.0.1:$PORT"
    curl -s "http://127.0.0.1:$PORT/health" || true
    echo
  else
    echo "Stopped"
    exit 1
  fi
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) status ;;
  *)
    echo "Usage: ./service.sh {start|stop|restart|status}"
    exit 1
    ;;
esac
