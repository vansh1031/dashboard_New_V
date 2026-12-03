import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest

import assistant
from assistant import answer

NOW = 1_800_000_000_000
TH = {"vRMSx": (1.8, 4.5), "vRMSy": (1.8, 4.5), "vRMSz": (1.8, 4.5),
      "aRMSx": (0.8, 1.5), "aRMSy": (0.8, 1.5), "aRMSz": (0.8, 1.5),
      "temperature": (45.0, 70.0), "aucausticRMS": (65.0, 80.0)}


def reading(i=0, temp=48.0, vy=2.6):
    return {"timestamp": NOW - (300 - i) * 2000, "aRMSx": 0.3, "aRMSy": 0.4, "aRMSz": 0.3,
            "vRMSx": 1.1, "vRMSy": vy, "vRMSz": 1.0, "temperature": temp, "aucausticRMS": 58.0,
            "simulated": True}


def snapshot(**over):
    rows = [reading(i, temp=40 + i * 0.03, vy=1.0 + i * 0.005) for i in range(301)]
    snap = {
        "reading": rows[-1],
        "prediction": {"status": "warning", "fault_type": "bearing fault", "confidence": 0.82,
                       "failure_risk": 46, "rul_hours": 130, "health_score": 61, "trend": 0.2,
                       "motor_off": False, "fault_source": "ml"},
        "thresholds": TH,
        "alerts": [{"id": 1, "severity": "critical", "message": "Temperature high", "timestamp": NOW - 60_000, "acknowledged": False},
                   {"id": 2, "severity": "warning", "message": "Vibration rising", "timestamp": NOW - 900_000, "acknowledged": True}],
        "recommendations": [{"message": "Lubricate", "priority": "low", "category": "maintenance"},
                            {"message": "Inspect bearing", "priority": "high", "category": "maintenance"}],
        "control": {"enabled": True, "auto_resume": False, "holding_stop": False, "last_cmd": None,
                    "last_cmd_ts": None, "mqtt_connected": True},
        "rows": rows,
        "models_loaded": True,
        "simulated": True,
        "now_ms": NOW,
    }
    snap.update(over)
    return snap


# question → a piece of text (or table cell) the answer must contain
CASES = [
    ("hi", "Hello"),
    ("what can you do", "Try:"),
    ("how is the machine", "WARNING"),
    ("hows the machne doing", "health"),
    ("status", "failure risk"),
    ("what's wrong", "bearing fault"),
    ("why is it in warning", "bearing fault"),
    ("diagnose the problem", "Random Forest"),
    ("failure risk", "46 %"),
    ("will it fail soon", "46 %"),
    ("how long until failure", "130 h"),
    ("remaining useful life", "130 h"),
    ("what is RUL", "Remaining Useful Life"),
    ("explain isolation forest", "anomaly-detection"),
    ("random forest", "decision trees"),
    ("what is ISO 10816", "vibration severity"),
    ("temperature", "Temperature** is"),
    ("what is the temprature now", "Temperature** is"),
    ("vibration on z axis", "Velocity RMS Z"),
    ("acoustic level", "Acoustic RMS"),
    ("show temperature trend", "trend is **rising**"),
    ("vibration last 5 minutes", "Velocity RMS Y"),
    ("acceleration x graph", "Acceleration RMS X"),
    ("any alerts", "1** unacknowledged alert"),
    ("alerts in the last 5 minutes", "1** unacknowledged"),
    ("what should I do", "most urgent"),
    ("recommendations", "most urgent"),
    ("is the motor running", "running"),
    ("auto shutdown", "Automatic shutdown is **enabled**"),
    ("what are the limits", "Alert limits"),
    ("temperature threshold", "Alert limits"),
    ("which sensor is worst", "Closest to its limit"),
    ("which algorithms are used", "Isolation Forest"),
    ("are you an AI", "Rule-based"),
    ("is this real data", "simulated"),
    ("all readings", "Current readings"),
    ("what's the weather in Dubai", "only help with this machine"),
    ("asdf qwerty", "didn't get that"),
]


def flat(reply):
    out = reply.get("text", "")
    for row in (reply.get("table") or {}).get("rows", []):
        out += " | " + " | ".join(str(c) for c in row)
    return out


@pytest.mark.parametrize("q,expect", CASES)
def test_answers(q, expect):
    assert expect in flat(answer(q, snapshot())), flat(answer(q, snapshot()))


def test_bearing_order_most_urgent_first():
    rows = answer("what should I do", snapshot())["table"]["rows"]
    assert "Inspect bearing" in rows[0][1]


def test_trend_has_chart_with_limits():
    r = answer("temperature trend last 5 minutes", snapshot())
    assert r["chart"]["warn"] == 45.0 and r["chart"]["crit"] == 70.0
    assert 3 <= len(r["chart"]["points"]) <= 200


def test_no_data_yet():
    r = answer("how is the machine", snapshot(reading={}, prediction={}))
    assert "No sensor reading" in r["text"]
    # questions that need no live data still work
    assert "Isolation Forest" in flat(answer("which algorithms", snapshot(reading={}, prediction={})))


def test_motor_off():
    snap = snapshot()
    snap["prediction"].update(motor_off=True, fault_type="none", status="normal")
    assert "switched off" in answer("status", snap)["text"]


def test_typo_tolerance():
    assert assistant.similar("temprature", "temperature")
    assert not assistant.similar("last", "list")       # short words must match exactly
