# Physical AI Drone Inspector
**Jetson AGX Orin + DJI Tello**: a web app that flies a drone to machines in a room, photographs each one, and classifies faults with on-device AI.

```
 Browser (laptop / tablet / phone)
        │  HTTP :8000  (dashboard, MJPEG video, WebSocket events)
        ▼
 ┌─────────────── Jetson AGX Orin ───────────────┐
 │  FastAPI server (app/main.py)                  │
 │   ├─ MissionRunner   waypoints → capture        │
 │   ├─ FlightController room coords → Tello cmds  │
 │   ├─ ClassifierChain  VLM / CLIP / heuristic    │  ← GPU
 │   └─ CaptureStore     data/captures/*.jpg+json  │
 └───────────┬────────────────────────────────────┘
             │ Wi-Fi (Jetson joins TELLO-XXXXXX)
             │ UDP 8889 commands · 8890 state · 11111 H.264 video
             ▼
        DJI Tello
```

## 1. Quick start (simulator, no drone needed)
```bash
pip install -r requirements.txt
./run.sh                    # → http://localhost:8000
```
Click **Connect drone**, then **▶ Start mission**. The simulator renders a small factory with four machines:
a rusty pump, a motor with an oil leak, an overheating electrical panel and a healthy compressor.
Use it to build and rehearse the demo before you fly.

## 2. Jetson AGX Orin setup
```bash
git clone <this folder> ~/drone-inspector && cd ~/drone-inspector
bash scripts/setup_jetson.sh            # core
bash scripts/setup_jetson.sh --clip     # + CLIP (needs NVIDIA's Jetson PyTorch wheel first)
bash scripts/setup_jetson.sh --vlm      # + Ollama with qwen2.5vl:3b
```
Set the Orin to max performance for the demo: `sudo nvpmodel -m 0 && sudo jetson_clocks`.

### Networking (the important part)
The Tello acts as its own Wi-Fi access point (`TELLO-XXXXXX`, drone at `192.168.10.1`). The Jetson's
Wi-Fi must join it, so **the browser has to reach the Jetson over a different interface**:

| Jetson interface | Connects to |
|---|---|
| Built-in Wi-Fi | Tello AP |
| Ethernet (or USB Wi-Fi dongle) | Your LAN / laptop → open `http://<jetson-ethernet-ip>:8000` |

```bash
nmcli dev wifi list                                # find TELLO-XXXXXX and the wifi interface name
nmcli dev wifi connect TELLO-XXXXXX ifname <wifi-iface>
nmcli con modify TELLO-XXXXXX ipv4.never-default yes   # keep internet/default route on Ethernet
ping 192.168.10.1
```
For a self-contained demo, connect a laptop to the Orin with a single Ethernet cable, or make the Orin's
Ethernet a DHCP-sharing hotspot.
*(A Tello EDU can instead join your router (`ap <ssid> <pass>` SDK command). Then set `TELLO_HOST` to its IP.)*

### Run with the real drone
```bash
cp .env.example .env     # DRONE_MODE=tello, CLASSIFIER=vlm,clip, tighter safety limits
./run.sh
```
To autostart on boot, use `scripts/drone-inspector.service` (instructions inside the file).

## 3. Coordinates and missions
The Tello has **no GPS**. Positions are in **cm relative to the take-off point**, dead-reckoned from the
commands sent, and held by the drone's downward optical-flow camera.

* `x` = forward (the way the drone faces at take-off), `y` = left, `z` = height
* `yaw` = direction the **camera** should face at that waypoint, degrees clockwise (0 = forward, 90 = right, 270 = left)

```json
{ "name": "Line 1", "speed": 30, "return_home": true,
  "waypoints": [ {"name": "Pump P-101", "x": 150, "y": 0, "z": 100, "yaw": 0, "photos": 2, "settle": 2.5} ] }
```
Missions live in `missions/*.json`. You can edit them in the dashboard and use **Save as…**.

**Easiest way to plan for a real room:** fly manually (W/A/S/D, R/F, Q/E keys) until a machine is framed,
then click **+ Current position**. Repeat for each machine, then save.

Accuracy tips: use a bright room and a textured floor (plain glossy floors make the Tello drift, so
put down a patterned mat or tape), keep the flights short (under about 4 m), and always take off from the same marked spot facing the same way.

## 4. AI classification
Set `CLASSIFIER` to a comma-separated fallback chain. If a backend fails, the next one is used.

| Backend | What it is | Speed on Orin | Notes |
|---|---|---|---|
| `vlm` | Ollama vision-language model (`qwen2.5vl:3b` default; `gemma3:4b`, `llava` also work) | ~2-8 s | Gives a label **plus a written inspection note**. Most impressive for a Physical AI demo |
| `clip` | Zero-shot CLIP on GPU (FP16) | ~20-50 ms | No training needed. Labels come from prompts |
| `heuristic` | OpenCV colour rules | <5 ms | For the simulator and as a last-resort fallback |

Issue categories, severities, prompts and recommended actions are defined in `config/issue_labels.json`.
Edit that file to fit your equipment, e.g. add `"gauge_red": "a photo of a pressure gauge needle in the red zone"`.
Classification runs in a background queue, so the drone keeps flying while images are analysed.

**Next step for production accuracy:** collect images with this app (they are saved under `data/captures/`),
label them, fine-tune a YOLOv8/RT-DETR model, export it to TensorRT, and add it as a backend in
`app/classifier.py`. It needs only a `classify(bgr) -> dict` method.

## 5. Safety
* Take-off is refused below `MIN_BATTERY` (25%). Below `LAND_BATTERY` (12%) mid-mission, the drone skips the remaining waypoints and returns.
* Every waypoint is checked against the geofence (`GEOFENCE_CM`) and the altitude limits *before* take-off.
* **Abort** finishes the current move, then lands in place. **EMERGENCY** cuts the motors immediately and **the drone falls**.
* Moves are never retried automatically (`retry_count=1`), so a lost reply can't cause a doubled move.
* If a mission errors, the drone tries to land automatically.
* A keep-alive is sent while hovering, so the Tello's 15-second auto-land doesn't trigger.
* Fly indoors with prop guards on, keep people out of the flight area and keep a hand near the **EMERGENCY** button.

## 6. API
| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Dashboard |
| GET | `/video_feed` | MJPEG live video |
| WS | `/ws` | telemetry (1 Hz), log, mission, capture, classification events |
| GET | `/api/status` | full status |
| POST | `/api/connect` | connect to drone |
| POST | `/api/command` | `{"action": takeoff\|land\|home\|emergency\|forward\|back\|left\|right\|up\|down\|cw\|ccw\|set_origin, "value": cm or deg}` |
| POST | `/api/capture` | capture + classify now |
| POST | `/api/mission/start` · `/api/mission/abort` | run / stop a mission (body = mission JSON) |
| GET/POST | `/api/missions[/{name}]` | list / load / save missions |
| GET/DELETE | `/api/captures` | results |
| POST | `/api/classify` | classify an uploaded photo (multipart `file`) |

## 7. Troubleshooting
| Symptom | Fix |
|---|---|
| `Cannot reach Tello` | Check that the Jetson is joined to the `TELLO-…` Wi-Fi and `ping 192.168.10.1` works. Power-cycle the drone |
| Video stays "Waiting for video…" | Open UDP 11111 in the firewall. Only one program can use the Tello at a time (close the Tello app) |
| Video colours swapped (people look blue) | `TELLO_FRAME_RGB=false` |
| `go` command error / `out of range` | Each move must be at least 20 cm on some axis. The Tello also refuses `go` when its downward sensor loses tracking (poor light or a blank floor) |
| Drone lands by itself | Low battery, overheating (the Tello gets hot sitting idle with motors off; keep idle time short), or lost Wi-Fi |
| `clip` falls back to heuristic | The log shows why. Usually PyTorch without CUDA, or `transformers` isn't installed |
| `vlm` slow on first image | The model loads into memory on first use. Send one image with "Classify photo" before the demo starts |

## Project layout
```
app/
  main.py         FastAPI server, video hub, event bus, endpoints
  drone.py        TelloDrone (djitellopy) + MockDrone simulator
  flight.py       room-coordinate navigation, pose tracking, limits
  mission.py      mission validation + runner + classification queue
  classifier.py   vlm / clip / heuristic backends
  store.py        capture storage
  static/         dashboard (HTML/CSS/JS, no build step)
config/issue_labels.json   fault categories and prompts
missions/                  saved missions
scripts/                   Jetson setup + systemd unit
```
