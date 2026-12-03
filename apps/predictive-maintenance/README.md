# Predictive Maintenance for Jetson AGX Orin

A web app that runs on a Jetson AGX Orin. It reads sensor data from an Arduino Uno over USB and:

1. **Prediction (ML Studio)**: you pick a *dependent parameter* (the target, e.g. motor temperature), the *independent parameters* (inputs) and an **ML algorithm**. The app trains the model, shows how accurate it is, and then predicts the target live from incoming sensor data. It can estimate the value **now** (a "virtual sensor") or **forecast it N samples ahead**.
2. **Machine health monitoring**: each sensor gets a status (normal / elevated / warning / critical). These combine into a 0–100 **Health Index**, and an Isolation Forest flags **anomalies** against a healthy baseline. You also get an alert log and maintenance advice.
3. **Remaining Useful Life (RUL)**: linear and exponential (accelerating-wear) degradation models are fitted to the health trend and projected forward to the failure threshold. You can also train a **data-driven RUL model** on run-to-failure history (see below).

You open the dashboard in a browser on any PC, tablet or phone on the same network: `http://<jetson-ip>:5000`. It works offline, because Chart.js is bundled.

```
Arduino Uno ──USB serial (JSON @ 2 Hz)──► Jetson AGX Orin
  LM35, ADXL335, ACS712,                 ├─ serial reader / simulator
  voltage divider, IR RPM                ├─ ring buffer + CSV log (data/sensor_log.csv)
                                         ├─ Health Index · anomaly · RUL
                                         ├─ ML models (scikit-learn, XGBoost, LSTM on GPU)
                                         └─ Flask/Waitress web server :5000 ──► browser
```

---

## 1. Quick start (no hardware needed)

```bash
pip3 install -r requirements.txt
python3 run.py --simulate
```

Open http://localhost:5000. The simulator is a motor that **wears out over about 10 minutes**, so health drops and an RUL appears. Press **Mark maintenance done** to reset it.

A suggested demo:
1. After about 2–3 minutes (one full load cycle): go to **Health & RUL** and click **Learn healthy baseline**.
2. Go to **ML Studio**, choose *Ridge* or *Linear*, set target *Motor Temperature*, inputs *Current, Vibration, Speed, Voltage*, and click **Train & activate**.
3. Watch **Live Prediction** and **Health & RUL** as the machine degrades. As wear builds up, the measured temperature pulls away from the model's "healthy" estimate. That gap is itself an early fault signal.
4. Upload `data/sample_run_to_failure.csv` in ML Studio and train an ML model with `rul` as the target.

## 2. Arduino Uno

Upload `arduino/sensor_node/sensor_node.ino` with the Arduino IDE.

| Pin | Sensor | Reported as |
|---|---|---|
| A0 | LM35 temperature | `temperature` °C |
| A1 | ADXL335 accelerometer (Z axis, 3.3 V supply) | `vibration` g RMS |
| A2 | ACS712‑05B current sensor | `current` A |
| A3 | Voltage sensor module (divider, ratio 5) | `voltage` V |
| D2 | IR / Hall pulse sensor on the shaft | `rpm` |

Edit the calibration constants at the top of the sketch to match your parts. The sketch prints one JSON line every 500 ms:
```
{"temperature":41.20,"vibration":0.284,"current":2.710,"voltage":12.080,"rpm":1492.0}
```
The Jetson also accepts `key=value,key=value` lines, or plain CSV in the sensor order from `config.json`.

**Using different sensors:** print them with any key name, then add a matching entry to `sensors` in `config.json` with its unit and limits. The dashboard, health index and ML Studio pick it up automatically.

## 3. Install on the Jetson AGX Orin

```bash
cd predictive-maintenance
chmod +x deploy/setup_jetson.sh
./deploy/setup_jetson.sh        # venv, packages, dialout group, systemd service on boot
```
Log out and back in once, so the `dialout` group can open `/dev/ttyACM0`. Useful commands:
```bash
sudo systemctl status pdm        # service status
journalctl -u pdm -f             # live logs
python3 run.py --port /dev/ttyACM0   # run by hand on a specific port
```
`config.json → source.mode` controls the data source: `auto` uses the Arduino if one is plugged in and the simulator otherwise. You can also choose `serial` or `simulator`. You can switch sources at runtime in the **Data Source** tab.

### GPU models (optional)
- **LSTM Deep Learning (GPU)** appears when PyTorch is installed. On the Orin, use **NVIDIA's JetPack wheel**, not the generic PyPI wheel, because the PyPI wheel has no Jetson CUDA. Follow NVIDIA's *"Installing PyTorch for Jetson Platform"* guide for your JetPack version, then check with `python3 -c "import torch; print(torch.cuda.is_available())"`. Because the setup script creates the venv with `--system-site-packages`, it can see a system-wide install.
- **XGBoost** appears when `pip install xgboost` succeeds. It uses CUDA if your build supports it.

The scikit-learn models run on the Orin's 12-core ARM CPU, which is plenty for this data size.

## 4. Using the app

| Tab | What it does |
|---|---|
| **Dashboard** | Health gauge, RUL, anomaly status, active model, live sensor cards (click a card to chart it), maintenance advice, alert log |
| **ML Studio** | Choose dataset (live log or uploaded CSV) → algorithm → dependent parameter → inputs → lags/horizon → **Train & activate**. Shows R², MAE, RMSE, MAPE, a test-set actual-vs-predicted chart, input importance and a model library (use/view/delete) |
| **Live Prediction** | Choose which trained model runs live; predicted vs measured chart and rolling error |
| **Health & RUL** | Health Index trend with RUL projection, per-sensor scores, learn/clear anomaly baseline, maintenance reset |
| **Data Source** | Arduino or simulator, serial port scan, connection status, CSV export, sensor limits |

**Algorithms:** Linear, Ridge, Random Forest, Extra Trees, Gradient Boosting, SVR, KNN, Neural Network (MLP), plus XGBoost and LSTM when those are installed.

**Lags and horizon:**
- *Lags = 3* feeds the last 3 samples of each input to the model, which gives it time context.
- *Horizon = 0* estimates the target now from the other sensors. If the estimate drifts from the measured value, the machine is behaving differently from how it did in training.
- *Horizon = 20* at 2 Hz predicts 10 seconds ahead. With a horizon of 1 or more, the target itself may also be an input.

Training uses a **chronological 80/20 split**: the model is always tested on data that comes *after* its training data. Models are saved in `data/models/` and reload after a restart.

**Training tips:** collect data across the whole operating range (different loads, warm and cold, and ideally some worn operation) before you trust a model. Tree models such as Random Forest cannot predict values outside what they have seen. Linear, MLP and LSTM models extrapolate better.

### Data-driven RUL model
If you have run-to-failure history, upload a CSV in ML Studio that has the sensor columns and an `rul` column (time to failure), then choose `rul` as the dependent parameter. A sample file is included:
```bash
python3 tools/make_sample_dataset.py     # -> data/sample_run_to_failure.csv
```
With the sample data, Random Forest reaches R² ≈ 0.9. The trained model runs live like any other model, so you see the ML RUL next to the trend-based RUL.

## 5. How the health index and RUL are calculated

- **Sensor score** is 1.0 inside the normal band and falls linearly to 0 at the critical limit. Both high and low limits are supported. Limits are in `config.json`.
- **Health Index** = 100 × (0.7 × weighted mean score + 0.3 × worst score) × (1 − 0.3 × anomaly severity), smoothed with an EMA.
- **States:** healthy ≥ 60 > degraded ≥ 30 > critical. The thresholds are under `health` in `config.json`.
- **RUL:** over the last `rul_window_seconds` (recent points weighted more), the app fits HI = a + b·t and 100 − HI = a·e^(bt), picks the better fit, and solves for the time when HI reaches `failure_threshold`. To avoid false alarms, it reports *Stable* unless R² ≥ `rul_min_r2` and the HI fell by at least `rul_min_drop` points.

Set the limits from your motor's datasheet and your own baseline measurements. The defaults suit a small 12 V DC motor.

## 6. Project layout
```
run.py                     start the server
config.json                sensors, limits, serial port, health settings
app/sources.py             Arduino serial reader + simulator
app/datastore.py           ring buffer + CSV logging
app/ml.py                  algorithms, training, LSTM, live predictor
app/health.py              health index, anomaly detection, RUL, recommendations
app/server.py              REST API (Flask)
static/                    dashboard (HTML/CSS/JS, bundled Chart.js)
arduino/sensor_node/       Arduino Uno sketch
deploy/                    Jetson setup script + systemd service
tools/                     sample run-to-failure dataset generator
```

### REST API (for integration with PLC/SCADA/MQTT bridges)
`GET /api/live?since=<unix_ts>` returns samples, health, RUL, predictions and alerts. Other endpoints:
`GET /api/export.csv`, `POST /api/train`, `GET /api/models`, `POST /api/models/activate`, `POST /api/health/baseline`, `POST /api/maintenance`, `POST /api/source`, `GET /api/ports`.

> There is no authentication. Run it on a trusted plant network, or put it behind a reverse proxy with a login.
