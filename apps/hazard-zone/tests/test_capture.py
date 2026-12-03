"""Camera capture: newest frame only (no lag build-up) and mirrored image."""
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import detector_engine as de


class FakeCamera:
    """30 fps camera whose frames carry their number in pixel (0, 0)."""
    def __init__(self, fail_after=None):
        self.n = 0
        self.fail_after = fail_after
        self.released = False

    def read(self):
        time.sleep(1 / 30)
        self.n += 1
        if self.fail_after and self.n > self.fail_after:
            return False, None
        img = np.zeros((4, 8, 3), np.uint8)
        img[0, 0] = self.n % 256
        img[0, 7] = 255                 # marks the right-hand edge
        return True, img

    def release(self):
        self.released = True


def test_slow_consumer_gets_newest_frame():
    cam = FakeCamera()
    g = de.FrameGrabber(cam, lambda f: f)
    seq, _ = g.latest(0)
    time.sleep(0.5)                      # "detection" taking 0.5 s
    seq2, frame = g.latest(seq)
    g.close()
    assert seq2 - seq >= 10              # it skipped ahead ...
    assert abs(int(frame[0, 0, 0]) - cam.n % 256) <= 2   # ... to the newest frame, not the next queued one
    assert cam.released


def test_failed_camera_reports_none():
    g = de.FrameGrabber(FakeCamera(fail_after=3), lambda f: f)
    seq = 0
    for _ in range(5):
        seq, frame = g.latest(seq, timeout=1)
    assert frame is None and g.failed
    g.close()


def test_mirror_setting_flips_left_right():
    e = de.HazardEngine.__new__(de.HazardEngine)
    e.settings = dict(de.DEFAULT_SETTINGS)
    e._publish = lambda f: None
    img = np.zeros((2, 4, 3), np.uint8)
    img[0, 3] = 255                      # right edge
    assert e._camera_frame(img)[0, 0, 0] == 255      # mirrored: now on the left
    e.settings["mirror"] = False
    assert e._camera_frame(img)[0, 3, 0] == 255


def test_people_only_settings():
    assert de.DEFAULT_SETTINGS["body_detection"] is True
    assert os.path.isfile(de.PERSON_MODEL), "person detector model missing"
