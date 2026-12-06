#!/usr/bin/env bash
# One-time installation of every application's libraries. NEEDS INTERNET (once).
# After this has finished, the whole platform runs with no internet at all.
#
#   ./deploy/setup-apps.sh            install everything (safe to run again)
#   ./deploy/setup-apps.sh --check    only report what is installed / missing
# It also keeps an offline copy of every library in deps/, so ./deploy/repair.sh (run by the
# launcher by itself when an app fails) can reinstall them later WITHOUT internet.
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

# ---------- offline copy of every library (deps/), used by ./deploy/repair.sh ----------
# The exact versions that work now are written to deps/locks/<app>.txt and their wheel files are
# kept in deps/wheels/<app>; Node packages are kept as deps/node/<app>.tgz. Later, with no
# internet, a broken or deleted library is reinstalled from here.
store_py() {   # store_py <key> <venv python>
  local key="$1" vpy="$2" lock="deps/locks/$1.txt" wheels="deps/wheels/$1"
  [ -x "$vpy" ] || return 0
  mkdir -p deps/locks "$wheels"
  "$vpy" -m pip freeze --exclude-editable 2>/dev/null | grep -v ' @ ' > "$lock"
  echo "  $key: saving $(wc -l < "$lock") Python packages for offline repair …"
  "$vpy" -m pip download -q -d "$wheels" pip setuptools wheel >/dev/null 2>&1
  if ! "$vpy" -m pip wheel -q --no-deps -r "$lock" -w "$wheels" >/dev/null 2>&1; then
    while read -r pkg; do      # one by one, so one odd package does not stop the rest
      [ -n "$pkg" ] || continue
      "$vpy" -m pip wheel -q --no-deps "$pkg" -w "$wheels" >/dev/null 2>&1 || echo "    (not saved: $pkg)"
    done < "$lock"
  fi
}
store_node() {   # store_node <key> <dir>
  [ -d "$2/node_modules" ] || return 0
  mkdir -p deps/node
  echo "  $1: saving Node packages for offline repair …"
  tar -czf "deps/node/$1.tgz" -C "$2" node_modules
}
if [ $CHECK = 0 ]; then
  step "Offline copy for self-repair (deps/)"
  store_node digital_twin apps/digital-twin/backend
  store_node edge_ai apps/edge-ai
  store_py edge_ai apps/edge-ai/backend/venv/bin/python
  store_py hazard_zone apps/hazard-zone/.venv/bin/python
  store_py predictive_maintenance apps/predictive-maintenance/.venv/bin/python
  store_py drone_inspector apps/drone-inspector/.venv/bin/python
  date > deps/READY
  echo "  saved in deps/ ($(du -sh deps | cut -f1)). From now on no internet is needed, also for repairs."
else
  step "Offline copy for self-repair (deps/)"
  [ -f deps/READY ] && echo "  made on $(cat deps/READY)" || echo "  missing: run ./deploy/setup-apps.sh once with internet"
fi

echo
echo "Ready:   ${ok[*]:-none}"
[ ${#bad[@]} -gt 0 ] && echo "PROBLEM: ${bad[*]}   (scroll up for the error)"
echo "OEE Agent needs nothing installed."
[ ${#bad[@]} -eq 0 ]
