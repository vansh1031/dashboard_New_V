#!/usr/bin/env bash
# Repairs the applications WITHOUT internet, from the local package store (deps/) that
# ./deploy/setup-apps.sh fills once. The launcher runs this by itself when an app fails;
# you can run it by hand too:
#   ./deploy/repair.sh                     check every app and fix what is broken
#   ./deploy/repair.sh <app> [what]        one app; what = deps | node | build | all (default all)
#     app keys: digital_twin edge_ai hazard_zone predictive_maintenance drone_inspector
# If the offline copy cannot fix it and the Jetson happens to have internet, it tries online.
cd "$(dirname "$(readlink -f "$0")")/.."
ROOT="$PWD"
set -a; [ -f config.env ] && . ./config.env; set +a
. deploy/find-python.sh
PY="$(pick_python)" || PY=python3
DEPS="$ROOT/deps"
WHAT="${2:-all}"
FAILED=0

say() { echo "[repair] $*"; }

# Node.js 22.5+ (the boot service's PATH has no nvm)
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)' 2>/dev/null; }
for d in "$EDGEAI_NODE_BIN" $(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -rV) /usr/local/bin /usr/bin; do
  [ -n "$d" ] && [ -x "$d/node" ] && node_ok "$d/node" && { export PATH="$d:$PATH"; break; }
done

# ---------- Python apps: a venv, filled from deps/wheels/<app> with the locked versions ----------
py_fix() {   # py_fix <key> <app dir> <venv dir, relative to the app dir>
  local key="$1" dir="$2" venv="$3" lock="$DEPS/locks/$1.txt" wheels="$DEPS/wheels/$1"
  local vpy="$dir/$venv/bin/python"
  if [ -x "$vpy" ] && "$vpy" -c 'import sys' 2>/dev/null; then
    if [ -f "$lock" ] && "$vpy" -m pip install --no-index --find-links "$wheels" -r "$lock" --dry-run 2>/dev/null \
         | grep -q '^Would install'; then
      say "$key: some libraries are missing or changed"
    elif "$vpy" -m pip check >/dev/null 2>&1; then
      say "$key: libraries OK"; return 0
    else
      say "$key: libraries are inconsistent"
    fi
  else
    say "$key: its Python environment is missing or broken — rebuilding it"
    rm -rf "${dir:?}/$venv"
    "$PY" -m venv "$dir/$venv" || { say "$key: could not create the environment with $PY"; FAILED=1; return 1; }
  fi
  if [ -f "$lock" ] && [ -d "$wheels" ]; then
    say "$key: reinstalling from the offline copy (deps/wheels/$key) …"
    if "$vpy" -m pip install -q --no-index --find-links "$wheels" -r "$lock"; then say "$key: fixed"; return 0; fi
    say "$key: the offline copy could not fix it"
  else
    say "$key: there is no offline copy yet (run ./deploy/setup-apps.sh once with internet)"
  fi
  say "$key: trying online (works only if the Jetson has internet) …"
  local req="$dir/requirements.txt"; [ "$key" = edge_ai ] && req="$dir/backend/requirements.txt"
  if timeout 900 "$vpy" -m pip install -q -r "$req"; then say "$key: fixed online"; return 0; fi
  say "$key: NOT fixed"; FAILED=1; return 1
}

# ---------- Node apps: node_modules restored from the snapshot deps/node/<app>.tgz ----------
node_fix() {   # node_fix <key> <dir with package.json>
  local key="$1" dir="$2" snap="$DEPS/node/$1.tgz"
  if [ -d "$dir/node_modules" ] && ( cd "$dir" && npm ls --omit=dev --depth=0 >/dev/null 2>&1 ); then
    say "$key: Node packages OK"; return 0
  fi
  say "$key: Node packages are missing or broken"
  if [ -f "$snap" ]; then
    say "$key: restoring them from the offline copy (deps/node/$key.tgz) …"
    rm -rf "${dir:?}/node_modules" && tar -xzf "$snap" -C "$dir" && { say "$key: fixed"; return 0; }
  fi
  say "$key: trying npm (offline cache first, then online) …"
  ( cd "$dir" && { npm install --offline --no-audit --no-fund >/dev/null 2>&1 || timeout 900 npm install --no-audit --no-fund; } ) \
    && { say "$key: fixed"; return 0; }
  say "$key: NOT fixed"; FAILED=1; return 1
}

build_fix() {   # EDGE AI's production build (dist/)
  say "edge_ai: rebuilding the dashboard (offline) …"
  ( cd apps/edge-ai && npm run build >/dev/null 2>&1 ) && { say "edge_ai: build OK"; return 0; }
  say "edge_ai: build failed (it will fall back to the dev server)"; FAILED=1; return 1
}

fix_app() {
  local key="$1"
  case "$key" in
    digital_twin)           [ "$WHAT" = deps ] || node_fix digital_twin apps/digital-twin/backend ;;
    edge_ai)                case "$WHAT" in deps) py_fix edge_ai apps/edge-ai backend/venv ;;
                                            node) node_fix edge_ai apps/edge-ai ;;
                                            build) build_fix ;;
                                            *) py_fix edge_ai apps/edge-ai backend/venv; node_fix edge_ai apps/edge-ai ;; esac ;;
    hazard_zone)            [ "$WHAT" = node ] || py_fix hazard_zone apps/hazard-zone .venv ;;
    predictive_maintenance) [ "$WHAT" = node ] || py_fix predictive_maintenance apps/predictive-maintenance .venv ;;
    drone_inspector)        [ "$WHAT" = node ] || py_fix drone_inspector apps/drone-inspector .venv ;;
    oee_agent)              say "oee_agent: nothing to install" ;;
    *) say "unknown app: $key"; FAILED=1 ;;
  esac
}

# general checks first: execute bits, a full disk
chmod +x start.sh deploy/*.sh apps/hazard-zone/start.sh apps/predictive-maintenance/run.sh apps/drone-inspector/run.sh 2>/dev/null
if [ "$(df -P "$ROOT" | awk 'NR==2{print $4}')" -lt 524288 ]; then
  say "disk almost full — shrinking the app logs"
  for f in logs/*.log apps/hazard-zone/logs/*.log; do [ -f "$f" ] && tail -c 2000000 "$f" > "$f.tmp" && mv "$f.tmp" "$f"; done
fi

if [ -n "$1" ]; then fix_app "$1"
else for k in digital_twin edge_ai hazard_zone predictive_maintenance drone_inspector; do fix_app "$k"; done; fi
exit $FAILED
