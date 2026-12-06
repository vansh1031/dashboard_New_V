#!/usr/bin/env bash
# One-time setup on the Jetson / Linux PC:
#   * one systemd service (edgeai) that runs the dashboard launcher at boot;
#     the launcher starts each application when its card is opened
#   * full-screen kiosk browser when the desktop starts
#   * optional automatic desktop login
# Run:  sudo ./deploy/install.sh
set -e
[ "$EUID" -eq 0 ] || { echo "Run with: sudo ./deploy/install.sh"; exit 1; }
HERE="$(cd "$(dirname "$0")/.." && pwd)"
source "$HERE/config.env"
RUN_USER="${SUDO_USER:-$USER}"
UHOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
chmod +x "$HERE/start.sh" "$HERE"/deploy/*.sh "$HERE/apps/hazard-zone/start.sh" \
  "$HERE/apps/predictive-maintenance/run.sh" "$HERE/apps/drone-inspector/run.sh"
mkdir -p "$HERE/logs"; chown "$RUN_USER":"$RUN_USER" "$HERE/logs"

# Stop an older copy of the platform (another folder / another service) so this one gets port 8090
"$HERE/deploy/stop-old.sh"

# Remove the old one-service-per-app units, if an earlier version installed them
for s in edgeai-digital-twin edgeai-edge-ai edgeai-hazard-zone edgeai-predictive-maintenance edgeai-drone-inspector edgeai-dashboard; do
  if [ -f "/etc/systemd/system/$s.service" ]; then
    systemctl disable --now "$s.service" 2>/dev/null || true
    rm -f "/etc/systemd/system/$s.service"
  fi
done

PATH_LINE="/usr/local/bin:/usr/bin:/bin"
[ -n "$EDGEAI_NODE_BIN" ] && PATH_LINE="$EDGEAI_NODE_BIN:$PATH_LINE"
cat > /etc/systemd/system/edgeai.service <<UNIT
[Unit]
Description=EdgeAI platform (dashboard + on-demand applications)
# No network dependency: the platform must start with no internet / no LAN.
After=local-fs.target

[Service]
User=$RUN_USER
Environment=PATH=$PATH_LINE
Environment=HOME=$UHOME
# Before every start: stop the old app services / other copies that would hold the camera, the
# Arduino or the ports (the + runs only this step as root; the - means it can never block the start)
ExecStartPre=-+/usr/bin/env SUDO_USER=$RUN_USER $HERE/deploy/stop-old.sh
ExecStart=$HERE/start.sh
KillMode=control-group
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable edgeai.service
systemctl restart edgeai.service

# Full-screen dashboard when the desktop starts
mkdir -p "$UHOME/.config/autostart"
cat > "$UHOME/.config/autostart/edgeai-kiosk.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=EdgeAI Kiosk
Exec="$HERE/deploy/kiosk.sh"
Terminal=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
DESK
chown -R "$RUN_USER":"$RUN_USER" "$UHOME/.config/autostart"

if [ "$AUTOLOGIN" = "yes" ] && [ -f /etc/gdm3/custom.conf ]; then
  cp -n /etc/gdm3/custom.conf /etc/gdm3/custom.conf.bak
  sed -i '/^AutomaticLoginEnable/d;/^AutomaticLogin=/d' /etc/gdm3/custom.conf
  sed -i "/^\[daemon\]/a AutomaticLoginEnable=true\nAutomaticLogin=$RUN_USER" /etc/gdm3/custom.conf
fi

echo "Done. Dashboard: http://127.0.0.1:${EDGEAI_PORT:-8090}/   Reboot to test the kiosk: sudo reboot"
echo "Libraries for the apps: run  ./deploy/setup-apps.sh  once (as your user, needs internet once)."
echo "Logs: journalctl -u edgeai -f    (each app: $HERE/logs/<app>.log)"
