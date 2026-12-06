#!/usr/bin/env bash
# Starts the EdgeAI platform: the dashboard on http://127.0.0.1:$EDGEAI_PORT/ .
# Every application is started by the launcher (at boot with EDGEAI_PRELOAD="all").
# This is what the edgeai systemd service runs. Ctrl+C stops it (and every app it started).
cd "$(dirname "$(readlink -f "$0")")"
set -a; [ -f config.env ] && . ./config.env; set +a
# Started by hand (not by the edgeai service, which does this itself): first stop the old app
# services / other copies. That needs root: done when sudo works without a password, else listed.
if [ -z "$INVOCATION_ID" ]; then
  if [ "$EUID" -eq 0 ]; then ./deploy/stop-old.sh
  elif sudo -n true 2>/dev/null; then sudo -n ./deploy/stop-old.sh
  else ./deploy/stop-old.sh --list; echo "(to stop them: sudo ./deploy/stop-old.sh)"; fi
fi
. deploy/find-python.sh
# the newest Python 3.11+ (pyenv included); the apps get the same one through EDGEAI_PYTHON
PY="$(pick_python)" || PY="${EDGEAI_PYTHON:-python3}"
export EDGEAI_PYTHON="$PY"
command -v "$PY" >/dev/null 2>&1 || PY=python3
exec "$PY" launcher/launcher.py
