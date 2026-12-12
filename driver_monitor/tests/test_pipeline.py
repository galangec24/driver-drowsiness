"""Integration: mock camera + fake detectors → payload. No test touches the real backend."""

from datetime import UTC, datetime

import numpy as np
import pytest

from detectors.ear import LEFT_EYE, RIGHT_EYE
from detectors.face_detector import FaceBox
from detectors.head_pose import POSE_LANDMARKS
from detectors.perclos import PerclosTracker
from main import Monitor
from tests.test_ear import synthetic_eye
from transport.ingest_client import build_payload

DRIVER = "665f00000000000000000001"


def face_landmarks(opening: float) -> list[tuple[float, float]]:
    pts = [(320.0, 240.0)] * 478
    pts = list(pts)
    # Plausible frontal geometry for solvePnP. Written first: indices 33 and 263 are also the
    # outer eye corners, which the eye points below then set consistently.
    for idx, p in zip(
        POSE_LANDMARKS, [(320, 250), (320, 345), (390, 200), (250, 200), (362, 295), (278, 295)], strict=True
    ):
        pts[idx] = (float(p[0]), float(p[1]))
    for idx, p in zip(RIGHT_EYE, synthetic_eye(40, opening, cx=270, cy=200), strict=True):
        pts[idx] = p
    for idx, p in zip(LEFT_EYE, synthetic_eye(40, opening, cx=370, cy=200), strict=True):
        pts[idx] = p
    return pts


class FakeDetector:
    def __init__(self, present: bool = True) -> None:
        self.present = present

    def detect(self, rgb: np.ndarray) -> FaceBox | None:
        return FaceBox(200, 120, 240, 260, 0.93) if self.present else None


class FakeLandmarker:
    def __init__(self) -> None:
        self.opening = 12.0

    def extract(self, rgb: np.ndarray) -> list[tuple[float, float]]:
        return face_landmarks(self.opening)


class RecordingPoster:
    def __init__(self) -> None:
        self.payloads: list[dict] = []

    def post(self, payload: dict) -> dict:
        self.payloads.append(payload)
        return {"classification": "alert", "fusionScore": 0.1, "alertTriggered": False, "alertId": None}


def make_monitor(detector: FakeDetector | None = None) -> tuple[Monitor, FakeLandmarker]:
    lm = FakeLandmarker()
    m = Monitor(
        driver_id=DRIVER,
        detector=detector or FakeDetector(),
        landmarker=lm,
        poster=RecordingPoster(),
        perclos=PerclosTracker(min_baseline_samples=5),
        interval_s=1.0,
        analyze_every=3,
    )
    return m, lm


def mock_camera(n: int) -> list[np.ndarray]:
    return [np.zeros((480, 640, 3), dtype=np.uint8) for _ in range(n)]


def test_only_every_third_frame_is_analysed() -> None:
    m, _ = make_monitor()
    for i, frame in enumerate(mock_camera(9)):
        m.process_frame(frame, i / 30)
    assert m.aggregator.frames == 3


def test_payload_matches_contract_and_posts_once_per_interval() -> None:
    m, lm = make_monitor()
    poster = m.poster
    t = 0.0
    for frame in mock_camera(90):  # 3 s at 30 fps
        m.process_frame(frame, t)
        if m.due(t):
            poster.post(m.make_payload(t))
        t += 1 / 30
    assert len(poster.payloads) == 2  # ~once per second, never per frame
    p = poster.payloads[0]
    assert list(p) == ["driverId", "source", "signals", "timestamp"]
    assert p["source"] == "driver_monitor"
    # Contract keys first, in order; optional additive signals (yawnCount, mar) after them.
    assert list(p["signals"])[:5] == ["ear", "perclos", "heartRate", "faceConfidence", "matchedDriver"]
    assert p["signals"]["yawnCount"] == 0
    assert p["signals"]["nodCount"] == 0
    assert "wearable" not in p
    assert p["signals"]["ear"] == pytest.approx(0.3, abs=0.01)  # 2*12 / (2*40)
    assert p["signals"]["faceConfidence"] == pytest.approx(0.93)
    assert p["signals"]["matchedDriver"] == DRIVER
    assert p["timestamp"].endswith("Z")
    assert m.last.pose is not None and abs(m.last.pose.yaw) < 20


def test_closing_eyes_raises_perclos() -> None:
    m, lm = make_monitor()
    t = 0.0
    for frame in mock_camera(60):
        m.process_frame(frame, t)
        t += 1 / 30
    lm.opening = 2.0  # eyes nearly shut
    for frame in mock_camera(60):
        m.process_frame(frame, t)
        t += 1 / 30
    assert m.perclos.value > 0.3
    assert m.make_payload(t)["signals"]["ear"] < 0.2


def test_payload_reports_the_longest_closure_of_the_interval() -> None:
    """closedForS lets the server pass a camera-confirmed microsleep without the verifier."""
    m, lm = make_monitor()
    t = 0.0
    for frame in mock_camera(60):  # 2 s open: baseline
        m.process_frame(frame, t)
        t += 1 / 30
    assert m.make_payload(t)["signals"]["closedForS"] == 0.0
    lm.opening = 2.0  # eyes shut for 2.5 s
    for frame in mock_camera(75):
        m.process_frame(frame, t)
        t += 1 / 30
    lm.opening = 12.0  # open again before the reading is sent
    for frame in mock_camera(15):
        m.process_frame(frame, t)
        t += 1 / 30
    assert m.make_payload(t)["signals"]["closedForS"] >= 2.0  # the closure is not lost
    assert m.make_payload(t)["signals"]["closedForS"] == 0.0  # reset for the next interval


def test_no_face_omits_ear_and_perclos() -> None:
    m, _ = make_monitor(FakeDetector(present=False))
    for i, frame in enumerate(mock_camera(30)):
        m.process_frame(frame, i / 30)
    p = m.make_payload(1.0)
    assert "ear" not in p["signals"] and "perclos" not in p["signals"]
    assert p["signals"]["faceConfidence"] == 0.0
    assert p["signals"]["heartRate"] == 0


def test_build_payload_rounding_and_timestamp() -> None:
    p = build_payload(DRIVER, 0.123456, 0.4567, 0.98765, now=datetime(2026, 10, 7, 10, 23, tzinfo=UTC))
    assert p["signals"]["ear"] == 0.123
    assert p["signals"]["perclos"] == 0.457
    assert p["timestamp"] == "2026-10-07T10:23:00.000Z"


def test_switching_driver_starts_their_baselines_fresh() -> None:
    m, lm = make_monitor()
    t = 0.0
    lm.opening = 2.0  # first driver: drowsy
    for frame in mock_camera(120):
        m.process_frame(frame, t)
        t += 1 / 30
    assert m.perclos.value > 0.0 or m.perclos.baseline is not None
    m.switch_driver("bbbbbbbbbbbbbbbbbbbbbbbb")
    assert m.driver_id == "bbbbbbbbbbbbbbbbbbbbbbbb"
    assert m.perclos.baseline is None and m.perclos.value == 0.0
    assert m.nod.count(t) == 0 and m.yawn.count(t) == 0
    assert m.make_payload(t)["signals"]["matchedDriver"] == "bbbbbbbbbbbbbbbbbbbbbbbb"


def test_alert_photo_is_the_moment_the_eyes_were_most_closed() -> None:
    """Reported: a drowsy alert showed a photo with open eyes (taken a second too late)."""
    import numpy as np

    from main import FrameResult

    m, _ = make_monitor()
    frames = {ear: np.full((4, 4, 3), int(ear * 100), np.uint8) for ear in (0.30, 0.05, 0.28)}
    for ear, frame in frames.items():
        m.keep_evidence(FrameResult(ear=ear, eyes_reliable=True), frame)
    m.keep_evidence(
        FrameResult(ear=0.01, eyes_reliable=False), np.zeros((4, 4, 3), np.uint8)
    )  # unreliable: ignored
    m.make_payload(1.0)  # interval sent; the photo must still be available for its alert
    m.keep_evidence(FrameResult(ear=0.31, eyes_reliable=True), np.full((4, 4, 3), 31, np.uint8))
    assert int(m.evidence_frame()[0, 0, 0]) == 5  # the closed-eyes frame, not the latest


class FakeEyeModel:
    """Closed-probability per crop: the right eye shut, the left open (a wink / dust / sun)."""

    threshold = 0.5

    def __init__(self, probs: list[float]) -> None:
        self.probs = probs

    def predict_crops(self, crops: list[np.ndarray]) -> np.ndarray:
        return np.array(self.probs[: len(crops)], dtype=float)


def test_one_eye_shut_is_not_closed_eyes_for_the_eye_model() -> None:
    """Field test 2026-12-12 (EYE_STATE=on): one eye shut showed DROWSY. The model's mean of both
    eyes (0.95 + 0.10) / 2 = 0.53 crossed 0.5; the more open eye must decide, like open_eye_ear."""
    m, _ = make_monitor()
    m.eye_crops = lambda bgr, landmarks: [np.zeros((20, 20), np.uint8)] * 2  # type: ignore[method-assign]
    m.eye_model = FakeEyeModel([0.95, 0.10])  # type: ignore[assignment]
    assert m.eye_closed_prob(np.zeros((480, 640, 3), np.uint8), []) == pytest.approx(0.10)
    m.eye_model = FakeEyeModel([0.95, 0.90])  # type: ignore[assignment]  # both shut: still closed
    assert m.eye_closed_prob(np.zeros((480, 640, 3), np.uint8), []) == pytest.approx(0.90)


def test_one_eye_shut_never_counts_as_a_closure_with_the_eye_model_on() -> None:
    m, lm = make_monitor()
    m.eye_crops = lambda bgr, landmarks: [np.zeros((20, 20), np.uint8)] * 2  # type: ignore[method-assign]
    m.eye_model = FakeEyeModel([0.97, 0.08])  # type: ignore[assignment]
    m.eye_controls_perclos = True
    t = 0.0
    for frame in mock_camera(300):  # 10 s
        m.process_frame(frame, t)
        t += 1 / 30
    assert m.perclos.closed_for(t) == 0.0
    assert m.perclos.value == pytest.approx(0.0)


def test_out_of_memory_is_recognised_and_other_errors_are_not() -> None:
    """2026-12-12: "Unable to allocate 2.76 MiB" in the screen drawing stopped the whole monitor."""
    import cv2

    from main import is_out_of_memory

    assert is_out_of_memory(MemoryError("Unable to allocate 2.76 MiB for an array"))
    assert is_out_of_memory(cv2.error("Insufficient memory (Failed to allocate 2764800 bytes)"))
    assert not is_out_of_memory(ValueError("shapes do not match"))
    assert not is_out_of_memory(cv2.error("Assertion failed: !ssize.empty()"))


def test_low_memory_notice_logs_at_most_every_ten_seconds() -> None:
    from main import LowMemoryNotice

    class Log:
        def __init__(self) -> None:
            self.lines: list[str] = []

        def warning(self, text: str) -> None:
            self.lines.append(text)

    log, notice = Log(), LowMemoryNotice(every_s=10.0)
    for now in (0.0, 0.1, 5.0, 9.9, 10.0, 12.0):
        notice.note(log, now)
    assert notice.skipped == 6
    assert len(log.lines) == 2  # at 0 s and at 10 s
    assert "6" not in log.lines[0] and "(5 so far)" in log.lines[1]
