# EdgeAI Platform — one dashboard for every app

One Linux service starts the **dashboard**. Each application is a card; clicking a card starts that
application (if it is not running yet) and opens it. Everything runs offline on the Jetson / Linux PC.

| Card | Folder | What it is | Chat assistant |
|---|---|---|---|
| Digital Twin | `apps/digital-twin` | 3D globe → country → plant → machines with live simulated sensors (India, Germany, USA, **UAE**) | Twin Assistant |
| EDGE AI | `apps/edge-ai` | Predictive maintenance: live vibration / temperature, ML fault + RUL | Edge Assistant |
| Hazard Zone | `apps/hazard-zone` | Camera watches a danger zone; humans only, partial bodies too; buzzer via Arduino | Safety Assistant |
| OEE Agent | `apps/oee-agent` | Shift OEE, loss analysis, what-if simulator, e-ANDON tickets | Shopfloor Copilot |
| Predictive Maintenance | `apps/predictive-maintenance` | Arduino sensors (or simulator), health index, anomaly detection, RUL, ML Studio | Maintenance Assistant |
| Drone Inspector | `apps/drone-inspector` | DJI Tello inspection missions (or simulator): live HUD, mission planner, findings, reports | Flight Assistant |

The list of cards lives in **`apps.json`** (name, port, how to start it, technology label).

## Install (once) and run

```bash
nano config.env              # optional: dashboard port, autologin; Node 22.5+ (nvm too) and Python 3.11+ (pyenv too) are found by themselves
./deploy/setup-apps.sh       # installs every app's libraries — the ONLY step that needs internet
sudo ./deploy/install.sh     # one systemd service "edgeai" + full-screen kiosk at login
```

`install.sh` first stops an **older copy** of the platform (another folder, another service, a
`./start.sh` left running, an old kiosk entry) with `deploy/stop-old.sh`, so only this copy owns port
8090 and opens at boot. `./deploy/stop-old.sh --list` shows what it would stop. The `edgeai` service also runs it before
**every** start (and `./start.sh` does when sudo needs no password), so old app services such as
`pdm`, `hazard-server` or `drone-inspector` can never hold the camera, the Arduino or a port.
EDGE AI is served from its production build (built by `setup-apps.sh`, rebuilt by itself when the
source changes); `python run.py --dev` in `apps/edge-ai` uses the slower Vite dev server instead.

`./deploy/setup-apps.sh --check` reports what is installed. The service does not wait for a network,
so the Jetson boots straight into the dashboard with no internet and no LAN cable.

The dashboard is then at **http://127.0.0.1:8090/** and opens by itself after boot.
To run it by hand instead: `./start.sh`. Logs of each app: `logs/<app>.log`.
`sudo systemctl restart edgeai` restarts the dashboard; stopping it also stops every app it started.

Apps listed in `EDGEAI_PRELOAD` start at boot; the rest start when their card is opened. While an app
starts, the dashboard shows the YASH logo with a loading line; the faint **‹ Dashboard** button
(bottom-left) goes back. Inside every app the YASH logo (top-left) returns to that app's home.

## Self-repair, all apps at boot, no internet after setup

* **Download once:** `./deploy/setup-apps.sh` (with internet, once) installs every app **and** keeps
  an offline copy of every library in `deps/` (Python wheels of the exact working versions,
  Node packages as a snapshot). After that the platform never needs the internet — not even to repair.
* **All apps at boot:** `EDGEAI_PRELOAD="all"` (config.env, the default) starts every app in the
  background at power-on, one after the other; a card then opens at once.
* **Repairs itself:** every 15 s the launcher checks each app. If one crashed or does not answer, it
  reads the app's log, recognises the cause and fixes it with **no internet**, then starts it again:

  | Cause found in the log | What it does by itself |
  |---|---|
  | Python libraries missing / broken, wrong Python | reinstalls them from `deps/wheels/<app>` (rebuilds the venv if needed) |
  | Node packages missing / broken | restores `node_modules` from `deps/node/<app>.tgz` |
  | Arduino cannot be used (permission, unplugged, busy) | Predictive Maintenance restarts with its simulator |
  | Port busy | restarts on the next free port |
  | Disk full | shrinks the app logs |
  | anything else | restarts it; a second time, runs the full offline repair |

  EDGE AI's backend (port 5980) is a separate, hidden program from its page (port 8080): each is
  watched and restarted on its own, and the EDGE AI card only counts as running when both answer.
  An app that worked and then stops answering for 45 s is restarted.
  At most 4 repairs per app per hour (never a loop). The dashboard shows "Fixing itself…" meanwhile.
  Everything it did is in `logs/repair.log`. App logs are rotated at 10 MB.
* **By hand** (also offline): `./deploy/repair.sh` checks and fixes every app,
  `./deploy/repair.sh predictive_maintenance` one app. `EDGEAI_AUTOFIX="no"` turns self-repair off.
* Apps are started with pip, npm and model downloads set to offline, so they never try the internet.

## Windows

The platform also runs on Windows 10 / 11. Install **Python 3.12 64-bit** (tick *Add python.exe to
PATH*) and **Node.js 22 LTS**, then:

```bat
deploy\windows\setup-apps.bat     :: installs every app's libraries — the only step that needs internet
start.bat                         :: runs the dashboard now (close the window to stop everything)
deploy\windows\install.bat        :: optional: start hidden at every logon + full-screen Edge/Chrome kiosk
```

`deploy\windows\uninstall.bat` removes the logon start. `config.env` is read on Windows too (a Linux
path in it is simply ignored). Adaptive ports, the theme, the assistants and offline use work the same.
On Windows the apps run from `run.bat` (Hazard Zone, Predictive Maintenance, Drone Inspector) instead
of `run.sh` / `start.sh`, with no console window. The Arduino is found on its COM port automatically.
For the DJI Tello, join the drone's Wi-Fi and allow Python through Windows Firewall when Windows asks
(the Tello sends telemetry and video over UDP). The Linux service (`deploy/install.sh`, systemd) is
not used on Windows.

## Ports adapt by themselves

Each app has a preferred port (dashboard 8090, Digital Twin 3007, EDGE AI 8080 + backend 5980,
Hazard Zone 8765, Predictive Maintenance 5000, Drone Inspector 8000). If another program already
uses it, the app takes the next free port (up to 50 above), whether it is started from the dashboard
or by hand. The launcher checks that the program on a port really is the app before reusing it, the
dashboard always opens each app on the port it actually got, and the kiosk browser follows the
dashboard's port (`logs/dashboard.port`). Each app's port is in `logs/<app>.port`.

## Offline

Everything runs with no internet: fonts, maps, 3D models, Chart.js and the chat assistants are all
local. Only these need internet, and only if you use them:

| What | When |
|---|---|
| `deploy/setup-apps.sh` (pip / npm packages, MediaPipe) | once, at installation |
| EDGE AI live MQTT data | only if `MQTT_BROKER` is a public internet broker (default `broker.emqx.io`); set a local broker in `apps/edge-ai/backend/.env`. Without it the app shows its built-in simulated data |
| Drone Inspector `CLASSIFIER=clip` | download the CLIP model once with `apps/drone-inspector/scripts/setup_jetson.sh --clip`; it then loads from the local copy only. The default colour heuristic needs nothing |
| Drone Inspector `CLASSIFIER=vlm` | needs Ollama with a vision model pulled once (`ollama pull …`) |

The DJI Tello is reached over its own Wi-Fi (the Jetson joins the drone's network), not the internet.

## Theme

The sun/moon button on the dashboard sets light or dark for **every** app: an app is always opened
with `?theme=light|dark`. Inside an app its own toggle still works; going back to the dashboard and
opening the app again applies the dashboard's theme again. The Digital Twin globe keeps one look in
both themes.

## Chat assistants

All the assistants are **rule-based**: the question is matched to an intent with typo-tolerant
word matching and answered from the app's live data, with tables, small charts and buttons that
navigate or act. No API key and no internet — they work on the Jetson offline and
always give the same answer to the same question. One shared chat panel
(`shared/edgeai-assistant.js`) is used by the apps; `tools/sync-shared.sh` copies it into each app
(`--check` reports stale copies).

## Tech labels (for presenting)

Every app shows small ⓘ markers on its panels; clicking one names the algorithm or library behind
that part (Three.js, Isolation Forest, EfficientDet-Lite0, Pareto analysis …). The **Tech labels**
button in each app's header shows or hides them; add `?labels=off` to a URL to hide them.

## Architecture (for presenting)

Every app has an **Architecture** button in its header (the dashboard has one for the whole platform).
It opens a one-page flow chart: numbered boxes (hardware, software step, AI model, decision, action,
storage, screen), arrows saying what moves where, a dashed box for what runs on the Jetson, then
"How it works", "Why it matters" and key facts. Print saves it as a PDF. Each app's chart is in its own
`architecture.js`; the drawing code is in `shared/edgeai-assistant.js` (`EdgeAIArch`).

## Any screen size

No automatic scaling: every page is drawn at one fixed size that fits a 1366×768 monitor at 100 %.
On a bigger screen or TV use the browser's own **Ctrl +** / **Ctrl −** / **Ctrl 0**. The dashboard
opens each app in the whole browser tab on its own name (`digital-twin.localhost`,
`edge-ai.localhost`, … — all this same computer), so Chromium remembers a separate zoom for the
dashboard and for every app. Each app has a small **‹** button bottom-left that goes back to the
dashboard (it shows "Dashboard" when the mouse is over it).

## Tests

| App | Command |
|---|---|
| Digital Twin | `cd apps/digital-twin/backend && npm test` |
| EDGE AI | `cd apps/edge-ai/backend && venv/bin/python -m pytest -q tests` · `cd apps/edge-ai && npm test && npm run build` |
| Hazard Zone | `cd apps/hazard-zone && .venv/bin/python -m pytest -q tests` |
| Drone Inspector | `cd apps/drone-inspector && .venv/bin/python -m pytest -q` |

The dashboard background is `dashboard/background-light.jpg` / `background-dark.jpg` (replace them to
change it). If one is missing, the rendered room (`dashboard/bg-room-*.jpg`, from
`tools/render-bg/room.html` with `node tools/render-bg/render.js`) is shown instead.
