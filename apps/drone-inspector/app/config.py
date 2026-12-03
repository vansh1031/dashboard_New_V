"""Central configuration. Every value can be overridden with an environment variable.

The drone mode chosen in the web UI (simulator / DJI Tello) is remembered in
data/runtime.json, so the app comes back in the same mode after a reboot.
"""
import json
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

# Never let a model library try to download anything: the app must start offline.
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


class Settings:
    # --- Drone -----------------------------------------------------------
    # "mock" = built-in simulator (no hardware), "tello" = real DJI Tello over Wi-Fi
    drone_mode: str = os.getenv("DRONE_MODE", "mock").lower()
    tello_host: str = os.getenv("TELLO_HOST", "192.168.10.1")
    # djitellopy >= 2.5 returns RGB frames; older versions return BGR
    tello_frame_rgb: bool = _bool("TELLO_FRAME_RGB", True)
    tello_response_timeout: int = int(os.getenv("TELLO_RESPONSE_TIMEOUT", "15"))

    # --- Flight safety ---------------------------------------------------
    min_battery: int = int(os.getenv("MIN_BATTERY", "25"))          # % required to start a mission
    land_battery: int = int(os.getenv("LAND_BATTERY", "12"))        # % forces return/land mid-mission
    min_altitude_cm: int = int(os.getenv("MIN_ALTITUDE_CM", "40"))
    max_altitude_cm: int = int(os.getenv("MAX_ALTITUDE_CM", "250"))
    geofence_cm: int = int(os.getenv("GEOFENCE_CM", "600"))         # max |x| and |y| from origin
    max_step_cm: int = int(os.getenv("MAX_STEP_CM", "300"))         # longest single 'go' command
    default_speed: int = int(os.getenv("DEFAULT_SPEED", "40"))      # cm/s (Tello: 10-100)

    # --- Simulator -------------------------------------------------------
    sim_speedup: float = float(os.getenv("SIM_SPEEDUP", "3.0"))     # >1 = simulated flight runs faster

    # --- Classifier ------------------------------------------------------
    # Comma-separated fallback chain: first backend that loads & succeeds wins.
    # Options: vlm (Ollama vision-language model), clip (zero-shot CLIP), heuristic (color rules)
    classifier: str = os.getenv("CLASSIFIER", "heuristic")
    clip_model: str = os.getenv("CLIP_MODEL", "openai/clip-vit-base-patch32")
    ollama_url: str = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434")
    vlm_model: str = os.getenv("VLM_MODEL", "qwen2.5vl:3b")
    vlm_timeout: int = int(os.getenv("VLM_TIMEOUT", "90"))
    labels_file: Path = Path(os.getenv("LABELS_FILE", BASE_DIR / "config" / "issue_labels.json"))

    # --- Server / storage ------------------------------------------------
    data_dir: Path = Path(os.getenv("DATA_DIR", BASE_DIR / "data"))
    missions_dir: Path = Path(os.getenv("MISSIONS_DIR", BASE_DIR / "missions"))
    video_fps: int = int(os.getenv("VIDEO_FPS", "15"))
    jpeg_quality: int = int(os.getenv("JPEG_QUALITY", "80"))

    # --- Safety vision ---------------------------------------------------
    # MediaPipe EfficientDet-Lite0 person detector on the drone video (optional:
    # used when mediapipe is installed). The model ships with the Hazard Zone app.
    person_detect: bool = _bool("PERSON_DETECT", True)
    person_model: Path = Path(os.getenv("PERSON_MODEL", BASE_DIR.parent / "hazard-zone" / "models" / "efficientdet_lite0.tflite"))
    max_temp_c: int = int(os.getenv("MAX_TEMP_C", "85"))            # Tello motors stop near 90 °C


RUNTIME_FILE = Path(os.getenv("DATA_DIR", BASE_DIR / "data")) / "runtime.json"


def load_runtime() -> dict:
    try:
        return json.loads(RUNTIME_FILE.read_text())
    except Exception:
        return {}


def save_runtime(**values) -> None:
    data = load_runtime()
    data.update(values)
    try:
        RUNTIME_FILE.parent.mkdir(parents=True, exist_ok=True)
        RUNTIME_FILE.write_text(json.dumps(data, indent=1))
    except OSError:
        pass


settings = Settings()
# The UI choice wins over the default, but an explicit DRONE_MODE env var wins over both.
if "DRONE_MODE" not in os.environ and load_runtime().get("drone_mode") in ("mock", "tello"):
    settings.drone_mode = load_runtime()["drone_mode"]
