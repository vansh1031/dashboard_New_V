# EdgeAI Platform — one dashboard for every app

One Linux service starts the **dashboard**. Each application is a card; clicking a card starts that
application (if it is not running yet) and opens it. Everything runs offline on the Jetson / Linux PC.

| Card | Folder | What it is | Chat assistant |
|---|---|---|---|
| Digital Twin | `apps/digital-twin` | 3D globe → country → plant → machines with live simulated sensors (India, Germany, USA, **UAE**) | Twin Assistant |
| EDGE AI | `apps/edge-ai` | Predictive maintenance: live vibration / temperature, ML fault + RUL | Edge Assistant |
| Hazard Zone | `apps/hazard-zone` | Camera watches a danger zone; humans only, partial bodies too; buzzer via Arduino | Safety Assistant |
| OEE Agent | `apps/oee-agent` | Shift OEE, loss analysis, what-if simulator, e-ANDON tickets | Shopfloor Copilot |
| Wheel Assembly | `apps/wheel-assembly` | Vision quality inspection page | — |

The list of cards lives in **`apps.json`** (name, port, how to start it, technology label).

## Install (once) and run

```bash
nano config.env              # Python path, Node folder (Node 22+), dashboard port, autologin
sudo ./deploy/install.sh     # one systemd service "edgeai" + full-screen kiosk at login
```

The dashboard is then at **http://127.0.0.1:8090/** and opens by itself after boot.
To run it by hand instead: `./start.sh`. Logs of each app: `logs/<app>.log`.
`sudo systemctl restart edgeai` restarts the dashboard; stopping it also stops every app it started.

The first time a card is opened, its app installs its own dependencies (npm / pip), which can take
a few minutes; after that it starts in seconds. Apps listed in `EDGEAI_PRELOAD` start at boot.

## Theme

The sun/moon button on the dashboard sets light or dark for **every** app: an app is always opened
with `?theme=light|dark`. Inside an app its own toggle still works; going back to the dashboard and
opening the app again applies the dashboard's theme again. The Digital Twin globe keeps one look in
both themes.

## Chat assistants

All four assistants are **rule-based**: the question is matched to an intent with typo-tolerant
word matching and answered from the app's live data, with tables, small charts and buttons that
navigate or act. No AI model, no API key and no internet — they work on the Jetson offline and
always give the same answer to the same question. One shared chat panel
(`shared/edgeai-assistant.js`) is used by the apps; `tools/sync-shared.sh` copies it into each app
(`--check` reports stale copies).

## Tech labels (for presenting)

Every app shows small "⚙" labels naming the algorithm or library behind each part (Three.js,
Isolation Forest, EfficientDet-Lite0, Pareto analysis …). Toggle them with the **⚙ Tech labels**
button; add `?labels=off` to a URL to hide them.

## Tests

| App | Command |
|---|---|
| Digital Twin | `cd apps/digital-twin/backend && npm test` |
| EDGE AI | `cd apps/edge-ai/backend && venv/bin/python -m pytest -q tests` · `cd apps/edge-ai && npm test && npm run build` |
| Hazard Zone | `cd apps/hazard-zone && .venv/bin/python -m pytest -q tests` |
