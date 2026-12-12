"""Guided recording → eye labels: the look-alikes of drowsiness must become *Open* examples.

Numbers are per-eye openness / open level measured on the field screenshots (2026-11):
  Latest Capture (one eye shut, other squinting)  0.65 / 0.38
  Sample Drowsy One Eye Open                       0.71 / 0.33
  Narrow Eyes (deliberately narrowed)              0.46 / 0.36
  Sample-Drowsy (both shut)                        0.35 / 0.20
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import pytest  # noqa: E402
from guided_eyes import label_eyes  # noqa: E402
from record_guided import CLOSE_S, CYCLE_S, STEPS, closure_cue, safe_name  # noqa: E402

from guardian_ml.calibration import video_label  # noqa: E402

FULL = (1.0, 1.0)


def test_narrowed_eyes_are_open_examples_even_where_a_shut_eye_would_read_the_same() -> None:
    # In a squint step the narrowed eyes sit at their own median: Open, not skipped.
    assert label_eyes("open", (0.46, 0.36), (0.46, 0.38), 3.0) == ("Open", "Open")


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
    assert {s.eyes for s in STEPS} <= {"open", "one_eye", "cued", "mixed"}
    assert sum(s.seconds for s in STEPS) >= 180  # the ~3-minute session asked for
