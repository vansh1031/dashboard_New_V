"""Data source behaviour the dashboard relies on: never empty, never stuck at 'failed', bounded log."""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import datastore, server, sources  # noqa: E402
from app.config import load_config  # noqa: E402


def engine():
    cfg = load_config()
    cfg["log_csv"] = None
    return server.Engine(cfg)


def test_simulated_machine_is_serviced_after_failing():
    e = engine()
    e.start_source("simulator")
    e.source.life_seconds, e.source.service_after = 1, 0.5
    time.sleep(2.2)
    e.source.stop()
    assert e.source.cycles >= 1
    assert e.source.wear() < 0.9


def test_auto_mode_falls_back_to_simulator_when_serial_device_is_silent(monkeypatch):
    monkeypatch.setattr(server, "AUTO_SERIAL_WAIT", 1)
    monkeypatch.setattr(server, "guess_arduino_port", lambda: "/dev/ttyFAKE0")
    monkeypatch.setattr(sources, "guess_arduino_port", lambda: "/dev/ttyFAKE0")
    e = engine()
    e.cfg["source"]["mode"] = "auto"
    assert e.start_source()["type"] == "serial"
    time.sleep(2.5)
    st = e.source.status()
    e.source.stop()
    assert st["type"] == "simulator" and st["samples"] > 0 and st.get("note")


def test_csv_log_is_trimmed(tmp_path, monkeypatch):
    monkeypatch.setattr(datastore.DataStore, "LOG_MAX", 50_000)
    f = str(tmp_path / "log.csv")
    ds = datastore.DataStore(["a", "b"], 500, f)
    for i in range(12000):
        ds.add(i, {"a": i, "b": 1.0})
    ds._csv_file.flush()
    assert os.path.getsize(f) < 100_000
    again = datastore.DataStore(["a", "b"], 500, f)
    assert again.buffer[-1]["a"] == 11999


def test_live_endpoint_shows_only_recent_samples(monkeypatch):
    cfg = load_config()
    cfg["log_csv"] = None                       # do not write into the real log
    cfg["source"]["mode"] = "simulator"
    monkeypatch.setattr(server, "load_config", lambda: cfg)
    app = server.create_app()
    app.engine.source.stop()
    old = time.time() - 6 * 3600
    for i in range(5):
        app.engine.store.add(old + i, {"temperature": 40})
    app.engine.store.add(time.time(), {"temperature": 41})
    d = app.test_client().get("/api/live").get_json()
    assert d["samples"] and all(s["timestamp"] > time.time() - server.LIVE_WINDOW - 5 for s in d["samples"])
