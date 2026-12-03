"""
assistant.py — Edge Assistant: answers questions about the monitored machine
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Rule-based, no AI model and no internet: the question is matched against
phrase lists (intents) with typo-tolerant word matching, and the answer is
built from the same live data the dashboard shows (latest reading, ML
prediction, alerts, thresholds, recommendations, machine control).

    answer(question, snapshot) -> reply dict

snapshot = {
  "reading":         latest sensor reading (dict, may be empty),
  "prediction":      latest prediction (dict, may be empty),
  "thresholds":      {field: (warning, critical)},
  "alerts":          newest-first list of alert dicts,
  "recommendations": list of {message, priority, category},
  "control":         machine control state (dict),
  "rows":            recent readings, oldest first (each has "timestamp" in ms),
  "models_loaded":   bool,
  "simulated":       bool,
}

reply = {text, table?, chart?, actions?, chips?, tag?}  (see shared/edgeai-assistant.js)
Text uses **bold** and [[ok:…]] / [[warn:…]] / [[crit:…]] status colours.
"""

import re
import time

# ─── Sensors ──────────────────────────────────────────────────
SENSORS = {
    "vRMSx":        {"label": "Velocity RMS X",     "unit": "mm/s", "names": ["velocity x", "vrmsx", "x velocity"]},
    "vRMSy":        {"label": "Velocity RMS Y",     "unit": "mm/s", "names": ["velocity y", "vrmsy", "y velocity", "velocity", "vibration", "vibrations", "vibrating"]},
    "vRMSz":        {"label": "Velocity RMS Z",     "unit": "mm/s", "names": ["velocity z", "vrmsz", "z velocity"]},
    "aRMSx":        {"label": "Acceleration RMS X", "unit": "g",    "names": ["acceleration x", "armsx", "x acceleration"]},
    "aRMSy":        {"label": "Acceleration RMS Y", "unit": "g",    "names": ["acceleration y", "armsy", "y acceleration", "acceleration"]},
    "aRMSz":        {"label": "Acceleration RMS Z", "unit": "g",    "names": ["acceleration z", "armsz", "z acceleration"]},
    "temperature":  {"label": "Temperature",        "unit": "°C",   "names": ["temperature", "temp", "heat", "hot", "overheating"]},
    "aucausticRMS": {"label": "Acoustic RMS",       "unit": "dB",   "names": ["acoustic", "sound", "noise", "loud", "aucaustic"]},
}

# ─── Glossary ─────────────────────────────────────────────────
TERMS = {
    "rul": ("Remaining Useful Life (RUL)",
            "an estimate of how many operating hours are left before the machine needs maintenance. "
            "Here it comes from the health trend and is only allowed to go down, never randomly up."),
    "health": ("Health score",
               "0–100 % summary of the machine's condition: 100 is like new. It is smoothed (EMA) so one "
               "noisy reading does not make it jump."),
    "rms": ("RMS (root mean square)",
            "the 'average strength' of a signal that swings up and down. Vibration is reported as RMS velocity "
            "(mm/s) and RMS acceleration (g)."),
    "iso": ("ISO 10816",
            "the international standard for machine vibration severity. Its velocity bands are behind the "
            "warning (1.8 mm/s) and critical (4.5 mm/s) limits used here."),
    "isolation": ("Isolation Forest",
                  "an unsupervised anomaly-detection algorithm. It builds random trees; unusual readings get "
                  "isolated in very few splits, so they are flagged as anomalies without needing labelled faults."),
    "random": ("Random Forest",
               "a supervised classifier made of many decision trees that vote. One Random Forest gives the severity "
               "(normal / warning / fault), a second one the fault type (bearing, misalignment, imbalance, overheating)."),
    "ema": ("EMA (exponential moving average)",
            "a running average that weights recent readings more. It keeps the health score steady."),
    "mqtt": ("MQTT",
             "a lightweight publish/subscribe protocol for IoT. The sensor publishes readings on 'wired/rms/#'; "
             "the backend publishes STOP (1) / RUN (0) on the control topic."),
    "kmeans": ("K-Means",
               "a clustering algorithm that groups similar readings; used in the unsupervised model to describe "
               "operating states."),
    "bearing": ("Bearing fault",
                "wear or damage of a rolling bearing. Usually shows as rising high-frequency acceleration and noise, "
                "later as heat."),
    "misalignment": ("Misalignment",
                     "the motor and driven shafts are not on one line. Typically raises axial vibration and the coupling runs hot."),
    "imbalance": ("Imbalance",
                  "the rotor's mass is not evenly spread, so it shakes once per revolution: radial velocity rises."),
}
TERM_NAMES = {
    "rul": ["rul", "remaining useful life", "useful life"],
    "health": ["health score"],
    "rms": ["rms", "root mean square"],
    "iso": ["iso 10816", "iso"],
    "isolation": ["isolation forest", "isolation"],
    "random": ["random forest"],
    "ema": ["ema", "moving average", "exponential moving average"],
    "mqtt": ["mqtt"],
    "kmeans": ["kmeans", "k means", "clustering"],
    "bearing": ["bearing", "bearings"],
    "misalignment": ["misalignment", "misaligned", "alignment"],
    "imbalance": ["imbalance", "unbalance", "unbalanced"],
}

# ─── Intents (phrase lists; more words matched = higher score) ─
INTENTS = [
    ("greet",    ["hi", "hello", "hey", "good morning", "good evening", "namaste", "thanks", "thank you"], 1),
    ("help",     ["help", "what can you do", "what can i ask", "how do i use", "options", "commands"], 1),
    ("tech",     ["how does it work", "how do you work", "which algorithm", "what algorithm", "algorithms",
                  "which model", "what model", "machine learning", "ml model", "technology", "tech stack",
                  "how is it built", "are you an ai", "are you ai", "llm", "chatgpt", "how do you know",
                  "how is risk calculated", "how is health calculated"], 2),
    ("define",   ["what is", "what does", "what are", "meaning of", "define", "explain", "stands for"], 1),
    ("rul",      ["remaining useful life", "how long", "when will it fail", "time to failure", "hours left",
                  "time left", "rul", "life left", "until failure", "next maintenance"], 2),
    ("risk",     ["failure risk", "risk", "chance of failure", "probability", "likely to fail", "will it fail",
                  "fail"], 2),
    ("fault",    ["fault", "what is wrong", "whats wrong", "problem", "issue", "diagnosis", "diagnose", "why",
                  "cause", "root cause", "anomaly", "abnormal"], 2),
    ("alerts",   ["alerts", "alert", "alarms", "alarm", "warnings", "notifications", "unacknowledged"], 2),
    ("advice",   ["what should i do", "recommendation", "recommendations", "recommend", "advice", "suggest",
                  "maintenance", "action", "fix", "next step", "next steps"], 2),
    ("control",  ["motor", "stop", "stopped", "shutdown", "shut down", "running", "is it running", "run",
                  "auto shutdown", "resume", "control"], 2),
    ("limits",   ["threshold", "thresholds", "limit", "limits", "warning level", "critical level", "safe range",
                  "normal range", "max allowed"], 2),
    ("trend",    ["trend", "history", "last", "past", "over time", "graph", "chart", "plot", "rising", "increasing",
                  "going up", "falling", "minutes", "hour"], 1),
    ("sensors",  ["all sensors", "all readings", "sensor values", "readings", "current values", "live values",
                  "data now", "sensors"], 2),
    ("status",   ["status", "how is", "how's", "hows", "condition", "health", "doing", "ok", "okay", "fine",
                  "healthy", "summary", "overview", "state"], 1),
    ("source",   ["simulated", "real data", "real sensor", "is this live", "fake", "where does the data come from",
                  "data source", "connected"], 2),
]

OFF_TOPIC = re.compile(r"\b(weather|joke|movie|song|news|cricket|football|recipe|stock price|bitcoin|"
                       r"capital of|president|prime minister|who won|poem)\b")

STATUS_WORD = {"normal": "ok", "warning": "warn", "critical": "crit"}

CHIPS = ["How is the machine?", "What fault is it?", "Failure risk and RUL", "Show temperature trend",
         "Any alerts?", "What should I do?", "Which algorithms are used?"]

# ─── Matching helpers ─────────────────────────────────────────
def normalize(text):
    t = (text or "").lower().replace("’", "'")
    t = re.sub(r"[^a-z0-9°.%' -]+", " ", t)
    t = t.replace("'", "")
    return re.sub(r"\s+", " ", t).strip()


def tokens(text):
    return [w for w in re.split(r"[ \-]+", normalize(text)) if w]


def _lev(a, b):
    """Damerau-Levenshtein (optimal string alignment) distance."""
    d = [[0] * (len(b) + 1) for _ in range(len(a) + 1)]
    for i in range(len(a) + 1):
        d[i][0] = i
    for j in range(len(b) + 1):
        d[0][j] = j
    for i in range(1, len(a) + 1):
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                d[i][j] = min(d[i][j], d[i - 2][j - 2] + 1)
    return d[len(a)][len(b)]


def similar(a, b):
    """Same word allowing typos; short words (< 5 letters) must match exactly."""
    if a == b:
        return True
    if len(a) < 5 or len(b) < 5:
        return False
    if a.startswith(b) or b.startswith(a):
        return True
    if a[0] != b[0]:          # typos rarely hit the first letter ("readings" is not "bearings")
        return False
    return _lev(a, b) <= (2 if max(len(a), len(b)) >= 9 else 1)


def has_phrase(toks, phrase):
    p = tokens(phrase)
    for i in range(len(toks) - len(p) + 1):
        if all(similar(toks[i + k], p[k]) for k in range(len(p))):
            return True
    return False


def match_intents(toks):
    scores = {}
    for name, phrases, weight in INTENTS:
        s = sum(len(tokens(p)) for p in phrases if has_phrase(toks, p)) * weight
        if s:
            scores[name] = s
    return scores


def find_sensors(toks):
    """Sensor fields named in the question, most specific name first ("velocity x" before "velocity")."""
    found = []
    used = set()
    names = sorted(((len(tokens(n)), f, n) for f, s in SENSORS.items() for n in s["names"]), reverse=True)
    for _, field, name in names:
        p = tokens(name)
        for i in range(len(toks) - len(p) + 1):
            span = set(range(i, i + len(p)))
            if span & used:
                continue
            if all(similar(toks[i + k], p[k]) for k in range(len(p))):
                used |= span
                if field not in found:
                    found.append(field)
                break
    # "x", "y", "z" axis with a family word: "vibration on the z axis"
    axis = next((a for a in ("x", "y", "z") if a in toks), None)
    if axis and found:
        fam = "vRMS" if found[0].startswith("vRMS") else "aRMS" if found[0].startswith("aRMS") else None
        if fam:
            found[0] = fam + axis
    return found


def find_term(toks):
    best = None
    for key, names in TERM_NAMES.items():
        for n in names:
            if has_phrase(toks, n) and (best is None or len(tokens(n)) > best[1]):
                best = (key, len(tokens(n)))
    return best[0] if best else None


def time_window_s(text):
    """"last 10 minutes" → 600, "past hour" → 3600; default None."""
    t = normalize(text)
    m = re.search(r"(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b", t)
    if m:
        n, u = float(m.group(1)), m.group(2)
        return n * (3600 if u.startswith("h") else 60 if u.startswith("m") else 1)
    if re.search(r"\b(an|last|past|the) hour\b", t):
        return 3600
    if re.search(r"\b(a|last|past) minute\b", t):
        return 60
    return None


# ─── Formatting helpers ───────────────────────────────────────
def fmt(v, digits=2):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return "–"
    return f"{v:.{digits}f}".rstrip("0").rstrip(".") if digits else f"{v:.0f}"


def level_of(field, value, thresholds):
    w, c = thresholds.get(field, (None, None))
    try:
        value = float(value)
    except (TypeError, ValueError):
        return "normal"
    if c is not None and value >= c:
        return "critical"
    if w is not None and value >= w:
        return "warning"
    return "normal"


def badge(level, text=None):
    return f"[[{STATUS_WORD.get(level, 'ok')}:{text or level}]]"


def ago(ts_ms, now_ms):
    s = max(0, (now_ms - ts_ms) / 1000)
    if s < 90:
        return f"{s:.0f} s ago"
    if s < 5400:
        return f"{s / 60:.0f} min ago"
    return f"{s / 3600:.1f} h ago"


def span_label(seconds):
    if seconds < 120:
        return f"{seconds:.0f} seconds"
    if seconds < 7200:
        return f"{seconds / 60:.0f} minutes"
    return f"{seconds / 3600:.1f} hours"


# ─── Answer builders ──────────────────────────────────────────
class _Ctx:
    def __init__(self, snap):
        self.reading = snap.get("reading") or {}
        self.pred = snap.get("prediction") or {}
        self.th = snap.get("thresholds") or {}
        self.alerts = snap.get("alerts") or []
        self.recs = snap.get("recommendations") or []
        self.control = snap.get("control") or {}
        self.rows = snap.get("rows") or []
        self.models_loaded = bool(snap.get("models_loaded"))
        self.simulated = bool(snap.get("simulated"))
        self.now_ms = snap.get("now_ms") or time.time() * 1000

    @property
    def tag(self):
        return "Simulated data" if self.simulated else "Live sensor data"


def _no_data():
    return {"text": "No sensor reading has arrived yet, so I can't tell you about the machine. "
                    "Check that the sensor (or the built-in simulator) is running — it usually takes a few seconds after start.",
            "chips": ["How does it work?", "What can you do?"]}


def answer_status(c):
    p = c.pred
    status = p.get("status", "normal")
    fault = p.get("fault_type", "none")
    lines = [f"The machine is {badge(status, status.upper())}: health **{fmt(p.get('health_score'), 0)} %**, "
             f"failure risk **{fmt(p.get('failure_risk'), 0)} %**, about **{fmt(p.get('rul_hours'), 0)} h** of useful life left."]
    if p.get("motor_off"):
        lines.append("The motor looks **switched off** (all vibration near zero), so alarms are held back.")
    elif fault and fault != "none":
        src = "a threshold rule" if p.get("fault_source") == "rule" else "the ML model"
        lines.append(f"Detected fault: **{fault}** ({fmt((p.get('confidence') or 0) * 100, 0)} % confidence, from {src}).")
    else:
        lines.append("No fault is detected.")
    bad = [(f, c.reading.get(f)) for f in SENSORS if level_of(f, c.reading.get(f), c.th) != "normal"]
    if bad:
        lines.append("Out of range: " + ", ".join(
            f"{SENSORS[f]['label']} {fmt(v)} {SENSORS[f]['unit']} {badge(level_of(f, v, c.th))}" for f, v in bad) + ".")
    trend = p.get("trend")
    if isinstance(trend, (int, float)) and abs(trend) > 0.05:
        lines.append("The condition is **getting worse**." if trend > 0 else "The condition is **improving**.")
    return {"text": "\n".join(lines), "tag": c.tag,
            "actions": [{"label": "Show live sensors", "action": {"type": "scroll", "target": "sensors"}}],
            "chips": ["What fault is it?", "What should I do?", "Show vibration trend", "Any alerts?"]}


def answer_sensors(c):
    rows = []
    for f, s in SENSORS.items():
        v = c.reading.get(f)
        w, cr = c.th.get(f, (None, None))
        lvl = level_of(f, v, c.th)
        rows.append([s["label"], f"{fmt(v)} {s['unit']}", f"{fmt(w)} / {fmt(cr)}", badge(lvl)])
    return {"text": "Current readings from the sensor:", "tag": c.tag,
            "table": {"head": ["Sensor", "Now", "Warn / Crit", "Level"], "rows": rows},
            "chips": ["Show temperature trend", "Which sensor is worst?", "What are the limits?"]}


def answer_sensor(c, field):
    s = SENSORS[field]
    v = c.reading.get(field)
    w, cr = c.th.get(field, (None, None))
    lvl = level_of(field, v, c.th)
    text = (f"**{s['label']}** is **{fmt(v)} {s['unit']}** {badge(lvl)}. "
            f"Warning starts at {fmt(w)} {s['unit']}, critical at {fmt(cr)} {s['unit']}.")
    vals = [r.get(field) for r in c.rows[-150:] if isinstance(r.get(field), (int, float))]
    if len(vals) >= 5:
        text += f" Over the last {len(vals)} readings it ranged {fmt(min(vals))}–{fmt(max(vals))} {s['unit']}."
    return {"text": text, "tag": c.tag,
            "chips": [f"{s['label']} trend last 10 minutes", "What are the limits?", "How is the machine?"]}


def answer_trend(c, field, window_s):
    s = SENSORS[field]
    window_s = window_s or 600
    since = c.now_ms - window_s * 1000
    pts = [r for r in c.rows if r.get("timestamp", 0) >= since and isinstance(r.get(field), (int, float))]
    if len(pts) < 3:
        return {"text": f"I don't have enough {s['label'].lower()} readings for the last {span_label(window_s)} yet "
                        f"(the assistant sees readings since the backend started). Try the History page for older data.",
                "actions": [{"label": "Open History", "action": {"type": "route", "to": "/history"}}]}
    step = max(1, len(pts) // 120)
    sample = pts[::step]
    if sample[-1] is not pts[-1]:
        sample.append(pts[-1])
    vals = [p[field] for p in pts]
    w, cr = c.th.get(field, (None, None))
    first, last = vals[0], vals[-1]
    half = max(1, len(vals) // 3)
    change = sum(vals[-half:]) / half - sum(vals[:half]) / half
    rel = change / (abs(sum(vals) / len(vals)) or 1)
    direction = "rising" if rel > 0.05 else "falling" if rel < -0.05 else "steady"
    above = sum(1 for v in vals if w is not None and v >= w) * 100 / len(vals)
    actual_span = (pts[-1]["timestamp"] - pts[0]["timestamp"]) / 1000
    text = (f"**{s['label']}**, last {span_label(actual_span)}: now **{fmt(last)} {s['unit']}** "
            f"{badge(level_of(field, last, c.th))}, min {fmt(min(vals))} · avg {fmt(sum(vals) / len(vals))} · max {fmt(max(vals))}. "
            f"The trend is **{direction}** (started at {fmt(first)}).")
    if above:
        text += f" It was above the warning level in {above:.0f} % of readings."
    return {"text": text, "tag": c.tag,
            "chart": {"label": f"{s['label']} ({s['unit']})", "points": [{"t": p["timestamp"], "v": p[field]} for p in sample],
                      "warn": w, "crit": cr, "from": ago(pts[0]["timestamp"], c.now_ms), "to": "now"},
            "actions": [{"label": "Open History", "action": {"type": "route", "to": "/history"}}],
            "chips": ["Show temperature trend", "Show acoustic trend", "How is the machine?"]}


def worst_sensor(c):
    best = None
    for f in SENSORS:
        v = c.reading.get(f)
        w, cr = c.th.get(f, (None, None))
        if not isinstance(v, (int, float)) or not cr:
            continue
        ratio = v / cr
        if best is None or ratio > best[1]:
            best = (f, ratio)
    return best


def answer_worst(c):
    best = worst_sensor(c)
    if not best:
        return _no_data()
    f, ratio = best
    s = SENSORS[f]
    v = c.reading.get(f)
    return {"text": f"Closest to its limit: **{s['label']}** at {fmt(v)} {s['unit']} {badge(level_of(f, v, c.th))} "
                    f"— {ratio * 100:.0f} % of the critical level.", "tag": c.tag,
            "chips": [f"Show {s['label'].lower()} trend", "What should I do?"]}


def answer_fault(c):
    p = c.pred
    fault = p.get("fault_type", "none")
    status = p.get("status", "normal")
    if p.get("motor_off"):
        return {"text": "The motor is off (vibration near zero), so no fault is being diagnosed right now.", "tag": c.tag}
    if not fault or fault == "none":
        text = f"No fault detected — the machine is {badge(status)}."
        best = worst_sensor(c)
        if best and best[1] >= 0.6:
            s = SENSORS[best[0]]
            text += f" The sensor closest to its limit is {s['label']} ({best[1] * 100:.0f} % of critical)."
        return {"text": text, "tag": c.tag, "chips": ["Failure risk and RUL", "Show vibration trend"]}
    src = ("a **threshold rule** (a sensor crossed its ISO / safety limit)" if p.get("fault_source") == "rule"
           else "the **Random Forest fault classifier**")
    text = (f"Detected fault: **{fault}** {badge(status)} with {fmt((p.get('confidence') or 0) * 100, 0)} % confidence, "
            f"found by {src}.")
    key = {"bearing fault": "bearing", "misalignment": "misalignment", "imbalance": "imbalance"}.get(fault)
    if key:
        text += f"\n{TERMS[key][0]}: {TERMS[key][1]}"
    elif fault == "overheating":
        text += f"\nTemperature is {fmt(c.reading.get('temperature'))} °C — check cooling, lubrication and load."
    elif fault == "high vibration":
        text += f"\nVelocity is {fmt(c.reading.get('vRMSy'))} mm/s — above the ISO 10816 limit; check mounting and looseness."
    bad = [f for f in SENSORS if level_of(f, c.reading.get(f), c.th) != "normal"]
    if bad:
        text += "\nSensors out of range: " + ", ".join(SENSORS[f]["label"] for f in bad) + "."
    return {"text": text, "tag": c.tag, "chips": ["What should I do?", "Failure risk and RUL", "Any alerts?"]}


def answer_risk(c, rul_first=False):
    p = c.pred
    risk, rul, health = p.get("failure_risk"), p.get("rul_hours"), p.get("health_score")
    lvl = "critical" if (risk or 0) >= 70 else "warning" if (risk or 0) >= 35 else "normal"
    days = (rul or 0) / 24
    rul_txt = f"about **{fmt(rul, 0)} h** of useful life left" + (f" (≈ {days:.1f} days of running)" if days >= 1 else "")
    risk_txt = f"failure risk is **{fmt(risk, 0)} %** {badge(lvl)}"
    text = (rul_txt[0].upper() + rul_txt[1:] + "; " + risk_txt) if rul_first else (risk_txt[0].upper() + risk_txt[1:] + ", " + rul_txt)
    text += f". Health score {fmt(health, 0)} %."
    trend = p.get("trend")
    if isinstance(trend, (int, float)):
        text += (" Readings are trending worse, so RUL may keep falling." if trend > 0.05 else
                 " Readings are stable." if trend > -0.05 else " Readings are improving.")
    text += "\nRUL is estimated from the health trend and only ever decreases between maintenance."
    return {"text": text, "tag": c.tag, "chips": ["What fault is it?", "What should I do?", "What is RUL?"]}


def answer_alerts(c, window_s=None):
    alerts = c.alerts
    if window_s:
        alerts = [a for a in alerts if a.get("timestamp", 0) >= c.now_ms - window_s * 1000]
    open_ = [a for a in alerts if not a.get("acknowledged")]
    if not alerts:
        return {"text": "No alerts" + (f" in the last {span_label(window_s)}" if window_s else "") + ". " + badge("normal", "All clear"),
                "tag": c.tag}
    crit = sum(1 for a in open_ if a.get("severity") == "critical")
    rows = [[ago(a.get("timestamp", c.now_ms), c.now_ms), badge(a.get("severity", "warning"), a.get("severity", "warning")),
             a.get("message", ""), "yes" if a.get("acknowledged") else "no"] for a in alerts[:8]]
    text = (f"**{len(open_)}** unacknowledged alert{'s' if len(open_) != 1 else ''}"
            + (f", {crit} critical" if crit else "") + f". Latest {len(rows)}:")
    return {"text": text, "tag": c.tag, "table": {"head": ["When", "Severity", "Message", "Ack"], "rows": rows},
            "actions": [{"label": "Go to alert panel", "action": {"type": "scroll", "target": "alerts"}}],
            "chips": ["What fault is it?", "What should I do?"]}


def answer_advice(c):
    if not c.recs:
        return {"text": "No recommendations right now.", "tag": c.tag}
    order = {"high": 0, "medium": 1, "low": 2}
    recs = sorted(c.recs, key=lambda r: order.get(r.get("priority"), 3))
    lvl = {"high": "critical", "medium": "warning", "low": "normal"}
    rows = [[badge(lvl.get(r.get("priority"), "normal"), r.get("priority", "")), r.get("message", ""), r.get("category", "")] for r in recs]
    return {"text": "Recommended actions, most urgent first:", "tag": c.tag,
            "table": {"head": ["Priority", "Action", "Type"], "rows": rows},
            "actions": [{"label": "Go to recommendations", "action": {"type": "scroll", "target": "recommendations"}}]}


def answer_control(c):
    ctl, p = c.control, c.pred
    lines = []
    if p.get("motor_off"):
        lines.append("The motor appears **off** (vibration near zero).")
    else:
        lines.append(f"The motor is **running**; machine status {badge(p.get('status', 'normal'))}.")
    if ctl.get("enabled"):
        lines.append("Automatic shutdown is **enabled**: on a critical condition the backend publishes STOP (1) over MQTT.")
    else:
        lines.append("Automatic shutdown is **disabled**.")
    if ctl.get("last_cmd"):
        when = ago(ctl["last_cmd_ts"] * 1000 if ctl.get("last_cmd_ts", 0) < 1e11 else ctl["last_cmd_ts"], c.now_ms) if ctl.get("last_cmd_ts") else ""
        lines.append(f"Last command: **{ctl['last_cmd']}** {when}" + (f" — {ctl['last_reason']}" if ctl.get("last_reason") else "") + ".")
    if ctl.get("holding_stop"):
        lines.append(badge("critical", "Holding STOP") + (" — resumes automatically after recovery." if ctl.get("auto_resume")
                                                     else " — an operator must resume it."))
    lines.append("MQTT broker: " + ("connected" if ctl.get("mqtt_connected") else "**not connected**") + ".")
    return {"text": "\n".join(lines), "tag": c.tag,
            "actions": [{"label": "Go to machine control", "action": {"type": "scroll", "target": "control"}}]}


def answer_limits(c, fields=None):
    fields = fields or list(SENSORS)
    rows = [[SENSORS[f]["label"], f"{fmt(c.th.get(f, (None, None))[0])} {SENSORS[f]['unit']}",
             f"{fmt(c.th.get(f, (None, None))[1])} {SENSORS[f]['unit']}"] for f in fields]
    return {"text": "Alert limits (vibration bands follow ISO 10816):",
            "table": {"head": ["Sensor", "Warning from", "Critical from"], "rows": rows}}


def answer_source(c):
    if c.simulated:
        return {"text": "Right now the data is **simulated**: no real sensor has sent a reading yet, so the built-in synthetic "
                        "sensor drives the dashboard (it plays a demo scenario with a slowly developing fault). "
                        "As soon as a real MQTT reading arrives, the simulator stops.", "tag": c.tag}
    return {"text": "The data is **live** from the real sensor over MQTT.", "tag": c.tag}


def answer_tech(c):
    rows = [
        ["Fault severity", "Random Forest classifier (scikit-learn)"],
        ["Fault type", "Random Forest — bearing / misalignment / imbalance / overheating"],
        ["Anomaly detection", "Isolation Forest (unsupervised)"],
        ["Operating states", "K-Means clustering"],
        ["Health score", "Model output smoothed with EMA over a 30-reading window"],
        ["RUL", "Health-trend extrapolation, decrease-only"],
        ["Safety rules", "ISO 10816 vibration thresholds + temperature / acoustic limits"],
        ["Data in", "MQTT → Flask (Python) → SQLite; live push with Server-Sent Events"],
        ["Dashboard", "React + TypeScript, Recharts charts, Three.js 3D machine"],
        ["This assistant", "Rule-based intent matching, typo-tolerant, no AI model, offline"],
    ]
    ml = "The trained ML models are loaded." if c.models_loaded else "The ML model files are missing, so threshold rules are used."
    return {"text": f"How EDGE AI works ({ml}):", "table": {"head": ["Part", "Technology"], "rows": rows},
            "chips": ["What is Isolation Forest?", "What is Random Forest?", "What is RUL?"]}


def answer_define(term):
    name, desc = TERMS[term]
    return {"text": f"**{name}** is {desc}"}


def answer_help():
    return {"text": "I answer from this machine's live data. Try:\n"
                    "• **How is the machine?** — status, health, risk\n"
                    "• **What fault is it?** — diagnosis and confidence\n"
                    "• **Temperature trend last 10 minutes** — chart\n"
                    "• **Any alerts?** · **What should I do?**\n"
                    "• **Is the motor stopped?** · **What are the limits?**\n"
                    "• **Which algorithms are used?** · **What is RUL?**",
            "chips": CHIPS}


def answer(question, snapshot):
    q = (question or "").strip()
    if not q:
        return answer_help()
    toks = tokens(q)
    c = _Ctx(snapshot)
    scores = match_intents(toks)
    fields = find_sensors(toks)
    term = find_term(toks)
    window = time_window_s(q)

    if OFF_TOPIC.search(normalize(q)) and not fields and not scores.get("fault") and not scores.get("status", 0) > 1:
        return {"text": "I can only help with this machine and the EDGE AI dashboard — its sensors, health, faults, "
                        "alerts and the algorithms behind them.", "chips": CHIPS}

    # Definitions first: "what is RUL?" / "explain isolation forest"
    # (a bare "RUL" / "health" asks for the value, not the definition)
    if term and not window and (scores.get("define") or (len(toks) <= 2 and term not in ("rul", "health"))):
        return answer_define(term)

    if not scores and not fields:
        if term:
            return answer_define(term)
        return {"text": "Sorry, I didn't get that. I can tell you about the machine's status, faults, sensors, trends, "
                        "alerts and recommendations.", "chips": CHIPS}

    best = max(scores, key=scores.get) if scores else None
    if best == "greet" and len(toks) > 3:
        scores.pop("greet")
        best = max(scores, key=scores.get) if scores else None
    if best == "help":
        return answer_help()
    if best == "greet":
        return {"text": "Hello! Ask me how the machine is doing, what fault it has, or tap a suggestion.", "chips": CHIPS}
    if best == "tech":
        return answer_tech(c)
    if best == "source":
        return answer_source(c)
    if best == "limits" or (best == "define" and scores.get("limits")):
        return answer_limits(c, fields or None)

    if not c.reading or not c.pred:
        return _no_data()

    # Sensor questions: trend/chart, or the current value
    if fields and (scores.get("trend") or window):
        return answer_trend(c, fields[0], window)
    if best == "trend" and not fields:
        return answer_trend(c, "vRMSy", window)
    if best == "alerts":
        return answer_alerts(c, window)
    if re.search(r"\b(worst|highest|closest|most at risk|which sensor)\b", normalize(q)):
        return answer_worst(c)
    if fields and best not in ("fault", "advice", "control", "rul", "risk", "alerts"):
        return answer_sensor(c, fields[0]) if len(fields) == 1 else answer_sensors(c)
    if best == "sensors":
        return answer_sensors(c)
    if best == "rul":
        return answer_risk(c, rul_first=True)
    if best == "risk":
        return answer_risk(c)
    if best == "fault":
        return answer_fault(c)
    if best == "advice":
        return answer_advice(c)
    if best == "control":
        return answer_control(c)
    if best == "define" and term:
        return answer_define(term)
    return answer_status(c)
