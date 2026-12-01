"""HTTP smoke test against the live server (default 8765)."""
import json
import sys
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765"


def req(path, data=None, headers=None):
    r = urllib.request.Request(BASE + path, data=data, headers=headers or {})
    with urllib.request.urlopen(r, timeout=180) as resp:
        return resp.status, resp.read(), resp.headers.get("Content-Type", "")


def get_json(path):
    st, body, _ = req(path)
    return st, json.loads(body)


t0 = time.time()
print("health:", get_json("/api/health")[1])
st, j = get_json("/api/calib/list")
print("calib/list:", st, "count=", len(j.get("calibrations", [])))

with open("data/videos/synthetic_carousel.avi", "rb") as f:
    vid = f.read()
st, body, ct = req("/api/video/probe", vid, {"Content-Type": "video/x-msvideo", "X-Filename": "smoke_carousel.avi"})
j = json.loads(body)
print("probe:", st, {k: j.get(k) for k in ("ok", "video_id", "width", "height", "fps", "fps_reported", "frames")})
print("frame0 dataURL:", bool(j.get("frame0")), len(j.get("frame0") or ""))
vid_id = j["video_id"]

st, body, ct = req("/api/video/frame?video_id=%s&frame=120" % vid_id)
print("frame:", st, ct, len(body), "bytes")

payload = {
    "video_id": vid_id,
    "fps": 240,
    "frame_start": 0,
    "frame_end": 0,
    "plane": {"points": [[0, 0], [639, 0], [639, 479], [0, 479]], "width_mm": 100.0, "height_mm": 75.0},
    "ball": {"x": 440, "y": 240, "r": 10, "mode": "dark"},
    "n_max": 20,
    "horizon": 10,
    "target_ring_mm": 20.0,
    "omega_rpm": 60,
}
st, body, ct = req("/api/analyze", json.dumps(payload).encode(), {"Content-Type": "application/json"})
j = json.loads(body)
print("analyze:", st, "ok=", j.get("ok"), "job=", j.get("job_id"), "elapsed=%.1fs" % (time.time() - t0))
for k in ("n_frames", "frame_start", "frame_end", "best_n", "csv_url", "overlay_url", "notes"):
    print("  %s = %r" % (k, j.get(k)))
print("  trajectory:", len(j.get("trajectory") or []), "states:", len(j.get("states") or []))
print("  states_by_method:", {k: len(v) for k, v in (j.get("states_by_method") or {}).items()})
print("  u_curve rows:", len(j.get("u_curve") or []), "preview_frames:", len(j.get("preview_frames") or []))
d = j.get("direction") or {}
print("  direction keys:", list(d)[:8])
print("  coverage:", d.get("coverage"))
print("  first traj:", {k: (j["trajectory"][0].get(k)) for k in list(j["trajectory"][0])[:9]})
if j.get("csv_url"):
    st, body, ct = req(j["csv_url"])
    lines = body.decode("utf-8-sig").splitlines()
    print("csv:", st, len(body), "bytes", len(lines), "lines; header:", lines[0][:120])
st, body, ct = req("/api/proxy/mjpeg?url=http://127.0.0.1:9/")
print("proxy bad-url status:", st, ct)
