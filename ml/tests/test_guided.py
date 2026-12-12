"""Guided recording → eye labels: the look-alikes of drowsiness must become *Open* examples.

Numbers are per-eye openness / open level measured on the field screenshots (2026-11):
  Latest Capture (one eye shut, other squinting)  0.65 / 0.38
  Sample Drowsy One Eye Open                       0.71 / 0.33
  Narrow Eyes (deliberately narrowed)              0.46 / 0.36
  Sample-Drowsy (both shut)                        0.35 / 0.20
First real guided session (2026-12-12): closed eyes up to 0.50, the narrowest squints 0.34-0.46
(the crops look alike), clearly open squints from ~0.5.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import pytest  # noqa: E402
from guided_eyes import COVERED_BELOW, eye_templates, label_eyes, similarity  # noqa: E402
from record_guided import CLOSE_S, CYCLE_S, STEPS, closure_cue, safe_name  # noqa: E402

from guardian_ml.calibration import video_label  # noqa: E402

FULL = (1.0, 1.0)


def test_squints_that_still_show_the_eye_are_open_examples() -> None:
    assert label_eyes("open", (0.55, 0.62), (0.58, 0.60), 3.0) == ("Open", "Open")


def test_squints_as_flat_as_a_closed_eye_are_not_labelled_open() -> None:
    # Labelling these Open would teach the model to miss real closures (safety first).
    assert label_eyes("open", (0.46, 0.36), (0.46, 0.38), 3.0) == (None, None)


def test_a_blink_during_an_open_step_is_skipped_not_labelled() -> None:
    assert label_eyes("open", (0.2, 0.15), (0.95, 0.9), 3.0) == (None, None)
    assert label_eyes("open", (0.2, 0.15), (0.46, 0.38), 3.0) == (None, None)  # blink while squinting


@pytest.mark.parametrize(("ratios", "shut"), [((0.65, 0.38), 1), ((0.33, 0.71), 0)])
def test_one_eye_shut_field_frames_label_each_eye_on_its_own(ratios, shut) -> None:
    labels = label_eyes("one_eye", ratios, ratios, 2.0)
    assert labels[shut] == "Closed"
    assert labels[1 - shut] == "Open"  # the squinting open eye is an Open example


def test_one_eye_step_skips_frames_without_a_clear_gap() -> None:
    assert label_eyes("one_eye", (0.35, 0.20), (0.65, 0.38), 2.0) == (None, None)  # both shut
    assert label_eyes("one_eye", (0.9, 0.85), (0.65, 0.38), 2.0) == (None, None)  # shut eye opened


def test_cued_closures_follow_the_beeps_with_a_reaction_margin() -> None:
    shut, opened = (0.35, 0.20), (0.9, 0.95)
    assert label_eyes("cued", shut, FULL, 2.0) == ("Closed", "Closed")
    assert label_eyes("cued", shut, FULL, 0.4) == (None, None)  # still reacting to the beep
    assert label_eyes("cued", opened, FULL, CLOSE_S + 2.0) == ("Open", "Open")
    assert label_eyes("cued", opened, FULL, CLOSE_S + 0.5) == (None, None)
    assert label_eyes("cued", opened, FULL, 2.0) == (None, None)  # opened early: not labelled
    assert label_eyes("cued", shut, FULL, CYCLE_S + 2.0) == ("Closed", "Closed")  # second cycle


def test_irritated_blinking_only_labels_clear_frames() -> None:
    assert label_eyes("mixed", (0.9, 0.85), FULL, 1.0) == ("Open", "Open")
    assert label_eyes("mixed", (0.1, 0.2), FULL, 1.0) == ("Closed", "Closed")
    assert label_eyes("mixed", (0.5, 0.5), FULL, 1.0) == (None, None)  # half-way through a blink


def _eye(lid: float, shift: int = 0) -> "np.ndarray":
    """Gray eye-like crop: skin, a dark almond (height `lid`) and a brow line."""
    img = np.full((40, 40), 150, np.uint8)
    cv2.ellipse(img, (20 + shift, 22), (12, max(1, int(6 * lid))), 0, 0, 360, 50, -1)
    cv2.line(img, (6, 9), (34, 9), 90, 3)
    return img


def test_a_hand_over_the_eye_is_not_an_eye_crop() -> None:
    templates = eye_templates([[_eye(1.0, s), _eye(1.0, -s)] for s in range(-2, 3)] * 3)
    assert templates is not None
    fingers = np.tile(np.linspace(230, 120, 40, dtype=np.uint8), (40, 1)).T.copy()
    cv2.line(fingers, (0, 30), (40, 5), 200, 6)
    assert similarity(fingers, templates[0]) < COVERED_BELOW
    assert similarity(_eye(1.0), templates[0]) > 0.8
    assert similarity(_eye(0.15), templates[0]) > COVERED_BELOW  # a closed eye is still an eye


def test_no_templates_without_enough_calibration_crops() -> None:
    assert eye_templates([[_eye(1.0), None]] * 20) is None


def test_unknown_rule_is_an_error() -> None:
    with pytest.raises(ValueError):
        label_eyes("sideways", FULL, FULL, 0.0)


def test_closure_rhythm_matches_the_labelling_constants() -> None:
    assert [closure_cue(t) for t in (0, CLOSE_S - 0.1, CLOSE_S, CYCLE_S - 0.1, CYCLE_S)] == [
        "CLOSE",
        "CLOSE",
        "OPEN",
        "OPEN",
        "CLOSE",
    ]


def test_session_names_never_carry_a_label_word() -> None:
    for name in ("Alert Driver", "sleepy_joe", "Normal", "Drowsy-Test"):
        assert video_label(Path(safe_name(name)) / "alert" / "look-alikes.mp4", "folders") == "alert"
        assert video_label(Path(safe_name(name)) / "drowsy" / "closures.mp4", "folders") == "drowsy"
    assert safe_name("  ") == "driver"


def test_steps_cover_the_three_false_positive_cases_and_real_closures() -> None:
    keys = {s.key for s in STEPS}
    assert {
        "left-eye-shut",
        "right-eye-shut",
        "irritated-blinking",
        "rubbing",
        "squint",
        "eyes-closed",
    } <= keys
    assert STEPS[0].key == "calibrate"  # the open level comes from the first step
    alert_s = sum(s.seconds for s in STEPS if s.video == "alert")
    drowsy_s = sum(s.seconds for s in STEPS if s.video == "drowsy")
    assert alert_s >= 30 and drowsy_s >= 30  # at least one 30-tick verifier window each
    assert {s.eyes for s in STEPS} <= {"open", "one_eye", "cued", "mixed", "none"}
    assert sum(s.seconds for s in STEPS) >= 180  # the ~3-minute session asked for
