"""Verify resolution-mismatched calibration handling (K auto-scaling) on the live server."""
import json
import sys
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765"
CAL_ID = "cal_scaletest1"


def req(path, data=None, headers=None, method=None):
    r = urllib.request.Request(BASE + path, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(r, timeout=180) as resp:
        return resp.status, resp.read(), resp.headers.get("Content-Type", "")


def post_json(path, obj):
    st, body, _ = req(path, json.dumps(obj).encode(), {"Content-Type": "application/json"})
    return st, json.loads(body)


# Calibration captured at 1280x960; the video is 640x480 -> K must be halved.
cal = {
    "id": CAL_ID,
    "name": "scale-test",
    "created_at": "2026-11-12T15:00:00",
    "K": [[800.0, 0.0, 640.0], [0.0, 800.0, 480.0], [0.0, 0.0, 1.0]],
    "dist": [-0.12, 0.03, 0.0, 0.0, 0.0],
    "image_size": [1280, 960],
    "square_mm": 20.0,
    "cols": 9,
    "rows": 6,
    "rms": 0.4,
    "found": 8,
    "total": 8,
    "per_image": [],
}
st, j = post_json("/api/calib/save", {"calibration": cal, "name": "scale-test"})
print("save:", st, j.get("ok"), j.get("id"))
cid = (j.get("calibration") or {}).get("id") or j.get("id") or CAL_ID

# raw PNG of a 640x480 frame
with open("data/videos/synthetic_carousel.avi", "rb") as f:
    video = f.read()
st, body, _ = req("/api/video/probe", video, {"Content-Type": "video/x-msvideo", "X-Filename": "scale_probe.avi"})
p = json.loads(body)
vid = p["video_id"]
print("probe:", p["width"], "x", p["height"], p["frames"], "frames")
st, png, ct = req("/api/video/frame?video_id=%s&frame=0" % vid)
st, out, ct = req("/api/calib/undistort?calib_id=%s&alpha=0" % cid, png, {"Content-Type": "image/jpeg"})
print("undistort on 640x480 with 1280x960 calib:", st, ct, len(out), "bytes")

payload = {
    "video_id": vid,
    "calib_id": cid,
    "undistort": True,
    "fps": 240,
    "plane": {"points": [[0, 0], [639, 0], [639, 479], [0, 479]], "width_mm": 100.0, "height_mm": 75.0},
    "ball": {"x": 440, "y": 240, "r": 10, "mode": "dark"},
    "n_max": 15,
    "horizon": 10,
}
st, a = post_json("/api/analyze", payload)
print("analyze undistort:", st, "ok=", a.get("ok"))
print("notes:")
for n in a.get("notes") or []:
    print("  -", n)
traj = a.get("trajectory") or []
print("trajectory:", len(traj), "first:", {k: traj[0].get(k) for k in ("x_px", "y_px", "x_mm", "y_mm")})

st, out, ct = req("/api/calib/%s" % cid, method="DELETE")
print("delete:", st, out.decode()[:80])
