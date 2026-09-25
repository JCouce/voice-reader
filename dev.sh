#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d frontend/node_modules ]; then
  (cd frontend && pnpm install)
fi

kill_tree() {
  local pid=$1
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$child"
  done
  kill -TERM "$pid" 2>/dev/null || true
}

kill_port() {
  local pids
  pids=$(lsof -ti ":$1" -sTCP:LISTEN 2>/dev/null || true)
  [ -n "$pids" ] && kill -9 $pids 2>/dev/null || true
}

(cd backend && uv run uvicorn app.main:app --reload --port 8123) &
backend_pid=$!
(cd frontend && pnpm dev) &
frontend_pid=$!

cleanup() {
  trap - EXIT INT TERM
  kill_tree "$backend_pid"
  kill_tree "$frontend_pid"
  kill_port 8123
  kill_port 5173
}
trap cleanup EXIT INT TERM

wait
