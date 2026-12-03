#!/usr/bin/env bash
# Start the Drone Inspector web app.  Open http://<jetson-ip>:8000 in a browser.
#   ./run.sh                                   simulator + colour heuristic
#   DRONE_MODE=tello CLASSIFIER=clip ./run.sh  real drone + CLIP on GPU
#   DRONE_MODE=tello CLASSIFIER=vlm,clip ./run.sh   VLM with CLIP fallback
cd "$(dirname "$0")"
[[ -f .venv/bin/activate ]] && source .venv/bin/activate
[[ -f .env ]] && set -a && source .env && set +a
exec python3 -m uvicorn app.main:app --host "${HOST:-0.0.0.0}" --port "${PORT:-8000}"
