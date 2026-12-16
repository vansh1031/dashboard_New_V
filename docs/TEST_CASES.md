# Test cases

Every case below is automated: `node tools/e2e/run.js` (all apps) or `node tools/e2e/run.js hazard drone`
(some), with the launcher running. Results go to `tools/e2e/out/report.md`, screenshots to `tools/e2e/out/`.
The browser window is 1366×768 (a small monitor at 100 % zoom) unless the case says otherwise.
Each case leaves the data as it found it (test models, captures, reports, moved machines and zones are put back).

## Launcher and dashboard

| ID | What is checked |
|---|---|
| PL-1 | Launcher reports every app online |
| PL-2 | Dashboard shows six cards with status, logo, theme and refresh buttons |
| PL-3 | Theme button switches light/dark and is remembered |
| PL-4 | Refresh button re-checks the apps |
| PL-5 | Architecture pop-up on the dashboard |
| PL-6 | Ctrl + / Ctrl − / Ctrl 0 are left to the browser (not blocked) |
| PL-7-digital | Card opens digital_twin on its own host (own zoom) and "Dashboard" comes back |
| PL-7-edge | Card opens edge_ai on its own host (own zoom) and "Dashboard" comes back |
| PL-7-hazard | Card opens hazard_zone on its own host (own zoom) and "Dashboard" comes back |
| PL-7-oee | Card opens oee_agent on its own host (own zoom) and "Dashboard" comes back |
| PL-7-predictive | Card opens predictive_maintenance on its own host (own zoom) and "Dashboard" comes back |
| PL-7-drone | Card opens drone_inspector on its own host (own zoom) and "Dashboard" comes back |
| PL-8 | Dashboard at 1920×1080 and 1366×768: cards fit, no scroll |

## Digital Twin

| ID | What is checked |
|---|---|
| DT-C1 | Splash shows the app name and goes away |
| DT-C2 | Page fits 1366×768 sideways (no horizontal scroll) |
| DT-C3 | "Dashboard" button bottom-left, widens on hover, goes back to the dashboard |
| DT-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes |
| DT-C5 | Tech labels switch hides and shows the (i) markers |
| DT-C6 | Architecture pop-up opens, fits the screen and closes |
| DT-1 | Globe loads with country markers and the country bar |
| DT-2 | Clicking a country marker opens its map page (no Global View button) |
| DT-3 | Plant search, status filter chips and sort |
| DT-4 | Map colour modes, zoom buttons and Compare plants |
| DT-5 | Selecting a plant shows its panel; Overview / Alerts / Assets tabs |
| DT-6 | "Enter 3D Showroom" opens the factory: back button + factory name |
| DT-7 | Clicking a machine body does NOT select it |
| DT-8 | Clicking the name tag selects it: card with ≥5 live sensors |
| DT-9 | Sensor values update by themselves (simulator) |
| DT-10 | Picking another sensor in the list moves the gauge to it |
| DT-11 | Configure opens the configuration window and closes |
| DT-12 | Side card tabs: Info, Sensors, Parts, Events |
| DT-13 | Transform: size + / − and rotate change the machine |
| DT-14 | Clicking the empty floor closes the card |
| DT-15 | Dragging a machine moves it (and it is saved) |
| DT-16 | Dragging the empty floor turns the view, moves no machine |
| DT-17 | Assets list: a machine dragged onto the floor lands where it is dropped |
| DT-18 | 2D / 3D switch and camera tool buttons |
| DT-19 | Sensors list of every machine |
| DT-20 | Alerts list with counts |
| DT-21 | Reports: last 5 days, day by day and per machine |
| DT-22 | Data sources window |
| DT-23 | Roles window |
| DT-23b | Users window (list + new account form), Esc closes |
| DT-24 | Reports: hourly CSV download has 5 days of data |
| DT-25 | Analytics view: KPI cards and charts, no name tags in the small 3D view |
| DT-26 | Back button returns to the plant map; YASH logo goes to the globe |
| DT-27 | Light theme: globe, map page and showroom |

## EDGE AI

| ID | What is checked |
|---|---|
| EA-C1 | Splash shows the app name and goes away |
| EA-C2 | Page fits 1366×768 sideways (no horizontal scroll) |
| EA-C3 | "Dashboard" button bottom-left, widens on hover, goes back to the dashboard |
| EA-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes |
| EA-C5 | Tech labels switch hides and shows the (i) markers |
| EA-C6 | Architecture pop-up opens, fits the screen and closes |
| EA-1 | Live dashboard: health, status, temperature, acoustic, risk, RUL, AI status |
| EA-2 | Time range 1M / 5M / 1H / ALL changes the number of points |
| EA-3 | 3D machine: part names, auto-rotate and reset view |
| EA-4 | AI fault detection and machine control panels |
| EA-5 | Forecast charts and history charts have lines |
| EA-6 | Alerts: "open only" filter and Acknowledge |
| EA-7 | Demo mode: what-if panel, 3D, results all on one screen |
| EA-8 | Scenario "Bearing fault" → the AI names that fault |
| EA-9 | Scenario "Overheating" → the AI names that fault |
| EA-10 | Scenario "Imbalance" → the AI names that fault |
| EA-11 | Scenario "Misalignment" → the AI names that fault |
| EA-12 | Motor off → stopped; Healthy → normal again |
| EA-13 | A slider moves its value and the 3D colours; Reset brings simulated data back |
| EA-14 | Back to normal mode; light theme |

## Hazard Zone

| ID | What is checked |
|---|---|
| HZ-C1 | Splash shows the app name and goes away |
| HZ-C2 | Page fits 1366×768 sideways (no horizontal scroll) |
| HZ-C3 | "Dashboard" button bottom-left, widens on hover, goes back to the dashboard |
| HZ-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes |
| HZ-C5 | Tech labels switch hides and shows the (i) markers |
| HZ-C6 | Architecture pop-up opens, fits the screen and closes |
| HZ-1 | Live view: simulator picture runs, monitoring is on, detections listed |
| HZ-2 | Draw zone by tapping: each corner lands exactly where tapped |
| HZ-3 | Drag a corner to move it; Undo removes the last one |
| HZ-4 | Freehand: press and drag draws the outline, simplified on release |
| HZ-5 | Save arms the zone (toast, status "safe") |
| HZ-6 | Dragging the simulated worker into the zone stops the machine (alarm) |
| HZ-7 | Worker walks out → machine runs again |
| HZ-8 | Auto walk: worker resumes the patrol and passes through the zone |
| HZ-9 | Event log pop-up lists the alarms and closes |
| HZ-10 | Stop needs a second tap, then the picture shows OFF; Start resumes |
| HZ-11 | Settings drawer: sliders show their values, Cancel and Esc close it |
| HZ-12 | Sound and light/dark buttons |
| HZ-13 | Clear zone needs a second tap and disarms; zone put back |
| HZ-14 | Camera source with no camera: says so, falls back cleanly to simulator |

## Predictive Maintenance

| ID | What is checked |
|---|---|
| PM-C1 | Splash shows the app name and goes away |
| PM-C2 | Page fits 1366×768 sideways (no horizontal scroll) |
| PM-C3 | "Dashboard" button bottom-left, widens on hover, goes back to the dashboard |
| PM-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes |
| PM-C5 | Tech labels switch hides and shows the (i) markers |
| PM-C6 | Architecture pop-up opens, fits the screen and closes |
| PM-1 | Dashboard: health gauge, RUL, anomaly, model and live sensor cards |
| PM-2 | Trend chart follows the sensor picked in the list or by clicking a card |
| PM-3 | Recommendations and alerts lists fill and scroll inside their boxes |
| PM-4 | ML studio: dataset, algorithms, target and features are offered |
| PM-5 | Train a model → metrics, test chart, importance; listed as live |
| PM-6 | Live prediction tab: model running, predicted line drawn; Stop and Use again |
| PM-7 | Health tab: health trend, RUL, per-sensor scores; learn baseline |
| PM-8 | Maintenance done (with confirm) restarts the health trend |
| PM-9 | Settings: data source, port scan and the sensor limits table |
| PM-10 | Delete the test model from the list (with confirm) |
| PM-11 | Light theme on all tabs |
| PM-12 | Header stays on one line at 1280 px |

## Drone Inspector

| ID | What is checked |
|---|---|
| DR-C1 | Splash shows the app name and goes away |
| DR-C2 | Page fits 1366×768 sideways (no horizontal scroll) |
| DR-C3 | "Dashboard" button bottom-left, widens on hover, goes back to the dashboard |
| DR-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes |
| DR-C5 | Tech labels switch hides and shows the (i) markers |
| DR-C6 | Architecture pop-up opens, fits the screen and closes |
| DR-1 | Fly screen at 1366×768: camera, instruments, mini-map and log all visible |
| DR-2 | Connect to the simulator: link, battery and live picture |
| DR-3 | Take off shows the pre-flight checklist; Cancel keeps it on the ground |
| DR-4 | Take off for real → flying, altitude shown |
| DR-5 | Step size 100 then Forward moves the drone ~100 cm; turn 90° rotates it |
| DR-6 | Keyboard: R goes up, F comes down |
| DR-7 | Capture → photo analysed by the AI and listed in Findings |
| DR-8 | Finding detail opens with the photo and boxes; filter buttons work |
| DR-9 | Land |
| DR-10 | Plan: load the demo mission → waypoints on the map, estimate, validation |
| DR-11 | Add a waypoint, delete it again |
| DR-12 | Start mission: checklist, flies the waypoints, pause / resume, report written |
| DR-13 | Reports: the mission report is listed and opens |
| DR-14 | Setup: simulator/Tello mode, limits, AI table, people detection switch, recharge |
| DR-15 | Emergency stop needs a second tap |
| DR-16 | Disconnect; light theme |

## OEE Agent

| ID | What is checked |
|---|---|
| OE-C1 | Splash shows the app name and goes away |
| OE-C2 | Page fits 1366×768 sideways (no horizontal scroll) |
| OE-C3 | "Dashboard" button bottom-left, widens on hover, goes back to the dashboard |
| OE-C5 | Tech labels switch hides and shows the (i) markers |
| OE-C6 | Architecture pop-up opens, fits the screen and closes |
| OE-1 | Overview: OEE gauge, verdict, A×P×Q, at-a-glance cards |
| OE-2 | Line picker switches every number to the chosen line |
| OE-3 | Losses: drill-down and waterfall |
| OE-4 | What-if: presets and sliders change the projected OEE |
| OE-5 | Downtime & quality: Pareto, quality table, event log |
| OE-6 | e-ANDON: simulate a fault → new ticket, toast, badge |
| OE-7 | e-ANDON: assign a technician, step the ticket through its workflow, add a note |
| OE-8 | Copilot: suggestion chips answer and open the matching page |
| OE-9 | Copilot: typed question "what if we cut changeovers" → answer + What-if page |
| OE-10 | Light theme on each page |

## Checked by hand (cannot be automated here)

| ID | What is checked |
|---|---|
| M-1 | On the Jetson kiosk: Ctrl + in one app, open another app → it keeps its own zoom; reboot → zoom remembered |
| M-2 | After `git pull` + `sudo systemctl restart edgeai`: all six cards say Running within a minute |
| M-3 | Kill an app (`pkill -f hazard_server`): the launcher restarts it ("repaired and restarted") |
| M-4 | Power the Jetson off for a few hours: Digital Twin reports still show every day (gap filled) |
| M-5 | 45-inch TV at 1920×1080: text sharp, nothing blurred, cards readable from 3 m |
| M-6 | Hazard Zone with a real USB camera and the Arduino buzzer |
| M-7 | Drone Inspector with a real Tello on its Wi-Fi |
| M-8 | No network cable: every app still opens and works (offline) |
| M-9 | Jetson: first opening of a Digital Twin showroom after boot shows the machines within a few seconds |
