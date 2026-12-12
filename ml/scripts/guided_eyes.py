"""Labelled open/closed eye crops from guided sessions (scripts/record_guided.py).

Runs with the *driver_monitor* Python (MediaPipe):

    ../driver_monitor/venv/Scripts/python scripts/guided_eyes.py            # every new session
    ../driver_monitor/venv/Scripts/python scripts/guided_eyes.py --force    # redo all

Labels come from what the step asked for, checked against each eye's openness (EAR) relative to
its open level in the "calibrate" step. Fixed EAR cut-offs can't do it alone: on the field
screenshots (2026-11) a fully shut eye read 0.20-0.38 of the open level and deliberately narrowed
eyes 0.36-0.46, so the two overlap. That overlap is why the image model needs these crops.

    open     (look ahead, squint)  Open when >= 0.5 and not dipping below 70 % of its median in
                                   this step (a blink). Narrower squints are skipped: in the first
                                   real session (2026-12-12) closed eyes read up to 0.50 and the
                                   narrowest squints 0.34-0.46, and the crops look alike, so calling
                                   them Open would teach the model to miss real closures.
    one_eye  (one eye shut)        the more shut eye Closed when it is >= 0.2 below the other and
                                   <= 0.5; the other eye Open by the same rule as above

The first 2 s of every step (except the beep-cued one) are skipped: the driver is still getting
into it (a hand coming down from rubbing gave finger crops in the squint step).
    cued     (CLOSE 4 s / OPEN 3 s) by the on-screen cue, 1 s reaction margin after each switch:
                                   CLOSE phase <= 0.5 → Closed, OPEN phase >= 0.6 → Open
    mixed    (blinking, rubbing,   Open when >= 0.7, Closed when <= 0.3, in between skipped
              heavy blinks)

So squinting eyes and the open eye next to a shut one become *Open* examples: exactly the frames
that raised false "eyes closed" readings. Crops are framed like the live monitor's
(detectors/eye_state.crop_eye), 64x64 like `main.py --save-eyes`.

Writes data/eyes_guided_raw/<session>/{train,test}/{Open,Closed}/*.png (the last quarter of every
step is the test split) and <session>/summary.json. Build the dataset with
`scripts/fetch_eye_data.py --local data/eyes_guided_raw --out data/eyes_guided` (train_guided.py does).
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MONITOR = ROOT.parent / "driver_monitor"
sys.path.insert(0, str(MONITOR))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from record_guided import CLOSE_S, CYCLE_S  # noqa: E402

SAMPLE_S = 0.3  # one analysed frame every 0.3 s (neighbouring frames are near-duplicates)
CAP_PER_CLASS = 150  # per step, so one long step can't dominate
TEST_SHARE = 0.25  # last quarter of each step → test
BLINK_DIP = 0.70  # below 70 % of the eye's median in an open step = a blink
OPEN_MIN = 0.50  # below this an "open" eye can't be told from a closed one (see above)
SETTLE_S = 2.0  # skip the start of each step (not the cued one: it has its own margins)
# A hand over the eye: MediaPipe still places the eye, so the crop shows fingers. Such crops look
# nothing like the driver's own eye. First session: fingers scored -0.49..0.28 against the
# calibrate-step average, real eyes (open, closed, rolled up) 0.26..1 (1 % below 0.30).
TEMPLATE = 32
COVERED_BELOW = 0.30
ONE_EYE_GAP = 0.20
ONE_EYE_SHUT_MAX = 0.50
CUE_MARGIN_S = 1.0  # reaction time after CLOSE / OPEN appears (and before the next switch: 0.3 s)
CUED_SHUT_MAX = 0.50
CUED_OPEN_MIN = 0.60
CLEAR_OPEN = 0.70
CLEAR_SHUT = 0.30

Labels = tuple[str | None, str | None]
# Steps whose eye crops are unusable: in the first real session (2026-12-12) a rubbing hand gave
# knuckle crops labelled Open/Closed. These steps still train the verifier (whole clips).
NO_EYE_CROPS = {"rubbing"}


def label_eyes(kind: str, ratios: tuple[float, float], medians: tuple[float, float], t_in: float) -> Labels:
    """'Open' / 'Closed' / None (skip) for the (right, left) eye.

    ratios: this frame's openness of each eye / its open level; medians: each eye's median ratio
    over the step; t_in: seconds since the step started."""

    def open_unless_blink(i: int) -> str | None:
        return "Open" if ratios[i] >= max(OPEN_MIN, BLINK_DIP * medians[i]) else None

    if kind == "none":  # a hand over the eye (rubbing): the "eye" crop may be a knuckle
        return None, None
    if kind == "open":
        return open_unless_blink(0), open_unless_blink(1)
    if kind == "one_eye":
        shut = 0 if ratios[0] <= ratios[1] else 1
        if ratios[1 - shut] - ratios[shut] >= ONE_EYE_GAP and ratios[shut] <= ONE_EYE_SHUT_MAX:
            out: list[str | None] = [None, None]
            out[shut], out[1 - shut] = "Closed", open_unless_blink(1 - shut)
            return out[0], out[1]
        return None, None
    if kind == "cued":
        phase = t_in % CYCLE_S
        if CUE_MARGIN_S <= phase <= CLOSE_S - 0.3:
            return tuple("Closed" if r <= CUED_SHUT_MAX else None for r in ratios)  # type: ignore[return-value]
        if CLOSE_S + CUE_MARGIN_S <= phase <= CYCLE_S - 0.3:
            return tuple("Open" if r >= CUED_OPEN_MIN else None for r in ratios)  # type: ignore[return-value]
        return None, None
    if kind == "mixed":
        return tuple(  # type: ignore[return-value]
            "Open" if r >= CLEAR_OPEN else "Closed" if r <= CLEAR_SHUT else None for r in ratios
        )
    raise ValueError(f"unknown eye rule {kind!r}")


def _norm(crop: np.ndarray) -> np.ndarray:
    a = cv2.resize(crop, (TEMPLATE, TEMPLATE), interpolation=cv2.INTER_AREA).astype(np.float32)
    return (a - a.mean()) / (a.std() + 1e-6)


def eye_templates(crops_per_frame: list[list[np.ndarray | None]]) -> list[np.ndarray] | None:
    """Average normalised eye (right, left) over the calibrate step, or None if too few crops."""
    out = []
    for side in (0, 1):
        crops = [_norm(c[side]) for c in crops_per_frame if c[side] is not None]
        if len(crops) < 10:
            return None
        out.append(np.mean(crops, axis=0))
    return out


def similarity(crop: np.ndarray, template: np.ndarray) -> float:
    """Normalised cross-correlation of an eye crop with the driver's average eye (-1..1)."""
    t = (template - template.mean()) / (template.std() + 1e-6)
    return float((_norm(crop) * t).mean())


def read_samples(video: Path, start_s: float, end_s: float, fps: float, landmarker):
    """(t, frame, landmarks) every SAMPLE_S between start_s and end_s; landmarks None if no face."""
    cap = cv2.VideoCapture(str(video))
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(start_s * fps))
    idx, step = int(start_s * fps), max(1, round(SAMPLE_S * fps))
    try:
        while idx / fps < end_s:
            ok, frame = cap.read()
            if not ok:
                break
            if (idx - int(start_s * fps)) % step == 0:
                yield idx / fps, frame, landmarker.extract(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            idx += 1
    finally:
        cap.release()


def process_session(folder: Path, out_root: Path, landmarker) -> dict:
    from detectors.ear import eye_aspect_ratio
    from detectors.eye_state import crop_eye
    from detectors.landmarks import eye_points
    from main import eyes_in_frame

    manifest = json.loads((folder / "session.json").read_text(encoding="utf8"))
    fps = float(manifest["fps"])
    videos = {"alert": folder / "alert" / "look-alikes.mp4", "drowsy": folder / "drowsy" / "closures.mp4"}

    def ears(lms) -> tuple[float, float]:
        r, l_ = eye_points(lms)
        return eye_aspect_ratio(r), eye_aspect_ratio(l_)

    # Open level of each eye: 90th percentile over the calibrate step (else every "open" step).
    calib = [s for s in manifest["steps"] if s["key"] == "calibrate"] or [
        s for s in manifest["steps"] if s["eyes"] == "open"
    ]
    samples = [
        ears(lms)
        for s in calib
        for _, _, lms in read_samples(videos[s["video"]], s["start_s"], s["end_s"], fps, landmarker)
        if lms is not None
    ]
    if len(samples) < 10:
        raise SystemExit(f"{folder.name}: face found in only {len(samples)} calibration frames; re-record")
    base = np.percentile(np.asarray(samples), 90, axis=0)

    dest = out_root / folder.name
    shutil.rmtree(dest, ignore_errors=True)
    summary: dict = {"session": folder.name, "open_level": [round(float(b), 4) for b in base], "steps": {}}
    templates: list[np.ndarray] | None = None  # this driver's average eye (calibrate step), per side
    for s in manifest["steps"]:
        counts = {"Open": 0, "Closed": 0, "no_face": 0, "skipped": 0, "covered": 0}
        split_at = s["end_s"] - (s["end_s"] - s["start_s"]) * TEST_SHARE
        # Pass 1: openness + crops (small) of every sampled frame; pass 2 labels them against the
        # step's medians, which need the whole step.
        seen: list[tuple[float, tuple[float, float], list]] = []
        for t, frame, lms in read_samples(videos[s["video"]], s["start_s"], s["end_s"], fps, landmarker):
            h, w = frame.shape[:2]
            if lms is None or not eyes_in_frame(lms, w, h):
                counts["no_face"] += 1
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            ratios = tuple(float(e / b) for e, b in zip(ears(lms), base, strict=True))
            seen.append((t, ratios, [crop_eye(gray, pts) for pts in eye_points(lms)]))  # type: ignore[arg-type]
        if not seen:
            summary["steps"][s["key"]] = counts
            continue
        medians = tuple(float(m) for m in np.median([r for _, r, _ in seen], axis=0))
        rule = "none" if s["key"] in NO_EYE_CROPS else s["eyes"]  # sessions recorded before "none"
        if s["key"] == "calibrate" and templates is None:
            templates = eye_templates([c for _, _, c in seen])
        for t, ratios, crops in seen:
            if rule != "cued" and t - s["start_s"] < SETTLE_S:
                counts["skipped"] += 2
                continue
            labels = label_eyes(rule, ratios, medians, t - s["start_s"])  # type: ignore[arg-type]
            for side, (label, crop) in enumerate(zip(labels, crops, strict=True)):
                if label is None or counts[label] >= CAP_PER_CLASS:
                    counts["skipped"] += label is None
                    continue
                if crop is None:
                    continue
                if templates is not None and similarity(crop, templates[side]) < COVERED_BELOW:
                    counts["covered"] += 1
                    continue
                split = "test" if t >= split_at else "train"
                d = dest / split / label
                d.mkdir(parents=True, exist_ok=True)
                # Openness in the name, for auditing labels (e.g. sort a folder by it).
                name = f"{s['key']}_{int(t * 1000):07d}_{'RL'[side]}_r{ratios[side]:.2f}.png"
                cv2.imwrite(str(d / name), cv2.resize(crop, (64, 64), interpolation=cv2.INTER_AREA))
                counts[label] += 1
        summary["steps"][s["key"]] = counts
    summary["open"] = sum(c["Open"] for c in summary["steps"].values())
    summary["closed"] = sum(c["Closed"] for c in summary["steps"].values())
    (dest / "summary.json").parent.mkdir(parents=True, exist_ok=True)
    (dest / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf8")
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--videos", type=Path, default=ROOT / "data" / "videos" / "guided")
    ap.add_argument("--out", type=Path, default=ROOT / "data" / "eyes_guided_raw")
    ap.add_argument("--force", action="store_true", help="re-extract sessions already done")
    args = ap.parse_args()

    import config
    from detectors.landmarks import LandmarkExtractor

    sessions = sorted(p.parent for p in args.videos.glob("*/session.json"))
    if not sessions:
        raise SystemExit(f"no guided sessions under {args.videos} (record one with scripts/record_guided.py)")
    config.ensure_models()
    landmarker = LandmarkExtractor(config.FACE_LANDMARKER_MODEL)
    try:
        for folder in sessions:
            if not args.force and (args.out / folder.name / "summary.json").exists():
                print(f"{folder.name}: already extracted (use --force to redo)")
                continue
            s = process_session(folder, args.out, landmarker)
            print(f"{folder.name}: {s['open']} open + {s['closed']} closed eye crops")
            for key, c in s["steps"].items():
                print(
                    f"    {key:20s} open {c['Open']:4d}  closed {c['Closed']:4d}  "
                    f"skipped {c['skipped']:4d}  covered {c.get('covered', 0):3d}  no face {c['no_face']:4d}"
                )
    finally:
        landmarker.close()


if __name__ == "__main__":
    main()
