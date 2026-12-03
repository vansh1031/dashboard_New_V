#!/usr/bin/env bash
# Copies the shared assistant / tech-label script into every app, so each app
# also works on its own (without the launcher). Edit shared/edgeai-assistant.js
# only, then run this.   tools/sync-shared.sh --check  exits 1 if a copy is stale.
cd "$(dirname "$0")/.."
SRC=shared/edgeai-assistant.js
TARGETS=(
  apps/digital-twin/frontend/public/vendor/edgeai/edgeai-assistant.js
  apps/edge-ai/public/edgeai/edgeai-assistant.js
  apps/hazard-zone/web/edgeai/edgeai-assistant.js
  apps/oee-agent/edgeai/edgeai-assistant.js
  apps/wheel-assembly/edgeai/edgeai-assistant.js
  apps/drone-inspector/app/static/edgeai/edgeai-assistant.js
  apps/predictive-maintenance/static/edgeai/edgeai-assistant.js
)
status=0
for t in "${TARGETS[@]}"; do
  if [ "$1" = "--check" ]; then
    cmp -s "$SRC" "$t" || { echo "stale: $t (run tools/sync-shared.sh)"; status=1; }
  else
    mkdir -p "$(dirname "$t")" && cp "$SRC" "$t" && echo "updated $t"
  fi
done
exit $status
