import io
import math
import os
import threading
import time
import uuid

import numpy as np
import pandas as pd
from flask import Flask, Response, jsonify, request, send_from_directory
from flask.json.provider import DefaultJSONProvider

from . import ml
from .config import BASE_DIR, MODEL_DIR, UPLOAD_DIR, load_config, sensor_keys
from .datastore import DataStore
from .health import HealthMonitor
from .sources import SerialSource, SimulatedSource, guess_arduino_port, list_serial_ports


LIVE_WINDOW = 15 * 60   # seconds of history the live dashboard shows
AUTO_SERIAL_WAIT = 15  # seconds an auto-detected serial device gets to send readings


class Engine:
    """Glues source -> datastore -> health/RUL -> live ML prediction."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.keys = sensor_keys(cfg)
        self.store = DataStore(self.keys, cfg.get("buffer_size", 20000), cfg.get("log_csv"))
        self.health = HealthMonitor(cfg["sensors"], cfg.get("health", {}))
        self.predictor = ml.LivePredictor(MODEL_DIR)
        self.source = None
        self.lock = threading.Lock()
        self._last_rul = 0
        self.uploads = {}

    # ------------------------------------------------------------------ sources
    def start_source(self, mode=None, port=None):
        src_cfg = self.cfg.get("source", {})
        mode = mode or src_cfg.get("mode", "auto")
        port = port or src_cfg.get("serial_port", "auto")
        if self.source:
            self.source.stop()
            self.source = None
        auto = mode == "auto"
        if auto:
            mode = "serial" if (port not in (None, "", "auto") or guess_arduino_port()) else "simulator"
        if mode == "serial":
            self.source = SerialSource(self.keys, self._on_sample, port, src_cfg.get("baudrate", 115200))
        else:
            self.source = SimulatedSource(self.keys, self._on_sample)
        self.source.start()
        if auto and mode == "serial":
            # 'auto' found a USB serial device, but it may not be this app's sensor Arduino (the
            # Hazard Zone buzzer Arduino looks the same). No readings from it in time -> release it
            # and show the simulator, so the dashboard is never left empty.
            src = self.source
            t = threading.Timer(AUTO_SERIAL_WAIT, self._auto_fallback, args=(src,))
            t.daemon = True
            t.start()
        return self.source.status()

    def _auto_fallback(self, src):
        if self.source is src and src.samples == 0:
            print(f"[source] no sensor data from {src.port or 'the serial port'} within "
                  f"{AUTO_SERIAL_WAIT} s - using the simulator instead", flush=True)
            self.start_source("simulator")
            self.source.note = "No readings from the USB device - showing simulated data"

    def _on_sample(self, sample):
        ts = time.time()
        with self.lock:
            src = self.source
            if isinstance(src, SimulatedSource) and src.serviced_due():
                # the simulated machine failed a while ago: it gets serviced and starts a new life,
                # so a dashboard that runs all day never stays stuck at 'failed'
                src.reset_wear()
                self.health.reset()
            row = self.store.add(ts, sample)
            self.health.update(ts, row)
            if ts - self._last_rul > 2:
                self.health.estimate_rul()
                self._last_rul = ts
            if self.predictor.pipe is not None:
                try:
                    self.predictor.predict(self.store.last(self.predictor.meta["lags"] + 1), ts, self.sample_period())
                except Exception as exc:
                    self.predictor.last_error = str(exc)

    def sample_period(self):
        rows = self.store.last(60)
        if len(rows) < 3:
            return None
        d = np.diff([r["timestamp"] for r in rows])
        d = d[(d > 0) & (d < 60)]
        return float(np.median(d)) if len(d) else None


class SafeJSON(DefaultJSONProvider):
    """JSON without NaN / Infinity (a sensor glitch or a fresh model can produce them): browsers
    cannot read those, and the page would show "server unreachable" although the server is fine."""

    @staticmethod
    def _clean(o):
        if isinstance(o, float):
            return o if math.isfinite(o) else None
        if isinstance(o, dict):
            return {k: SafeJSON._clean(v) for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return [SafeJSON._clean(v) for v in o]
        if hasattr(o, "item") and not isinstance(o, (str, bytes)):     # numpy scalars
            try:
                return SafeJSON._clean(o.item())
            except Exception:
                return o
        return o

    def dumps(self, obj, **kw):
        return super().dumps(self._clean(obj), **kw)


def create_app():
    cfg = load_config()
    engine = Engine(cfg)
    engine.start_source()
    app = Flask(__name__, static_folder=os.path.join(BASE_DIR, "static"), static_url_path="/static")
    app.json = SafeJSON(app)
    app.engine = engine

    def err(msg, code=400):
        return jsonify({"error": msg}), code

    @app.get("/")
    def index():
        return send_from_directory(app.static_folder, "index.html")

    # ------------------------------------------------------------------ live data
    @app.get("/api/config")
    def get_config():
        return jsonify({
            "sensors": cfg["sensors"], "health": cfg.get("health", {}),
            "algorithms": ml.public_catalogue(), "cuda": ml.cuda_available(),
            "torch": ml.TORCH, "xgboost": ml.XGB,
        })

    @app.get("/api/live")
    def live():
        since = float(request.args.get("since", 0))
        # the live charts start at the last LIVE_WINDOW seconds: older samples (earlier runs, kept in
        # the CSV log for training) would be joined to today's by long straight lines
        since = max(since, time.time() - LIVE_WINDOW)
        with engine.lock:
            samples = engine.store.since(since, limit=int(request.args.get("limit", 1500)))
            pred = engine.predictor
            preds = [p for p in pred.history if p["made_at"] > since] if pred.pipe is not None else []
            hi_hist = [{"t": t, "hi": round(h, 2)} for t, h in engine.health.hi_history if t > since][-1500:]
            payload = {
                "now": time.time(),
                "samples": samples,
                "health": engine.health.latest,
                "health_history": hi_hist,
                "rul": engine.health.rul,
                "recommendations": engine.health.recommendations(),
                "alerts": list(engine.health.alerts)[:30],
                "baseline": engine.health.baseline_info,
                "source": engine.source.status() if engine.source else None,
                "sample_period": engine.sample_period(),
                "buffer_len": len(engine.store),
                "active_model": pred.meta,
                "predictions": preds,
            }
        return jsonify(payload)

    @app.get("/api/export.csv")
    def export_csv():
        df = engine.store.dataframe()
        buf = io.StringIO()
        df.to_csv(buf, index=False)
        return Response(buf.getvalue(), mimetype="text/csv",
                        headers={"Content-Disposition": "attachment; filename=sensor_data.csv"})

    # ------------------------------------------------------------------ source control
    @app.get("/api/ports")
    def ports():
        return jsonify({"ports": list_serial_ports(), "suggested": guess_arduino_port()})

    @app.post("/api/source")
    def set_source():
        body = request.get_json(force=True) or {}
        return jsonify(engine.start_source(body.get("mode"), body.get("port")))

    @app.post("/api/maintenance")
    def maintenance():
        """Record that maintenance was done: resets health/RUL trend (and simulator wear)."""
        with engine.lock:
            if isinstance(engine.source, SimulatedSource):
                engine.source.reset_wear()
            engine.health.reset()
        return jsonify({"ok": True})

    # ------------------------------------------------------------------ health
    @app.post("/api/health/baseline")
    def baseline():
        body = request.get_json(force=True) or {}
        n = int(body.get("samples", 300))
        try:
            info = engine.health.learn_baseline(engine.store.last(n))
        except ValueError as e:
            return err(str(e))
        return jsonify(info)

    @app.delete("/api/health/baseline")
    def clear_baseline():
        engine.health.clear_baseline()
        return jsonify({"ok": True})

    # ------------------------------------------------------------------ datasets
    @app.post("/api/upload")
    def upload():
        f = request.files.get("file")
        if not f:
            return err("No file uploaded")
        try:
            df = pd.read_csv(f)
        except Exception as e:
            return err(f"Could not read CSV: {e}")
        if "timestamp" not in df.columns:
            df.insert(0, "timestamp", np.arange(len(df), dtype=float))
        uid = uuid.uuid4().hex[:8]
        path = os.path.join(UPLOAD_DIR, f"{uid}.csv")
        df.to_csv(path, index=False)
        numeric = [c for c in df.columns if c != "timestamp" and pd.api.types.is_numeric_dtype(df[c])]
        engine.uploads[uid] = {"id": uid, "filename": f.filename, "path": path, "rows": len(df), "columns": numeric}
        return jsonify(engine.uploads[uid])

    @app.get("/api/datasets")
    def datasets():
        return jsonify({"live": {"rows": len(engine.store), "columns": engine.keys},
                        "uploads": list(engine.uploads.values())})

    # ------------------------------------------------------------------ models
    @app.post("/api/train")
    def train():
        b = request.get_json(force=True) or {}
        src = b.get("dataset", "live")
        if src == "live":
            df = engine.store.dataframe()
            period = engine.sample_period()
        else:
            up = engine.uploads.get(src)
            if not up:
                return err("Dataset not found — upload it again.")
            df = pd.read_csv(up["path"])
            d = np.diff(df["timestamp"].to_numpy(dtype=float)) if len(df) > 2 else []
            period = float(np.median(d)) if len(d) else None
        try:
            meta, test_plot = ml.train_model(
                df, b.get("algorithm"), b.get("target"), b.get("features", []),
                lags=int(b.get("lags", 0)), horizon=int(b.get("horizon", 0)),
                test_fraction=float(b.get("test_fraction", 0.2)), sample_period=period,
                name=b.get("name"), model_dir=MODEL_DIR)
        except Exception as e:
            return err(str(e))
        meta["live_compatible"] = all(f in engine.keys for f in meta["features"])
        if b.get("activate", True) and meta["live_compatible"]:
            with engine.lock:
                engine.predictor.activate(meta["name"])
        return jsonify({"meta": meta, "test_plot": test_plot})

    @app.get("/api/models")
    def models():
        items = ml.list_models(MODEL_DIR)
        for m in items:
            m["live_compatible"] = all(f in engine.keys for f in m["features"])
        active = engine.predictor.meta["name"] if engine.predictor.meta else None
        return jsonify({"models": items, "active": active})

    @app.post("/api/models/activate")
    def activate():
        name = (request.get_json(force=True) or {}).get("name")
        try:
            with engine.lock:
                meta = engine.predictor.activate(name)
        except FileNotFoundError:
            return err("Model file not found", 404)
        except Exception as e:
            return err(f"Could not load model: {e}")
        return jsonify({"active": meta})

    @app.delete("/api/models/<name>")
    def remove(name):
        with engine.lock:
            if engine.predictor.meta and engine.predictor.meta["name"] == name:
                engine.predictor.activate(None)
        ml.delete_model(MODEL_DIR, name)
        return jsonify({"ok": True})

    return app
