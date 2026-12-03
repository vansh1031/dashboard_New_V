#!/usr/bin/env bash
# Sets up: every app as a boot service + the dashboard server + full-screen kiosk at login.
set -e
[ "$EUID" -eq 0 ] || { echo "Run with: sudo ./install.sh"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/config.env"
RUN_USER="${SUDO_USER:-$USER}"
UHOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"

for d in "$DT_DIR/backend" "$EDGE_DIR" "$HZ_DIR" "$PM_DIR" "$DRONE_DIR"; do
  [ -d "$d" ] || { echo "Folder not found: $d  (fix config.env)"; exit 1; }
done

[ -f "$EDGE_DIR/run.py" ] || { echo "run.py not found in $EDGE_DIR"; exit 1; }
[ -f "$HZ_DIR/start.sh" ] || { echo "start.sh not found in $HZ_DIR"; exit 1; }

# One-time install of Digital Twin dependencies (not repeated on every boot)
sudo -u "$RUN_USER" env PATH="$NODE_BIN:$PATH" bash -c "cd '$DT_DIR/backend' && npm install"
chmod +x "$DRONE_DIR/run.sh" "$HZ_DIR/start.sh" "$HERE/kiosk.sh"

mk() {  # name, description, working dir, command
cat > "/etc/systemd/system/$1.service" <<UNIT
[Unit]
Description=$2
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
Environment=$6
ExecStart=/bin/bash ${5:--lc} 'cd "$3" && exec $4'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
}

mk edgeai-digital-twin "EdgeAI Digital Twin"          "$DT_DIR/backend" "\"$NODE_BIN/npm\" start" -c "PATH=$NODE_BIN:/usr/local/bin:/usr/bin:/bin"
mk edgeai-edge-ai      "EdgeAI EDGE AI dashboard"     "$EDGE_DIR"       "\"$EDGE_PYTHON\" run.py" -c ""
mk edgeai-hazard-zone  "EdgeAI Hazard Zone Detection" "$HZ_DIR"         "./start.sh"
# Use the app's own virtual environment if it has one, otherwise the pyenv Python
pick_py() { for v in .venv venv; do [ -x "$1/$v/bin/python" ] && { echo "$1/$v/bin/python"; return; }; done; echo "$EDGE_PYTHON"; }
PM_PY="$(pick_py "$PM_DIR")"
PYSHIMS="$(dirname "$EDGE_PYTHON")"
mk edgeai-predictive-maintenance "EdgeAI Predictive Maintenance" "$PM_DIR"    "\"$PM_PY\" run.py" -c ""
mk edgeai-drone-inspector        "EdgeAI Drone Inspector"        "$DRONE_DIR" "./run.sh" -c "PATH=$PYSHIMS:/usr/local/bin:/usr/bin:/bin"
mk edgeai-dashboard    "EdgeAI dashboard web server"  "$HERE"           "python3 -m http.server $DASH_PORT --bind 127.0.0.1"

systemctl daemon-reload
for s in edgeai-digital-twin edgeai-edge-ai edgeai-hazard-zone edgeai-predictive-maintenance edgeai-drone-inspector edgeai-dashboard; do
  systemctl enable "$s.service"; systemctl restart "$s.service"
done

# Full-screen dashboard when the desktop starts
mkdir -p "$UHOME/.config/autostart"
cat > "$UHOME/.config/autostart/edgeai-kiosk.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=EdgeAI Kiosk
Exec=\"$HERE/kiosk.sh\"
Terminal=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
DESK
chown -R "$RUN_USER":"$RUN_USER" "$UHOME/.config/autostart"

# Optional auto-login (GDM)
if [ "$AUTOLOGIN" = "yes" ] && [ -f /etc/gdm3/custom.conf ]; then
  cp -n /etc/gdm3/custom.conf /etc/gdm3/custom.conf.bak
  sed -i '/^AutomaticLoginEnable/d;/^AutomaticLogin=/d' /etc/gdm3/custom.conf
  sed -i "/^\[daemon\]/a AutomaticLoginEnable=true\nAutomaticLogin=$RUN_USER" /etc/gdm3/custom.conf
fi

echo "Done. Reboot to test:  sudo reboot"
echo "Logs: journalctl -u edgeai-digital-twin -f   (or edgeai-edge-ai / edgeai-hazard-zone)"
