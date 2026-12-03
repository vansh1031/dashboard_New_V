#!/usr/bin/env python3
"""Generate a synthetic run-to-failure dataset with a 'rul' column (seconds to failure).

Upload it in ML Studio and pick 'rul' as the dependent parameter to train a
data-driven RUL model. Replace it with your own run-to-failure history when you have it:
any CSV with the sensor columns from config.json plus a target column works.

    python3 tools/make_sample_dataset.py  -> data/sample_run_to_failure.csv
"""
import math
import os
import random

import pandas as pd

random.seed(1)
rows, t = [], 0.0
dt = 0.5
for cycle in range(8):
    life = random.uniform(400, 900)  # seconds until failure for this run
    temp = 38.0
    steps = int(life / dt)
    for i in range(steps):
        x = i / steps
        d = (math.exp(3 * x) - 1) / (math.exp(3) - 1)
        load = 0.6 + 0.25 * math.sin(t / 40) + random.gauss(0, 0.03)
        voltage = 12.1 - 0.35 * load - 0.6 * d + random.gauss(0, 0.04)
        current = 1.2 + 2.4 * load + 1.3 * d + random.gauss(0, 0.06)
        rpm = 1500 + 60 * (voltage - 12) - 90 * load - 260 * d + random.gauss(0, 8)
        temp += (30 + 6.5 * current + 22 * d - temp) * 0.05
        vib = 0.12 + rpm / 9000 + 1.1 * d ** 1.5 + abs(random.gauss(0, 0.03 + 0.08 * d))
        rows.append({
            "timestamp": round(t, 1), "cycle": cycle,
            "temperature": round(temp + random.gauss(0, 0.25), 2), "vibration": round(vib, 3),
            "current": round(current, 3), "voltage": round(voltage, 3), "rpm": round(rpm, 1),
            "rul": round(life - i * dt, 1),
        })
        t += dt

out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "sample_run_to_failure.csv")
pd.DataFrame(rows).to_csv(out, index=False)
print(f"wrote {len(rows)} rows -> {out}")
