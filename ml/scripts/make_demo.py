"""Guided sessions → a demo package for the admin console's Recordings tab (for presentations).

    python scripts/make_demo.py            # every guided session that has eye crops
    cd ../backend && npm run demo:publish  # upload to MongoDB (admin-only), see backend/scripts

Per session, in data/demo/<session>/ (gitignored, personal data):
  demo.mp4        both clips (look-alikes, then closures) as one browser-playable H.264 video
  sheet-<step>.png  sample eye crops the model was given for that step, labelled Open / Closed
  manifest.json   steps with their time in demo.mp4, what each teaches, and crop counts

The video is the raw camera picture: the web page draws the step captions over it.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import subprocess
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent

# What each step teaches the models, in plain words (shown as captions in the web app).
TEACHES = {
    "calibrate": "Your normal open eyes: every other step is measured against this.",
    "left-eye-shut": "One eye shut is NOT drowsiness: the shut eye is labelled Closed, the open one Open.",
    "right-eye-shut": "Same with the other eye, so the model doesn't learn one side only.",
    "irritated-blinking": "Fast blinking from irritated eyes: short closures, not a microsleep.",
    "rubbing": "Rubbing the eyes: teaches the false-alarm checker. No eye crops: a hand is not an eye.",
    "squint": "Squinting into the sun: still Open. Squints as flat as a closed eye are skipped, for safety.",
    "one-eye-squint": "One eye shut, the other squinting: the squinting eye is still Open.",
    "recover": "Back to normal: open eyes again.",
    "eyes-closed": "Real closures on a beep: the model must still catch these. Labelled by the beep timing.",
    "heavy-blinks": "Slow, heavy blinks: an early sign of fatigue.",
}

TILE = 72
PER_CLASS = 6


def ffmpeg_exe() -> str:
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def frames(video: Path) -> int:
    cap = cv2.VideoCapture(str(video))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    return n


def crop_tile(path: Path) -> np.ndarray:
    """A crop as the model sees it: grey, histogram-equalised (detectors/eye_state.preprocess does
    the same), so dim recordings are readable on a projector."""
    gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    gray = cv2.equalizeHist(cv2.resize(gray, (TILE, TILE), interpolation=cv2.INTER_AREA))
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)


def sheet(files: dict[str, list[Path]], out: Path, rng: random.Random) -> dict[str, int]:
    """One strip per class: up to PER_CLASS crops, label on the left. Returns the counts used."""
    rows, used = [], {}
    for label, colour in (("Open", (120, 220, 130)), ("Closed", (110, 110, 245))):
        pick = sorted(rng.sample(files[label], min(PER_CLASS, len(files[label]))))
        used[label] = len(pick)
        tiles = [crop_tile(p) for p in pick]
        tiles += [np.full((TILE, TILE, 3), 24, np.uint8)] * (PER_CLASS - len(tiles))
        tag = np.full((TILE, 84, 3), 18, np.uint8)
        cv2.putText(tag, label, (8, TILE // 2 + 6), cv2.FONT_HERSHEY_SIMPLEX, 0.6, colour, 2, cv2.LINE_AA)
        if not pick:
            cv2.putText(tag, "none", (8, TILE // 2 + 24), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (150, 150, 150), 1)
        rows.append(np.hstack([tag, *tiles]))
    cv2.imwrite(str(out), np.vstack(rows))
    return used


def encode(clips: list[Path], target: Path) -> None:
    """One H.264 file, alert clip then closures; faststart so playback begins before it all loads.
    Written to a temporary name first: a failed encode never leaves a broken demo.mp4 behind.
    Two threads: x264 at full width ran out of memory on the training laptop (2026-12-12)."""
    inputs = sum((["-i", str(c)] for c in clips), [])
    concat = "".join(f"[{i}:v]" for i in range(len(clips))) + f"concat=n={len(clips)}:v=1[v]"
    tmp = target.with_name("demo.tmp.mp4")
    res = subprocess.run(  # noqa: S603 - fixed arguments
        [
            ffmpeg_exe(),
            "-y",
            "-loglevel",
            "error",
            *inputs,
            "-filter_complex",
            concat,
            "-map",
            "[v]",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "26",
            "-threads",
            "2",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(tmp),
        ],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0 or not tmp.exists() or tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        raise SystemExit(f"ffmpeg failed ({res.returncode}): {res.stderr.strip()[-400:]}")
    tmp.replace(target)


def build(
    session_dir: Path, crops_dir: Path, out_root: Path, force: bool, reencode: bool = False
) -> Path | None:
    manifest = json.loads((session_dir / "session.json").read_text(encoding="utf8"))
    out = out_root / session_dir.name
    if (out / "manifest.json").exists() and not force:
        print(f"{session_dir.name}: already built (use --force)")
        return out
    alert = session_dir / "alert" / "look-alikes.mp4"
    drowsy = session_dir / "drowsy" / "closures.mp4"
    clips = [c for c in (alert, drowsy) if c.exists()]
    if not clips:
        print(f"{session_dir.name}: no clips, skipped")
        return None
    out.mkdir(parents=True, exist_ok=True)
    fps = float(manifest["fps"])

    target = out / "demo.mp4"
    if reencode or not target.exists() or target.stat().st_size == 0:
        encode(clips, target)
    offset = {"alert": 0.0, "drowsy": frames(alert) / fps if alert.exists() else 0.0}

    rng = random.Random(7)
    crops = crops_dir / session_dir.name
    steps = []
    for s in manifest["steps"]:
        files: dict[str, list[Path]] = {"Open": [], "Closed": []}
        for label in files:
            files[label] = sorted(crops.glob(f"*/{label}/{s['key']}_*.png"))
        sheet_name = f"sheet-{s['key']}.png"
        has_crops = any(files.values())
        if has_crops:
            sheet(files, out / sheet_name, rng)
        steps.append(
            {
                "key": s["key"],
                "title": s["title"],
                "hint": s["hint"],
                "teaches": TEACHES.get(s["key"], ""),
                "video": s["video"],
                "start": round(s["start_s"] + offset[s["video"]], 2),
                "end": round(s["end_s"] + offset[s["video"]], 2),
                "open": len(files["Open"]),
                "closed": len(files["Closed"]),
                "sheet": sheet_name if has_crops else None,
            }
        )
    m = re.match(r"(.+)-(\d{8})-(\d{4})$", session_dir.name)
    demo = {
        "session": session_dir.name,
        "driver": m.group(1) if m else session_dir.name,
        "recorded": manifest.get("recorded"),
        "complete": manifest.get("complete", True),
        "size": manifest.get("size"),
        "duration": round(sum(frames(c) for c in clips) / fps, 2),
        "steps": steps,
    }
    (out / "manifest.json").write_text(json.dumps(demo, indent=2), encoding="utf8")
    mb = (out / "demo.mp4").stat().st_size / 1e6
    print(
        f"{session_dir.name}: demo.mp4 {mb:.1f} MB, {len(steps)} steps, "
        f"{sum(x['open'] for x in steps)} open + {sum(x['closed'] for x in steps)} closed crops"
    )
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--videos", type=Path, default=ROOT / "data" / "videos" / "guided")
    ap.add_argument("--crops", type=Path, default=ROOT / "data" / "eyes_guided_raw")
    ap.add_argument("--out", type=Path, default=ROOT / "data" / "demo")
    ap.add_argument("--force", action="store_true", help="rebuild sheets and manifest (keeps a good video)")
    ap.add_argument("--reencode", action="store_true", help="also encode the video again")
    args = ap.parse_args()
    sessions = sorted(p.parent for p in args.videos.glob("*/session.json"))
    if not sessions:
        raise SystemExit(f"no guided sessions under {args.videos}")
    for s in sessions:
        build(s, args.crops, args.out, args.force or args.reencode, args.reencode)


if __name__ == "__main__":
    main()
