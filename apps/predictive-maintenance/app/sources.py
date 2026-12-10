"""Sensor data sources: Arduino over USB serial, or a built-in machine simulator.

The Arduino sends one line per sample. Accepted formats:
    {"temperature":42.1,"vibration":0.31,"current":2.8,"voltage":12.1,"rpm":1490}   (JSON)
    temperature=42.1,vibration=0.31,current=2.8                                  (key=value)
    temperature:42.1,vibration:0.31                                              (key:value)
    42.1,0.31,2.8,12.1,1490      (plain CSV, in the order of 'sensors' in config.json)
"""
import json
import math
import random
import threading
import time

try:
    import serial
    import serial.tools.list_ports
except ImportError:  # pyserial missing -> simulator only
    serial = None


def list_serial_ports():
    if serial is None:
        return []
    ports = []
    for p in serial.tools.list_ports.comports():
        ports.append({"device": p.device, "description": p.description or "", "hwid": p.hwid or ""})
    return ports


def guess_arduino_port():
    ports = list_serial_ports()
    # Prefer devices that look like an Arduino Uno (ATmega16U2 / CH340 clones)
    for p in ports:
        text = (p["description"] + " " + p["hwid"]).lower()
        if any(k in text for k in ("arduino", "2341:", "1a86:", "ch340", "wch")):
            return p["device"]
    for p in ports:
        text = (p["description"] + " " + p["hwid"]).lower()
        # Linux device names, or Windows COM ports of common USB-serial chips (FTDI, CP210x)
        if "ttyACM" in p["device"] or "ttyUSB" in p["device"] or any(
                k in text for k in ("0403:", "10c4:", "usb serial", "usb-serial")):
            return p["device"]
    return None


def parse_line(line, keys):
    line = line.strip()
    if not line or line.startswith("#"):
        return None
    try:
        if line.startswith("{"):
            obj = json.loads(line)
            out = {k: float(v) for k, v in obj.items() if k in keys and v is not None}
            return out or None
        parts = [p.strip() for p in line.split(",") if p.strip()]
        if any(("=" in p or ":" in p) for p in parts):
            out = {}
            for p in parts:
                sep = "=" if "=" in p else ":"
                k, v = p.split(sep, 1)
                k = k.strip()
                if k in keys:
                    out[k] = float(v)
            return out or None
        values = [float(p) for p in parts]
        if len(values) != len(keys):
            return None
        return dict(zip(keys, values))
    except (ValueError, TypeError, json.JSONDecodeError):
        return None


class BaseSource(threading.Thread):
    name = "base"

    def __init__(self, keys, on_sample):
        super().__init__(daemon=True)
        self.keys = keys
        self.on_sample = on_sample
        self._stop_evt = threading.Event()
        self.connected = False
        self.last_error = None
        self.samples = 0
        self.note = None

    def stop(self):
        self._stop_evt.set()

    def status(self):
        s = {"type": self.name, "connected": self.connected, "error": self.last_error, "samples": self.samples}
        if self.note:
            s["note"] = self.note
        return s


class SerialSource(BaseSource):
    name = "serial"

    def __init__(self, keys, on_sample, port="auto", baudrate=115200):
        super().__init__(keys, on_sample)
        self.requested_port = port
        self.port = None
        self.baudrate = baudrate

    def status(self):
        s = super().status()
        s.update({"port": self.port, "baudrate": self.baudrate})
        return s

    def run(self):
        if serial is None:
            self.last_error = "pyserial is not installed (pip install pyserial)"
            return
        while not self._stop_evt.is_set():
            port = self.requested_port
            if not port or port == "auto":
                port = guess_arduino_port()
            if not port:
                self.connected = False
                self.last_error = "No Arduino found on USB. Retrying..."
                self._stop_evt.wait(2)
                continue
            self.port = port
            try:
                with serial.Serial(port, self.baudrate, timeout=2) as ser:
                    time.sleep(2.0)  # Uno resets when the port opens
                    ser.reset_input_buffer()
                    self.connected = True
                    self.last_error = None
                    while not self._stop_evt.is_set():
                        raw = ser.readline()
                        if not raw:
                            continue
                        sample = parse_line(raw.decode("utf-8", errors="ignore"), self.keys)
                        if sample:
                            self.samples += 1
                            self.on_sample(sample)
            except Exception as exc:  # unplugged, permission denied, etc.
                self.connected = False
                self.last_error = f"{type(exc).__name__}: {exc}"
                self._stop_evt.wait(2)
        self.connected = False


class SimulatedSource(BaseSource):
    """A motor/pump that slowly wears out, so health and RUL can be demonstrated.

    Physics is simplified but correlated: current follows load, temperature follows
    current and wear, vibration follows speed and wear. Degradation runs from 0 to 1
    over `life_seconds` (compressed time) and is reset by maintenance.
    """
    name = "simulator"

    def __init__(self, keys, on_sample, interval=0.5, life_seconds=600, service_after=120):
        super().__init__(keys, on_sample)
        self.interval = interval
        self.life_seconds = life_seconds
        self.service_after = service_after  # seconds the worn-out machine runs before it is serviced
        self.cycles = 0
        self.reset_wear()

    def reset_wear(self):
        self.t0 = time.time()
        self.temp = 47.0  # start at operating temperature

    def serviced_due(self):
        """True once the machine has been worn out for service_after seconds (automatic maintenance)."""
        if time.time() - self.t0 >= self.life_seconds + self.service_after:
            self.cycles += 1
            return True
        return False

    def wear(self):
        x = min((time.time() - self.t0) / self.life_seconds, 1.2)
        a = 3.0
        return (math.exp(a * x) - 1) / (math.exp(a) - 1)

    def status(self):
        s = super().status()
        s.update({"port": "simulated", "wear": round(self.wear(), 3)})
        return s

    def generate(self, t=None):
        t = time.time() if t is None else t
        d = self.wear()
        load = 0.6 + 0.25 * math.sin(t / 40.0) + 0.05 * math.sin(t / 7.0) + random.gauss(0, 0.02)
        voltage = 12.1 - 0.35 * load - 0.6 * d + random.gauss(0, 0.04)
        current = 1.2 + 2.4 * load + 1.3 * d + random.gauss(0, 0.06)
        rpm = 1500 + 60 * (voltage - 12.0) - 90 * load - 260 * d + random.gauss(0, 8)
        target_temp = 30 + 6.5 * current + 22 * d
        self.temp += (target_temp - self.temp) * 0.12
        temperature = self.temp + random.gauss(0, 0.25)
        vibration = 0.12 + rpm / 9000 + 1.1 * d ** 1.5 + abs(random.gauss(0, 0.03 + 0.08 * d))
        values = {
            "temperature": round(temperature, 2),
            "vibration": round(vibration, 3),
            "current": round(current, 3),
            "voltage": round(voltage, 3),
            "rpm": round(rpm, 1),
        }
        sample = {k: values[k] for k in self.keys if k in values}
        # Any extra sensor added to config.json gets a noisy placeholder value
        for k in self.keys:
            sample.setdefault(k, round(random.gauss(50, 2), 2))
        return sample

    def run(self):
        self.connected = True
        while not self._stop_evt.is_set():
            sample = self.generate()
            self.samples += 1
            self.on_sample(sample)
            self._stop_evt.wait(self.interval)
        self.connected = False
