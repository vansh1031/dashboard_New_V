#!/usr/bin/env bash

# Log all output
exec >>"$HOME/edgeai-kiosk.log" 2>&1

echo "--- $(date) kiosk start (DISPLAY=$DISPLAY)"

sleep 3

# Load dashboard configuration
SCRIPT_DIR="$(dirname "$(readlink -f "$0")")"
source "$SCRIPT_DIR/../config.env"

# The launcher writes the port it really got (it moves on when EDGEAI_PORT is taken)
PORT_FILE="$SCRIPT_DIR/../logs/dashboard.port"
URL="http://127.0.0.1:${EDGEAI_PORT:-8095}/"

# Never let the screen sleep or lock
gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null
gsettings set org.gnome.desktop.screensaver lock-enabled false 2>/dev/null
xset s off -dpms s noblank 2>/dev/null

# Wait (up to 2 min) for the dashboard server
for i in $(seq 1 120); do
    [ -s "$PORT_FILE" ] && URL="http://127.0.0.1:$(cat "$PORT_FILE")/"
    curl -sf -o /dev/null "$URL" && break
    sleep 1
done

# Find Chromium or Chrome
B="$(command -v chromium-browser || command -v chromium || command -v google-chrome)"

if [ -n "$B" ]; then
    exec "$B" \
        --password-store=basic \
        --kiosk \
        --noerrdialogs \
        --disable-infobars \
        --no-first-run \
        --disable-pinch \
        --overscroll-history-navigation=0 \
        --disable-translate \
        --disable-session-crash-bubble \
        --autoplay-policy=no-user-gesture-required \
        --use-fake-ui-for-media-stream \
        --user-data-dir="$HOME/.edgeai-kiosk" \
        "$URL"
fi

# Firefox fallback
F="$(command -v firefox)"

[ -n "$F" ] || {
    echo "No Chromium, Chrome or Firefox found"
    exit 1
}

exec "$F" --kiosk "$URL"
