"""Person awareness on the drone video (safety, not inspection).

MediaPipe Object Detector with the EfficientDet-Lite0 model (COCO, 'person' class
only) runs on the newest video frame about three times a second in its own thread.
The UI draws the boxes over the live video and warns the pilot; the flight code
does not act on it by itself (a false detection must never move the drone).

Optional: when mediapipe or the model file is missing the feature reports itself
as unavailable and the rest of the app works the same.
"""
from __future__ import annotations

import logging
import threading
import time

import cv2

from .config import settings

log = logging.getLogger("safety")


class PersonWatch:
    PERIOD = 0.33

    def __init__(self, get_frame, emit) -> None:
        self.get_frame = get_frame
        self.emit = emit
        self.enabled = settings.person_detect
        self.available = False
        self.reason = ""
        self.people: list[dict] = []
        self.last_ts = 0.0
        self._det = None
        self._load()
        if self.available:
            threading.Thread(target=self._loop, daemon=True).start()

    def _load(self) -> None:
        if not settings.person_model.exists():
            self.reason = f"model not found: {settings.person_model.name}"
            return
        try:
            import mediapipe as mp
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision as mp_vision

            self._mp = mp
            self._det = mp_vision.ObjectDetector.create_from_options(mp_vision.ObjectDetectorOptions(
                base_options=mp_python.BaseOptions(model_asset_path=str(settings.person_model)),
                running_mode=mp_vision.RunningMode.IMAGE,
                category_allowlist=["person"], score_threshold=0.5, max_results=5))
            self.available = True
            log.info("Person detector ready (MediaPipe EfficientDet-Lite0)")
        except Exception as e:  # mediapipe not installed / no GPU delegate / old version
            self.reason = f"mediapipe unavailable: {e}"
            log.info("Person detector disabled: %s", self.reason)

    def status(self) -> dict:
        return {"available": self.available, "enabled": self.enabled, "reason": self.reason,
                "people": self.people if time.time() - self.last_ts < 2 else []}

    def _loop(self) -> None:
        had = False
        while True:
            time.sleep(self.PERIOD)
            if not self.enabled:
                if self.people:
                    self.people = []
                continue
            frame = self.get_frame()
            if frame is None:
                continue
            try:
                h, w = frame.shape[:2]
                small = cv2.resize(frame, (480, int(480 * h / w)))
                rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
                res = self._det.detect(self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb))
                sh, sw = rgb.shape[:2]
                people = []
                for d in res.detections or []:
                    b = d.bounding_box
                    people.append({"x": round(b.origin_x / sw, 3), "y": round(b.origin_y / sh, 3),
                                   "w": round(b.width / sw, 3), "h": round(b.height / sh, 3),
                                   "score": round(d.categories[0].score, 2)})
            except Exception as e:
                log.warning("person detection failed: %s", e)
                continue
            self.people, self.last_ts = people, time.time()
            if people or had:
                self.emit({"type": "people", "people": people})
            had = bool(people)
