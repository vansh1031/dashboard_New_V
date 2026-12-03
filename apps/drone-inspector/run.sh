#!/usr/bin/env bash
# Start the Drone Inspector web app.  Open http://<jetson-ip>:8000 in a browser.
#   ./run.sh                                   simulator + colour heuristic
#   DRONE_MODE=tello CLASSIFIER=clip ./run.sh  real drone + CLIP on GPU
#   DRONE_MODE=tello CLASSIFIER=vlm,clip ./run.sh   VLM with CLIP fallback
cd "$(dirname "$0")"
[[ -f .venv/bin/activate ]] && source .venv/bin/activate
[[ -f .env ]] && set -a && source .env && set +a
HOST="${HOST:-0.0.0.0}"
# Adaptive port: PORT (or 8000) is preferred; if another program holds it, take the next free one.
PORT="$(python3 scripts/free_port.py "$HOST" "${PORT:-8000}")" || exit 1
[[ -n "$EDGEAI_PORT_FILE" ]] && echo "$PORT" > "$EDGEAI_PORT_FILE"   # tells the EdgeAI dashboard
echo "Drone Inspector: http://localhost:$PORT"
exec python3 -m uvicorn app.main:app --host "$HOST" --port "$PORT"
