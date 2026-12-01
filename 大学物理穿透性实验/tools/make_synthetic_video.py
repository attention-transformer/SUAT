"""Generate a synthetic "magnetic carousel" video with a known ground-truth trajectory.

Used to validate the full /api/analyze pipeline before real 960 fps footage exists.

Scene: light background with a few static corner marks, one dark steel ball of radius
R px moving on a circle of radius ORBIT px at angular speed OMEGA rad/s around (CX, CY),
plus a small constant drift (simulates sliding on the rotating plate).

Usage:
    python tools/make_synthetic_video.py [out.avi]
"""

from __future__ import annotations

import math
import os
import sys

import cv2
import numpy as np

W, H = 640, 480
FPS = 240
FRAMES = 600
R = 10
ORBIT = 110.0
OMEGA = 2.0 * math.pi  # rad/s -> one turn per second
CX, CY = 330.0, 240.0
DRIFT = 0.35  # px per frame, constant slide


def ball_xy(i: int) -> tuple[float, float]:
    t = i / FPS
    a = -OMEGA * t  # negative = clockwise on screen (y down)
    x = CX + ORBIT * math.cos(a) + DRIFT * i
    y = CY + ORBIT * math.sin(a) + 0.15 * i
    return x, y


def draw_frame(i: int) -> np.ndarray:
    img = np.full((H, W, 3), 232, dtype=np.uint8)
    # static textured background grid so tracking has some structure
    for gx in range(0, W, 40):
        cv2.line(img, (gx, 0), (gx, H), (214, 214, 214), 1)
    for gy in range(0, H, 40):
        cv2.line(img, (0, gy), (W, gy), (214, 214, 214), 1)
    # four corner marks for the plane selection UI (TL, TR, BR, BL)
    for (px, py) in ((20, 20), (W - 20, 20), (W - 20, H - 20), (20, H - 20)):
        cv2.circle(img, (px, py), 6, (60, 60, 60), -1, cv2.LINE_AA)
    # steel ball: dark disc with a soft specular highlight
    x, y = ball_xy(i)
    cv2.circle(img, (int(round(x)), int(round(y))), R, (38, 38, 42), -1, cv2.LINE_AA)
    cv2.circle(img, (int(round(x)) - 3, int(round(y)) - 3), max(2, R // 3), (150, 150, 155), -1, cv2.LINE_AA)
    # frame counter
    cv2.putText(img, f"frame {i:04d}  t={i / FPS * 1000:7.2f} ms", (12, H - 12),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, (90, 90, 90), 1, cv2.LINE_AA)
    return img


def main() -> None:
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join("data", "videos", "synthetic_carousel.avi")
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(out, fourcc, FPS, (W, H))
    if not writer.isOpened():
        raise SystemExit(f"cannot open VideoWriter for {out}")
    for i in range(FRAMES):
        writer.write(draw_frame(i))
    writer.release()

    truth = np.array([ball_xy(i) for i in range(FRAMES)])
    np.savetxt(os.path.join(os.path.dirname(out) or ".", "synthetic_truth.csv"),
               np.column_stack([np.arange(FRAMES), truth[:, 0], truth[:, 1]]),
               delimiter=",", header="frame,x_px,y_px", comments="", fmt=["%d", "%.4f", "%.4f"])
    print(f"wrote {out}: {FRAMES} frames @ {FPS} fps, size {W}x{H}")
    print(f"ball starts at ({truth[0,0]:.2f}, {truth[0,1]:.2f}); orbit R={ORBIT} px, omega={OMEGA:.3f} rad/s cw")


if __name__ == "__main__":
    main()
