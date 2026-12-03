"""Drone drivers.

Both drivers expose the same small interface, in the drone's *body frame*:
    connect(), takeoff(), land(), emergency()
    move(forward_cm, left_cm, up_cm, speed)   -> Tello 'go x y z speed'
    rotate(deg_clockwise)
    get_frame() -> BGR numpy image or None
    telemetry() -> dict

`TelloDrone` talks to a real DJI Tello through djitellopy.
`MockDrone` is a physics-free simulator that renders a synthetic factory floor,
so the whole app (mission, video, classification, UI) can be demoed without hardware.
"""
from __future__ import annotations

import logging
import math
import random
import threading
import time

import cv2
import numpy as np

from .config import settings

log = logging.getLogger("drone")


class DroneError(RuntimeError):
    pass


class BaseDrone:
    is_mock = False

    def __init__(self) -> None:
        self.connected = False
        self.flying = False

    # interface -----------------------------------------------------------
    def connect(self) -> None: ...
    def disconnect(self) -> None: ...
    def takeoff(self) -> None: ...
    def land(self) -> None: ...
    def emergency(self) -> None: ...
    def move(self, fwd: int, left: int, up: int, speed: int) -> None: ...
    def rotate(self, deg_cw: int) -> None: ...
    def hover(self) -> None: ...
    def get_frame(self) -> np.ndarray | None: ...
    def telemetry(self) -> dict: ...
    def height_cm(self) -> int | None: return None


# =========================================================================
#  Real DJI Tello
# =========================================================================
class TelloDrone(BaseDrone):
    KEEPALIVE_S = 8  # Tello auto-lands after ~15 s without a command

    def __init__(self) -> None:
        super().__init__()
        from djitellopy import Tello  # imported lazily so mock mode needs no djitellopy

        # retry_count=1: never silently re-send a movement command (would double the move)
        self._t = Tello(host=settings.tello_host, retry_count=1)
        # djitellopy binds its 7 s timeout as a default argument, so override per instance:
        # long 'go' moves at slow speed can take > 7 s before the drone answers "ok".
        _orig = self._t.send_control_command
        self._orig_send = _orig
        self._t.send_control_command = (
            lambda command, timeout=settings.tello_response_timeout: _orig(command, timeout))
        self._lock = threading.RLock()
        self._frame_read = None
        self._last_cmd = 0.0
        self._ka_thread: threading.Thread | None = None
        self._stop = threading.Event()

    def _cmd(self, fn, *args):
        with self._lock:
            try:
                return fn(*args)
            except Exception as e:  # djitellopy raises plain Exceptions
                raise DroneError(str(e)) from e
            finally:
                self._last_cmd = time.time()

    def connect(self) -> None:
        last = None
        for attempt in range(2):
            try:
                # short timeout for the handshake: if we are not on the Tello Wi-Fi, say so quickly
                with self._lock:
                    try:
                        self._orig_send("command", 4)
                        self._t.connect(wait_for_state=False)
                    except Exception as e:
                        raise DroneError(str(e)) from e
                    finally:
                        self._last_cmd = time.time()
                break
            except DroneError as e:
                last = e
                log.warning("Tello connect attempt %d failed: %s", attempt + 1, e)
                time.sleep(1)
        else:
            raise DroneError(f"Cannot reach Tello at {settings.tello_host}: {last}. "
                             "Is the Jetson joined to the TELLO-XXXXXX Wi-Fi?")
        try:
            self._cmd(self._t.streamoff)
        except DroneError:
            pass
        self._cmd(self._t.streamon)
        self._frame_read = self._t.get_frame_read()
        self.connected = True
        self._stop.clear()
        self._ka_thread = threading.Thread(target=self._keepalive_loop, daemon=True)
        self._ka_thread.start()
        log.info("Tello connected, battery %s%%", self._t.get_battery())

    def disconnect(self) -> None:
        self._stop.set()
        was = self.connected
        self.connected = False
        try:
            if self._frame_read:
                self._frame_read.stop()
                self._frame_read = None
            if was:  # an unreachable drone would block here for the full timeout
                self._orig_send("streamoff", 3)
        except Exception:
            pass

    def _keepalive_loop(self) -> None:
        while not self._stop.wait(1.0):
            if not self.flying or time.time() - self._last_cmd < self.KEEPALIVE_S:
                continue
            # don't block behind a long-running move; it already keeps the link alive
            if self._lock.acquire(blocking=False):
                try:
                    try:
                        self._t.send_keepalive()
                    except Exception:
                        self._t.query_battery()
                    self._last_cmd = time.time()
                except Exception as e:
                    log.warning("keepalive failed: %s", e)
                finally:
                    self._lock.release()

    def takeoff(self) -> None:
        self._cmd(self._t.takeoff)
        self.flying = True

    def land(self) -> None:
        self._cmd(self._t.land)
        self.flying = False

    def emergency(self) -> None:
        # bypass the lock on purpose: emergency must go out even mid-command
        try:
            self._t.emergency()
        finally:
            self.flying = False

    def move(self, fwd: int, left: int, up: int, speed: int) -> None:
        # Tello 'go': x=forward, y=left, z=up, each -500..500, at least one |v| >= 20
        self._cmd(self._t.go_xyz_speed, int(fwd), int(left), int(up), int(speed))

    def rotate(self, deg_cw: int) -> None:
        deg = int(round(deg_cw))
        if deg > 0:
            self._cmd(self._t.rotate_clockwise, deg)
        elif deg < 0:
            self._cmd(self._t.rotate_counter_clockwise, -deg)

    def hover(self) -> None:
        # rc 0 0 0 0 = hold position. SDK 1.3 command, no reply, so it never blocks.
        try:
            self._t.send_rc_control(0, 0, 0, 0)
        except Exception as e:
            raise DroneError(str(e)) from e

    def get_frame(self) -> np.ndarray | None:
        if not self._frame_read:
            return None
        f = self._frame_read.frame
        if f is None or f.size == 0:
            return None
        return cv2.cvtColor(f, cv2.COLOR_RGB2BGR) if settings.tello_frame_rgb else f.copy()

    def height_cm(self) -> int | None:
        try:
            return int(self._t.get_height())
        except Exception:
            return None

    def telemetry(self) -> dict:
        t = self._t
        try:  # these read the UDP state stream; they send no command
            return {
                "battery": t.get_battery(),
                "height": t.get_height(),
                "temperature": t.get_highest_temperature(),
                "flight_time": t.get_flight_time(),
                "tof": t.get_distance_tof(),
                "yaw_imu": t.get_yaw(),
                "pitch": t.get_pitch(),
                "roll": t.get_roll(),
                "speed": round(math.sqrt(t.get_speed_x() ** 2 + t.get_speed_y() ** 2) * 10),  # dm/s -> cm/s
                "baro": round(t.get_barometer(), 1),
            }
        except Exception:
            return {}


# =========================================================================
#  Simulator
# =========================================================================
class MockDrone(BaseDrone):
    """Simulated Tello inside a small 'factory' with a few machines that have defects."""

    is_mock = True
    W, H = 960, 720
    FOV = math.radians(82.6)  # Tello horizontal-ish FOV

    # world frame: x forward from takeoff, y left, z up (cm)
    WORLD = [
        {"name": "Pump P-101", "x": 380, "y": 0, "kind": "pump", "defect": "rust", "color": (120, 130, 140)},
        {"name": "Motor M-204", "x": 220, "y": 300, "kind": "motor", "defect": "leak", "color": (150, 110, 60)},
        {"name": "Panel E-12", "x": 200, "y": -300, "kind": "panel", "defect": "overheat", "color": (170, 170, 160)},
        {"name": "Compressor C-07", "x": -150, "y": 280, "kind": "pump", "defect": None, "color": (60, 120, 60)},
    ]

    def __init__(self) -> None:
        super().__init__()
        self.x = self.y = 0.0
        self.z = 0.0
        self.yaw = 0.0  # degrees clockwise
        self.battery = 98.0
        self._t0 = time.time()
        self._took_off = 0.0
        self._estop = False
        self.speed = 0
        self.pitch = self.roll = 0.0
        self._last_tick = time.time()
        self._lock = threading.Lock()
        self._rng = np.random.default_rng(7)
        self._static_noise = self._rng.integers(0, 18, (self.H, self.W, 1), dtype=np.uint8)

    def _sleep(self, seconds: float) -> None:
        time.sleep(max(0.05, seconds / settings.sim_speedup))
        self.battery = max(0.0, self.battery - 0.15 * seconds)

    def _animate(self, seconds: float, step) -> None:
        """Run `step(fraction)` many times over the (sped-up) duration, so the video and map glide."""
        real = max(0.1, seconds / settings.sim_speedup)
        n = max(2, int(real * 20))
        for i in range(1, n + 1):
            time.sleep(real / n)
            if self._estop:
                self.z = 0.0
                raise DroneError("motors cut (emergency stop)")
            step(i / n)
        self.battery = max(0.0, self.battery - 0.15 * seconds)

    def connect(self) -> None:
        time.sleep(0.3)
        self.connected = True
        log.info("Simulator drone connected")

    def disconnect(self) -> None:
        self.connected = False
        self.flying = False
        self.z = 0.0

    def _need(self, flying: bool = True) -> None:
        if not self.connected:
            raise DroneError("not connected")
        if flying and not self.flying:
            raise DroneError("drone is not flying")

    def takeoff(self) -> None:
        self._need(flying=False)
        if self.battery < 10:
            raise DroneError("battery too low to take off")
        self._estop = False
        self.flying = True
        self._took_off = time.time()
        self._animate(4, lambda f: setattr(self, "z", 80.0 * f))

    def land(self) -> None:
        self._need()
        z0 = self.z
        self._animate(3, lambda f: setattr(self, "z", z0 * (1 - f)))
        self.z = 0.0
        self.flying = False

    def emergency(self) -> None:
        self._estop = True
        self.z = 0.0
        self.flying = False
        self.pitch = self.roll = 0.0

    def hover(self) -> None:
        self.pitch = self.roll = 0.0

    def move(self, fwd: int, left: int, up: int, speed: int) -> None:
        self._need()
        if max(abs(fwd), abs(left), abs(up)) < 20:
            raise DroneError("out of range: go needs one axis >= 20 cm")
        dist = math.sqrt(fwd ** 2 + left ** 2 + up ** 2)
        yaw = math.radians(self.yaw)
        drift = lambda: self._rng.normal(0, 0.03) * dist  # ~3% positional drift, like optical-flow hold
        dx = fwd * math.cos(yaw) + left * math.sin(yaw) + drift()
        dy = -fwd * math.sin(yaw) + left * math.cos(yaw) + drift()
        x0, y0, z0 = self.x, self.y, self.z
        z1 = float(np.clip(z0 + up, 20, 1000))
        self.speed = max(10, speed)
        self.pitch = -8.0 * np.sign(fwd) if fwd else 0.0
        self.roll = -8.0 * np.sign(left) if left else 0.0

        def step(f):
            e = f * f * (3 - 2 * f)  # ease in/out
            self.x, self.y, self.z = x0 + dx * e, y0 + dy * e, z0 + (z1 - z0) * e
        try:
            self._animate(1.0 + dist / max(10, speed), step)
        finally:
            self.speed = 0
            self.pitch = self.roll = 0.0

    def rotate(self, deg_cw: int) -> None:
        self._need()
        y0 = self.yaw
        self._animate(1.0 + abs(deg_cw) / 60, lambda f: setattr(self, "yaw", (y0 + deg_cw * f) % 360))
        self.yaw = (y0 + deg_cw) % 360

    def height_cm(self) -> int | None:
        return int(self.z)

    def telemetry(self) -> dict:
        now = time.time()
        if self.flying:  # hovering also drains the battery (about 1 %/10 s, sped up like the flight)
            self.battery = max(0.0, self.battery - 0.1 * (now - self._last_tick) * settings.sim_speedup / 3)
        self._last_tick = now
        return {
            "battery": int(self.battery),
            "height": int(self.z),
            "temperature": 55 + int(10 * (1 - self.battery / 100)),
            "flight_time": int(now - self._took_off) if self.flying else 0,
            "tof": int(self.z * 1.0) if self.flying else 10,
            "yaw_imu": int(((self.yaw + 180) % 360) - 180),
            "pitch": int(self.pitch),
            "roll": int(self.roll),
            "speed": int(self.speed),
            "baro": round(12.0 + self.z / 100, 1),
            "sim_true_pose": {"x": round(self.x), "y": round(self.y), "z": round(self.z), "yaw": round(self.yaw)},
        }

    # ---- rendering --------------------------------------------------------
    def recharge(self) -> None:
        """Simulator only: swap in a fresh battery (only on the ground)."""
        if not self.flying:
            self.battery = 100.0

    def world(self) -> list[dict]:
        return [{"name": a["name"], "x": a["x"], "y": a["y"], "kind": a["kind"]} for a in self.WORLD]

    def get_frame(self) -> np.ndarray | None:
        if not self.connected:
            return None
        img = self._background()
        heading_ccw = -math.radians(self.yaw)
        visible = []
        for a in self.WORLD:
            dx, dy = a["x"] - self.x, a["y"] - self.y
            dist = math.hypot(dx, dy)
            if dist < 40:
                continue
            rel = math.atan2(dy, dx) - heading_ccw
            rel = (rel + math.pi) % (2 * math.pi) - math.pi
            if abs(rel) < self.FOV / 2 + 0.15:
                visible.append((dist, rel, a))
        for dist, rel, a in sorted(visible, key=lambda v: -v[0]):
            cx = int(self.W / 2 - (rel / (self.FOV / 2)) * self.W / 2)
            scale = float(np.clip(210.0 / dist, 0.15, 1.8))
            ground_y = int(self.H * 0.55 + min(260, 30000 / dist) - (self.z - 80) * 0.6 * scale)
            self._draw_asset(img, cx, ground_y, scale, a)
        img = cv2.add(img, np.repeat(self._static_noise, 3, axis=2))
        return img

    def _background(self) -> np.ndarray:
        img = np.zeros((self.H, self.W, 3), np.uint8)
        horizon = int(self.H * 0.45 + (self.z - 80) * 0.5)
        horizon = int(np.clip(horizon, 80, self.H - 80))
        img[:horizon] = (190, 196, 200)  # wall
        img[horizon:] = (150, 160, 165)  # concrete floor
        # floor grid, shifts with yaw for a sense of motion
        off = int((self.yaw * 8) % 120)
        for i in range(-2, 12):
            x = i * 120 - off
            cv2.line(img, (self.W // 2 + (x - self.W // 2) // 4, horizon), (x, self.H), (135, 145, 150), 2)
        for k in range(1, 8):
            y = horizon + int((self.H - horizon) * (k / 8) ** 1.7)
            cv2.line(img, (0, y), (self.W, y), (138, 148, 153), 1)
        cv2.rectangle(img, (0, horizon - 14), (self.W, horizon), (50, 175, 205), -1)  # yellow safety stripe
        return img

    def _draw_asset(self, img, cx, base_y, s, a) -> None:
        w, h = int(300 * s), int(260 * s)
        x0, y0 = cx - w // 2, base_y - h
        body = a["color"]
        rnd = random.Random(a["name"])  # stable per-asset defect layout
        # shadow
        cv2.ellipse(img, (cx, base_y), (int(w * 0.6), int(20 * s)), 0, 0, 360, (95, 100, 105), -1)
        if a["kind"] == "panel":
            cv2.rectangle(img, (x0, y0 - int(60 * s)), (x0 + w, base_y), body, -1)
            cv2.rectangle(img, (x0 + int(15 * s), y0 - int(45 * s)), (x0 + w - int(15 * s), base_y - int(15 * s)), (120, 120, 115), max(1, int(3 * s)))
            for i in range(3):
                yy = y0 + int((i * 70 - 20) * s)
                cv2.rectangle(img, (x0 + int(40 * s), yy), (x0 + w - int(40 * s), yy + int(30 * s)), (60, 60, 60), -1)
        else:
            cv2.rectangle(img, (x0, y0), (x0 + w, base_y), body, -1)
            cv2.rectangle(img, (x0, y0), (x0 + w, base_y), (40, 40, 40), max(1, int(3 * s)))
            cv2.circle(img, (cx, y0 + h // 2), int(70 * s), tuple(int(c * 0.7) for c in body), -1)
            cv2.circle(img, (cx, y0 + h // 2), int(70 * s), (30, 30, 30), max(1, int(3 * s)))
            cv2.rectangle(img, (x0 + w, y0 + int(40 * s)), (x0 + w + int(80 * s), y0 + int(80 * s)), (90, 90, 95), -1)  # pipe
            for bx in (x0 + int(15 * s), x0 + w - int(15 * s)):
                for by in (y0 + int(15 * s), base_y - int(15 * s)):
                    cv2.circle(img, (bx, by), max(1, int(6 * s)), (200, 200, 200), -1)

        d = a["defect"]
        if d == "rust":
            for _ in range(14):
                px, py = rnd.randint(x0, x0 + w), rnd.randint(y0, base_y)
                ax_, ay_ = int(rnd.randint(15, 45) * s), int(rnd.randint(10, 30) * s)
                col = (rnd.randint(20, 40), rnd.randint(70, 100), rnd.randint(140, 185))  # BGR orange-brown
                cv2.ellipse(img, (px, py), (max(1, ax_), max(1, ay_)), rnd.randint(0, 180), 0, 360, col, -1)
        elif d == "leak":
            cv2.ellipse(img, (cx + int(40 * s), base_y + int(25 * s)), (int(170 * s), int(35 * s)), 0, 0, 360, (15, 20, 25), -1)
            cv2.line(img, (cx + int(60 * s), y0 + int(150 * s)), (cx + int(60 * s), base_y + int(10 * s)), (20, 25, 30), max(1, int(10 * s)))
        elif d == "overheat":
            glow = np.zeros_like(img)
            gc = (cx, y0 + int(40 * s))
            cv2.circle(glow, gc, int(90 * s), (0, 60, 255), -1)
            cv2.circle(glow, gc, int(55 * s), (0, 170, 255), -1)
            cv2.circle(glow, gc, int(25 * s), (120, 240, 255), -1)
            glow = cv2.GaussianBlur(glow, (0, 0), max(1, 18 * s))
            img[:] = cv2.add(img, glow)
            cv2.circle(img, (gc[0] + int(30 * s), gc[1] + int(40 * s)), int(28 * s), (10, 10, 10), -1)  # burn mark
        # name plate
        cv2.rectangle(img, (x0, base_y - int(30 * s) - 4), (x0 + int(150 * s), base_y - 4), (240, 240, 240), -1)
        cv2.putText(img, a["name"], (x0 + 4, base_y - 10), cv2.FONT_HERSHEY_SIMPLEX, max(0.3, 0.55 * s), (20, 20, 20), 1, cv2.LINE_AA)


def create_drone() -> BaseDrone:
    if settings.drone_mode == "tello":
        return TelloDrone()
    return MockDrone()
