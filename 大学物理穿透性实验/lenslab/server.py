"""LensLab HTTP server: calibration, undistortion, ball tracking and motion analysis.

Run:  python lenslab/server.py [--port 8765]
Serves webapp/ at http://127.0.0.1:8765 .
"""

# 模块用途：LensLab 本地 Web 服务（Python 标准库 ThreadingHTTPServer + OpenCV），同时提供静态页面与 JSON API。
# 静态资源：webapp/ 下的 index.html / app.js / styles.css；接口契约见 docs/API.md。
# 数据流：浏览器上传图片/视频 → 标定/去畸变/跟踪/分析 → 结果 JSON + CSV + overlay.zip；
#         标定档存 data/calibrations/*.json，视频存 data/videos/，分析任务存 data/jobs/<job_id>/。
# 关键约定：API 的像素坐标一律按原始帧像素给出；undistort=true 时服务端统一先去畸变再换算毫米；
#          分辨率自适应：标定档与视频尺寸不同时按比例缩放内参（_scaled_calib）。
# 启动：python -m lenslab.server [--host 0.0.0.0] [--port 8765] [--share]。

from __future__ import annotations

import base64
import io
import json
import os
import re
import socket
import sys
import threading
import time
import traceback
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse, unquote

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

WEB_DIR = os.path.join(ROOT, "webapp")
DATA_DIR = os.path.join(ROOT, "data")
CALIB_DIR = os.path.join(DATA_DIR, "calibrations")
VIDEO_DIR = os.path.join(DATA_DIR, "videos")
JOB_DIR = os.path.join(DATA_DIR, "jobs")
for _d in (DATA_DIR, CALIB_DIR, VIDEO_DIR, JOB_DIR):
    os.makedirs(_d, exist_ok=True)

_LOCK = threading.RLock()
_MAX_ANALYZE_FRAMES = 4000  # safety cap for very long clips

try:  # modules are implemented by teammates; import lazily-ish but keep names
    from lenslab import calibration as calib
    from lenslab import tracking as tracking
    from lenslab import analysis as analysis
    from lenslab import video as videoio
    MODULES_OK = True
    MODULE_ERROR = ""
except Exception as _exc:  # pragma: no cover - only when partial install
    calib = tracking = analysis = videoio = None
    MODULES_OK = False
    MODULE_ERROR = f"{type(_exc).__name__}: {_exc}"


# --------------------------------------------------------------------------- #
# small helpers
# --------------------------------------------------------------------------- #

# 内部工具：判断字符串是否为 dataURL（前端上传图片用的编码）。
def _looks_like_data_url(s: str) -> bool:
    return isinstance(s, str) and s.startswith("data:") and "," in s


# 内部工具：base64/dataURL → 原始字节。
def _b64_to_bytes(s: str) -> bytes:
    if _looks_like_data_url(s):
        s = s.split(",", 1)[1]
    s = re.sub(r"\s+", "", s)
    return base64.b64decode(s)


# 内部工具：base64/dataURL → OpenCV 图像（cv2.imdecode）。
def _b64_to_image(s: str) -> np.ndarray:
    buf = np.frombuffer(_b64_to_bytes(s), dtype=np.uint8)
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("cannot decode base64 image")
    return img


# 内部工具：原始字节 → OpenCV 图像。
def _bytes_to_image(data: bytes) -> np.ndarray:
    if not data:
        raise ValueError("empty request body (expected raw image bytes)")
    buf = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("cannot decode image bytes (send JPEG/PNG body)")
    return img


# 内部工具：把图像缩放到长边不超过 max_side、编码成 JPEG，并返回 dataURL 字符串。
# 用途：给前端预览图控体积（视频 960 fps 全帧不落盘，只回传需要的帧）。
def _jpeg_b64(img: np.ndarray, max_side: int = 900, quality: int = 85) -> str:
    h, w = img.shape[:2]
    scale = min(1.0, float(max_side) / max(h, w))
    if scale < 1.0:
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("jpeg encode failed")
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


# 内部工具：图像 → PNG 字节（去畸变结果下载用，无损）。
def _png_bytes(img: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise ValueError("png encode failed")
    return buf.tobytes()


# 内部工具：生成带前缀的随机 id（如 cal_ab12cd34ef）。
def _safe_id(prefix: str) -> str:
    return prefix + uuid.uuid4().hex[:10]


# 内部工具：标定档 JSON 的磁盘路径（data/calibrations/<id>.json）。
def _calib_path(cid: str) -> str:
    return os.path.join(CALIB_DIR, f"{cid}.json")


# 内部工具：按 id 读取标定档并校验必需字段。
def _load_calib(cid: str) -> dict:
    path = _calib_path(cid)
    if not os.path.isfile(path):
        raise ValueError(f"calibration not found: {cid}")
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


# 内部工具：把标定档 dict 转成 K/dist 数组。
def _calib_arrays(cal: dict) -> tuple[np.ndarray, np.ndarray]:
    return (
        np.asarray(cal["K"], dtype=np.float64),
        np.asarray(cal["dist"], dtype=np.float64).reshape(-1),
    )


# 分辨率自适应：当图像/视频尺寸与标定时的 image_size 不同时，按 sx/sy 缩放 fx/fy/cx/cy。
# 返回 (K, dist, note)；note 会写进接口的 notes 字段，提醒用户这是缩放后的内参。
def _scaled_calib(cal: dict, width: int, height: int) -> tuple[np.ndarray, np.ndarray, str]:
    """Return (K, dist, note) with K rescaled to a target frame size.

    Calibration photos and the analysed video are often captured at different
    resolutions (e.g. 1706x1279 stills vs 1920x1080 / 1280x720 slow-motion).
    The intrinsics are resolution dependent, so fx/fy/cx/cy are scaled by the
    size ratio. This assumes the same focal length and an uncropped frame with
    the same aspect ratio; cropped slow-motion modes need their own calibration.
    """
    K, dist = _calib_arrays(cal)
    size = cal.get("image_size") or []
    note = ""
    try:
        cw, ch = float(size[0]), float(size[1])
    except (TypeError, ValueError, IndexError):
        return K, dist, note
    if cw <= 0 or ch <= 0 or width <= 0 or height <= 0:
        return K, dist, note
    if abs(cw - width) <= 0.5 and abs(ch - height) <= 0.5:
        return K, dist, note
    sx, sy = width / cw, height / ch
    K = K.copy()
    K[0, 0] *= sx
    K[0, 2] *= sx
    K[1, 1] *= sy
    K[1, 2] *= sy
    note = (f"标定图 {int(cw)}x{int(ch)} 与当前画面 {width}x{height} 尺寸不同，"
            f"已按比例缩放内参 K（假设焦距不变且画面未裁切；采用裁切画幅的慢动作请用同模式照片重标）")
    return K, dist, note


# 内部工具：视频 sidecar 元信息 JSON 路径。
def _video_meta_path(vid: str) -> str:
    return os.path.join(VIDEO_DIR, f"{vid}.json")


# 内部工具：读取视频元信息（不存在时回退 probe_video）。
def _load_video_meta(vid: str) -> dict:
    path = _video_meta_path(vid)
    if not os.path.isfile(path):
        raise ValueError(f"video not found: {vid}")
    with open(path, "r", encoding="utf-8") as fh:
        meta = json.load(fh)
    if not os.path.isfile(meta.get("path", "")):
        raise ValueError(f"video file missing for {vid}")
    return meta


# 帧率兜底逻辑：容器 fps>30 时信任容器 f.fps，否则按手机慢动作的常见设定取 960。
# 这是针对「960 fps 视频容器写 30/240」问题的工程折中，用户仍可在前端手动改 fps。
def _guess_fps(reported: float) -> float:
    try:
        reported = float(reported)
    except (TypeError, ValueError):
        reported = 0.0
    if 30.0 < reported <= 1000.0:
        return round(reported, 3)
    return 960.0


# 内部工具：由像素→毫米单应矩阵估算平均 mm/px（=√|det(H[:2,:2])|），用于前端显示与容差换算。
def _mm_per_px(H: np.ndarray) -> float:
    A = np.asarray(H, dtype=np.float64)[:2, :2]
    det = abs(float(np.linalg.det(A)))
    if det <= 1e-12:
        return 0.0
    # H maps pixel -> mm, so |det(A)| has units mm^2/px^2
    return float(np.sqrt(det))


# 内部工具：用单应矩阵把像素坐标映射成毫米坐标。
def _apply_H(H: np.ndarray, x: float, y: float) -> tuple[float, float]:
    p = np.asarray(H, dtype=np.float64) @ np.array([x, y, 1.0])
    if abs(p[2]) < 1e-12:
        return float("nan"), float("nan")
    return float(p[0] / p[2]), float(p[1] / p[2])


# 内部工具：在帧上绘制轨迹点与球心标记，供 overlay.zip 下载。
def _draw_overlay(frame: np.ndarray, traj: list[dict], max_points: int = 4000) -> np.ndarray:
    out = frame.copy()
    pts = [(int(round(p["x_px"])), int(round(p["y_px"]))) for p in traj if p.get("x_px") is not None]
    if len(pts) > 1:
        step = max(1, len(pts) // max_points)
        pts2 = pts[::step]
        for i in range(1, len(pts2)):
            cv2.line(out, pts2[i - 1], pts2[i], (0, 255, 255), 2, cv2.LINE_AA)
    r = 6
    for i, p in enumerate(traj):
        if p.get("x_px") is None:
            continue
        if i % 25 == 0 or i == len(traj) - 1:
            c = (int(round(p["x_px"])), int(round(p["y_px"])))
            cv2.circle(out, c, r, (0, 0, 255), 2, cv2.LINE_AA)
    if pts:
        cv2.circle(out, pts[0], 10, (0, 255, 0), 3, cv2.LINE_AA)
    return out


# --------------------------------------------------------------------------- #
# request handlers
# --------------------------------------------------------------------------- #

class Handler(BaseHTTPRequestHandler):
    server_version = "LensLab/1.0"
    protocol_version = "HTTP/1.1"

    # ------------------------------ plumbing ------------------------------ #
    def log_message(self, fmt, *args):  # quieter logs
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _send(self, code: int, body: bytes, ctype: str = "application/json; charset=utf-8",
              extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, obj: dict, code: int = 200):
        body = json.dumps(obj, ensure_ascii=False, allow_nan=True).encode("utf-8")
        self._send(code, body)

    def _err(self, msg: str, code: int = 400):
        self._json({"ok": False, "error": str(msg)}, code)

    def _read_body(self) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return b""
        data = self.rfile.read(length)
        return data

    def _query(self) -> dict:
        q = parse_qs(urlparse(self.path).query)
        return {k: v[0] for k, v in q.items() if v}

    # ------------------------------ verbs ------------------------------ #
    # HTTP 路由：CORS 预检响应（本服务只监听本机，兼容前端调试）。
    def do_OPTIONS(self):
        self._send(204, b"", extra={
            "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type,X-Filename",
        })

    # HTTP 路由：GET 请求分发（静态文件 / 状态 / 帧图 / CSV / overlay 等）。
    def do_GET(self):
        try:
            self._route("GET")
        except Exception as exc:  # pragma: no cover
            self._internal(exc)

    # HTTP 路由：POST 请求分发（检测、标定、视频上传、分析等）。
    def do_POST(self):
        try:
            self._route("POST")
        except Exception as exc:  # pragma: no cover
            self._internal(exc)

    # HTTP 路由：DELETE 请求（删除标定档）。
    def do_DELETE(self):
        try:
            self._route("DELETE")
        except Exception as exc:  # pragma: no cover
            self._internal(exc)

    def _internal(self, exc: Exception):
        traceback.print_exc()
        try:
            self._err(f"{type(exc).__name__}: {exc}", 500)
        except Exception:
            pass

    # ------------------------------ router ------------------------------ #
    # 内部工具：按请求方法+路径分流到静态文件或 API 处理器。
    def _route(self, method: str):
        parsed = urlparse(self.path)
        path = unquote(parsed.path or "/")
        if path == "/api/health":
            return self.api_health()
        if path.startswith("/api/"):
            return self._route_api(method, path)
        if method == "GET":
            return self.static(path)
        return self._err("method not allowed", 405)

    # 内部工具：API 路由表（/api/... → 对应处理方法）。
    def _route_api(self, method: str, path: str):
        if not MODULES_OK:
            return self._err(f"lenslab modules failed to import: {MODULE_ERROR}", 500)
        if method == "POST" and path == "/api/calib/detect":
            return self.api_calib_detect()
        if method == "POST" and path == "/api/calib/run":
            return self.api_calib_run()
        if method == "GET" and path == "/api/calib/list":
            return self.api_calib_list()
        if method == "POST" and path == "/api/calib/save":
            return self.api_calib_save()
        if method == "DELETE" and path.startswith("/api/calib/"):
            return self.api_calib_delete(path.rsplit("/", 1)[-1])
        if method == "POST" and path == "/api/calib/undistort":
            return self.api_calib_undistort()
        if method == "POST" and path == "/api/video/probe":
            return self.api_video_probe()
        if method == "GET" and path == "/api/video/frame":
            return self.api_video_frame()
        if method == "POST" and path == "/api/analyze":
            return self.api_analyze()
        if method == "GET" and path.startswith("/api/jobs/"):
            return self.api_job_file(path)
        if method == "GET" and path == "/api/proxy/mjpeg":
            return self.api_proxy_mjpeg()
        return self._err(f"unknown endpoint: {path}", 404)

    # ------------------------------ static ------------------------------ #
    # 静态文件服务：安全地解析 webapp/ 下的路径（防目录穿越），按扩展名设置 Content-Type。
    def static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        rel = path.lstrip("/")
        # keep everything inside webapp/
        target = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not target.startswith(os.path.normpath(WEB_DIR)):
            return self._err("forbidden", 403)
        if not os.path.isfile(target):
            return self._err(f"not found: {path}", 404)
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".svg": "image/svg+xml",
            ".ico": "image/x-icon",
            ".woff2": "font/woff2",
        }.get(os.path.splitext(target)[1].lower(), "application/octet-stream")
        with open(target, "rb") as fh:
            body = fh.read()
        self._send(200, body, ctype)

    # ------------------------------ health ------------------------------ #
    # 接口 /api/health：返回服务状态、OpenCV/Python 版本、模块是否导入成功。
    def api_health(self):
        self._json({
            "ok": True,
            "opencv": cv2.__version__,
            "version": "1.0",
            "modules_ok": MODULES_OK,
            "modules_error": MODULE_ERROR,
        })

    # ------------------------------ calibration ------------------------------ #
    # 接口 /api/calib/detect：上传单张标定照片 → 返回棋盘格角点与带标记的预览图。
    # 前端 Tab1 用来先确认棋盘格能否被正确识别。
    def api_calib_detect(self):
        q = self._query()
        cols = int(q.get("cols") or 9)
        rows = int(q.get("rows") or 6)
        img = _bytes_to_image(self._read_body())
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        found, corners = calib.find_corners(gray, cols, rows)
        preview = img.copy()
        if found and corners is not None:
            for i, (x, y) in enumerate(corners):
                cv2.circle(preview, (int(round(x)), int(round(y))), 4, (0, 255, 0), -1, cv2.LINE_AA)
                if i == 0:
                    cv2.circle(preview, (int(round(x)), int(round(y))), 10, (0, 128, 255), 2, cv2.LINE_AA)
        self._json({
            "ok": True,
            "found": bool(found),
            "corners": np.asarray(corners, dtype=float).round(3).tolist() if found and corners is not None else [],
            "cols": cols,
            "rows": rows,
            "image_size": [int(img.shape[1]), int(img.shape[0])],
            "preview": _jpeg_b64(preview, max_side=900),
        })

    # 接口 /api/calib/run：多张标定图 → calibration.calibrate() → 返回 K/dist/rms/每图结果。
    def api_calib_run(self):
        payload = json.loads(self._read_body().decode("utf-8") or "{}")
        cols = int(payload.get("cols") or 9)
        rows = int(payload.get("rows") or 6)
        square_mm = float(payload.get("square_mm") or 25.0)
        imgs_in = payload.get("images") or []
        if len(imgs_in) < 2:
            return self._err("至少需要 2 张图片才能标定（建议 10~20 张不同姿态）")
        images = []
        names = []
        for item in imgs_in:
            if isinstance(item, dict):
                names.append(item.get("name") or "")
                images.append(_b64_to_image(item.get("data_base64") or item.get("data") or ""))
            else:
                names.append("")
                images.append(_b64_to_image(item))
        result = calib.calibrate(images, cols, rows, square_mm)
        result = dict(result)
        result["id"] = _safe_id("cal_")
        result["name"] = ""
        self._json({"ok": True, "calibration": result, "names": names})

    # 接口 /api/calib/list：列出 data/calibrations/ 下的已保存标定档。
    def api_calib_list(self):
        items = []
        with _LOCK:
            for fn in sorted(os.listdir(CALIB_DIR)):
                if not fn.endswith(".json"):
                    continue
                try:
                    with open(os.path.join(CALIB_DIR, fn), "r", encoding="utf-8") as fh:
                        cal = json.load(fh)
                    cal.pop("per_image", None)
                    items.append(cal)
                except Exception:
                    continue
        items.sort(key=lambda c: c.get("created_at", ""), reverse=True)
        self._json({"ok": True, "calibrations": items})

    # 接口 /api/calib/save：把本次标定结果命名后保存到 data/calibrations/。
    def api_calib_save(self):
        payload = json.loads(self._read_body().decode("utf-8") or "{}")
        cal = payload.get("calibration") or payload
        if not isinstance(cal, dict) or "K" not in cal or "dist" not in cal:
            return self._err("calibration 对象缺少 K/dist")
        cal = dict(cal)
        cid = cal.get("id") or _safe_id("cal_")
        cal["id"] = cid
        cal["name"] = payload.get("name") or cal.get("name") or ""
        cal["created_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        # sanity check shapes
        K = np.asarray(cal["K"], dtype=float)
        if K.shape != (3, 3):
            return self._err("K 必须是 3x3")
        with _LOCK:
            with open(_calib_path(cid), "w", encoding="utf-8") as fh:
                json.dump(cal, fh, ensure_ascii=False, indent=2)
        self._json({"ok": True, "id": cid, "calibration": cal})

    # 接口 /api/calib/<id> DELETE：删除指定标定档。
    def api_calib_delete(self, cid: str):
        path = _calib_path(cid)
        with _LOCK:
            if not os.path.isfile(path):
                return self._err(f"calibration not found: {cid}", 404)
            os.remove(path)
        self._json({"ok": True})

    # 接口 /api/calib/undistort：用指定标定档（或默认零畸变相机）对图片去畸变，返回 PNG。
    def api_calib_undistort(self):
        q = self._query()
        cid = q.get("calib_id") or ""
        alpha = float(q.get("alpha") or 0.0)
        img = _bytes_to_image(self._read_body())
        if cid:
            cal = _load_calib(cid)
            K, dist, _ = _scaled_calib(cal, img.shape[1], img.shape[0])
        else:
            K, dist = self._fallback_calib(img.shape)
        out, _ = calib.undistort_image(img, K, dist, alpha=alpha)
        self._send(200, _png_bytes(out), "image/png")

    @staticmethod
    # 内部工具：没有标定档时生成「零畸变」相机矩阵，保证接口可用。
    def _fallback_calib(shape) -> tuple[np.ndarray, np.ndarray]:
        h, w = shape[:2]
        f = max(w, h) * 1.2
        K = np.array([[f, 0, w / 2.0], [0, f, h / 2.0], [0, 0, 1]], dtype=np.float64)
        dist = np.zeros(5, dtype=np.float64)
        return K, dist

    # ------------------------------ video ------------------------------ #
    # 接口 /api/video/probe：上传视频（原始字节 + X-Filename 头）→ 探测 fps/帧数 → 存 data/videos/
    # 并返回首帧预览与元信息，供前端播放/抽帧。
    def api_video_probe(self):
        body = self._read_body()
        if not body:
            return self._err("empty body: send raw video bytes")
        fn = self.headers.get("X-Filename") or "upload.mp4"
        try:
            fn = unquote(fn)
        except Exception:
            pass
        ext = os.path.splitext(fn)[1].lower() or ".mp4"
        vid = _safe_id("vid_")
        path = os.path.join(VIDEO_DIR, vid + ext)
        with _LOCK:
            with open(path, "wb") as fh:
                fh.write(body)
        info = videoio.probe_video(path)
        frames = int(info["frames"] or 0)
        fps_reported = float(info["fps_reported"] or 0.0)
        fps = _guess_fps(fps_reported)
        if frames <= 0:
            # some containers have no frame count; count cheaply
            frames = sum(1 for _ in videoio.iter_frames(path))
        frame0 = videoio.extract_frame(path, 0)
        meta = {
            "video_id": vid,
            "path": path,
            "name": fn,
            "size_bytes": len(body),
            "width": int(info["width"]),
            "height": int(info["height"]),
            "fps_reported": fps_reported,
            "fps": fps,
            "frames": frames,
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        }
        with _LOCK:
            with open(_video_meta_path(vid), "w", encoding="utf-8") as fh:
                json.dump(meta, fh, ensure_ascii=False, indent=2)
        self._json({
            "ok": True,
            "video_id": vid,
            "width": meta["width"],
            "height": meta["height"],
            "fps": fps,
            "fps_reported": fps_reported,
            "frames": frames,
            "duration_s": round(frames / fps, 3) if fps else 0.0,
            "frame0": _jpeg_b64(frame0, max_side=1100),
            "name": fn,
        })

    # 接口 /api/video/frame：按帧号取帧（可选去畸变），返回 JPEG。
    def api_video_frame(self):
        q = self._query()
        vid = q.get("video_id") or ""
        index = int(q.get("frame") or 0)
        meta = _load_video_meta(vid)
        frame = videoio.extract_frame(meta["path"], index)
        if q.get("undistort") in ("1", "true", "yes") and (q.get("calib_id") or ""):
            cal = _load_calib(q["calib_id"])
            K, dist, _ = _scaled_calib(cal, frame.shape[1], frame.shape[0])
            frame, _ = calib.undistort_image(frame, K, dist)
        self._send(200, _png_or_jpeg(frame), "image/jpeg")

    # ------------------------------ analysis ------------------------------ #
    # 接口 /api/analyze：核心分析接口——帧范围、四角点平面标定、球半径/模式、N 范围/外推步数、盘转速。
    # 流程：逐帧跟踪球心（原始帧）→ 去畸变换算毫米 → 插值缺失 → 生成三种状态表 → U 曲线 → 方向判定
    #       → 写 job 目录：trajectory.csv / overlay.zip / result.json / 预览帧。
    def api_analyze(self):
        raw = self._read_body()
        payload = json.loads(raw.decode("utf-8") or "{}")
        meta = _load_video_meta(payload.get("video_id") or "")
        fps = float(payload.get("fps") or meta.get("fps") or 960.0)
        if fps <= 0:
            fps = 960.0
        total = int(meta.get("frames") or 0)
        start = max(0, int(payload.get("frame_start") or 0))
        end_req = int(payload.get("frame_end") or 0)
        end = total if end_req <= 0 else min(end_req, total)
        if total <= 0:
            end = end_req
        if end <= start:
            return self._err(f"帧范围非法: start={start}, end={end}")
        n_frames = end - start
        notes: list[str] = []
        if n_frames > _MAX_ANALYZE_FRAMES:
            end = start + _MAX_ANALYZE_FRAMES
            notes.append(f"帧数超过 {_MAX_ANALYZE_FRAMES}，已截断到 {_MAX_ANALYZE_FRAMES} 帧")
            n_frames = end - start

        plane = payload.get("plane") or {}
        pts4 = np.asarray(plane.get("points") or [], dtype=np.float64)
        if pts4.shape != (4, 2):
            return self._err("plane.points 必须是 4 个 [x,y] 像素坐标（顺序 TL,TR,BR,BL）")
        width_mm = float(plane.get("width_mm") or 0)
        height_mm = float(plane.get("height_mm") or 0)
        if width_mm <= 0 or height_mm <= 0:
            return self._err("plane.width_mm/height_mm 必须为正数")

        use_undistort = bool(payload.get("undistort"))
        cid = payload.get("calib_id") or ""
        K = dist = None
        if use_undistort and cid:
            cal = _load_calib(cid)
            K, dist, scale_note = _scaled_calib(
                cal, int(meta.get("width") or 0), int(meta.get("height") or 0))
            if scale_note:
                notes.append(scale_note)
            pts_und = calib.undistort_points(pts4, K, dist)
            notes.append("已对四角点做去畸变映射后再计算毫米定标")
        else:
            if use_undistort and not cid:
                notes.append("未选标定档，忽略去畸变")
            pts_und = pts4

        H = calib.homography_px_to_mm(pts_und, width_mm, height_mm)
        ball = payload.get("ball") or {}
        bx = float(ball.get("x") or 0)
        by = float(ball.get("y") or 0)
        br = float(ball.get("r") or 0)
        if br <= 0:
            br = max(6.0, 0.02 * max(meta.get("width", 1), meta.get("height", 1)))
        mode = ball.get("mode") or "auto"
        n_max = int(payload.get("n_max") or 30)
        horizon = int(payload.get("horizon") or 10)
        omega_rpm = payload.get("omega_rpm")
        omega_rpm = float(omega_rpm) if omega_rpm not in (None, "", 0) else None
        search_radius = max(30.0, 3.0 * br)

        cap = cv2.VideoCapture(meta["path"])
        if not cap.isOpened():
            return self._err("无法打开视频文件")
        try:
            if start and not cap.set(cv2.CAP_PROP_POS_FRAMES, start):
                return self._err(f"无法 seek 到第 {start} 帧")
            traj: list[dict] = []
            misses = 0
            prev = (bx, by) if bx > 0 and by > 0 else None
            idx = start
            while idx < end:
                ok, frame = cap.read()
                if not ok or frame is None:
                    break
                res = tracking.detect_ball(frame, prev, br, mode=mode, search_radius=search_radius)
                if not res.get("found"):
                    misses += 1
                    traj.append({
                        "frame": idx, "t_ms": round((idx - start) / fps * 1000.0, 4),
                        "x_px": None, "y_px": None, "x_mm": None, "y_mm": None,
                        "score": 0.0,
                    })
                else:
                    x, y = float(res["x"]), float(res["y"])
                    prev = (x, y)
                    if K is not None:
                        und = calib.undistort_points(np.array([[x, y]], dtype=np.float64), K, dist)
                        x_use, y_use = float(und[0][0]), float(und[0][1])
                    else:
                        x_use, y_use = x, y
                    xm, ym = _apply_H(H, x_use, y_use)
                    traj.append({
                        "frame": idx, "t_ms": round((idx - start) / fps * 1000.0, 4),
                        "x_px": round(x, 3), "y_px": round(y, 3),
                        "x_mm": round(xm, 4), "y_mm": round(ym, 4),
                        "score": round(float(res.get("score", 0.0)), 4),
                    })
                idx += 1
        finally:
            cap.release()

        if misses:
            notes.append(f"{misses}/{len(traj)} 帧未检测到钢球（tracking 回退为 NaN 行）")
        valid = [(i, p) for i, p in enumerate(traj) if p["x_mm"] is not None]
        if len(valid) < 5:
            return self._err(f"有效轨迹点太少（{len(valid)} 个），请检查钢球初始位置/半径/模式，或换用局部暗/亮模式")

        # interpolate gaps for analysis
        vx = np.array([p["x_mm"] if p["x_mm"] is not None else np.nan for p in traj], dtype=float)
        vy = np.array([p["y_mm"] if p["y_mm"] is not None else np.nan for p in traj], dtype=float)
        bad = np.isnan(vx) | np.isnan(vy)
        if bad.any():
            xs = np.arange(len(traj))
            for arr in (vx, vy):
                arr[bad] = np.interp(xs[bad], xs[~bad], arr[~bad])
        points_mm = np.stack([vx, vy], axis=1).tolist()

        states_by_method: dict[str, list[dict]] = {}
        for method in ("diff", "poly2", "kalman"):
            try:
                states_by_method[method] = analysis.states_from_trajectory(points_mm, fps, method=method)
            except Exception as exc:
                notes.append(f"states_from_trajectory({method}) 失败: {exc}")
                states_by_method[method] = []
        states = states_by_method.get("poly2") or states_by_method.get("diff") or []

        try:
            u_curve = analysis.u_curve(points_mm, fps, n_max=n_max, horizon=horizon)
        except Exception as exc:
            notes.append(f"u_curve 失败: {exc}")
            u_curve = []
        best_n = None
        if u_curve:
            best = min(u_curve, key=lambda r: r.get("err_mm", float("inf")))
            best_n = {"N": best.get("N"), "err_mm": best.get("err_mm"), "method": best.get("method")}

        try:
            direction = analysis.classify_direction(points_mm, fps, omega_rpm=omega_rpm,
                                                    v_stick_mm_s=float(payload.get("v_stick_mm_s") or 2.0))
        except Exception as exc:
            notes.append(f"classify_direction 失败: {exc}")
            direction = {}

        # attach mean speed per segment
        if direction.get("segments") and states:
            speeds = [(s["t_ms"] / 1000.0, s.get("speed_mm_s", 0.0)) for s in states]
            for seg in direction["segments"]:
                a, b = seg.get("start_s", 0.0), seg.get("end_s", 0.0)
                vals = [v for (t, v) in speeds if a - 1e-9 <= t <= b + 1e-9]
                if vals:
                    seg["mean_speed_mm_s"] = round(float(np.mean(vals)), 4)

        job_id = _safe_id("job_")
        job_dir = os.path.join(JOB_DIR, job_id)
        os.makedirs(job_dir, exist_ok=True)

        # CSV (merge pixel + mm + poly2 states)
        rows = []
        st_by_frame = {s["frame"]: s for s in states}
        for p in traj:
            s = st_by_frame.get(p["frame"], {})
            rows.append({
                "frame": p["frame"], "t_ms": p["t_ms"],
                "x_px": p["x_px"], "y_px": p["y_px"],
                "x_mm": p["x_mm"], "y_mm": p["y_mm"],
                "vx_mm_s": s.get("vx_mm_s"), "vy_mm_s": s.get("vy_mm_s"),
                "ax_mm_s2": s.get("ax_mm_s2"), "ay_mm_s2": s.get("ay_mm_s2"),
                "speed_mm_s": s.get("speed_mm_s"),
            })
        csv_path = os.path.join(job_dir, "trajectory.csv")
        try:
            analysis.write_csv(csv_path, rows)
        except Exception:
            import csv as _csv
            with open(csv_path, "w", encoding="utf-8-sig", newline="") as fh:
                w = _csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
                w.writeheader()
                w.writerows(rows)

        # overlay frames -> zip + previews
        overlay_frames = []
        preview_frames = []
        try:
            cap = cv2.VideoCapture(meta["path"])
            step = max(1, len(traj) // 12)
            want = set(range(0, len(traj), step))
            want.add(len(traj) - 1)
            if start and not cap.set(cv2.CAP_PROP_POS_FRAMES, start):
                want = set()
            k = 0
            while want:
                ok, frame = cap.read()
                if not ok or frame is None:
                    break
                if k in want:
                    want.discard(k)
                    ov = _draw_overlay(frame, traj, max_points=4000)
                    overlay_frames.append(ov)
                    if len(preview_frames) < 4:
                        preview_frames.append(_jpeg_b64(ov, max_side=900))
                k += 1
            cap.release()
            zip_path = os.path.join(job_dir, "overlay.zip")
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
                for i, ov in enumerate(overlay_frames):
                    ok, buf = cv2.imencode(".jpg", ov, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
                    if ok:
                        zf.writestr(f"overlay_{i:04d}.jpg", buf.tobytes())
        except Exception as exc:
            notes.append(f"叠加帧生成失败: {exc}")

        # persist a small result file
        with _LOCK:
            with open(os.path.join(job_dir, "result.json"), "w", encoding="utf-8") as fh:
                json.dump({
                    "job_id": job_id, "video_id": meta["video_id"], "fps": fps,
                    "frame_start": start, "frame_end": end,
                    "plane": {"points": pts_und.tolist(), "width_mm": width_mm, "height_mm": height_mm},
                    "best_n": best_n, "notes": notes,
                }, fh, ensure_ascii=False, indent=2)

        self._json({
            "ok": True,
            "job_id": job_id,
            "fps": fps,
            "frame_start": start,
            "frame_end": end,
            "n_frames": len(traj),
            "plane": {
                "H": np.asarray(H, dtype=float).tolist(),
                "mm_per_px": round(_mm_per_px(H), 6),
                "rect_size": [round(width_mm, 3), round(height_mm, 3)],
            },
            "trajectory": traj,
            "states": states,
            "states_by_method": states_by_method,
            "direction": direction,
            "u_curve": u_curve,
            "best_n": best_n,
            "csv_url": f"/api/jobs/{job_id}/trajectory.csv",
            "overlay_url": f"/api/jobs/{job_id}/overlay.zip" if overlay_frames else "",
            "preview_frames": preview_frames,
            "notes": notes,
        })

    # ------------------------------ job files ------------------------------ #
    # 接口 /api/jobs/<id>/<file>：下载分析任务产出的 CSV / overlay.zip / result.json。
    def api_job_file(self, path: str):
        m = re.match(r"^/api/jobs/([A-Za-z0-9_]+)/([A-Za-z0-9_.]+)$", path)
        if not m:
            return self._err("bad job path", 404)
        job_id, fname = m.group(1), m.group(2)
        if fname not in ("trajectory.csv", "overlay.zip", "result.json"):
            return self._err("unknown job file", 404)
        target = os.path.join(JOB_DIR, job_id, fname)
        if not os.path.isfile(target):
            return self._err("job file not found", 404)
        ctype = {"trajectory.csv": "text/csv; charset=utf-8",
                 "overlay.zip": "application/zip",
                 "result.json": "application/json; charset=utf-8"}[fname]
        with open(target, "rb") as fh:
            body = fh.read()
        self._send(200, body, ctype)

    # ------------------------------ mjpeg proxy ------------------------------ #
    # 接口 /api/proxy/mjpeg：把手机 IP Webcam 等 MJPEG 流代理到本页面（跨域兜底）。
    def api_proxy_mjpeg(self):
        import urllib.request
        url = self._query().get("url") or ""
        if not url.lower().startswith(("http://", "https://")):
            return self._err("url must be http(s)")
        try:
            upstream = urllib.request.urlopen(url, timeout=10)
        except Exception as exc:
            return self._err(f"cannot open upstream stream: {exc}", 502)
        self.send_response(200)
        self.send_header("Content-Type", upstream.headers.get("Content-Type") or "multipart/x-mixed-replace; boundary=--myboundary")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            while True:
                chunk = upstream.read(8192)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            try:
                upstream.close()
            except Exception:
                pass


def _png_or_jpeg(img: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    if not ok:
        raise ValueError("jpeg encode failed")
    return buf.tobytes()


# HTTP 服务器类：覆盖 handle_error，并暴露终止用的 shutdown 行为。
class Server(ThreadingHTTPServer):
    daemon_threads = True

    # 覆盖默认错误日志：浏览器 keep-alive 断开产生的异常不打印堆栈，避免刷屏。
    def handle_error(self, request, client_address):
        # Browsers and probes routinely drop keep-alive sockets; those resets are
        # not server faults, so do not print a full traceback for them.
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


def _lan_urls(port: int) -> list[str]:
    """Best-effort list of http URLs other devices on the LAN can use."""
    ips: list[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    # Prefer real adapters over virtual ones (WSL / Hyper-V / VPN).
    ips.sort(key=lambda ip: (ip.startswith(("172.19.", "172.2", "10.0.75.")), ip))
    return [f"http://{ip}:{port}" for ip in ips]


# 命令行入口：解析 --host/--port/--share；--share 时监听 0.0.0.0 并打印局域网地址与防火墙提示。
# 默认 127.0.0.1:8765；启动前会 print 各模块导入状态，方便排查依赖问题。
def main():
    port = 8765
    host = "127.0.0.1"
    for i, a in enumerate(sys.argv):
        if a == "--port" and i + 1 < len(sys.argv):
            port = int(sys.argv[i + 1])
        if a == "--host" and i + 1 < len(sys.argv):
            host = sys.argv[i + 1]
        if a == "--share":
            # listen on every interface so phones / other PCs on the same Wi-Fi can connect
            host = "0.0.0.0"
    srv = Server((host, port), Handler)
    if host in ("0.0.0.0", "::"):
        print(f"LensLab serving on port {port} (all interfaces)  (modules_ok={MODULES_OK})")
        print("Local:  http://127.0.0.1:%d" % port)
        for url in _lan_urls(port):
            print("LAN:    %s" % url)
        print("If another device cannot open the LAN URL, allow python.exe through")
        print("Windows Defender Firewall (private network), or run once as admin:")
        print('  netsh advfirewall firewall add rule name="LensLab 8765" dir=in action=allow protocol=TCP localport=%d' % port)
    else:
        print(f"LensLab serving on http://{host}:{port}  (modules_ok={MODULES_OK})")
    if not MODULES_OK:
        print("WARNING:", MODULE_ERROR)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
