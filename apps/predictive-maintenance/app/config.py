import json
import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.environ.get("PDM_CONFIG", os.path.join(BASE_DIR, "config.json"))
DATA_DIR = os.path.join(BASE_DIR, "data")
MODEL_DIR = os.path.join(DATA_DIR, "models")
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")


def load_config():
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    for d in (DATA_DIR, MODEL_DIR, UPLOAD_DIR):
        os.makedirs(d, exist_ok=True)
    if not os.path.isabs(cfg.get("log_csv", "")):
        cfg["log_csv"] = os.path.join(BASE_DIR, cfg.get("log_csv", "data/sensor_log.csv"))
    return cfg


def sensor_keys(cfg):
    return [s["key"] for s in cfg["sensors"]]
