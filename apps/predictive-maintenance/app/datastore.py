"""Thread-safe in-memory ring buffer with CSV logging for sensor samples."""
import csv
import os
import threading
from collections import deque

import pandas as pd


class DataStore:
    def __init__(self, keys, maxlen=20000, log_csv=None):
        self.keys = list(keys)
        self.buffer = deque(maxlen=maxlen)
        self.lock = threading.Lock()
        self.log_csv = log_csv
        self._csv_file = None
        self._csv_writer = None
        self._load_existing()
        self._open_log()

    def _load_existing(self):
        """Reload recent history from the CSV log so a restart keeps training data."""
        if not self.log_csv or not os.path.exists(self.log_csv):
            return
        try:
            df = pd.read_csv(self.log_csv).tail(self.buffer.maxlen)
            cols = ["timestamp"] + [k for k in self.keys if k in df.columns]
            for row in df[cols].dropna().to_dict("records"):
                self.buffer.append(row)
        except Exception:
            pass  # a corrupt or old-format log should not stop the app

    def _open_log(self):
        if not self.log_csv:
            return
        os.makedirs(os.path.dirname(self.log_csv), exist_ok=True)
        new = not os.path.exists(self.log_csv) or os.path.getsize(self.log_csv) == 0
        if not new:
            with open(self.log_csv, "r", encoding="utf-8") as f:
                header = f.readline().strip().split(",")
            if header != ["timestamp"] + self.keys:  # sensor list changed -> start a new log
                os.replace(self.log_csv, self.log_csv + ".old")
                new = True
        self._csv_file = open(self.log_csv, "a", newline="", encoding="utf-8")
        self._csv_writer = csv.writer(self._csv_file)
        if new:
            self._csv_writer.writerow(["timestamp"] + self.keys)
            self._csv_file.flush()

    def add(self, ts, sample):
        row = {"timestamp": ts}
        for k in self.keys:
            row[k] = sample.get(k)
        with self.lock:
            # carry the previous value forward if the Arduino skipped a sensor this line
            if self.buffer:
                prev = self.buffer[-1]
                for k in self.keys:
                    if row[k] is None:
                        row[k] = prev.get(k)
            self.buffer.append(row)
            if self._csv_writer:
                self._csv_writer.writerow([ts] + [row[k] for k in self.keys])
                if len(self.buffer) % 20 == 0:
                    self._csv_file.flush()
        return row

    def since(self, ts, limit=2000):
        with self.lock:
            out = [r for r in reversed(self.buffer) if r["timestamp"] > ts]
        out.reverse()
        return out[-limit:]

    def last(self, n):
        with self.lock:
            if n >= len(self.buffer):
                return list(self.buffer)
            return list(self.buffer)[-n:]

    def dataframe(self):
        with self.lock:
            rows = list(self.buffer)
        return pd.DataFrame(rows, columns=["timestamp"] + self.keys)

    def __len__(self):
        return len(self.buffer)

    def flush(self):
        with self.lock:
            if self._csv_file:
                self._csv_file.flush()
