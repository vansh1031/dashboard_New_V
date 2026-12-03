"""Flight controller: turns *room coordinates* into Tello body-frame commands.

Coordinate system (centimetres), fixed at the take-off point:
    x  = forward  (direction the drone faces at take-off)
    y  = left
    z  = height above the floor
    yaw = degrees clockwise from the take-off heading

The Tello has no GPS. It holds position with its downward camera + ToF sensor,
so the pose here is *dead-reckoned* from the commands we send. Expect a few cm of
drift per metre; a well-lit, textured floor helps a lot.
"""
from __future__ import annotations

import logging
import math
import threading
import time
from dataclasses import dataclass, asdict

from .config import settings
from .drone import BaseDrone, DroneError

log = logging.getLogger("flight")


@dataclass
class Pose:
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0
    yaw: float = 0.0

    def dict(self) -> dict:
        return {k: round(v, 1) for k, v in asdict(self).items()}


class FlightController:
    def __init__(self, drone: BaseDrone, log_fn=None) -> None:
        self.drone = drone
        self.pose = Pose()
        self.busy = threading.Lock()  # one flight action at a time
        self.track: list[dict] = []   # dead-reckoned flight path since take-off (for the map / report)
        self._log = log_fn or (lambda msg, level="info": log.info(msg))

    # ---- basic actions -----------------------------------------------------
    def takeoff(self) -> None:
        if self.drone.flying:
            return
        self._log("Taking off")
        self.drone.takeoff()
        h = self.drone.height_cm()
        self.pose = Pose(0, 0, float(h) if h and h > 20 else 80.0, 0)
        self.track = []
        self._mark()

    def land(self) -> None:
        if not self.drone.flying:
            return
        self._log("Landing")
        self.drone.land()
        self.pose.z = 0

    def _mark(self) -> None:
        self.track.append({**self.pose.dict(), "t": round(time.time(), 1)})
        del self.track[:-2000]

    def hover(self) -> None:
        self._log("Hover - holding position")
        self.drone.hover()

    def emergency(self) -> None:
        self._log("EMERGENCY STOP - motors cut", "error")
        self.drone.emergency()
        self.pose.z = 0

    def reset_origin(self) -> None:
        """Declare the drone's current position to be (0,0) with yaw 0."""
        self.pose = Pose(0, 0, self.pose.z, 0)

    # ---- body-frame moves (manual jog buttons) ------------------------------
    def move_body(self, fwd: float, left: float, up: float, speed: int | None = None) -> None:
        speed = int(max(10, min(100, speed or settings.default_speed)))
        target_z = self.pose.z + up
        yaw = math.radians(self.pose.yaw)
        nx = self.pose.x + fwd * math.cos(yaw) + left * math.sin(yaw)
        ny = self.pose.y - fwd * math.sin(yaw) + left * math.cos(yaw)
        g = settings.geofence_cm
        if (abs(nx) > g or abs(ny) > g) and (abs(nx) > abs(self.pose.x) or abs(ny) > abs(self.pose.y)):
            raise DroneError(f"move would leave the geofence (±{g} cm)")
        if up > 0 and target_z > settings.max_altitude_cm:
            raise DroneError(f"max altitude {settings.max_altitude_cm} cm")
        if up < 0 and target_z < settings.min_altitude_cm:
            raise DroneError(f"min altitude {settings.min_altitude_cm} cm")
        self.drone.move(int(fwd), int(left), int(up), speed)
        self.pose.x, self.pose.y = nx, ny
        self.pose.z = target_z
        self._mark()

    def rotate(self, deg_cw: float) -> None:
        deg = int(round(deg_cw))
        if deg == 0:
            return
        self.drone.rotate(deg)
        self.pose.yaw = (self.pose.yaw + deg) % 360
        self._mark()

    # ---- world-frame navigation (missions) ---------------------------------
    def check_target(self, x: float, y: float, z: float) -> None:
        g = settings.geofence_cm
        if abs(x) > g or abs(y) > g:
            raise DroneError(f"target ({x:.0f},{y:.0f}) outside geofence ±{g} cm")
        if not settings.min_altitude_cm <= z <= settings.max_altitude_cm:
            raise DroneError(f"target height {z:.0f} outside "
                             f"{settings.min_altitude_cm}-{settings.max_altitude_cm} cm")

    def fly_to(self, x: float, y: float, z: float, speed: int | None = None, abort=None) -> None:
        self.check_target(x, y, z)
        speed = int(max(10, min(100, speed or settings.default_speed)))
        dx, dy, dz = x - self.pose.x, y - self.pose.y, z - self.pose.z
        # world delta -> body delta (yaw is clockwise)
        yaw = math.radians(self.pose.yaw)
        bf = dx * math.cos(yaw) - dy * math.sin(yaw)
        bl = dx * math.sin(yaw) + dy * math.cos(yaw)
        biggest = max(abs(bf), abs(bl), abs(dz))
        if biggest < 20:  # Tello can't do moves < 20 cm; accept the small error
            return
        steps = max(1, math.ceil(biggest / settings.max_step_cm))
        for _ in range(steps):
            if abort and abort():
                return
            self.move_body(bf / steps, bl / steps, dz / steps, speed)

    def rotate_to(self, yaw_target: float) -> None:
        diff = (yaw_target - self.pose.yaw + 180) % 360 - 180
        if abs(diff) >= 2:
            self.rotate(diff)

    def go_home(self, speed: int | None = None) -> None:
        self._log("Returning to take-off point")
        z = min(max(self.pose.z, settings.min_altitude_cm), settings.max_altitude_cm)
        self.fly_to(0, 0, z, speed)
        self.rotate_to(0)

    def settle(self, seconds: float) -> None:
        time.sleep(seconds / (settings.sim_speedup if self.drone.is_mock else 1))
