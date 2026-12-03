"""End-to-end tests against the simulator (no drone, no network).  Run:  .venv/bin/python -m pytest -q"""
import os
import sys
import tempfile
import time
from pathlib import Path

os.environ["SIM_SPEEDUP"] = "60"
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="drone-test-")
os.environ.setdefault("DRONE_MODE", "mock")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        yield client


def wait_mission(c, timeout=60):
    t0 = time.time()
    while time.time() - t0 < timeout:
        st = c.get("/api/status").json()["mission"]
        if st["state"] in ("completed", "failed", "aborted"):
            return st
        time.sleep(0.2)
    raise AssertionError("mission did not finish")


def test_preflight_fails_until_connected(c):
    r = c.get("/api/preflight").json()
    assert not r["ok"] and r["checks"][0]["state"] == "fail"
    assert c.post("/api/connect").status_code == 200
    time.sleep(0.5)
    assert c.get("/api/preflight").json()["ok"]


def test_demo_mission_finds_the_three_defects(c):
    m = c.get("/api/missions/demo_factory_floor").json()
    assert c.post("/api/mission/start", json=m).status_code == 200
    assert wait_mission(c)["state"] == "completed"
    time.sleep(1.5)  # classification runs in the background
    found = {r["waypoint"]: r["result"]["label"] for r in c.get("/api/captures").json() if r["result"]}
    assert found == {"Pump P-101": "rust", "Motor M-204": "leak", "Panel E-12": "overheat", "Compressor C-07": "normal"}
    reps = c.get("/api/reports").json()
    assert reps and reps[0]["captures"] == 4 and reps[0]["critical"] == 2
    rep = c.get(f"/api/reports/{reps[0]['id']}").json()
    assert rep["summary"]["critical"] == 2 and len(rep["track"]) > 4
    assert not c.get("/api/status").json()["flying"]


def test_geofence_and_altitude_limits(c):
    assert c.post("/api/command", json={"action": "takeoff"}).status_code == 200
    for _ in range(2):
        assert c.post("/api/command", json={"action": "forward", "value": 300}).status_code == 200
    r = c.post("/api/command", json={"action": "forward", "value": 300})
    assert r.status_code == 409 and "geofence" in r.json()["detail"]
    r = c.post("/api/command", json={"action": "up", "value": 300})
    assert r.status_code == 409 and "altitude" in r.json()["detail"]
    assert c.post("/api/command", json={"action": "home"}).status_code == 200
    assert c.post("/api/command", json={"action": "land"}).status_code == 200


def test_invalid_mission_is_rejected(c):
    bad = {"name": "x", "waypoints": [{"name": "far", "x": 5000, "y": 0, "z": 100}]}
    assert not c.post("/api/mission/validate", json=bad).json()["ok"]
    assert c.post("/api/mission/start", json=bad).status_code == 400
    assert c.post("/api/mission/start", json={"waypoints": []}).status_code == 400


def test_pause_resume_and_abort(c):
    m = {"name": "pause test", "speed": 30, "waypoints": [{"name": "A", "x": 200, "y": 0, "z": 100}, {"name": "B", "x": 200, "y": 200, "z": 100}]}
    os.environ["SIM_SPEEDUP"] = "60"
    assert c.post("/api/mission/start", json=m).status_code == 200
    time.sleep(0.15)
    c.post("/api/mission/pause")
    assert c.get("/api/status").json()["mission"]["state"] == "paused"
    c.post("/api/mission/resume")
    c.post("/api/mission/abort")
    st = wait_mission(c)
    assert st["state"] in ("aborted", "completed")
    assert not c.get("/api/status").json()["flying"]


def test_mode_switch_refused_in_flight_and_back_to_sim(c):
    assert c.post("/api/command", json={"action": "takeoff"}).status_code == 200
    assert c.post("/api/mode", json={"mode": "tello"}).status_code == 409
    c.post("/api/command", json={"action": "land"})
    assert c.post("/api/mode", json={"mode": "simulator"}).json()["mode"] == "simulator"
    assert c.post("/api/mode", json={"mode": "banana"}).status_code == 400


def test_emergency_always_accepted(c):
    c.post("/api/connect")
    c.post("/api/command", json={"action": "takeoff"})
    assert c.post("/api/command", json={"action": "emergency"}).status_code == 200
    assert not c.get("/api/status").json()["flying"]


def test_classify_uploaded_photo_has_evidence_boxes(c):
    img = np.full((480, 640, 3), 190, np.uint8)
    cv2.circle(img, (320, 200), 90, (30, 85, 160), -1)  # rust-coloured patch (BGR)
    ok, jpg = cv2.imencode(".jpg", img)
    r = c.post("/api/classify", files={"file": ("rust.jpg", jpg.tobytes(), "image/jpeg")}).json()
    assert r["result"]["label"] == "rust" and r["result"]["regions"]
    assert c.post("/api/classify", files={"file": ("x.txt", b"hello", "text/plain")}).status_code == 400


def test_mission_files_are_sandboxed(c):
    assert c.get("/api/missions/..%2F..%2Fapp%2Fmain").status_code in (400, 404)
    assert c.post("/api/missions/!!!", json={"waypoints": [{"x": 100, "y": 0}]}).status_code == 400
