"""Guided sessions → training data → candidate models, in one command (any Python):

    python scripts/train_guided.py              # after scripts/record_guided.py
    python scripts/train_guided.py --data-only  # build the datasets, train nothing

Steps (each with the right interpreter: MediaPipe steps use driver_monitor/venv, training ml/venv;
override with MONITOR_PYTHON / ML_PYTHON like the backend's training worker):

  1. guided_eyes.py       labelled eye crops   → data/eyes_guided_raw/<session>/
  2. fetch_eye_data.py    all sessions         → data/eyes_guided/eyes.npz
  3. process_videos.py    the monitor replays the clips (alert/ and drowsy/) → data/raw/guided/
  4. import_recordings.py                      → data/recordings_guided/
  5. train_eye_state.py   Kaggle eyes (+ DMD if present) + guided → data/candidates/guided-<time>/eye_state/
  6. train.py             synthetic + guided recordings          → data/candidates/guided-<time>/fp_verifier/

The live models are never touched: compare the candidates' report.md with the live ones, then
promote from the admin console (Training: eye model with "Guided recordings", verifier with
recordings "guided"; see docs/ADMIN.md).
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MONITOR = ROOT.parent / "driver_monitor"


def venv_python(folder: Path, env_name: str) -> str:
    if os.environ.get(env_name):
        return os.environ[env_name]
    for rel in ("venv/Scripts/python.exe", "venv/bin/python", ".venv/Scripts/python.exe", ".venv/bin/python"):
        if (folder / rel).exists():
            return str(folder / rel)
    raise SystemExit(f"no Python venv in {folder} (set {env_name})")


def run(label: str, python: str, args: list[str]) -> None:
    print(f"\n== {label}", flush=True)
    # UTF-8 output: the scripts print "→", which a Windows console (cp1252) can't encode when piped.
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    res = subprocess.run([python, *args], cwd=ROOT, env=env)  # noqa: S603 - fixed arguments
    if res.returncode != 0:
        raise SystemExit(f"step failed: {label}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-only", action="store_true", help="build the datasets but don't train")
    ap.add_argument("--force", action="store_true", help="re-extract eye crops of every session")
    args = ap.parse_args()

    if not list((ROOT / "data/videos/guided").glob("*/session.json")):
        raise SystemExit("no guided sessions yet: record one with scripts/record_guided.py")
    mon, ml = venv_python(MONITOR, "MONITOR_PYTHON"), venv_python(ROOT, "ML_PYTHON")

    run(
        "Eye crops from the guided sessions",
        mon,
        ["scripts/guided_eyes.py", *(["--force"] if args.force else [])],
    )
    run(
        "Eye dataset (all sessions)",
        ml,
        ["scripts/fetch_eye_data.py", "--local", "data/eyes_guided_raw", "--out", "data/eyes_guided"],
    )
    run(
        "Replay the clips through the driver monitor",
        mon,
        [
            "scripts/process_videos.py",
            "data/videos/guided",
            "--preset",
            "folders",
            "--out",
            "data/raw/guided",
        ],
    )
    run(
        "Import recordings",
        ml,
        ["scripts/import_recordings.py", "data/raw/guided", "--out", "data/recordings_guided"],
    )
    if args.data_only:
        print("\nDatasets ready: data/eyes_guided, data/recordings_guided")
        return

    out = Path("data/candidates") / f"guided-{datetime.now():%Y%m%d-%H%M}"
    extra_eyes = ["--extra", "data/eyes_dmd"] if (ROOT / "data/eyes_dmd/eyes.npz").exists() else []
    run(
        "Train eye open/closed candidate",
        ml,
        [
            "scripts/train_eye_state.py",
            "--data",
            "data/eyes_v1",
            *extra_eyes,
            "--extra",
            "data/eyes_guided",
            "--out-dir",
            str(out / "eye_state"),
        ],
    )
    shift = ["--shift-test", "data/synthetic_shift"] if (ROOT / "data/synthetic_shift").exists() else []
    run(
        "Train false-alarm verifier candidate",
        ml,
        [
            "scripts/train.py",
            "--data",
            "data/synthetic_v1",
            *shift,
            "--extra",
            "data/recordings_guided",
            "--out-dir",
            str(out / "fp_verifier"),
        ],
    )
    print(
        f"\nCandidates: {ROOT / out}"
        "\n  eye_state/report.md  - see the data/eyes_guided rows (live vs candidate)"
        "\n  fp_verifier/report.md"
    )


if __name__ == "__main__":
    sys.exit(main())
