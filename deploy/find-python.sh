# Sourced by start.sh and deploy/setup-apps.sh.
# pick_python prints the first Python 3.11+ it finds: $EDGEAI_PYTHON, then pyenv versions
# (newest first; the Jetson's system python3 is only 3.8), then python3.13/3.12/3.11, then python3.
pick_python() {
  local c
  for c in "$EDGEAI_PYTHON" \
           $(ls -d "$HOME"/.pyenv/versions/3.*/bin/python3 2>/dev/null | sort -rV) \
           python3.13 python3.12 python3.11 /usr/local/bin/python3 python3; do
    [ -n "$c" ] || continue
    command -v "$c" >/dev/null 2>&1 || continue
    if "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
      command -v "$c"; return 0
    fi
  done
  return 1
}
