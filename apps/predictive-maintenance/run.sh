#!/usr/bin/env bash
# Start Predictive Maintenance on http://<jetson-ip>:5000
# Arduino if one is plugged in, otherwise the built-in simulator (config.json -> source.mode).
cd "$(dirname "$0")"
if [ -z "$PYTHON" ]; then
  if [ -x .venv/bin/python ]; then PYTHON=.venv/bin/python; else PYTHON=python3; fi
fi
exec "$PYTHON" run.py "$@"
