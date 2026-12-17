# Test report

Every app was driven in a real browser (Chromium, 1366×768, 100 % zoom) through every button, tab,
selection and form listed in [TEST_CASES.md](TEST_CASES.md). Each screen was also checked by eye from
screenshots: is it right, is it readable, does anything overlap or get cut off?
The unit tests of every app were run as well.

## What was found and changed

| # | App | Found | Changed to |
|---|---|---|---|
| 1 | All apps | Esc did not close the Ask-AI chat while the cursor was in its text box (the box swallowed every key) | Esc closes the chat from the text box, from inside the chat, or with nothing focused |
| 2 | Digital Twin | No pop-up window (Sensors, Alerts, Reports, Users, Roles, Data sources, Configure) closed with Esc; all other apps' pop-ups do | Esc closes the window on top, the same as its × button |
| 3 | Digital Twin | With no machine selected, the right panel was blank under "Component details"; the old hint said "select an asset in the scene", but selection is now by name tag | The panel says: click a machine's **name tag** in the 3D view to see its details, live sensors and events |
| 4 | Predictive Maintenance | The Ask-AI robot stood on top of the model library's **Use** and **Delete** buttons, so they could not be clicked | Pages that scroll (ML Studio, Live prediction, Health, Data source) have room at the end, so the last row scrolls clear of the robot |
| 5 | Drone, EDGE AI | Same risk on long pages (Plan, Findings, Reports, Setup; the EDGE AI dashboard) | Same room at the end of those pages |
| 6 | EDGE AI | Demo mode: the (i) markers of the right-hand column were cut in half at its edge | The column leaves room for them |
| 7 | Hazard Zone | "Stopped" and "Uptime" tiles cut their value off ("15m 3…") | After 10 minutes they show minutes only ("15m"); after an hour "1h 05m" |
| 8 | Drone | Not connected: the crosshair and ALT/SPD boxes were drawn across the "Drone not connected" message, which was off-centre | Until the drone is connected the camera shows only the centred message |
| 9 | OEE | A closed e-ANDON ticket's "Closed" badge was unreadable in dark mode (dark text on dark) | Readable light text |
| 10 | All apps | Some stylesheets and scripts had no version tag, and the shared chat script kept its old one, so the kiosk could keep showing an old copy after an update | Version tags added or raised |
| 11 | OEE | At 1366×768 the Overview, What-if and Downtime pages were 30–48 px taller than the screen (they scrolled) | On short screens the info footer is hidden and the spacing is a little tighter: those pages fit exactly; Losses and e-ANDON scroll by design (long lists) |
| 12 | EDGE AI | One TypeScript typing complaint in `SensorChart.tsx` (already there before; did not affect the app) | Fixed; type check is clean |

## Checked and kept as they are

- Launcher, dashboard cards, per-app zoom hosts, theme memory, architecture pop-ups, tech labels and splash screens: all correct.
- Digital Twin: globe, country map (search, filters, sort, colour modes, compare), plant panel, showroom, selection by name tag only,
  dragging machines, dropping new ones where released, transform, 2D/3D, sections, 5-day reports and the CSV download.
- EDGE AI: live cards, time ranges, 3D, forecasts, charts, alerts with acknowledgement (asks the operator's name), all demo scenarios.
- Hazard Zone: corners land exactly where tapped (0 px error), freehand outline, alarm and recovery, auto walk, stop/start, settings, log.
- Predictive Maintenance: live data, ML training (R² 0.99), live prediction, baseline, maintenance reset, data source.
- Drone: connect, checklist, take-off, moves of the chosen step and turn, capture analysed by the AI, mission with pause/resume and its report.
- OEE: lines, losses, what-if, downtime, the full e-ANDON workflow, Copilot answers that open the matching page.

## Notes (not changed)

- EDGE AI says "MQTT disconnected — STOP commands cannot be delivered" here because this test machine has no MQTT broker.
  Check on the Jetson that it shows connected.
- In the test browser (no graphics card) the first opening of a Digital Twin showroom froze the page for 10–90 s. A profile shows the time
  is spent in the software renderer (shader compilation, texture upload), not in the app's code (busiest function: 31 ms); the second
  opening takes 0.6 s. On the Jetson the GPU does this work: hand check M-9 times the first opening there.
- Things only a person can check (per-app zoom memory on the kiosk, a real camera, a real Tello, power-off gaps, the 45-inch TV) are listed
  at the end of TEST_CASES.md.

## Unit tests

| App | Result |
|---|---|
| Digital Twin (backend) | 14 passed |
| EDGE AI (frontend) | 4 passed |
| Hazard Zone | 4 passed |
| Drone Inspector | 9 passed |
| Predictive Maintenance | 4 passed |

## Browser test results

Full run 2026-12-16 18:10 UTC (141 passed; DT-6 timed out on the software renderer, see Notes), then Digital Twin re-run with the fixed wait: 34 / 34.
**Total: 142 / 142 passed.** After fixes 11 and 12, launcher, OEE and EDGE AI were run again: 48 / 48.

### platform

| ID | Test | Result | Note |
|---|---|---|---|
| PL-1 | Launcher reports every app online | ✅ pass | digital_twin, edge_ai, hazard_zone, oee_agent, predictive_maintenance, drone_inspector |
| PL-2 | Dashboard shows six cards with status, logo, theme and refresh buttons | ✅ pass |  |
| PL-3 | Theme button switches light/dark and is remembered | ✅ pass |  |
| PL-4 | Refresh button re-checks the apps | ✅ pass |  |
| PL-5 | Architecture pop-up on the dashboard | ✅ pass |  |
| PL-6 | Ctrl + / Ctrl − / Ctrl 0 are left to the browser (not blocked) | ✅ pass |  |
| PL-7-digital | Card opens digital_twin on its own host (own zoom) and "Dashboard" comes back | ✅ pass | opened in 1319 ms |
| PL-7-edge | Card opens edge_ai on its own host (own zoom) and "Dashboard" comes back | ✅ pass | opened in 1229 ms |
| PL-7-hazard | Card opens hazard_zone on its own host (own zoom) and "Dashboard" comes back | ✅ pass | opened in 231 ms |
| PL-7-oee | Card opens oee_agent on its own host (own zoom) and "Dashboard" comes back | ✅ pass | opened in 166 ms |
| PL-7-predictive | Card opens predictive_maintenance on its own host (own zoom) and "Dashboard" comes back | ✅ pass | opened in 313 ms |
| PL-7-drone | Card opens drone_inspector on its own host (own zoom) and "Dashboard" comes back | ✅ pass | opened in 219 ms |
| PL-8 | Dashboard at 1920×1080 and 1366×768: cards fit, no scroll | ✅ pass |  |

### digital_twin

| ID | Test | Result | Note |
|---|---|---|---|
| DT-C1 | Splash shows the app name and goes away | ✅ pass |  |
| DT-C2 | Page fits 1366×768 sideways (no horizontal scroll) | ✅ pass | page height 768 px |
| DT-C3 | "Dashboard" button bottom-left, widens on hover | ✅ pass |  |
| DT-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes | ✅ pass | "How is the UAE doing?" → "UAE has 3 plants with 14 machines.
Average OEE today: 86.6%. Active al…" |
| DT-C5 | Tech labels switch hides and shows the (i) markers | ✅ pass | 4 markers |
| DT-C6 | Architecture pop-up opens and closes | ✅ pass |  |
| DT-1 | Globe loads with country markers and the country bar | ✅ pass | India · Germany · USA · UAE |
| DT-2 | Clicking a country marker opens its map page (no Global View button) | ✅ pass | 4 plants listed |
| DT-3 | Plant search, status filter chips and sort | ✅ pass |  |
| DT-4 | Map colour modes, zoom buttons and Compare plants | ✅ pass |  |
| DT-5 | Selecting a plant shows its panel; Overview / Alerts / Assets tabs | ✅ pass |  |
| DT-6 | "Enter 3D Showroom" opens the factory: back button + factory name | ✅ pass | Alpha IoT Hub · Indore · machines on screen after 94.9 s (headless, no GPU) |
| DT-7 | Clicking a machine body does NOT select it | ✅ pass |  |
| DT-8 | Clicking the name tag selects it: card with ≥5 live sensors | ✅ pass | CNC Machine-02: 10 sensors |
| DT-9 | Sensor values update by themselves (simulator) | ✅ pass |  |
| DT-10 | Picking another sensor in the list moves the gauge to it | ✅ pass | Spindle Motor · Spindle Speed (rpm) |
| DT-11 | Configure opens the configuration window and closes | ✅ pass |  |
| DT-12 | Side card tabs: Info, Sensors, Parts, Events | ✅ pass | thresholds:652 sensors:666 events:5121 info:263 |
| DT-13 | Transform: size + / − and rotate change the machine | ✅ pass | 120% → 139% → 121% |
| DT-14 | Clicking the empty floor closes the card | ✅ pass |  |
| DT-15 | Dragging a machine moves it (and it is saved) | ✅ pass | (0,2) → (1.38,1.98) · put back |
| DT-16 | Dragging the empty floor turns the view, moves no machine | ✅ pass |  |
| DT-17 | Assets list: a machine dragged onto the floor lands where it is dropped | ✅ pass | CNC Machine-03 label at 639,305 for a drop at 640,420 · removed again |
| DT-18 | 2D / 3D switch and camera tool buttons | ✅ pass |  |
| DT-19 | Sensors list of every machine | ✅ pass | 36 elements · Sensors × ASSET SENSOR VALUE UPDATED CNC Machine-01 — CNC Machine Spindle Head · Spindle T |
| DT-20 | Alerts list with counts | ✅ pass | 4 elements · Alerts × CRITICAL 0 WARNING 4 INFO 0 ACTIVE TOTAL 4 SEVERITY ASSET MESSAGE STATUS RAISED  |
| DT-21 | Reports: last 5 days, day by day and per machine | ✅ pass | 10 elements · Reports × Last 5 days · Fri, Dec 11 – Wed, Dec 16 Simulated sensor data, one sample every  |
| DT-22 | Data sources window | ✅ pass | 5 elements · Data Sources × No external data sources linked yet — set one via a component's Configure p |
| DT-23 | Roles window | ✅ pass | 20 elements · Roles × admin — manage users, upload/edit the asset library, edit component spec sheets, c |
| DT-23b | Users window (list + new account form), Esc closes | ✅ pass | 18 elements · Manage users × admin ADMIN × NEW ACCOUNT Role: user Role: admin Create user |
| DT-24 | Reports: hourly CSV download has 5 days of data | ✅ pass | 4357 lines, 2026-12-11 → 2026-12-16 |
| DT-25 | Analytics view: KPI cards and charts, no name tags in the small 3D view | ✅ pass | OEE 59% |
| DT-26 | Back button returns to the plant map; YASH logo goes to the globe | ✅ pass |  |
| DT-27 | Light theme: globe, map page and showroom | ✅ pass |  |


### edge_ai

| ID | Test | Result | Note |
|---|---|---|---|
| EA-C1 | Splash shows the app name and goes away | ✅ pass |  |
| EA-C2 | Page fits 1366×768 sideways (no horizontal scroll) | ✅ pass | page height 2331 px |
| EA-C3 | "Dashboard" button bottom-left, widens on hover | ✅ pass |  |
| EA-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes | ✅ pass | "How is the machine?" → "The machine is NORMAL: health 85 %, failure risk 15 %, about 525 h of …" |
| EA-C5 | Tech labels switch hides and shows the (i) markers | ✅ pass | 9 markers |
| EA-C6 | Architecture pop-up opens and closes | ✅ pass |  |
| EA-1 | Live dashboard: health, status, temperature, acoustic, risk, RUL, AI status | ✅ pass | HEALTH SCORE 85% Operating normally MACHINE STATUS Normal Operating normally TEMPERATURE 28.2°C Operating norm |
| EA-2 | Time range 1M / 5M / 1H / ALL changes the number of points | ✅ pass | 1m:30 points · 5m:148 points · 1h:1000 points · all:1000 points |
| EA-3 | 3D machine: part names, auto-rotate and reset view | ✅ pass | labels: i NORMAL No fault detected Part names Auto-rotate Reset view Drag to rotate · sc |
| EA-4 | AI fault detection and machine control panels | ✅ pass | AI Fault Detection No Fault Detected System operating normal / Machine Control No STOP active No command sent since backend start MQT |
| EA-5 | Forecast charts and history charts have lines | ✅ pass | 14 chart lines |
| EA-6 | Alerts: "open only" filter and Acknowledge | ✅ pass | 49 open → 48 |
| EA-7 | Demo mode: what-if panel, 3D, results all on one screen | ✅ pass |  |
| EA-8 | Scenario "Bearing fault" → the AI names that fault | ✅ pass | AI Fault Detection ⚙️ Bearing Fault Fault detected by AI model Model Confidence 100% Beari |
| EA-9 | Scenario "Overheating" → the AI names that fault | ✅ pass | AI Fault Detection 🌡️ Overheating Detected by threshold rule (no training data for this f |
| EA-10 | Scenario "Imbalance" → the AI names that fault | ✅ pass | AI Fault Detection ⚖️ Imbalance Fault detected by AI model Model Confidence 99% Rotational |
| EA-11 | Scenario "Misalignment" → the AI names that fault | ✅ pass | AI Fault Detection ↔️ Misalignment Fault detected by AI model Model Confidence 74% Shaft m |
| EA-12 | Motor off → stopped; Healthy → normal again | ✅ pass | motor off: HEALTH SCORE 58% Operating normally MACHINE STATUS Normal Operating no |
| EA-13 | A slider moves its value and the 3D colours; Reset brings simulated data back | ✅ pass | TEMPERATURE 81.0°C |
| EA-14 | Back to normal mode; light theme | ✅ pass |  |

### hazard

| ID | Test | Result | Note |
|---|---|---|---|
| HZ-C1 | Splash shows the app name and goes away | ✅ pass |  |
| HZ-C2 | Page fits 1366×768 sideways (no horizontal scroll) | ✅ pass | page height 768 px |
| HZ-C3 | "Dashboard" button bottom-left, widens on hover | ✅ pass |  |
| HZ-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes | ✅ pass | "Is the zone safe?" → "The danger zone is armed (6 points).
To draw one: press Draw zone unde…" |
| HZ-C5 | Tech labels switch hides and shows the (i) markers | ✅ pass | 5 markers |
| HZ-C6 | Architecture pop-up opens and closes | ✅ pass |  |
| HZ-1 | Live view: simulator picture runs, monitoring is on, detections listed | ✅ pass | 1280×720 · 28 fps · status alarm · zone 6 points |
| HZ-2 | Draw zone by tapping: each corner lands exactly where tapped | ✅ pass | max error 0.0 px |
| HZ-3 | Drag a corner to move it; Undo removes the last one | ✅ pass |  |
| HZ-4 | Freehand: press and drag draws the outline, simplified on release | ✅ pass | 38 points while drawing → 21 after simplifying |
| HZ-5 | Save arms the zone (toast, status "safe") | ✅ pass | 21 points armed |
| HZ-6 | Dragging the simulated worker into the zone stops the machine (alarm) | ✅ pass | Machine stopped · Detected: Body |
| HZ-7 | Worker walks out → machine runs again | ✅ pass |  |
| HZ-8 | Auto walk: worker resumes the patrol and passes through the zone | ✅ pass |  |
| HZ-9 | Event log pop-up lists the alarms and closes | ✅ pass | 57 entries |
| HZ-10 | Stop needs a second tap, then the picture shows OFF; Start resumes | ✅ pass |  |
| HZ-11 | Settings drawer: sliders show their values, Cancel and Esc close it | ✅ pass | hand confidence 0.60 → 0.45 (cancelled) |
| HZ-12 | Sound and light/dark buttons | ✅ pass |  |
| HZ-13 | Clear zone needs a second tap and disarms; zone put back | ✅ pass |  |
| HZ-14 | Camera source with no camera: says so, falls back cleanly to simulator | ✅ pass | camera: status camera_error, tag "SIMULATOR" after return |

### predictive

| ID | Test | Result | Note |
|---|---|---|---|
| PM-C1 | Splash shows the app name and goes away | ✅ pass |  |
| PM-C2 | Page fits 1366×768 sideways (no horizontal scroll) | ✅ pass | page height 794 px |
| PM-C3 | "Dashboard" button bottom-left, widens on hover | ✅ pass |  |
| PM-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes | ✅ pass | "How is the machine?" → "Health index 24.08/100 CRITICAL
Remaining useful life: below the failu…" |
| PM-C5 | Tech labels switch hides and shows the (i) markers | ✅ pass | 8 markers |
| PM-C6 | Architecture pop-up opens and closes | ✅ pass |  |
| PM-1 | Dashboard: health gauge, RUL, anomaly, model and live sensor cards | ✅ pass | simulated data · wear 118% · health 22 · RUL 0 · 80.4 / 1.748 / 3.70 / 11.24 / 1116 |
| PM-2 | Trend chart follows the sensor picked in the list or by clicking a card | ✅ pass |  |
| PM-3 | Recommendations and alerts lists fill and scroll inside their boxes | ✅ pass | 4 recommendations, 7 alerts, page 794 px tall |
| PM-4 | ML studio: dataset, algorithms, target and features are offered | ✅ pass | Linear Regression, Ridge Regression, Random Forest, Extra Trees, Gradient Boosting, Support Vector Regression (RBF), K-Nearest Neighbours, Neural Network (MLP) |
| PM-5 | Train a model → metrics, test chart, importance; listed as live | ✅ pass | Trained in 3.95s and activated for live prediction. · R² 0.996 |
| PM-6 | Live prediction tab: model running, predicted line drawn; Stop and Use again | ✅ pass | predicted 83.430 °C |
| PM-7 | Health tab: health trend, RUL, per-sensor scores; learn baseline | ✅ pass | RUL 0 · Learned from 300 samples at 2026-12-16 18:09:23. Isolation Forest is scoring every new sample. |
| PM-8 | Maintenance done (with confirm) restarts the health trend | ✅ pass | health after reset: {"anomaly":{"is_anomaly":true,"score":-0.0717,"severity":0.4 |
| PM-9 | Settings: data source, port scan and the sensor limits table | ✅ pass | sources: serial, simulator · status: SourcesimulatorConnectedyes
    PortsimulatedSamples receive |
| PM-10 | Delete the test model from the list (with confirm) | ✅ pass |  |
| PM-11 | Light theme on all tabs | ✅ pass |  |
| PM-12 | Header stays on one line at 1280 px | ✅ pass | header 58 px |

### drone

| ID | Test | Result | Note |
|---|---|---|---|
| DR-C1 | Splash shows the app name and goes away | ✅ pass |  |
| DR-C2 | Page fits 1366×768 sideways (no horizontal scroll) | ✅ pass | page height 768 px |
| DR-C3 | "Dashboard" button bottom-left, widens on hover | ✅ pass |  |
| DR-C4 | Ask-AI robot opens the chat, answers a suggestion, Esc closes | ✅ pass | "Drone status" → "The drone is not connected (mode: Simulator). Press Connect on the Fly…" |
| DR-C5 | Tech labels switch hides and shows the (i) markers | ✅ pass | 7 markers |
| DR-C6 | Architecture pop-up opens and closes | ✅ pass |  |
| DR-1 | Fly screen at 1366×768: camera, instruments, mini-map and log all visible | ✅ pass | camera 619×464 |
| DR-2 | Connect to the simulator: link, battery and live picture | ✅ pass | connected · battery 100% · 1 fps |
| DR-3 | Take off shows the pre-flight checklist; Cancel keeps it on the ground | ✅ pass | 7 checks: ok, ok, ok, ok, ok, ok, ok |
| DR-4 | Take off for real → flying, altitude shown | ✅ pass | altitude 52 |
| DR-5 | Step size 100 then Forward moves the drone ~100 cm; turn 90° rotates it | ✅ pass | moved 100 cm, yaw 0° → 90° |
| DR-6 | Keyboard: R goes up, F comes down | ✅ pass |  |
| DR-7 | Capture → photo analysed by the AI and listed in Findings | ✅ pass | ok: normal |
| DR-8 | Finding detail opens with the photo and boxes; filter buttons work | ✅ pass | All:1 Critical:0 Warning:0 OK:1 Review:0 |
| DR-9 | Land | ✅ pass |  |
| DR-10 | Plan: load the demo mission → waypoints on the map, estimate, validation | ✅ pass | 1 waypoints · Waypoints1Distance2.0 mFlight time0:22 minBattery use~6%i · ✓ Plan is inside the geofence and height limits. |
| DR-11 | Add a waypoint, delete it again | ✅ pass |  |
| DR-12 | Start mission: checklist, flies the waypoints, pause / resume, report written | ✅ pass | paused state "paused", finished "completed" |
| DR-13 | Reports: the mission report is listed and opens | ✅ pass | 1 reports |
| DR-14 | Setup: simulator/Tello mode, limits, AI table, people detection switch, recharge | ✅ pass | limits 22 elements, AI table 3 rows |
| DR-15 | Emergency stop needs a second tap | ✅ pass |  |
| DR-16 | Disconnect; light theme | ✅ pass |  |

### oee

| ID | Test | Result | Note |
|---|---|---|---|
| OE-C1 | Splash shows the app name and goes away | ✅ pass |  |
| OE-C2 | Page fits 1366×768 sideways (no horizontal scroll) | ✅ pass | page height 816 px |
| OE-C3 | "Dashboard" button bottom-left, widens on hover | ✅ pass |  |
| OE-C5 | Tech labels switch hides and shows the (i) markers | ✅ pass | 8 markers |
| OE-C6 | Architecture pop-up opens and closes | ✅ pass |  |
| OE-1 | Overview: OEE gauge, verdict, A×P×Q, at-a-glance cards | ✅ pass | Critical — Needs attention now · AVAILABILITY 68.9% Planned time 450 min Downtime 140 min Run time 310 min PERFOR |
| OE-2 | Line picker switches every number to the chosen line | ✅ pass | 3 lines |
| OE-3 | Losses: drill-down and waterfall | ✅ pass |  |
| OE-4 | What-if: presets and sliders change the projected OEE | ✅ pass | 4 presets · projected OEE 48.0% → 91.1% (preset) → 92.1% (slider) |
| OE-5 | Downtime & quality: Pareto, quality table, event log | ✅ pass |  |
| OE-6 | e-ANDON: simulate a fault → new ticket, toast, badge | ✅ pass | ⚠e-ANDON auto-raised · High · IMM-540 Molder |
| OE-7 | e-ANDON: assign a technician, step the ticket through its workflow, add a note | ✅ pass | AND-2026-0006: Raised → Acknowledged → In Progress → On Hold → In Progress → Resolved → Closed |
| OE-8 | Copilot: suggestion chips answer and open the matching page | ✅ pass | "Why is OEE low on this line?" |
| OE-9 | Copilot: typed question "what if we cut changeovers" → answer + What-if page | ✅ pass | page whatif · "Changeover overrun cost 45 min — 32% of this shift's downtime (Availab…" |
| OE-10 | Light theme on each page | ✅ pass |  |

