"""Guided webcam session (~3.5 min) that records the look-alikes of drowsiness, for training.

Runs with the *driver_monitor* Python (camera + MediaPipe):

    ../driver_monitor/venv/Scripts/python scripts/record_guided.py --name galang

The screen tells the driver what to do and counts down: eyes open, left eye shut, right eye shut,
irritated eyes (rapid blinking), rubbing the eyes, squinting against the sun, and then real
eye closures and heavy blinks (the positives, so the models don't learn "never drowsy").

Output (gitignored, personal data), in the layout `process_videos.py --preset folders` reads:

    data/videos/guided/<name>-<YYYYMMDD-HHMM>/alert/look-alikes.mp4   every not-drowsy step
    data/videos/guided/<name>-<YYYYMMDD-HHMM>/drowsy/closures.mp4     the real closures
    data/videos/guided/<name>-<YYYYMMDD-HHMM>/session.json            what happened when

Then: `python scripts/train_guided.py` (eye crops + recordings + candidate models).
The video is the raw camera picture: no prompts or overlays are burnt in.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MONITOR = ROOT.parent / "driver_monitor"
sys.path.insert(0, str(MONITOR))

FPS = 15.0  # written frame rate; frames are paced on the wall clock so session.json times are exact
PREP_S = 4.0  # "get ready" before each step (recorded, but marked as a transition)


@dataclass(frozen=True)
class Step:
    key: str
    video: str  # "alert" | "drowsy"
    seconds: float
    title: str
    hint: str
    # How train_guided.py labels the eye crops of this step:
    #   open     both eyes open (squints included), blinks skipped
    #   one_eye  the more closed eye = Closed, the other = Open
    #   cued     by the CLOSE / OPEN cue (beeps: low = close, high = open)
    #   mixed    each eye by its own openness: clearly open = Open, clearly shut = Closed
    #   none     no eye crops (a hand covers the eye)
    eyes: str


STEPS: tuple[Step, ...] = (
    Step("calibrate", "alert", 30, "Look ahead, eyes open", "Drive as normal. Blink normally.", "open"),
    Step(
        "left-eye-shut",
        "alert",
        20,
        "Close your LEFT eye only",
        "Keep the right eye open and looking ahead.",
        "one_eye",
    ),
    Step(
        "right-eye-shut",
        "alert",
        20,
        "Close your RIGHT eye only",
        "Keep the left eye open and looking ahead.",
        "one_eye",
    ),
    Step(
        "irritated-blinking",
        "alert",
        25,
        "Irritated eyes: blink fast",
        "Quick, repeated blinks, like dust in your eyes.",
        "mixed",
    ),
    Step("rubbing", "alert", 15, "Rub one eye, then the other", "Short rubs, look ahead in between.", "none"),
    Step(
        "squint",
        "alert",
        25,
        "Squint as if into the sun",
        "Narrow your eyes but keep seeing the road.",
        "open",
    ),
    Step(
        "one-eye-squint",
        "alert",
        15,
        "Shut one eye, squint the other",
        "Like low sun on one side.",
        "one_eye",
    ),
    Step("recover", "alert", 10, "Eyes open, look ahead", "Relax your face.", "open"),
    Step(
        "eyes-closed",
        "drowsy",
        40,
        "Close BOTH eyes for 4 s, open 3 s",
        "Low beep: close. High beep: open. Repeat.",
        "cued",
    ),
    Step(
        "heavy-blinks",
        "drowsy",
        20,
        "Slow, heavy blinks",
        "Each blink about 1 second, like fighting sleep.",
        "mixed",
    ),
)


CLOSE_S, CYCLE_S = 4.0, 7.0  # eyes-closed step: CLOSE 4 s, OPEN 3 s (guided_eyes.py labels by it)


def closure_cue(t_in_step: float) -> str:
    """CLOSE / OPEN rhythm for the eyes-closed step."""
    return "CLOSE" if (t_in_step % CYCLE_S) < CLOSE_S else "OPEN"


def beep(cue: str) -> None:
    """Audible cue (the driver's eyes are shut): low = close, high = open. Windows only, else silent."""
    try:
        import threading
        import winsound

        freq = 500 if cue == "CLOSE" else 1200
        threading.Thread(target=winsound.Beep, args=(freq, 180), daemon=True).start()
    except ImportError:
        pass


def safe_name(name: str) -> str:
    """Folder-safe session name; never contains a label word (the folders preset reads them)."""
    s = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-") or "driver"
    for word in ("drowsy", "sleepy", "fatigue", "alert", "awake", "normal"):
        s = s.replace(word, "x")
    return s


def put(img: np.ndarray, text: str, org: tuple[int, int], scale: float, color, thick: int = 2) -> None:
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_DUPLEX, scale, (0, 0, 0), thick + 3, cv2.LINE_AA)
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_DUPLEX, scale, color, thick, cv2.LINE_AA)


def overlay(
    frame: np.ndarray,
    lines: list[tuple[str, float, tuple[int, int, int]]],
    progress: float | None,
    accent: tuple[int, int, int],
    footer: str,
) -> np.ndarray:
    view = cv2.flip(frame, 1)  # mirror for the person in front of the camera only
    h, w = view.shape[:2]
    shade = view.copy()
    cv2.rectangle(shade, (0, 0), (w, 40 + 42 * len(lines)), (20, 16, 14), -1)
    view = cv2.addWeighted(shade, 0.65, view, 0.35, 0)
    y = 38
    for text, scale, color in lines:
        put(view, text, (16, y), scale, color, 2 if scale >= 0.8 else 1)
        y += int(46 * max(scale, 0.7))
    if progress is not None:
        cv2.rectangle(view, (0, h - 10), (w, h), (60, 60, 60), -1)
        cv2.rectangle(view, (0, h - 10), (int(w * min(1.0, progress)), h), accent, -1)
    put(view, footer, (16, h - 22), 0.5, (220, 220, 220), 1)
    return view


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", default="driver", help="who is recording (folder name; no spaces needed)")
    ap.add_argument("--camera", type=int, default=None, help="camera index (default: CAMERA_INDEX from .env)")
    ap.add_argument("--out", type=Path, default=ROOT / "data" / "videos" / "guided")
    args = ap.parse_args()

    import config  # driver_monitor/config.py
    from detectors.landmarks import LandmarkExtractor
    from main import open_camera

    config.ensure_models()
    cfg = config.load_config(require_backend=False)
    cap = open_camera(cfg.camera_index if args.camera is None else args.camera, "opencv")
    landmarker = LandmarkExtractor(config.FACE_LANDMARKER_MODEL)
    win = "Guardian Drive - guided recording (q to stop)"
    cv2.namedWindow(win, cv2.WINDOW_NORMAL)

    # ---- 1. position the face
    face_ok, checked = False, 0.0
    while True:
        ok, frame = cap.read()
        if not ok:
            raise SystemExit("The camera gave no picture. Check CAMERA_INDEX in driver_monitor/.env.")
        now = time.monotonic()
        if now - checked > 0.3:
            face_ok = landmarker.extract(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)) is not None
            checked = now
        total = sum(s.seconds + PREP_S for s in STEPS)
        status = (
            ("Face found - ready", (90, 220, 120))
            if face_ok
            else ("No face - move into the picture", (80, 80, 240))
        )
        view = overlay(
            frame,
            [
                ("Guided recording for training", 0.9, (255, 255, 255)),
                (
                    f"{len(STEPS)} steps, about {total / 60:.1f} minutes. Sit as you would drive.",
                    0.6,
                    (230, 230, 230),
                ),
                (status[0], 0.7, status[1]),
            ],
            None,
            (90, 220, 120),
            "SPACE start   q quit",
        )
        cv2.imshow(win, view)
        key = cv2.waitKey(1) & 0xFF
        if key == ord("q"):
            cap.release()
            cv2.destroyAllWindows()
            return
        if key == ord(" ") and face_ok:
            break

    # ---- 2. record
    session = f"{safe_name(args.name)}-{datetime.now():%Y%m%d-%H%M}"
    folder = args.out / session
    h, w = frame.shape[:2]
    writers: dict[str, cv2.VideoWriter] = {}
    written: dict[str, int] = {}
    timeline: list[dict] = []
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")

    def writer_for(video: str) -> cv2.VideoWriter:
        if video not in writers:
            sub = folder / video
            sub.mkdir(parents=True, exist_ok=True)
            name = "look-alikes.mp4" if video == "alert" else "closures.mp4"
            writers[video] = cv2.VideoWriter(str(sub / name), fourcc, FPS, (w, h))
            written[video] = 0
        return writers[video]

    stopped = False
    for i, step in enumerate(STEPS, 1):
        vw = writer_for(step.video)
        accent = (90, 220, 120) if step.video == "alert" else (80, 80, 240)
        phase_start = time.monotonic()
        seg_start_s = None
        last_cue = None
        start_frames = written[step.video]
        while True:
            ok, frame = cap.read()
            if not ok:
                continue
            now = time.monotonic()
            elapsed = now - phase_start
            # Pace to FPS on the wall clock: repeat or drop camera frames as needed.
            due = int(elapsed * FPS) - (written[step.video] - start_frames)
            for _ in range(max(0, due)):
                vw.write(frame)
                written[step.video] += 1
            if elapsed < PREP_S:
                lines = [
                    (f"Step {i}/{len(STEPS)} - get ready", 0.7, (200, 200, 200)),
                    (step.title, 1.0, (255, 255, 255)),
                    (step.hint, 0.6, (230, 230, 230)),
                    (f"starts in {PREP_S - elapsed:.0f}", 0.8, accent),
                ]
                prog = None
            else:
                if seg_start_s is None:
                    seg_start_s = written[step.video] / FPS
                t_in = elapsed - PREP_S
                if t_in >= step.seconds:
                    break
                lines = [
                    (f"Step {i}/{len(STEPS)}  REC", 0.7, (80, 80, 240)),
                    (step.title, 1.0, (255, 255, 255)),
                    (step.hint, 0.6, (230, 230, 230)),
                ]
                if step.eyes == "cued":
                    cue = closure_cue(t_in)
                    if cue != last_cue:
                        beep(cue)
                        last_cue = cue
                    lines.append((cue, 1.4, (80, 80, 240) if cue == "CLOSE" else (90, 220, 120)))
                lines.append((f"{step.seconds - t_in:.0f} s", 0.8, accent))
                prog = t_in / step.seconds
            view = overlay(frame, lines, prog, accent, "q stop (finished steps are kept)")
            cv2.imshow(win, view)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                stopped = True
                break
        if seg_start_s is not None:
            end_s = written[step.video] / FPS
            if not stopped or end_s - seg_start_s >= step.seconds * 0.9:
                timeline.append({**asdict(step), "start_s": round(seg_start_s, 3), "end_s": round(end_s, 3)})
        if stopped:
            break

    for vw in writers.values():
        vw.release()
    cap.release()
    landmarker.close()
    cv2.destroyAllWindows()
    if not timeline:
        print("Stopped before the first step finished: nothing kept.")
        return
    manifest = {
        "session": session,
        "fps": FPS,
        "size": [w, h],
        "recorded": datetime.now().isoformat(timespec="seconds"),
        "complete": not stopped,
        "steps": timeline,
    }
    (folder / "session.json").write_text(json.dumps(manifest, indent=2), encoding="utf8")
    secs = sum(s["end_s"] - s["start_s"] for s in timeline)
    print(f"Saved {len(timeline)} steps ({secs / 60:.1f} min) to {folder}")
    print("Next: python scripts/train_guided.py   (with the driver_monitor Python)")


if __name__ == "__main__":
    main()
