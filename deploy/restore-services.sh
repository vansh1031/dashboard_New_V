#!/usr/bin/env bash
# Turns back on the services that deploy/stop-old.sh stopped and disabled, and puts back the
# kiosk entries it switched off.
#   sudo ./deploy/restore-services.sh          enable + start them again
#   ./deploy/restore-services.sh --list        only show what would be turned back on
# It looks at: the apps' own older services (pdm, hazard-server, hazard-detector, drone-inspector,
# ollama, edgeai-<app>), services of another copy of the platform (launcher.py / edgeai from another
# folder), and kiosk entries renamed to *.desktop.disabled. This platform's "edgeai" service is
# never touched. Only services that are disabled or stopped right now are changed.
# Note: these services use the same ports / camera / Arduino as the platform's apps, so an app
# card may then open the older copy of an app or show "not reachable".
HERE="$(cd "$(dirname "$0")/.." && pwd)"
DRY=0; [ "${1:-}" = "--list" ] && DRY=1
if [ $DRY = 0 ] && [ "$EUID" -ne 0 ]; then
  echo "Run with: sudo ./deploy/restore-services.sh     (or ./deploy/restore-services.sh --list to only look)"; exit 1
fi
RUN_USER="${SUDO_USER:-$USER}"
UHOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
FOUND=0
ours() { case "$1" in "$HERE"|"$HERE"/*) return 0;; esac; return 1; }
looks_edgeai() { grep -Eqi 'launcher\.py|edgeai|edge-ai|digital-twin|hazard|predictive|drone|run\.py|server\.js|uvicorn|app\.py' <<<"$1"; }
KNOWN="pdm hazard-server hazard-detector drone-inspector ollama edgeai-dashboard edgeai-digital-twin edgeai-edge-ai edgeai-hazard-zone edgeai-predictive-maintenance edgeai-drone-inspector"

echo "This platform: $HERE"
for f in /etc/systemd/system/*.service /lib/systemd/system/ollama.service /usr/lib/systemd/system/ollama.service; do
  [ -f "$f" ] || continue
  unit="$(basename "$f")"; name="${unit%.service}"
  [ "$name" = edgeai ] && continue
  exe="$(sed -n 's/^ExecStart=//p' "$f" | head -1)"
  wd="$(sed -n 's/^WorkingDirectory=//p' "$f" | head -1)"
  match=0
  [[ " $KNOWN " == *" $name "* ]] && match=1
  { grep -Eqi 'edgeai|launcher\.py' "$f" || looks_edgeai "$exe $wd"; } && ! ours "${exe%% *}" && ! ours "$wd" && match=1
  [ $match = 1 ] || continue
  en="$(systemctl is-enabled "$unit" 2>/dev/null)"; ac="$(systemctl is-active "$unit" 2>/dev/null)"
  [ "$en" = enabled ] && [ "$ac" = active ] && continue
  [ "$en" = masked ] && { echo "  $unit is masked, left alone (sudo systemctl unmask $unit to allow it)"; continue; }
  FOUND=1
  if [ $DRY = 1 ]; then echo "  would: enable + start $unit  (now: $en, $ac)  runs: $exe"
  else
    echo "  enable + start $unit  (runs: $exe)"
    systemctl enable "$unit" >/dev/null 2>&1 || echo "    could not enable $unit"
    systemctl start --no-block "$unit" || echo "    could not start $unit"
  fi
done

for f in "$UHOME"/.config/autostart/*.desktop.disabled; do
  [ -f "$f" ] || continue
  FOUND=1
  if [ $DRY = 1 ]; then echo "  would: put back kiosk entry $(basename "${f%.disabled}")"
  else echo "  put back kiosk entry $(basename "${f%.disabled}")"; mv "$f" "${f%.disabled}"; fi
done

# the boot service from the Dec 6 install ran stop-old.sh before every start: take that line out,
# or it would stop these services again at the next boot
U=/etc/systemd/system/edgeai.service
if [ -f "$U" ] && grep -q '^ExecStartPre=.*stop-old\.sh' "$U"; then
  FOUND=1
  if [ $DRY = 1 ]; then echo "  would: remove the 'stop other services first' step from edgeai.service"
  else echo "  remove the 'stop other services first' step from edgeai.service"; sed -i '/^ExecStartPre=.*stop-old\.sh/d' "$U"; fi
fi

[ $FOUND = 1 ] || echo "Nothing to turn back on: no stopped service of this kind was found."
[ $DRY = 1 ] || { systemctl daemon-reload; echo "Done. Check with: systemctl list-units --type=service --state=running"; }
exit 0
