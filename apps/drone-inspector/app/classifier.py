"""Issue classifiers for equipment images.

Backends (chosen with CLASSIFIER=..., comma-separated = fallback chain):
  vlm        Vision-language model served by Ollama on the Jetson (e.g. qwen2.5vl:3b).
             Gives a label *and* a natural-language inspection note. Best demo, slowest.
  clip       Zero-shot CLIP (HuggingFace transformers, runs on the Orin GPU).
             No training needed: labels/prompts come from config/issue_labels.json.
  heuristic  Pure OpenCV colour rules (rust / leak / heat). Instant, no GPU, used by the
             simulator and as a last-resort fallback.

Every backend returns the same dict:
  {label, title, severity, confidence, scores, description, action, backend, latency_ms}
"""
from __future__ import annotations

import base64
import json
import logging
import threading
import time
import urllib.request

import cv2
import numpy as np

from .config import settings

log = logging.getLogger("classifier")


def load_labels() -> list[dict]:
    with open(settings.labels_file, encoding="utf-8") as f:
        return json.load(f)


class BaseClassifier:
    name = "base"

    def __init__(self, labels: list[dict]) -> None:
        self.labels = labels
        self.by_key = {l["key"]: l for l in labels}

    def load(self) -> None: ...

    def classify(self, bgr: np.ndarray) -> dict:
        raise NotImplementedError

    def _result(self, scores: dict[str, float], description: str = "") -> dict:
        key = max(scores, key=scores.get)
        lab = self.by_key.get(key, {"title": key, "severity": "warning", "action": ""})
        return {
            "label": key,
            "title": lab["title"],
            "severity": lab["severity"],
            "confidence": round(float(scores[key]), 3),
            "scores": {k: round(float(v), 3) for k, v in sorted(scores.items(), key=lambda kv: -kv[1])},
            "description": description,
            "action": lab.get("action", ""),
            "backend": self.name,
        }


# -------------------------------------------------------------------------
class HeuristicClassifier(BaseClassifier):
    name = "heuristic"

    def classify(self, bgr: np.ndarray) -> dict:
        img = cv2.resize(bgr, (320, 240))
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        h, s, v = cv2.split(hsv)
        n = h.size
        rust = np.count_nonzero((h >= 5) & (h <= 20) & (s > 110) & (v > 60) & (v < 210)) / n
        red_hot = ((h <= 12) | (h >= 170)) & (s > 140) & (v > 200)
        yellow_core = (h > 12) & (h < 35) & (s > 100) & (v > 245)
        hot = np.count_nonzero(red_hot | yellow_core) / n
        lower = v[int(240 * 0.55):]
        leak = np.count_nonzero(lower < 45) / lower.size
        regions = []
        for key, mask in (("rust", (h >= 5) & (h <= 20) & (s > 110) & (v > 60) & (v < 210)),
                          ("overheat", red_hot | yellow_core)):
            regions += _boxes(mask, key)
        dark = np.zeros_like(v, dtype=bool)
        dark[int(240 * 0.55):] = lower < 45
        regions += _boxes(dark, "leak")
        raw = {"rust": rust / 0.015, "overheat": hot / 0.01, "leak": leak / 0.04}
        raw = {k: min(1.0, x) for k, x in raw.items() if k in self.by_key}
        top = max(raw.values()) if raw else 0
        scores = {k: x * 0.9 for k, x in raw.items()}
        scores["normal"] = max(0.05, 1 - top)
        total = sum(scores.values())
        scores = {k: x / total for k, x in scores.items()}
        res = self._result(scores)
        res["description"] = (f"Colour analysis: rust-like pixels {rust:.1%}, hot-spot pixels {hot:.1%}, "
                              f"dark floor area {leak:.1%}.")
        # evidence boxes for the detected issue only (normalised 0..1 for the UI overlay)
        res["regions"] = [r for r in regions if r["label"] == res["label"]][:6]
        return res


def _boxes(mask: np.ndarray, label: str, min_frac: float = 0.002) -> list[dict]:
    """Bounding boxes of the larger blobs in a 320x240 boolean mask, normalised to 0..1."""
    m = cv2.morphologyEx(mask.astype(np.uint8) * 255, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    n, _, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    H, W = mask.shape
    out = []
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if area >= min_frac * W * H:
            out.append({"label": label, "x": round(x / W, 3), "y": round(y / H, 3),
                        "w": round(w / W, 3), "h": round(h / H, 3), "area": int(area)})
    return sorted(out, key=lambda r: -r["area"])


# -------------------------------------------------------------------------
class ClipClassifier(BaseClassifier):
    name = "clip"

    def load(self) -> None:
        import torch
        from transformers import CLIPModel, CLIPProcessor

        self.torch = torch
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if self.device == "cuda" else torch.float32
        log.info("Loading CLIP %s on %s", settings.clip_model, self.device)
        # local_files_only: use the copy downloaded by setup_jetson.sh --clip, never the internet
        self.model = CLIPModel.from_pretrained(settings.clip_model, torch_dtype=dtype,
                                               local_files_only=True).to(self.device).eval()
        self.proc = CLIPProcessor.from_pretrained(settings.clip_model, local_files_only=True)
        self.keys, feats = [], []
        with torch.no_grad():
            for lab in self.labels:
                t = self.proc(text=lab["prompts"], return_tensors="pt", padding=True).to(self.device)
                f = self.model.get_text_features(**t)
                f = f / f.norm(dim=-1, keepdim=True)
                f = f.mean(0)
                feats.append(f / f.norm())
                self.keys.append(lab["key"])
        self.text_feats = torch.stack(feats)
        self.classify(np.zeros((224, 224, 3), np.uint8))  # warm-up (CUDA kernels / cuDNN autotune)

    def classify(self, bgr: np.ndarray) -> dict:
        torch = self.torch
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        inp = self.proc(images=rgb, return_tensors="pt").to(self.device)
        inp["pixel_values"] = inp["pixel_values"].to(self.text_feats.dtype)
        with torch.no_grad():
            f = self.model.get_image_features(**inp)
            f = f / f.norm(dim=-1, keepdim=True)
            probs = (100.0 * f @ self.text_feats.T).softmax(-1)[0].float().cpu().numpy()
        res = self._result(dict(zip(self.keys, probs)))
        res["description"] = f"Zero-shot CLIP match: '{res['title']}' ({res['confidence']:.0%})."
        return res


# -------------------------------------------------------------------------
class VLMClassifier(BaseClassifier):
    """Ollama-served vision-language model, e.g. `ollama pull qwen2.5vl:3b`."""

    name = "vlm"

    def _post(self, path: str, payload: dict, timeout: int) -> dict:
        req = urllib.request.Request(settings.ollama_url + path, data=json.dumps(payload).encode(),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())

    def load(self) -> None:
        with urllib.request.urlopen(settings.ollama_url + "/api/tags", timeout=5) as r:
            models = [m["name"] for m in json.loads(r.read()).get("models", [])]
        if not any(m.split(":")[0] == settings.vlm_model.split(":")[0] for m in models):
            raise RuntimeError(f"Ollama model '{settings.vlm_model}' not pulled (have: {models})")
        log.info("Using Ollama VLM %s", settings.vlm_model)

    def classify(self, bgr: np.ndarray) -> dict:
        ok, jpg = cv2.imencode(".jpg", cv2.resize(bgr, (640, 480)), [cv2.IMWRITE_JPEG_QUALITY, 85])
        keys = [l["key"] for l in self.labels]
        catalog = "\n".join(f"- {l['key']}: {l['title']}" for l in self.labels)
        prompt = (
            "You are an industrial maintenance inspector reviewing a photo taken by an inspection drone.\n"
            f"Classify the most important visible issue into exactly one category:\n{catalog}\n"
            "Reply ONLY with JSON: {\"label\": <category key>, \"confidence\": <0..1>, "
            "\"description\": <one or two sentences describing what you see and where>}"
        )
        out = self._post("/api/chat", {
            "model": settings.vlm_model, "stream": False, "format": "json",
            "options": {"temperature": 0.1},
            "messages": [{"role": "user", "content": prompt, "images": [base64.b64encode(jpg).decode()]}],
        }, settings.vlm_timeout)
        data = json.loads(out["message"]["content"])
        key = str(data.get("label", "normal")).strip().lower()
        if key not in keys:
            key = next((k for k in keys if k in key), "normal")
        conf = float(np.clip(float(data.get("confidence", 0.7)), 0, 1))
        scores = {k: (conf if k == key else (1 - conf) / max(1, len(keys) - 1)) for k in keys}
        return self._result(scores, str(data.get("description", "")))


BACKENDS = {"heuristic": HeuristicClassifier, "clip": ClipClassifier, "vlm": VLMClassifier}


class ClassifierChain:
    """Tries each configured backend in order; falls back on load or runtime errors."""

    def __init__(self, spec: str) -> None:
        self.labels = load_labels()
        self.chain: list[BaseClassifier] = []
        self._lock = threading.Lock()  # GPU models: one inference at a time
        for name in [s.strip() for s in spec.split(",") if s.strip()]:
            cls = BACKENDS.get(name)
            if not cls:
                log.error("Unknown classifier backend '%s'", name)
                continue
            try:
                c = cls(self.labels)
                c.load()
                self.chain.append(c)
                log.info("Classifier backend ready: %s", name)
            except Exception as e:
                log.warning("Classifier backend '%s' unavailable: %s", name, e)
        if not any(isinstance(c, HeuristicClassifier) for c in self.chain):
            self.chain.append(HeuristicClassifier(self.labels))

    @property
    def active(self) -> str:
        return self.chain[0].name

    def classify(self, bgr: np.ndarray) -> dict:
        errors = []
        with self._lock:
            for c in self.chain:
                t0 = time.time()
                try:
                    r = c.classify(bgr)
                    r["latency_ms"] = int((time.time() - t0) * 1000)
                    # low-confidence findings are flagged for a human to review
                    r["review"] = r["severity"] != "ok" and r["confidence"] < 0.55
                    if errors:
                        r["fallback_from"] = errors
                    return r
                except Exception as e:
                    log.warning("%s classify failed: %s", c.name, e)
                    errors.append(f"{c.name}: {e}")
        raise RuntimeError("; ".join(errors))
