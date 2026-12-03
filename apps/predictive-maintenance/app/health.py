"""Machine health monitoring, anomaly detection and Remaining Useful Life (RUL) estimation.

Health Index (HI), 0-100:
  * each sensor gets a score: 1.0 inside its normal band, falling linearly to 0 at its
    critical limit (both high and low sides are supported);
  * scores are combined as 70 % weighted mean + 30 % worst sensor, so a single failing
    sensor cannot be hidden by healthy ones;
  * if a healthy baseline has been learned, an Isolation Forest flags multivariate
    anomalies (unusual combinations even when every sensor is in range) and lowers the HI;
  * the HI is smoothed with an exponential moving average.

RUL: a linear and an exponential degradation model are fitted to the recent HI trend;
the better fit is extrapolated to the failure threshold.
"""
import math
import time
from collections import deque

import numpy as np
from sklearn.ensemble import IsolationForest

RECOMMENDATIONS = {
    ("temperature", "high"): "Overheating: check lubrication, cooling fan/airflow and bearing friction; verify the load is not above rating.",
    ("vibration", "high"): "High vibration: inspect bearings, shaft alignment, rotor imbalance and loose mounting bolts.",
    ("current", "high"): "Over-current: check for mechanical overload, jammed load, winding insulation or phase imbalance.",
    ("voltage", "low"): "Under-voltage: check the supply, connectors and cable voltage drop.",
    ("voltage", "high"): "Over-voltage: check the supply regulator / power source.",
    ("rpm", "low"): "Speed drop: check for belt slip, coupling wear, overload or low supply voltage.",
    ("rpm", "high"): "Over-speed: check the speed controller and load coupling.",
}


def sensor_score(cfg, v):
    """Return (score 0..1, status, side) for one reading."""
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None, "unknown", None
    hi_n, hi_w, hi_c = cfg.get("normal_max"), cfg.get("warning"), cfg.get("critical")
    lo_n, lo_w, lo_c = cfg.get("normal_min"), cfg.get("low_warning"), cfg.get("low_critical")
    if hi_n is not None and v > hi_n:
        score = 0.0 if hi_c is None or v >= hi_c else 1 - (v - hi_n) / (hi_c - hi_n)
        status = "critical" if hi_c is not None and v >= hi_c else "warning" if hi_w is not None and v >= hi_w else "elevated"
        return max(score, 0.0), status, "high"
    if lo_n is not None and v < lo_n:
        score = 0.0 if lo_c is None or v <= lo_c else 1 - (lo_n - v) / (lo_n - lo_c)
        status = "critical" if lo_c is not None and v <= lo_c else "warning" if lo_w is not None and v <= lo_w else "elevated"
        return max(score, 0.0), status, "low"
    return 1.0, "normal", None


class HealthMonitor:
    def __init__(self, sensors_cfg, health_cfg):
        self.sensors = sensors_cfg
        self.cfg = health_cfg
        self.alpha = health_cfg.get("smoothing", 0.15)
        self.failure_threshold = health_cfg.get("failure_threshold", 30)
        self.warning_threshold = health_cfg.get("warning_threshold", 60)
        self.window = health_cfg.get("rul_window_seconds", 300)
        self.min_points = health_cfg.get("rul_min_points", 60)
        self.min_r2 = health_cfg.get("rul_min_r2", 0.5)
        self.min_drop = health_cfg.get("rul_min_drop", 2.0)  # HI points lost over the window
        self.reset()
        self.iforest = None
        self.baseline_info = None

    def reset(self):
        self.hi_smooth = None
        self.anom_smooth = None
        self.hi_history = deque(maxlen=20000)  # (t, hi)
        self.alerts = deque(maxlen=200)
        self._last_status = {}
        self._last_alert = {}
        self.latest = None
        self.rul = None
        self.maintenance_at = time.time()

    # ---------------------------------------------------------------- baseline / anomaly
    def learn_baseline(self, rows):
        keys = [s["key"] for s in self.sensors]
        X = np.array([[r[k] for k in keys] for r in rows if all(r.get(k) is not None for k in keys)], dtype=float)
        if len(X) < 50:
            raise ValueError("Need at least 50 samples of healthy operation to learn a baseline.")
        self.iforest = IsolationForest(n_estimators=200, contamination=0.01, random_state=0).fit(X)
        self.anom_smooth = None
        self.baseline_info = {
            "samples": int(len(X)), "learned_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "mean": {k: round(float(m), 4) for k, m in zip(keys, X.mean(axis=0))},
        }
        return self.baseline_info

    def clear_baseline(self):
        self.iforest, self.baseline_info = None, None

    # ---------------------------------------------------------------- per sample
    def update(self, ts, row):
        per = {}
        scores, weights = [], []
        for s in self.sensors:
            v = row.get(s["key"])
            score, status, side = sensor_score(s, v)
            per[s["key"]] = {"value": v, "score": None if score is None else round(score, 3), "status": status, "side": side}
            if score is not None:
                w = s.get("weight", 1.0)
                scores.append(score)
                weights.append(w)
            self._track_alert(ts, s, status, side, v)

        if scores:
            wmean = float(np.average(scores, weights=weights))
            hi_raw = 100 * (0.7 * wmean + 0.3 * min(scores))
        else:
            hi_raw = None

        anomaly = None
        if self.iforest is not None and hi_raw is not None:
            x = np.array([[row[s["key"]] for s in self.sensors]], dtype=float)
            d = float(self.iforest.decision_function(x)[0])
            inst = float(np.clip(-d / 0.15, 0, 1))
            # smooth the per-sample score so a single odd reading doesn't flag the machine
            self.anom_smooth = inst if self.anom_smooth is None else 0.1 * inst + 0.9 * self.anom_smooth
            severity = self.anom_smooth
            anomaly = {"score": round(d, 4), "is_anomaly": severity > 0.3, "severity": round(severity, 3)}
            hi_raw *= 1 - 0.3 * severity

        if hi_raw is not None:
            self.hi_smooth = hi_raw if self.hi_smooth is None else self.alpha * hi_raw + (1 - self.alpha) * self.hi_smooth
            self.hi_history.append((ts, self.hi_smooth))

        state = "unknown"
        if self.hi_smooth is not None:
            state = "healthy" if self.hi_smooth >= self.warning_threshold else "degraded" if self.hi_smooth >= self.failure_threshold else "critical"

        self.latest = {
            "t": ts, "health_index": None if self.hi_smooth is None else round(self.hi_smooth, 2),
            "health_raw": None if hi_raw is None else round(hi_raw, 2), "state": state,
            "sensors": per, "anomaly": anomaly,
        }
        return self.latest

    def _track_alert(self, ts, s, status, side, v):
        prev = self._last_status.get(s["key"], "normal")
        self._last_status[s["key"]] = status
        if status == prev or status in ("unknown",):
            return
        rank = {"normal": 0, "elevated": 1, "warning": 2, "critical": 3}
        key = (s["key"], status)
        if rank.get(status, 0) > rank.get(prev, 0) and status in ("warning", "critical"):
            if ts - self._last_alert.get(key, 0) < 60:  # hysteresis: don't repeat the same alert within a minute
                return
            self._last_alert[key] = ts
            self.alerts.appendleft({
                "t": ts, "sensor": s["key"], "label": s.get("label", s["key"]), "level": status,
                "value": v, "unit": s.get("unit", ""),
                "advice": RECOMMENDATIONS.get((s["key"], side), "Inspect this parameter."),
            })
        elif status == "normal" and rank.get(prev, 0) >= 2:
            self.alerts.appendleft({"t": ts, "sensor": s["key"], "label": s.get("label", s["key"]),
                                    "level": "recovered", "value": v, "unit": s.get("unit", ""), "advice": "Back to normal."})

    # ---------------------------------------------------------------- RUL
    def estimate_rul(self):
        if not self.hi_history:
            self.rul = None
            return None
        t_now = self.hi_history[-1][0]
        pts = [(t, h) for t, h in self.hi_history if t >= t_now - self.window]
        hi_now = self.hi_history[-1][1]
        base = {"health_index": round(hi_now, 2), "failure_threshold": self.failure_threshold,
                "window_seconds": self.window, "points": len(pts)}
        if hi_now <= self.failure_threshold:
            self.rul = {**base, "rul_seconds": 0, "status": "failed", "method": None, "r2": None, "projection": []}
            return self.rul
        if len(pts) < self.min_points:
            self.rul = {**base, "rul_seconds": None, "status": "collecting", "method": None, "r2": None, "projection": []}
            return self.rul

        t = np.array([p[0] for p in pts]) - t_now
        h = np.array([p[1] for p in pts])
        th = self.failure_threshold
        fits = []
        # 1) linear degradation: HI = a + b*t
        # recent points count more: degradation usually accelerates near the end of life
        w = np.sqrt(np.exp(t / (self.window / 4.0)))
        b, a = np.polyfit(t, h, 1, w=w)
        lin = lambda x, a=a, b=b: a + b * x
        fits.append({"method": "linear", "r2": self._r2(h, lin(t)), "f": lin,
                     "t_fail": (th - a) / b if b < 0 else None})
        # 2) exponential damage growth (accelerating wear): 100 - HI = a*exp(b*t)
        dmg = 100.0 - h
        if np.all(dmg > 0.5):
            b2, la = np.polyfit(t, np.log(dmg), 1, w=w)
            ex = lambda x, la=la, b2=b2: 100.0 - np.exp(la + b2 * x)
            fits.append({"method": "exponential", "r2": self._r2(h, ex(t)), "f": ex,
                         "t_fail": (math.log(100.0 - th) - la) / b2 if b2 > 0 else None})
        best = max(fits, key=lambda f: f["r2"])
        r2 = best["r2"]
        drop = float(h[: max(1, len(h) // 5)].mean() - h[-max(1, len(h) // 5):].mean())

        if best["t_fail"] is None or r2 < self.min_r2 or drop < self.min_drop:
            # no clear, consistent downward trend -> don't raise a false RUL alarm
            self.rul = {**base, "rul_seconds": None, "status": "stable", "method": best["method"],
                        "r2": round(r2, 3), "projection": []}
            return self.rul

        t_fail = float(np.clip(best["t_fail"], 0, 365 * 86400))
        proj_t = np.linspace(0, t_fail, 30)
        projection = [{"t": float(t_now + x), "hi": round(float(np.clip(best["f"](x), 0, 100)), 2)} for x in proj_t]
        self.rul = {**base, "rul_seconds": round(t_fail, 1), "status": "degrading", "method": best["method"],
                    "r2": round(float(r2), 3), "projection": projection,
                    "predicted_failure_at": t_now + t_fail}
        return self.rul

    @staticmethod
    def _r2(y, yhat):
        ss_res = float(np.sum((y - yhat) ** 2))
        ss_tot = float(np.sum((y - y.mean()) ** 2)) or 1e-9
        return 1 - ss_res / ss_tot

    def recommendations(self):
        recs = []
        if self.latest:
            for s in self.sensors:
                st = self.latest["sensors"].get(s["key"], {})
                if st.get("status") in ("warning", "critical"):
                    recs.append({"level": st["status"], "text": f"{s.get('label', s['key'])}: " +
                                 RECOMMENDATIONS.get((s["key"], st.get("side")), "Inspect this parameter.")})
            an = self.latest.get("anomaly")
            if an and an["is_anomaly"]:
                recs.append({"level": "warning", "text": "Anomalous operating pattern versus the learned healthy baseline — inspect the machine even though individual sensors may be in range."})
        if self.rul and self.rul.get("status") == "failed":
            recs.insert(0, {"level": "critical", "text": "Health index is below the failure threshold — stop the machine and carry out maintenance now."})
        if self.rul and self.rul.get("rul_seconds") is not None and self.rul["status"] == "degrading":
            r = self.rul["rul_seconds"]
            if r < 3600:
                recs.insert(0, {"level": "critical", "text": "Predicted to reach failure threshold within 1 hour — stop and service the machine."})
            elif r < 86400:
                recs.insert(0, {"level": "warning", "text": "Predicted failure within 24 hours — schedule maintenance for the next shift."})
            elif r < 7 * 86400:
                recs.insert(0, {"level": "info", "text": "Degradation trend detected — plan maintenance this week and order spare parts."})
        if not recs:
            recs.append({"level": "ok", "text": "Machine operating normally. No action needed."})
        return recs
