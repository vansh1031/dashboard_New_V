#!/usr/bin/env bash
# Stops an OLDER copy of the EdgeAI platform (another folder, another service) so this one
# gets the dashboard port 8095 and the apps' ports, and only this one opens at boot.
#   sudo ./deploy/stop-old.sh          stop + disable it (install.sh runs this by itself)
#   ./deploy/stop-old.sh --list        only show what would be stopped
# It only touches programs that belong to an EdgeAI platform or its apps, outside this folder:
#   * systemd services that run a launcher.py / start.sh of another folder, or hold the ports
#   * the apps' own older services: pdm (Predictive Maintenance), hazard-server / hazard-detector
#     (Hazard Zone), drone-inspector, ollama, edgeai-<app> — they hold the same camera, Arduino
#     and ports. The platform's own "edgeai" service is kept.
#   * programs started by hand from another folder (./start.sh in a terminal) on those ports
#   * kiosk entries in ~/.config/autostart that open another folder's dashboard
HERE="$(cd "$(dirname "$0")/.." && pwd)"
source "$HERE/config.env" 2>/dev/null
DRY=0; [ "${1:-}" = "--list" ] && DRY=1
if [ $DRY = 0 ] && [ "$EUID" -ne 0 ]; then
  echo "Run with: sudo ./deploy/stop-old.sh     (or ./deploy/stop-old.sh --list to only look)"; exit 1
fi
RUN_USER="${SUDO_USER:-$USER}"
UHOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
PORTS="${EDGEAI_PORT:-8095} 8095 3007 8085 5980 5005 8765 5000 8000"
FOUND=0
# run by the edgeai service before it starts: do not wait on systemd from inside a start job
NOBLOCK=""; [ -n "$INVOCATION_ID" ] && NOBLOCK="--no-block"

act() {   # act "what" command...
  FOUND=1
  if [ $DRY = 1 ]; then echo "  would: $1"; else echo "  $1"; shift; "$@" 2>/dev/null || true; fi
}
ours() { case "$1" in "$HERE"|"$HERE"/*) return 0;; esac; return 1; }   # path inside this folder?
looks_edgeai() { grep -Eqi 'launcher\.py|edgeai|edge-ai|digital-twin|hazard|predictive|drone|run\.py|server\.js|uvicorn|app\.py' <<<"$1"; }

port_pids() {   # pids listening on a TCP port (ss, else fuser)
  if command -v ss >/dev/null; then ss -ltnpH "sport = :$1" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u
  else fuser -n tcp "$1" 2>/dev/null; fi
}

echo "This platform: $HERE"

# 1. systemd services of another copy (unit files that mention the launcher / start.sh elsewhere)
for f in /etc/systemd/system/*.service; do
  [ -f "$f" ] || continue
  grep -Eqi 'edgeai|launcher\.py' "$f" || continue
  exe="$(sed -n 's/^ExecStart=//p' "$f" | head -1)"
  [ -n "$exe" ] || continue
  ours "${exe%% *}" && continue
  unit="$(basename "$f")"
  echo "Old service $unit runs: $exe"
  act "stop + disable $unit" systemctl disable --now $NOBLOCK "$unit"
done

# 1b. the apps' own services from before the platform, and any service that runs one of the apps
#     from another folder (this platform starts every app itself)
KNOWN="pdm hazard-server hazard-detector drone-inspector ollama edgeai-dashboard edgeai-digital-twin edgeai-edge-ai edgeai-hazard-zone edgeai-predictive-maintenance edgeai-drone-inspector"
for f in /etc/systemd/system/*.service /lib/systemd/system/ollama.service; do
  [ -f "$f" ] || continue
  unit="$(basename "$f")"; name="${unit%.service}"
  [ "$name" = edgeai ] && continue
  exe="$(sed -n 's/^ExecStart=//p' "$f" | head -1)"
  wd="$(sed -n 's/^WorkingDirectory=//p' "$f" | head -1)"
  if [[ " $KNOWN " == *" $name "* ]] || { looks_edgeai "$exe $wd" && ! ours "${exe%% *}" && ! ours "$wd"; }; then
    systemctl is-enabled "$unit" >/dev/null 2>&1 || systemctl is-active "$unit" >/dev/null 2>&1 || continue
    echo "App service $unit runs: $exe"
    act "stop + disable $unit" systemctl disable --now $NOBLOCK "$unit"
  fi
done

# 2. an old launcher started by hand from another folder (it would restart its apps)
for pid in $(pgrep -f 'launcher/launcher\.py' 2>/dev/null); do
  cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null)"
  ours "$cwd" && continue
  echo "Old launcher: pid $pid in $cwd"
  act "stop pid $pid" kill "$pid"
done

# 3. whatever holds the platform's ports and is not from this folder
for port in $PORTS; do
  for pid in $(port_pids "$port"); do
    [ -d "/proc/$pid" ] || continue
    cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null)"
    cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)"
    ours "$cwd" && continue
    unit="$(ps -o unit= -p "$pid" 2>/dev/null | tr -d ' ')"
    if [[ "$unit" == *.service && "$unit" != user@*.service && "$unit" != *gnome* && "$unit" != *vte* ]] && \
       [ -f "/etc/systemd/system/$unit" ] && grep -Eqi 'edgeai|launcher\.py' "/etc/systemd/system/$unit"; then
      echo "Port $port: service $unit ($cmd)"
      act "stop + disable $unit" systemctl disable --now $NOBLOCK "$unit"
    elif looks_edgeai "$cwd $cmd"; then
      echo "Port $port: pid $pid from $cwd ($cmd)"
      act "stop pid $pid" kill "$pid"
    else
      echo "Port $port is used by another program, left alone: pid $pid $cmd"
    fi
  done
done

# 4. kiosk entries that open another folder's dashboard at login
for f in "$UHOME"/.config/autostart/*.desktop; do
  [ -f "$f" ] || continue
  grep -Eqi 'kiosk|edgeai|127\.0\.0\.1:8095|localhost:8095' "$f" || continue
  exe="$(sed -n 's/^Exec=//p' "$f" | head -1 | tr -d '"')"
  ours "${exe%% *}" && continue
  echo "Old kiosk at login: $f ($exe)"
  act "disable it (renamed to $(basename "$f").disabled)" mv "$f" "$f.disabled"
done

[ $FOUND = 1 ] || echo "No other copy of the platform found."

# 5. for information: other services that were installed by hand (not part of the operating
#    system). They are NOT stopped — stop one yourself with:  sudo systemctl disable --now <name>
others=""
for f in /etc/systemd/system/*.service; do
  [ -f "$f" ] && [ ! -L "$f" ] || continue
  unit="$(basename "$f")"
  [ "$unit" = edgeai.service ] && continue
  systemctl is-active "$unit" >/dev/null 2>&1 || continue
  others="$others $unit"
done
[ -n "$others" ] && echo "Other services installed by hand, still running (left alone):$others"
[ $DRY = 1 ] || sleep 3
exit 0
