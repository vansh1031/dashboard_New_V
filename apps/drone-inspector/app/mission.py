"""Mission runner: take off -> visit each waypoint -> face the machine -> capture -> classify -> return -> land.

Mission JSON:
{
  "name": "Line 1 inspection",
  "speed": 40,                    # cm/s
  "return_home": true,
  "waypoints": [
    {"name": "Pump P-101", "x": 150, "y": 0, "z": 100, "yaw": 0, "photos": 1, "settle": 2.0}
  ]
}
x/y/z in cm from the take-off point (x forward, y left, z height), yaw = degrees
clockwise from the take-off heading, i.e. the direction the camera should face.
"""
from __future__ import annotations

import json
import logging
import queue
import threading
import time
import uuid

from .config import settings
from .drone import DroneError

log = logging.getLogger("mission")


def validate_mission(m: dict, flight) -> dict:
    wps = m.get("waypoints") or []
    if not wps:
        raise ValueError("mission has no waypoints")
    clean = []
    for i, w in enumerate(wps):
        try:
            wp = {
                "name": str(w.get("name") or f"WP{i + 1}"),
                "x": float(w["x"]), "y": float(w["y"]), "z": float(w.get("z", 100)),
                "yaw": float(w.get("yaw", 0)) % 360,
                "photos": max(1, min(5, int(w.get("photos", 1)))),
                "settle": max(0.0, min(10.0, float(w.get("settle", 2.0)))),
            }
        except (KeyError, TypeError, ValueError) as e:
            raise ValueError(f"waypoint {i + 1}: invalid ({e})")
        try:
            flight.check_target(wp["x"], wp["y"], wp["z"])
        except DroneError as e:
            raise ValueError(f"waypoint {i + 1} '{wp['name']}': {e}")
        clean.append(wp)
    return {
        "name": str(m.get("name") or "Inspection"),
        "speed": max(10, min(100, int(m.get("speed", settings.default_speed)))),
        "return_home": bool(m.get("return_home", True)),
        "waypoints": clean,
    }


class MissionRunner:
    def __init__(self, flight, classifier, store, emit, log_fn) -> None:
        self.flight = flight
        self.classifier = classifier
        self.store = store
        self.emit = emit
        self.log = log_fn
        self.state = "idle"  # idle | running | paused | aborting | completed | aborted | failed
        self.mission: dict | None = None
        self.mission_id: str | None = None
        self.progress = {"index": -1, "total": 0, "step": ""}
        self._abort = threading.Event()
        self._resume = threading.Event()
        self._resume.set()
        self.started_at: float | None = None
        self.reports_dir = settings.data_dir / "reports"
        self.reports_dir.mkdir(parents=True, exist_ok=True)
        self._thread: threading.Thread | None = None
        self._jobs: queue.Queue = queue.Queue()
        threading.Thread(target=self._classify_worker, daemon=True).start()

    # ---- public API ----------------------------------------------------------
    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def status(self) -> dict:
        return {"state": self.state, "mission_id": self.mission_id,
                "name": (self.mission or {}).get("name"), "progress": self.progress,
                "waypoints": (self.mission or {}).get("waypoints", []),
                "started_at": self.started_at}

    def start(self, mission: dict) -> str:
        if self.running:
            raise RuntimeError("a mission is already running")
        if not self.flight.drone.connected:
            raise RuntimeError("drone not connected")
        self.mission = validate_mission(mission, self.flight)
        batt = self.flight.drone.telemetry().get("battery")
        if batt is not None and batt < settings.min_battery:
            raise RuntimeError(f"battery {batt}% below minimum {settings.min_battery}%")
        self.mission_id = time.strftime("M%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4]
        self._abort.clear()
        self._resume.set()
        self.started_at = time.time()
        self.progress = {"index": -1, "total": len(self.mission["waypoints"]), "step": "starting"}
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        return self.mission_id

    def pause(self) -> None:
        """Hold position at the next step boundary (the drone hovers) until resume()."""
        if self.running and self.state == "running":
            self._resume.clear()
            self._set_state("paused")
            self.log("Mission paused - the drone will hover after the current move", "warning")

    def resume(self) -> None:
        if self.running and self.state == "paused":
            self._set_state("running")
            self._resume.set()
            self.log("Mission resumed")

    def abort(self) -> None:
        if self.running:
            self._abort.set()
            self._resume.set()
            self._set_state("aborting")
            self.log("Abort requested - will land as soon as the current command completes", "warning")

    def capture_and_classify(self, waypoint: dict | None = None, mission_id: str | None = None) -> dict:
        frame = self.flight.drone.get_frame()
        if frame is None:
            raise RuntimeError("no video frame available")
        p = self.flight.pose.dict()
        rec = self.store.add(frame, mission_id=mission_id, waypoint=(waypoint or {}).get("name", "Manual capture"),
                             pose=p, battery=self.flight.drone.telemetry().get("battery"))
        self.emit({"type": "capture", "record": rec})
        self._jobs.put((rec["id"], frame))
        return rec

    # ---- internals -------------------------------------------------------------
    def _set_state(self, s: str, **extra) -> None:
        self.state = s
        self.emit({"type": "mission", **self.status(), **extra})

    def _step(self, idx: int, text: str) -> None:
        self.progress = {"index": idx, "total": len(self.mission["waypoints"]), "step": text}
        self.emit({"type": "mission", **self.status()})

    def _aborted(self) -> bool:
        self._wait_if_paused()
        return self._abort.is_set()

    def _wait_if_paused(self) -> None:
        while not self._resume.wait(1.0):
            if self._battery_low():  # never sit in a pause until the battery is flat
                self.log("Battery low while paused - continuing to land", "warning")
                self._abort.set()
                self._resume.set()

    def _battery_low(self) -> bool:
        b = self.flight.drone.telemetry().get("battery")
        return b is not None and b <= settings.land_battery

    def _run(self) -> None:
        m, f = self.mission, self.flight
        low_battery = False
        batt0 = f.drone.telemetry().get("battery")
        self._set_state("running")
        self.log(f"Mission '{m['name']}' started ({len(m['waypoints'])} waypoints)")
        try:
            with f.busy:
                if not f.drone.flying:
                    self._step(-1, "taking off")
                    f.takeoff()
                    f.settle(2)
                else:
                    f.reset_origin()
                    self.log("Already airborne: current position is the mission origin")

                for i, wp in enumerate(m["waypoints"]):
                    if self._aborted():
                        break
                    if self._battery_low():
                        self.log("Battery low - skipping remaining waypoints and returning home", "warning")
                        low_battery = True
                        break
                    self._step(i, f"flying to {wp['name']}")
                    self.log(f"→ {wp['name']} ({wp['x']:.0f}, {wp['y']:.0f}, {wp['z']:.0f}) yaw {wp['yaw']:.0f}°")
                    f.fly_to(wp["x"], wp["y"], wp["z"], m["speed"], abort=self._aborted)
                    if self._aborted():
                        break
                    self._step(i, f"aiming at {wp['name']}")
                    f.rotate_to(wp["yaw"])
                    f.settle(wp["settle"])  # let the image stabilise
                    for n in range(wp["photos"]):
                        self._step(i, f"capturing {wp['name']} ({n + 1}/{wp['photos']})")
                        self.capture_and_classify(wp, self.mission_id)
                        f.settle(0.6)

                if self._aborted():
                    self.log("Mission aborted - landing in place", "warning")
                elif m["return_home"] or low_battery:
                    self._step(len(m["waypoints"]), "returning home")
                    f.go_home(m["speed"])
                self._step(len(m["waypoints"]), "landing")
                f.land()
            self._set_state("aborted" if self._abort.is_set() else "completed")
            self.log(f"Mission {self.state}")
            self._save_report(batt0)
        except Exception as e:
            log.exception("mission failed")
            self.log(f"Mission failed: {e} - attempting to land", "error")
            try:
                f.land()
            except Exception as e2:
                self.log(f"Landing failed too: {e2}. Use EMERGENCY or land manually!", "error")
            self._set_state("failed", error=str(e))
            self._save_report(batt0, error=str(e))

    def _save_report(self, batt0, error: str | None = None) -> None:
        """Mission summary for the Reports page; the findings themselves come from the capture store."""
        m = self.mission or {}
        rep = {
            "id": self.mission_id, "name": m.get("name"), "state": self.state, "error": error,
            "started_at": self.started_at, "ended_at": time.time(),
            "mode": "simulator" if self.flight.drone.is_mock else "tello",
            "battery_start": batt0, "battery_end": self.flight.drone.telemetry().get("battery"),
            "speed": m.get("speed"), "return_home": m.get("return_home"),
            "waypoints": m.get("waypoints", []), "track": list(self.flight.track),
        }
        try:
            (self.reports_dir / f"{self.mission_id}.json").write_text(json.dumps(rep, indent=1))
        except OSError as e:
            log.warning("could not save report: %s", e)

    def _classify_worker(self) -> None:
        while True:
            cid, frame = self._jobs.get()
            try:
                res = self.classifier.classify(frame)
                rec = self.store.update(cid, status="done", result=res)
                sev = res["severity"]
                self.log(f"{rec.get('waypoint')}: {res['title']} ({res['confidence']:.0%}, {res['backend']})",
                         {"ok": "info", "warning": "warning", "critical": "error"}.get(sev, "info"))
            except Exception as e:
                rec = self.store.update(cid, status="error", error=str(e))
                self.log(f"Classification failed: {e}", "error")
            if rec:
                self.emit({"type": "classification", "record": rec})
