"""FastAPI web server: REST API + WebSocket events + MJPEG live video + dashboard."""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .classifier import ClassifierChain
from .config import save_runtime, settings
from .drone import DroneError, MockDrone, TelloDrone, create_drone
from .flight import FlightController
from .mission import MissionRunner, validate_mission
from .safety_vision import PersonWatch
from .store import CaptureStore

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
log = logging.getLogger("app")
STATIC = Path(__file__).parent / "static"


# ---------------------------------------------------------------------------
class EventBus:
    """Thread-safe fan-out of JSON events to all connected browsers."""

    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.queue: asyncio.Queue | None = None
        self.history: list[dict] = []

    def emit(self, msg: dict) -> None:
        msg.setdefault("ts", time.time())
        if msg.get("type") == "log":
            self.history = (self.history + [msg])[-100:]
        if self.loop and self.queue:
            self.loop.call_soon_threadsafe(self.queue.put_nowait, msg)

    async def pump(self) -> None:
        while True:
            msg = await self.queue.get()
            data = json.dumps(msg, default=str)
            for ws in list(self.clients):
                try:
                    await ws.send_text(data)
                except Exception:
                    self.clients.discard(ws)


class FrameHub:
    """Grabs frames from the drone in the background and keeps the latest frame + JPEG."""

    def __init__(self, get_drone) -> None:
        self.get_drone = get_drone
        self.jpeg: bytes | None = None
        self.frame = None
        self.seq = 0
        self.fps = 0.0
        self.last_frame_ts = 0.0
        threading.Thread(target=self._loop, daemon=True).start()

    def _placeholder(self, text: str, sub: str = "") -> bytes:
        img = np.full((360, 480, 3), 24, np.uint8)

        def centred(t: str, y: int, scale: float, colour, thick: int) -> None:
            (w, _), _ = cv2.getTextSize(t, cv2.FONT_HERSHEY_SIMPLEX, scale, thick)
            cv2.putText(img, t, ((480 - w) // 2, y), cv2.FONT_HERSHEY_SIMPLEX, scale, colour, thick, cv2.LINE_AA)

        centred(text, 175, 0.8, (210, 210, 210), 2)
        if sub:
            centred(sub, 210, 0.5, (150, 150, 150), 1)
        return cv2.imencode(".jpg", img)[1].tobytes()

    def _loop(self) -> None:
        idle = self._placeholder("Drone not connected", "Press Connect to start the video")
        waiting = self._placeholder("Waiting for video...", "Tello video: UDP port 11111")
        period = 1.0 / settings.video_fps
        n, t_fps = 0, time.time()
        while True:
            t0 = time.time()
            drone = self.get_drone()
            try:
                frame = drone.get_frame() if drone.connected else None
            except Exception:
                frame = None
            if frame is not None:
                ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, settings.jpeg_quality])
                if ok:
                    self.frame, self.jpeg = frame, buf.tobytes()
                    self.last_frame_ts = t0
                    n += 1
            else:
                self.frame = None
                self.jpeg = idle if not drone.connected else waiting
            if t0 - t_fps >= 2:
                self.fps, n, t_fps = n / (t0 - t_fps), 0, t0
            self.seq += 1
            time.sleep(max(0.0, period - (time.time() - t0)))


bus = EventBus()


def ui_log(msg: str, level: str = "info") -> None:
    getattr(log, "warning" if level == "warning" else "error" if level == "error" else "info")(msg)
    bus.emit({"type": "log", "level": level, "msg": msg})


drone = create_drone()
flight = FlightController(drone, ui_log)
store = CaptureStore(settings.data_dir)
classifier: ClassifierChain | None = None
runner: MissionRunner | None = None
frames: FrameHub | None = None
people: PersonWatch | None = None
_warned: set[str] = set()


def mode_name() -> str:
    return "simulator" if drone.is_mock else "tello"


def status_payload() -> dict:
    tel = {}
    if drone.connected:
        try:
            tel = drone.telemetry()
        except Exception:
            tel = {}
    return {
        "mode": mode_name(),
        "connected": drone.connected,
        "flying": drone.flying,
        "busy": flight.busy.locked(),
        "pose": flight.pose.dict(),
        "telemetry": tel,
        "video": {"fps": round(frames.fps, 1) if frames else 0,
                  "age_s": round(time.time() - frames.last_frame_ts, 1) if frames and frames.last_frame_ts else None},
        "mission": runner.status() if runner else {},
        "classifier": classifier.active if classifier else None,
        "classifiers": [c.name for c in classifier.chain] if classifier else [],
        "people": people.status() if people else {"available": False},
        "limits": {"geofence_cm": settings.geofence_cm, "min_alt": settings.min_altitude_cm,
                   "max_alt": settings.max_altitude_cm, "min_battery": settings.min_battery,
                   "land_battery": settings.land_battery, "max_temp": settings.max_temp_c,
                   "max_step": settings.max_step_cm, "default_speed": settings.default_speed},
        "tello_host": settings.tello_host,
    }


def failsafe_tick(st: dict) -> None:
    """Battery / temperature watchdog for manual flight (missions handle low battery themselves)."""
    t = st.get("telemetry") or {}
    b, temp = t.get("battery"), t.get("temperature")
    mission_on = runner is not None and runner.running
    if drone.flying and b is not None and b <= settings.land_battery and not mission_on:
        if "autoland" not in _warned and flight.busy.acquire(blocking=False):
            _warned.add("autoland")
            ui_log(f"Battery {b}% - automatic landing (failsafe)", "error")

            def _land():
                try:
                    flight.land()
                except Exception as e:
                    ui_log(f"Failsafe landing failed: {e} - land manually!", "error")
                finally:
                    flight.busy.release()
            threading.Thread(target=_land, daemon=True).start()
    if not drone.flying:
        _warned.discard("autoland")
    if temp is not None and temp >= settings.max_temp_c:
        if "temp" not in _warned:
            _warned.add("temp")
            ui_log(f"Drone temperature {temp} °C - land and let it cool down", "warning")
    elif temp is not None and temp < settings.max_temp_c - 5:
        _warned.discard("temp")


async def telemetry_loop() -> None:
    while True:
        await asyncio.sleep(1.0)
        try:
            st = await asyncio.to_thread(status_payload)
            failsafe_tick(st)
            bus.emit({"type": "telemetry", **st})
        except Exception as e:  # never let the loop die
            log.warning("telemetry loop: %s", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global classifier, runner, frames, people
    bus.loop = asyncio.get_running_loop()
    bus.queue = asyncio.Queue()
    pump = asyncio.create_task(bus.pump())
    log.info("Loading classifier chain: %s", settings.classifier)
    classifier = await asyncio.to_thread(ClassifierChain, settings.classifier)
    runner = MissionRunner(flight, classifier, store, bus.emit, ui_log)
    frames = FrameHub(lambda: drone)
    people = await asyncio.to_thread(PersonWatch, lambda: frames.frame, bus.emit)
    tele = asyncio.create_task(telemetry_loop())
    ui_log(f"Server ready - drone mode '{mode_name()}', classifier '{classifier.active}'")
    yield
    pump.cancel()
    tele.cancel()
    if drone.flying:
        try:
            drone.land()
        except Exception:
            pass
    drone.disconnect()


app = FastAPI(title="Drone Inspector", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC), name="static")
app.mount("/captures", StaticFiles(directory=store.dir), name="captures")


# ---------------------------------------------------------------------------
@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/report/{mid}")
async def report_page(mid: str):
    return FileResponse(STATIC / "report.html", headers={"Cache-Control": "no-cache"})


@app.get("/favicon.ico")
async def favicon():
    return RedirectResponse("/static/img/yash-logo.svg")


@app.get("/video_feed")
async def video_feed():
    async def gen():
        last = -1
        while True:
            if frames and frames.seq != last and frames.jpeg:
                last = frames.seq
                yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + frames.jpeg + b"\r\n"
            await asyncio.sleep(1.0 / settings.video_fps)

    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.get("/api/snapshot.jpg")
async def snapshot():
    """Single current frame (used by the UI when MJPEG is paused)."""
    from fastapi import Response
    return Response(frames.jpeg if frames and frames.jpeg else b"", media_type="image/jpeg")


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    await websocket.accept()
    bus.clients.add(websocket)
    st = await asyncio.to_thread(status_payload)
    await websocket.send_text(json.dumps({"type": "hello", "logs": bus.history, **st}, default=str))
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        bus.clients.discard(websocket)
    except Exception:
        bus.clients.discard(websocket)


@app.get("/api/status")
async def api_status():
    return await asyncio.to_thread(status_payload)


@app.post("/api/connect")
async def api_connect():
    if drone.connected:
        return {"ok": True, "msg": "already connected"}
    try:
        await asyncio.to_thread(drone.connect)
    except Exception as e:
        ui_log(f"Connect failed: {e}", "error")
        raise HTTPException(502, str(e))
    ui_log("Drone connected" + (" (simulator)" if drone.is_mock else f" - DJI Tello at {settings.tello_host}"))
    return {"ok": True}


@app.post("/api/disconnect")
async def api_disconnect():
    if drone.flying:
        raise HTTPException(409, "land first - the drone is flying")
    await asyncio.to_thread(drone.disconnect)
    ui_log("Drone disconnected")
    return {"ok": True}


class ModeBody(BaseModel):
    mode: str


@app.post("/api/mode")
async def api_mode(b: ModeBody):
    """Switch between the simulator and the real DJI Tello (only on the ground)."""
    global drone
    want = {"mock": "mock", "simulator": "mock", "sim": "mock", "tello": "tello"}.get(b.mode.lower())
    if not want:
        raise HTTPException(400, "mode must be 'simulator' or 'tello'")
    if drone.flying or (runner and runner.running):
        raise HTTPException(409, "land the drone before switching mode")
    if (want == "mock") == drone.is_mock:
        return {"ok": True, "mode": mode_name()}
    try:
        new = await asyncio.to_thread(MockDrone if want == "mock" else TelloDrone)
    except Exception as e:  # e.g. djitellopy not installed
        raise HTTPException(500, f"cannot create {want} driver: {e}")
    old = drone
    drone = new
    flight.drone = new
    flight.reset_origin()
    settings.drone_mode = want
    save_runtime(drone_mode=want)
    await asyncio.to_thread(old.disconnect)
    ui_log(f"Mode switched to {'simulator' if want == 'mock' else 'DJI Tello'}")
    return {"ok": True, "mode": mode_name()}


class Command(BaseModel):
    action: str
    value: float | None = None
    speed: int | None = None


JOG = {  # action -> (forward, left, up) multipliers
    "forward": (1, 0, 0), "back": (-1, 0, 0), "left": (0, 1, 0),
    "right": (0, -1, 0), "up": (0, 0, 1), "down": (0, 0, -1),
}


def _do_command(c: Command) -> None:
    if c.action == "emergency":  # never blocked by anything
        flight.emergency()
        if runner:
            runner.abort()
        return
    if not drone.connected:
        raise DroneError("drone not connected")
    if c.action == "hover":  # never blocked either: holds position, pauses a mission
        if runner and runner.running:
            runner.pause()
        flight.hover()
        return
    if c.action == "land" and runner and runner.running:
        runner.abort()
        return
    if not flight.busy.acquire(blocking=False):
        raise DroneError("drone is busy (mission or another command running)")
    try:
        a = c.action
        if a == "takeoff":
            b = drone.telemetry().get("battery")
            if b is not None and b < settings.land_battery + 3:
                raise DroneError(f"battery {b}% is too low to take off")
            flight.takeoff()
        elif a == "land":
            flight.land()
        elif a == "home":
            flight.go_home(c.speed)
        elif a == "set_origin":
            flight.reset_origin()
            ui_log("Origin reset to current position")
        elif a in JOG:
            d = max(20, min(settings.max_step_cm, c.value or 50))
            f_, l_, u_ = JOG[a]
            flight.move_body(f_ * d, l_ * d, u_ * d, c.speed)
        elif a in ("cw", "ccw"):
            d = max(1, min(360, c.value or 45))
            flight.rotate(d if a == "cw" else -d)
        elif a == "recharge" and drone.is_mock:
            drone.recharge()
            ui_log("Simulator battery replaced (100%)")
        else:
            raise DroneError(f"unknown action '{a}'")
    finally:
        flight.busy.release()


@app.post("/api/command")
async def api_command(c: Command):
    try:
        await asyncio.to_thread(_do_command, c)
    except DroneError as e:
        ui_log(f"Command '{c.action}' failed: {e}", "error")
        raise HTTPException(409, str(e))
    except Exception as e:  # driver errors must reach the pilot, not crash the request
        ui_log(f"Command '{c.action}' failed: {e}", "error")
        raise HTTPException(500, str(e))
    return {"ok": True, "pose": flight.pose.dict()}


@app.get("/api/preflight")
async def api_preflight():
    """Pre-flight checklist: each check is ok / warn / fail. Take-off is refused only on 'fail'."""
    st = await asyncio.to_thread(status_payload)
    t = st["telemetry"] or {}
    checks = []

    def add(key, title, state, detail):
        checks.append({"key": key, "title": title, "state": state, "detail": detail})

    add("link", "Drone link", "ok" if st["connected"] else "fail",
        ("Simulator connected" if drone.is_mock else f"Tello at {settings.tello_host}") if st["connected"]
        else ("Press Connect" if drone.is_mock else "Join the TELLO-xxxxxx Wi-Fi, then press Connect"))
    b = t.get("battery")
    add("battery", "Battery", "fail" if b is None or b < settings.land_battery + 3 else
        "warn" if b < settings.min_battery else "ok",
        f"{b}% (missions need {settings.min_battery}%)" if b is not None else "unknown")
    temp = t.get("temperature")
    add("temp", "Temperature", "ok" if temp is None or temp < settings.max_temp_c - 10 else
        "warn" if temp < settings.max_temp_c else "fail", f"{temp} °C" if temp is not None else "unknown")
    v = st["video"]
    vid_ok = v["age_s"] is not None and v["age_s"] < 3
    add("video", "Video stream", "ok" if vid_ok else "warn",
        f"{v['fps']} fps" if vid_ok else "no frames yet (captures will fail)")
    add("ai", "Inspection AI", "ok" if st["classifier"] else "warn",
        f"{st['classifier']} classifier" if st["classifier"] else "loading")
    pp = st["people"]
    add("people", "People in view", "ok" if not pp.get("people") else "warn",
        "person detector off" if not pp.get("available") else
        (f"{len(pp['people'])} person(s) in camera view - clear the area" if pp.get("people") else "none detected"))
    add("space", "Flight area", "ok", f"geofence ±{settings.geofence_cm / 100:.0f} m, height "
        f"{settings.min_altitude_cm}-{settings.max_altitude_cm} cm. Keep 2 m clear around the take-off point.")
    worst = "fail" if any(c["state"] == "fail" for c in checks) else "warn" if any(c["state"] == "warn" for c in checks) else "ok"
    return {"ok": worst != "fail", "overall": worst, "checks": checks}


@app.post("/api/capture")
async def api_capture():
    try:
        rec = await asyncio.to_thread(runner.capture_and_classify, None, None)
    except Exception as e:
        raise HTTPException(409, str(e))
    return rec


@app.post("/api/mission/start")
async def api_mission_start(mission: dict):
    try:
        mid = runner.start(mission)
    except (ValueError, RuntimeError) as e:
        ui_log(f"Mission rejected: {e}", "error")
        raise HTTPException(400, str(e))
    return {"ok": True, "mission_id": mid}


@app.post("/api/mission/validate")
async def api_mission_validate(mission: dict):
    try:
        m = validate_mission(mission, flight)
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "mission": m}


@app.post("/api/mission/abort")
async def api_mission_abort():
    runner.abort()
    return {"ok": True}


@app.post("/api/mission/pause")
async def api_mission_pause():
    runner.pause()
    return {"ok": True}


@app.post("/api/mission/resume")
async def api_mission_resume():
    runner.resume()
    return {"ok": True}


@app.get("/api/missions")
async def api_missions():
    return [p.stem for p in sorted(settings.missions_dir.glob("*.json"))]


def _mission_path(name: str) -> Path:
    safe = "".join(ch for ch in name if ch.isalnum() or ch in "-_")[:60]
    if not safe:
        raise HTTPException(400, "invalid name")
    return settings.missions_dir / f"{safe}.json"


@app.get("/api/missions/{name}")
async def api_mission_get(name: str):
    p = _mission_path(name)
    if not p.exists():
        raise HTTPException(404, "mission not found")
    return json.loads(p.read_text())


@app.post("/api/missions/{name}")
async def api_mission_save(name: str, mission: dict):
    p = _mission_path(name)
    try:
        validate_mission(mission, flight)
    except ValueError as e:
        raise HTTPException(400, str(e))
    p.write_text(json.dumps(mission, indent=2))
    return {"ok": True, "name": p.stem}


@app.delete("/api/missions/{name}")
async def api_mission_delete(name: str):
    p = _mission_path(name)
    if p.exists():
        p.unlink()
    return {"ok": True}


@app.get("/api/captures")
async def api_captures(mission_id: str | None = None, limit: int = 300):
    return store.list(mission_id, limit)


@app.delete("/api/captures/{cid}")
async def api_capture_delete(cid: str):
    return {"ok": store.delete(cid)}


@app.delete("/api/captures")
async def api_captures_clear():
    store.clear()
    return {"ok": True}


@app.get("/api/assets")
async def api_assets():
    return store.assets()


@app.get("/api/world")
async def api_world():
    """Machines of the simulated factory (empty for the real drone: plan with the map instead)."""
    return drone.world() if drone.is_mock else []


def _report(mid: str) -> dict:
    p = settings.data_dir / "reports" / f"{mid}.json"
    if p.exists():
        rep = json.loads(p.read_text())
    elif mid in ("manual", "uploads"):
        rep = {"id": mid, "name": "Manual captures" if mid == "manual" else "Uploaded photos", "state": "-",
               "waypoints": [], "track": []}
    else:
        raise HTTPException(404, "report not found")
    caps = list(reversed(store.list(None if mid == "manual" else mid, 1000)))
    if mid == "manual":
        caps = [c for c in caps if not c.get("mission_id")]
    rep["captures"] = caps
    n = {"ok": 0, "warning": 0, "critical": 0, "pending": 0}
    for c in caps:
        sev = (c.get("result") or {}).get("severity")
        n[sev if sev in n else "pending"] += 1
    rep["summary"] = n
    return rep


@app.get("/api/reports")
async def api_reports():
    out = []
    for p in sorted((settings.data_dir / "reports").glob("*.json"), reverse=True):
        try:
            r = json.loads(p.read_text())
        except Exception:
            continue
        caps = store.list(r["id"], 1000)
        sev = [(c.get("result") or {}).get("severity") for c in caps]
        out.append({k: r.get(k) for k in ("id", "name", "state", "started_at", "ended_at", "mode",
                                           "battery_start", "battery_end")} |
                   {"captures": len(caps), "critical": sev.count("critical"), "warning": sev.count("warning"),
                    "waypoints": len(r.get("waypoints", []))})
    return out


@app.get("/api/reports/{mid}")
async def api_report(mid: str):
    return await asyncio.to_thread(_report, mid)


@app.delete("/api/reports/{mid}")
async def api_report_delete(mid: str):
    p = settings.data_dir / "reports" / f"{mid}.json"
    if p.exists() and p.parent.resolve() == (settings.data_dir / "reports").resolve():
        p.unlink()
    return {"ok": True}


class PeopleBody(BaseModel):
    enabled: bool


@app.post("/api/people")
async def api_people(b: PeopleBody):
    if people:
        people.enabled = b.enabled
    return people.status() if people else {"available": False}


@app.post("/api/classify")
async def api_classify(file: UploadFile = File(...)):
    """Classify an uploaded photo (handy for testing the AI without flying)."""
    data = np.frombuffer(await file.read(), np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "not an image")
    rec = store.add(img, mission_id="uploads", waypoint=f"Upload: {file.filename}", pose=None, battery=None)
    try:
        res = await asyncio.to_thread(classifier.classify, img)
        rec = store.update(rec["id"], status="done", result=res)
    except Exception as e:
        rec = store.update(rec["id"], status="error", error=str(e))
    bus.emit({"type": "classification", "record": rec})
    return rec
