#!/usr/bin/env bash
# One-time installation of every application's libraries. NEEDS INTERNET (once).
# After this has finished, the whole platform runs with no internet at all.
#
#   ./deploy/setup-apps.sh            install everything (safe to run again)
#   ./deploy/setup-apps.sh --check    only report what is installed / missing
#
# Run it as the normal user (not with sudo), before or after  sudo ./deploy/install.sh .
cd "$(dirname "$(readlink -f "$0")")/.."
ROOT="$PWD"
set -a; [ -f config.env ] && . ./config.env; set +a
[ -n "$EDGEAI_NODE_BIN" ] && export PATH="$EDGEAI_NODE_BIN:$PATH"
. deploy/find-python.sh
if PY="$(pick_python)"; then
  echo "Python for the apps: $PY ($("$PY" -V 2>&1))"
else
  PY=python3
  echo "WARNING: no Python 3.11 or newer found (python3 is $(python3 -V 2>&1)). EDGE AI needs 3.11+:"
  echo "         install one (e.g. with pyenv) or set EDGEAI_PYTHON in config.env, then run this again."
fi
CHECK=0; [ "$1" = "--check" ] && CHECK=1
ok=(); bad=()
step() { echo; echo "=== $1 ==="; }
result() { if [ "$1" = 0 ]; then ok+=("$2"); else bad+=("$2"); fi; }

chmod +x start.sh deploy/*.sh apps/hazard-zone/start.sh apps/hazard-zone/install_jetson.sh \
         apps/predictive-maintenance/run.sh apps/drone-inspector/run.sh 2>/dev/null

venv_app() {   # venv_app <name> <dir> [extra pip packages…]
  local name="$1" dir="$2"; shift 2
  step "$name"
  if [ $CHECK = 1 ]; then
    [ -x "$dir/.venv/bin/python" ] && "$dir/.venv/bin/python" -m pip check >/dev/null 2>&1
    result $? "$name"; return
  fi
  ( cd "$dir" &&
    { [ -x .venv/bin/python ] || "$PY" -m venv .venv; } &&
    .venv/bin/python -m pip install -q --upgrade pip &&
    .venv/bin/python -m pip install -q -r requirements.txt "$@" )
  result $? "$name"
}

# Digital Twin: Node.js backend (needs Node 22+ for node:sqlite)
step "Digital Twin (npm)"
if [ $CHECK = 1 ]; then [ -d apps/digital-twin/backend/node_modules ]; result $? "Digital Twin"
else ( cd apps/digital-twin/backend && npm install --no-audit --no-fund ); result $? "Digital Twin"; fi

# EDGE AI: its own run.py creates backend/venv and runs npm install
step "EDGE AI"
if [ $CHECK = 1 ]; then [ -d apps/edge-ai/node_modules ] && [ -x apps/edge-ai/backend/venv/bin/python ]; result $? "EDGE AI"
else ( cd apps/edge-ai && "$PY" run.py --setup ); result $? "EDGE AI"; fi

# Hazard Zone: its installer knows the Jetson specifics (MediaPipe, OpenCV contrib)
step "Hazard Zone"
if [ $CHECK = 1 ]; then [ -x apps/hazard-zone/.venv/bin/python ]; result $? "Hazard Zone"
else ( cd apps/hazard-zone && ./install_jetson.sh ); result $? "Hazard Zone"; fi

venv_app "Predictive Maintenance" apps/predictive-maintenance
# Drone Inspector: MediaPipe adds the "person under the drone" safety check (optional)
venv_app "Drone Inspector" apps/drone-inspector
if [ $CHECK = 0 ] && [ -x apps/drone-inspector/.venv/bin/python ]; then
  apps/drone-inspector/.venv/bin/python -m pip install -q mediapipe \
    || echo "  (optional) MediaPipe could not be installed — the drone app works, without the person check."
fi

echo
echo "Ready:   ${ok[*]:-none}"
[ ${#bad[@]} -gt 0 ] && echo "PROBLEM: ${bad[*]}   (scroll up for the error)"
echo "OEE Agent needs nothing installed."
[ ${#bad[@]} -eq 0 ]
