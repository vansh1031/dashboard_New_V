"""Stores captured images and their inspection results on disk (data/captures)."""
from __future__ import annotations

import json
import threading
import time
import uuid
from pathlib import Path

import cv2
import numpy as np


class CaptureStore:
    def __init__(self, root: Path) -> None:
        self.dir = root / "captures"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.index = self.dir / "index.json"
        self._lock = threading.Lock()
        self.records: list[dict] = []
        if self.index.exists():
            try:
                self.records = json.loads(self.index.read_text())
            except Exception:
                self.records = []

    def _save(self) -> None:
        tmp = self.index.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.records, indent=1))
        tmp.replace(self.index)

    def add(self, bgr: np.ndarray, **meta) -> dict:
        cid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
        folder = self.dir / (meta.get("mission_id") or "manual")
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{cid}.jpg"
        cv2.imwrite(str(path), bgr, [cv2.IMWRITE_JPEG_QUALITY, 92])
        rec = {
            "id": cid,
            "time": time.strftime("%Y-%m-%d %H:%M:%S"),
            "image_url": f"/captures/{path.relative_to(self.dir).as_posix()}",
            "status": "classifying",
            "result": None,
            **meta,
        }
        with self._lock:
            self.records.append(rec)
            self._save()
        return rec

    def update(self, cid: str, **fields) -> dict | None:
        with self._lock:
            for r in self.records:
                if r["id"] == cid:
                    r.update(fields)
                    self._save()
                    return dict(r)
        return None

    def list(self, mission_id: str | None = None, limit: int = 200) -> list[dict]:
        with self._lock:
            recs = [r for r in self.records if not mission_id or r.get("mission_id") == mission_id]
        return list(reversed(recs[-limit:]))

    def get(self, cid: str) -> dict | None:
        with self._lock:
            return next((dict(r) for r in self.records if r["id"] == cid), None)

    def delete(self, cid: str) -> bool:
        with self._lock:
            n = len(self.records)
            self.records = [r for r in self.records if r["id"] != cid]
            if len(self.records) != n:
                self._save()
                return True
        return False

    def assets(self) -> list[dict]:
        """Latest finding per inspected asset (waypoint name), with its history counts."""
        out: dict[str, dict] = {}
        with self._lock:
            for r in self.records:
                name = r.get("waypoint") or "Unknown"
                if name.startswith("Upload:") or not r.get("result"):
                    continue
                a = out.setdefault(name, {"name": name, "inspections": 0, "issues": 0})
                a["inspections"] += 1
                if r["result"]["severity"] != "ok":
                    a["issues"] += 1
                a.update(last_time=r["time"], last_id=r["id"], image_url=r["image_url"],
                         severity=r["result"]["severity"], title=r["result"]["title"],
                         confidence=r["result"]["confidence"], action=r["result"].get("action", ""))
        rank = {"critical": 0, "warning": 1, "ok": 2}
        return sorted(out.values(), key=lambda a: (rank.get(a["severity"], 3), a["name"]))

    def clear(self) -> None:
        with self._lock:
            self.records = []
            self._save()
