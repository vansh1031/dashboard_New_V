#!/usr/bin/env bash
# Starts the EdgeAI platform: the dashboard on http://127.0.0.1:$EDGEAI_PORT/ .
# Every application is started from the dashboard when its card is opened.
# This is what the edgeai systemd service runs. Ctrl+C stops it (and every app it started).
cd "$(dirname "$(readlink -f "$0")")"
set -a; [ -f config.env ] && . ./config.env; set +a
PY="${EDGEAI_PYTHON:-python3}"
command -v "$PY" >/dev/null 2>&1 || PY=python3
exec "$PY" launcher/launcher.py
