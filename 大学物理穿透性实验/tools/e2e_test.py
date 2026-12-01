"""End-to-end acceptance test for LensLab (starts its own server on port 8877).

Checks:
  1. static page + /api/health
  2. checkerboard corner detection on the real phone photo (10x7 squares -> 9x6 inner corners)
  3. /api/calib/run on synthetic projections with known camera matrix -> K recovered within 2%
  4. calib save / list / delete, /api/calib/undistort returns PNG
  5. /api/video/probe + /api/video/frame on the synthetic carousel clip
  6. /api/analyze: tracking error < 1 px vs ground truth, CSV downloadable,
     U-curve non-empty, direction judgement matches the known (counter-clockwise) motion

Usage:  python tools/e2e_test.py
"""

from __future__ import annotations

import base64
import json
import math
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8877
BASE = f"http://127.0.0.1:{PORT}"
PY = sys.executable

FAILS: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    tag = "PASS" if cond else "FAIL"
    print(f"[{tag}] {name}" + (f"  -- {detail}" if detail else ""))
    if not cond:
        FAILS.append(name)


def http(method: str, path: str, body: bytes | None = None, ctype: str | None = None,
         headers: dict | None = None, timeout: float = 300.0):
    req = urllib.request.Request(BASE + path, data=body, method=method)
    if ctype:
        req.add_header("Content-Type", ctype)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.headers.get("Content-Type", ""), resp.read()


def json_post(path: str, obj: dict) -> dict:
    _, _, data = http("POST", path, json.dumps(obj).encode("utf-8"), "application/json")
    return json.loads(data)


def make_checkerboard_images(count: int = 8, cols: int = 9, rows: int = 6,
                             square_mm: float = 25.0) -> list[np.ndarray]:
    """Synthetic phone photos of a 10x7-square board under known K + distortion."""
    w, h = 1280, 960
    K = np.array([[800.0, 0, 640.0], [0, 800.0, 480.0], [0, 0, 1.0]])
    dist = np.array([-0.22, 0.10, 0.0012, -0.0018, 0.0])
    n_sq_x, n_sq_y = cols + 1, rows + 1
    rng = np.random.default_rng(7)
    imgs = []
    # corners of every square in board coordinates (mm)
    for k in range(count):
        img = np.full((h, w, 3), 238, np.uint8)
        ang = 0.55
        rvec = np.array([rng.uniform(-0.45, 0.45), rng.uniform(-0.45, 0.45),
                         rng.uniform(-0.15, 0.15)], dtype=np.float64)
        center_board = np.array([n_sq_x * square_mm / 2, n_sq_y * square_mm / 2, 0.0])
        R, _ = cv2.Rodrigues(rvec)
        # put the board roughly on the optical axis, 300-540 mm in front of the camera
        t = np.array([rng.uniform(-45.0, 45.0), rng.uniform(-35.0, 35.0),
                      300.0 + 80.0 * (k % 4)]) - R @ center_board
        for j in range(n_sq_y):
            for i in range(n_sq_x):
                if (i + j) % 2 == 0:
                    continue  # leave white squares, draw black ones
                quad = np.array([
                    [i * square_mm, j * square_mm, 0.0],
                    [(i + 1) * square_mm, j * square_mm, 0.0],
                    [(i + 1) * square_mm, (j + 1) * square_mm, 0.0],
                    [i * square_mm, (j + 1) * square_mm, 0.0],
                ], dtype=np.float64)
                proj, _ = cv2.projectPoints(quad, rvec, t, K, dist)
                pts = np.round(proj.reshape(-1, 2)).astype(np.int32)
                cv2.fillPoly(img, [pts], (25, 25, 25), cv2.LINE_AA)
        imgs.append(img)
    return imgs


def b64_jpg(img: np.ndarray) -> str:
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def main() -> int:
    proc = subprocess.Popen([PY, os.path.join(ROOT, "lenslab", "server.py"),
                             "--port", str(PORT)],
                            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        for _ in range(60):
            try:
                http("GET", "/api/health", timeout=2)
                break
            except Exception:
                if proc.poll() is not None:
                    out = proc.stdout.read().decode("utf-8", "replace") if proc.stdout else ""
                    print(out)
                    raise SystemExit("server exited during startup")
                time.sleep(0.5)

        # 1. health / static
        st, _, body = http("GET", "/api/health")
        health = json.loads(body)
        check("health ok", st == 200 and health.get("ok") is True, json.dumps(health))
        check("modules import", health.get("modules_ok") is True, health.get("modules_error", ""))
        st, _, page = http("GET", "/")
        check("index.html served", st == 200 and "LensLab" in page.decode("utf-8", "replace"))

        # 2. real photo detection
        photo = os.path.join(ROOT, "calib_data", "checkerboard_reference.jpg")
        if os.path.isfile(photo):
            with open(photo, "rb") as fh:
                raw = fh.read()
            _, _, body = http("POST", "/api/calib/detect?cols=9&rows=6", raw, "image/jpeg")
            det = json.loads(body)
            check("detect real photo 9x6", det.get("found") is True,
                  f"corners={len(det.get('corners') or [])} size={det.get('image_size')}")
        else:
            check("detect real photo 9x6", False, "calib_data/checkerboard_reference.jpg missing")

        # 3. calibrate synthetic images with known K
        imgs = make_checkerboard_images()
        payload = {"cols": 9, "rows": 6, "square_mm": 25.0,
                   "images": [{"name": f"syn{i}.jpg", "data_base64": b64_jpg(im)} for i, im in enumerate(imgs)]}
        res = json_post("/api/calib/run", payload)
        ok = res.get("ok") is True
        cal = res.get("calibration") or {}
        if ok:
            K = np.asarray(cal["K"], dtype=float)
            err_fx = abs(K[0, 0] - 800.0) / 800.0
            err_fy = abs(K[1, 1] - 800.0) / 800.0
            err_cx = abs(K[0, 2] - 640.0) / 640.0
            err_cy = abs(K[1, 2] - 480.0) / 480.0
            detail = (f"rms={cal.get('rms'):.4f} found={cal.get('found')}/{cal.get('total')} "
                      f"fx={K[0,0]:.1f} fy={K[1,1]:.1f} cx={K[0,2]:.1f} cy={K[1,2]:.1f}")
            check("calibrate synthetic K<2%", max(err_fx, err_fy, err_cx, err_cy) < 0.02, detail)
            cal_id = cal.get("id")
        else:
            check("calibrate synthetic K<2%", False, res.get("error", ""))
            cal_id = None

        # 4. save / list / delete / undistort
        if cal_id:
            saved = json_post("/api/calib/save", {"calibration": cal, "name": "e2e-test"})
            sid = saved.get("id")
            check("calib save", saved.get("ok") is True and bool(sid), str(saved.get("id")))
            _, _, lb = http("GET", "/api/calib/list")
            lst = json.loads(lb).get("calibrations") or []
            check("calib list contains saved", any(c.get("id") == sid for c in lst), f"n={len(lst)}")
            if os.path.isfile(photo):
                with open(photo, "rb") as fh:
                    raw = fh.read()
                _, ctype, png = http("POST", f"/api/calib/undistort?calib_id={sid}", raw, "image/jpeg")
                check("undistort returns png", ctype.startswith("image/png") and len(png) > 2000,
                      f"{ctype} {len(png)}B")
                # decode check
                arr = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
                check("undistort decodable", arr is not None and arr.shape[2] == 3,
                      str(None if arr is None else arr.shape))
            _, _, db = http("DELETE", f"/api/calib/{sid}")
            check("calib delete", json.loads(db).get("ok") is True)

        # 5. video probe + frame
        clip = os.path.join(ROOT, "data", "videos", "synthetic_carousel.avi")
        if not os.path.isfile(clip):
            subprocess.run([PY, os.path.join(ROOT, "tools", "make_synthetic_video.py")], cwd=ROOT, check=True)
        with open(clip, "rb") as fh:
            vb = fh.read()
        _, _, pb = http("POST", "/api/video/probe", vb, "video/avi",
                        {"X-Filename": "synthetic_carousel.avi"})
        probe = json.loads(pb)
        vid = probe.get("video_id")
        check("video probe", probe.get("ok") is True and probe.get("frames") == 600
              and probe.get("fps") == 240.0,
              f"frames={probe.get('frames')} fps={probe.get('fps')} {probe.get('width')}x{probe.get('height')}")
        st, ctype, jpg = http("GET", f"/api/video/frame?video_id={vid}&frame=100")
        check("video frame", st == 200 and ctype.startswith("image/jpeg") and len(jpg) > 5000,
              f"{len(jpg)}B")

        # 6. analyze
        body = {
            "video_id": vid, "fps": 240, "frame_start": 0, "frame_end": 600,
            "plane": {"points": [[20, 20], [620, 20], [620, 460], [20, 460]],
                      "width_mm": 300, "height_mm": 220},
            "ball": {"x": 440, "y": 240, "r": 10, "mode": "auto"},
            "n_max": 30, "horizon": 10, "omega_rpm": 60,
        }
        an = json_post("/api/analyze", body)
        check("analyze ok", an.get("ok") is True, str(an.get("error", "")))
        if an.get("ok"):
            traj = an.get("trajectory") or []
            truth = np.loadtxt(os.path.join(ROOT, "data", "videos", "synthetic_truth.csv"),
                               delimiter=",", skiprows=1)
            got = np.array([[r["x_px"], r["y_px"]] for r in traj if r.get("x_px") is not None])
            n = min(len(got), len(truth))
            err = np.hypot(got[:n, 0] - truth[:n, 1], got[:n, 1] - truth[:n, 2])
            check("tracking error < 1 px", float(np.median(err)) < 1.0,
                  f"median={np.median(err):.3f}px mean={err.mean():.3f}px max={err.max():.3f}px")
            cov = (an.get("direction") or {}).get("coverage") or {}
            ccw = cov.get("relative_ccw", 0.0)
            if an.get("direction", {}).get("relative") is False:
                ccw = cov.get("co_rotating", 0.0)
            check("direction matches truth (ccw)", ccw > 0.9, json.dumps(cov))
            check("u_curve non-empty", len(an.get("u_curve") or []) > 10,
                  f"n={len(an.get('u_curve') or [])} best_n={an.get('best_n')}")
            check("states present", len(an.get("states") or []) > 100, f"n={len(an.get('states') or [])}")
            csv_url = an.get("csv_url")
            st, ctype, csvb = http("GET", csv_url)
            check("trajectory.csv", st == 200 and b"x_mm" in csvb, f"{len(csvb)}B")
            check("csv rows", len(csvb.splitlines()) >= 590, f"lines={len(csvb.splitlines())}")
            check("best_n in range", bool(an.get("best_n")) and 2 <= an["best_n"]["N"] <= 30,
                  str(an.get("best_n")))
            print("\n  notes:", an.get("notes"))
            print("  best_n:", an.get("best_n"))
            print("  direction:", json.dumps(an.get("direction", {}).get("coverage"), ensure_ascii=False))
            # u-curve summary per method
            by: dict[str, list] = {}
            for r in an.get("u_curve") or []:
                by.setdefault(r["method"], []).append((r["N"], round(r["err_mm"], 3)))
            for m, v in by.items():
                print(f"  u_curve[{m}]: min={min(v, key=lambda t: t[1])} first3={v[:3]} last3={v[-3:]}")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()

    print()
    if FAILS:
        print(f"FAILED ({len(FAILS)}): " + ", ".join(FAILS))
        return 1
    print("ALL E2E CHECKS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
