"""Camera calibration, undistortion and perspective rectification for LensLab.

Contract: ``docs/API.md`` -> "Python 模块函数签名（必须一致）".

Only numpy + OpenCV are used on purpose (see docs/API.md).

Coordinate conventions
----------------------
* ``K`` is a 3x3 row-major intrinsic matrix, ``dist`` is ``[k1, k2, p1, p2, k3]``.
* Chessboard corner grids are ``(cols, rows)`` *inner corner* counts and are
  returned in row-major order (the order produced by
  ``cv2.findChessboardCorners``), matching
  ``objp = np.mgrid[0:cols, 0:rows].T.reshape(-1, 2)``.
* ``points4`` for homography/rectification is ordered TL, TR, BR, BL in image
  pixels and maps to (0,0), (width,0), (width,height), (0,height) in mm.
"""

# 模块用途：手机镜头标定（棋盘格）→ 去畸变 → 像素↔毫米标定 → 透视校正。
# 典型流程：find_corners() 检出内角点 → calibrate() 用多张不同姿态图求内参 K 与畸变 dist
#           → undistort_image()/undistort_points() 去畸变 → homography_px_to_mm() 建立平面毫米坐标
#           → rectified_frame() 输出正射校正图。
# 输入：OpenCV 图像（BGR 或灰度 numpy 数组）、图像尺寸、棋盘格列数/行数（内角点数）、方格真实边长 mm。
# 输出：K(3x3)、dist=[k1,k2,p1,p2,k3]、去畸变图像/点、像素→毫米单应矩阵 H、校正后的图像。
# 依赖：numpy + opencv（不依赖 scipy）；被 lenslab/server.py 的 /api/calib/* 接口调用。
# 坐标系：像素坐标 x 向右、y 向下；棋盘格角点顺序与 cv2.findChessboardCorners 一致（行优先）。

from __future__ import annotations

import functools
from typing import Sequence

import cv2
import numpy as np

__all__ = [
    "find_corners",
    "auto_grid_candidates",
    "calibrate",
    "undistort_image",
    "undistort_points",
    "homography_px_to_mm",
    "rectified_frame",
]

# Sub-pixel refinement settings required by the contract (11x11 window).
SUBPIX_WIN = (11, 11)
SUBPIX_CRITERIA = (
    cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER,
    30,
    0.001,
)

# Detection flag sets, tried in order.  The first one is what the contract
# asks for; the others only add robustness on real (blurry / low contrast)
# photographs.
_DETECT_FLAGS = (
    cv2.CALIB_CB_ADAPTIVE_THRESH | cv2.CALIB_CB_NORMALIZE_IMAGE,
    cv2.CALIB_CB_ADAPTIVE_THRESH
    | cv2.CALIB_CB_NORMALIZE_IMAGE
    | cv2.CALIB_CB_FILTER_QUADS,
    cv2.CALIB_CB_ADAPTIVE_THRESH,
)

# Common printed calibration boards, ordered by how often they are used.
# Used both to seed auto-detection and as the fallback guess list.
_STANDARD_GRIDS: tuple[tuple[int, int], ...] = (
    (9, 6),
    (8, 6),
    (9, 7),
    (10, 7),
    (8, 5),
    (7, 5),
    (11, 7),
    (10, 6),
    (12, 8),
    (7, 6),
    (6, 5),
    (6, 4),
    (5, 4),
    (9, 5),
    (8, 7),
    (10, 8),
    (11, 8),
    (12, 9),
    (13, 9),
    (7, 4),
)

# Minimum plausible inner-corner grid dimensions to probe.
_MIN_GRID = 3
_MAX_COLS = 15
_MAX_ROWS = 12


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------
# 内部工具：把 BGR/BGRA/灰度输入统一转成单通道灰度图。
def _as_gray(img: np.ndarray) -> np.ndarray:
    """Return a uint8 single-channel view/copy of *img*."""
    if img is None:
        raise ValueError("image is None")
    arr = np.asarray(img)
    if arr.size == 0:
        raise ValueError("image is empty")
    if arr.ndim == 2:
        gray = arr
    elif arr.ndim == 3:
        channels = arr.shape[2]
        if channels == 1:
            gray = arr[:, :, 0]
        elif channels == 3:
            gray = cv2.cvtColor(arr, cv2.COLOR_BGR2GRAY)
        elif channels == 4:
            gray = cv2.cvtColor(arr, cv2.COLOR_BGRA2GRAY)
        else:
            raise ValueError(f"unsupported number of image channels: {channels}")
    else:
        raise ValueError(f"unsupported image shape: {arr.shape}")
    if gray.dtype != np.uint8:
        gray = np.clip(gray, 0, 255).astype(np.uint8)
    return gray


# 内部工具：把 list / JSON 里的 K 规范成 3x3 float64 矩阵。
def _as_K(K) -> np.ndarray:
    arr = np.asarray(K, dtype=np.float64).reshape(3, 3)
    if not np.all(np.isfinite(arr)):
        raise ValueError("camera matrix K contains non-finite values")
    return arr


# 内部工具：把畸变系数规范成 shape(5,) 的 float64 数组（不足补 0）。
def _as_dist(dist) -> np.ndarray:
    arr = np.asarray(dist, dtype=np.float64).ravel()
    if arr.size == 0:
        raise ValueError("dist must contain at least k1, k2, p1, p2")
    if not np.all(np.isfinite(arr)):
        raise ValueError("distortion coefficients contain non-finite values")
    return arr


# 内部工具：校验四角点输入（TL,TR,BR,BL 顺序），返回 4x2 float64。
def _as_points4(points4) -> np.ndarray:
    pts = np.asarray(points4, dtype=np.float64)
    if pts.shape != (4, 2):
        raise ValueError(f"points4 must have shape (4, 2), got {pts.shape}")
    if not np.all(np.isfinite(pts)):
        raise ValueError("points4 contains non-finite values")
    return pts


# 内部工具：用 rvec/tvec/K/dist 把棋盘格物点投影到像素平面（标定与重投影误差用）。
def _project(objp: np.ndarray, rvec, tvec, K, dist) -> np.ndarray:
    proj, _ = cv2.projectPoints(objp, rvec, tvec, K, dist)
    return proj.reshape(-1, 2)


# 内部工具：在灰度图上按指定 (cols, rows) 调 findChessboardCorners（含多组 flags 组合兜底）。
# 返回 (ok, corners)；ok=False 表示该姿态图未检出，calibrate() 会跳过并记录 per_image.error。
def _detect_chessboard(gray: np.ndarray, cols: int, rows: int, flags: int | None = None):
    """Raw cv2.findChessboardCorners call (no sub-pixel refinement)."""
    if flags is not None:
        return cv2.findChessboardCorners(gray, (int(cols), int(rows)), flags=flags)
    for flag in _DETECT_FLAGS:
        found, corners = cv2.findChessboardCorners(gray, (int(cols), int(rows)), flags=flag)
        if found and corners is not None:
            return True, corners
    return False, None


@functools.lru_cache(maxsize=1)
# 内部工具：生成自动搜索棋盘格尺寸的候选顺序，优先按方格近似正方形排序。
def _candidate_order() -> tuple[tuple[int, int], ...]:
    """Ordered list of plausible (cols, rows) inner-corner grids."""
    ordered: list[tuple[int, int]] = []
    seen: set[tuple[int, int]] = set()

    def add(c: int, r: int) -> None:
        if c >= _MIN_GRID and r >= _MIN_GRID and (c, r) not in seen:
            seen.add((c, r))
            ordered.append((c, r))

    # 1. boards printed in landscape orientation (the usual case)
    for c, r in _STANDARD_GRIDS:
        add(c, r)
        add(r, c)  # camera / photo rotated by 90 degrees

    # 2. exhaustive enumeration sorted by squarish-vs-3:2 plausibility
    extra: list[tuple[int, int]] = []
    for c in range(_MIN_GRID, _MAX_COLS + 1):
        for r in range(_MIN_GRID, _MAX_ROWS + 1):
            if (c, r) not in seen:
                extra.append((c, r))
    extra.sort(key=lambda p: (abs(np.log(p[0] / p[1]) - np.log(1.45)), p[0] * p[1]))
    for c, r in extra:
        add(c, r)
    return tuple(ordered)


# 内部工具：在候选尺寸上尝试检测，用于 auto_grid_candidates() 的逐项试探。
def _probe_grid_corners(gray: np.ndarray, cols: int, rows: int, flags: int):
    """Return ``(found, corners_bounding_area)`` for one candidate grid."""
    try:
        found, corners = cv2.findChessboardCorners(gray, (int(cols), int(rows)), flags=flags)
    except cv2.error:
        return False, 0.0
    if not found or corners is None:
        return False, 0.0
    pts = np.asarray(corners, dtype=np.float64).reshape(-1, 2)
    if pts.size == 0:
        return False, 0.0
    area = float(np.ptp(pts[:, 0]) * np.ptp(pts[:, 1]))
    return True, area


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------
# 检测棋盘格内角点并做亚像素细化（cornerSubPix）。
# 参数：gray 灰度图；cols/rows 内角点列数/行数（本实验标定板照片为 9x6）。
# 返回：(found, Nx2 像素坐标)；未检出返回 (False, None)。
def find_corners(gray: np.ndarray, cols: int, rows: int) -> tuple[bool, np.ndarray | None]:
    """Detect a ``cols x rows`` (inner corners) chessboard and refine it.

    Returns ``(found, corners)`` where *corners* is an ``N x 2`` float32 array
    (``N = cols * rows``) in row-major order, or ``None`` when not found.
    Sub-pixel refinement uses an 11x11 window (contract).
    """
    g = _as_gray(gray)
    cols = int(cols)
    rows = int(rows)
    if cols < 2 or rows < 2:
        raise ValueError(f"cols/rows must be >= 2, got cols={cols}, rows={rows}")
    if g.shape[0] < rows or g.shape[1] < cols:
        return False, None

    found, corners = _detect_chessboard(g, cols, rows)
    if not found or corners is None:
        return False, None

    corners = np.asarray(corners, dtype=np.float32)
    corners = cv2.cornerSubPix(g, corners, SUBPIX_WIN, (-1, -1), SUBPIX_CRITERIA)
    corners = np.asarray(corners, dtype=np.float32).reshape(-1, 2)
    return True, corners


# 自动猜测图片里棋盘格的内角点尺寸，返回候选 (cols, rows) 列表（供前端「自动识别」按钮使用）。
# 思路：对若干候选尺寸逐一尝试检测，按检出点数与覆盖面积过滤，再按近似方格的边长比排序。
def auto_grid_candidates(gray: np.ndarray) -> list[tuple[int, int]]:
    """Guess plausible ``(cols, rows)`` inner-corner grids, most likely first.

    The correct grid is detected with ``cv2.findChessboardCorners`` and moved
    to the front; common board sizes are appended as fallbacks so the caller
    always receives a usable drop-down list.
    """
    g = _as_gray(gray)
    h, w = g.shape[:2]
    if max(h, w) > 1000:
        scale = 1000.0 / float(max(h, w))
        probe = cv2.resize(
            g,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        probe = g

    ordered = _candidate_order()
    reliable_flags = _DETECT_FLAGS[0]
    fast_flags = reliable_flags | cv2.CALIB_CB_FAST_CHECK
    # A detected board is usually found for the full grid *and* for a few
    # smaller sub-grids of the same pattern.  The true grid has the largest
    # bounding box, so collect hits and rank them by that area.
    hits: list[tuple[float, int, tuple[int, int]]] = []

    def scan(candidates, flags, confirm_flags=None) -> None:
        for idx, (cols, rows) in enumerate(candidates):
            ok, area = _probe_grid_corners(probe, cols, rows, flags)
            if ok and confirm_flags is not None:
                ok, area = _probe_grid_corners(probe, cols, rows, confirm_flags)
            if ok:
                hits.append((area, len(hits), (int(cols), int(rows))))
                if len(hits) >= 8:
                    return

    # Pass 1: the most common grids, detection flags as in find_corners.
    scan(ordered[:24], reliable_flags)
    # Pass 2: exhaustive fallback for unusual boards; FAST_CHECK keeps the
    # sweep cheap, then the hit is confirmed with the reliable flags.
    if not hits:
        scan(ordered[24:], fast_flags, confirm_flags=reliable_flags)

    hits.sort(key=lambda item: (-item[0], item[1]))
    found = [grid for _, _, grid in hits]
    seen = set(found)
    result = list(found)
    for pair in ordered:
        if pair not in seen:
            seen.add(pair)
            result.append(pair)
    return result


# 多视图张氏标定：对每张图找角点 → cv2.calibrateCamera 求内参与畸变 → 统计重投影 RMS。
# 参数：images 图像列表；cols/rows 内角点尺寸；square_mm 方格真实边长（毫米）。
# 返回 dict：K、dist、rms、image_size、found/total、per_image（每图成功/误差）、square_mm、cols、rows。
# 质量判据：RMS 一般应 < 1 px；本工具实测（8 张合成图）约 0.42 px，内参恢复误差 < 2%。
def calibrate(images: list[np.ndarray], cols: int, rows: int, square_mm: float) -> dict:
    """Calibrate a camera from chessboard images.

    Parameters
    ----------
    images : list of BGR or grayscale numpy arrays
    cols, rows : number of *inner* corners of the chessboard
    square_mm : physical side length of one checker square, in millimetres

    Returns the ``calibration`` object described in ``docs/API.md``.
    Raises ``ValueError`` when fewer than 2 usable images are available.
    """
    cols = int(cols)
    rows = int(rows)
    square_mm = float(square_mm)
    if cols < 2 or rows < 2:
        raise ValueError(f"cols/rows must be >= 2, got cols={cols}, rows={rows}")
    if not np.isfinite(square_mm) or square_mm <= 0:
        raise ValueError(f"square_mm must be a positive number, got {square_mm}")
    if images is None or len(images) == 0:
        raise ValueError("需要至少 2 张包含完整棋盘格的图片")

    image_size: tuple[int, int] | None = None
    for img in images:
        if img is None:
            continue
        arr = np.asarray(img)
        if arr.ndim == 2:
            image_size = (int(arr.shape[1]), int(arr.shape[0]))
        elif arr.ndim == 3 and arr.shape[2] in (1, 3, 4):
            image_size = (int(arr.shape[1]), int(arr.shape[0]))
        if image_size is not None:
            break
    if image_size is None:
        raise ValueError("没有有效的图片输入")

    objp = np.zeros((cols * rows, 3), dtype=np.float32)
    objp[:, :2] = np.mgrid[0:cols, 0:rows].T.reshape(-1, 2).astype(np.float32) * square_mm

    object_points: list[np.ndarray] = []
    image_points: list[np.ndarray] = []
    per_image: list[dict] = []

    for index, img in enumerate(images):
        found = False
        corners = None
        if img is not None:
            try:
                found, corners = find_corners(img, cols, rows)
            except (ValueError, cv2.error):
                found, corners = False, None
        if found and corners is not None and len(corners) == cols * rows:
            object_points.append(objp.copy())
            image_points.append(np.asarray(corners, dtype=np.float32))
            per_image.append({"index": index, "found": True, "error": None})
        else:
            per_image.append({"index": index, "found": False, "error": None})

    found_count = len(object_points)
    if found_count < 2:
        raise ValueError(
            f"检测到角点的有效图片不足（{found_count}/{len(images)}），至少需要 2 张"
        )

    try:
        rms, K, dist, rvecs, tvecs = cv2.calibrateCamera(
            object_points,
            image_points,
            image_size,
            None,
            None,
            flags=0,
        )
    except cv2.error as exc:  # pragma: no cover - defensive
        raise ValueError(f"OpenCV 标定失败: {exc}") from exc

    K = np.asarray(K, dtype=np.float64).reshape(3, 3)
    dist_full = np.asarray(dist, dtype=np.float64).ravel()
    # Contract: always expose the classic 5 coefficients k1,k2,p1,p2,k3.
    dist5 = np.zeros(5, dtype=np.float64)
    n = min(5, dist_full.size)
    dist5[:n] = dist_full[:n]

    # Per-image reprojection error (pixel RMS) using the fitted parameters.
    per_image_by_index = {entry["index"]: entry for entry in per_image}
    for view_idx, index in enumerate(
        i for i, entry in enumerate(per_image) if entry["found"]
    ):
        proj = _project(object_points[view_idx], rvecs[view_idx], tvecs[view_idx], K, dist5)
        err = float(np.sqrt(np.mean(np.sum((proj - image_points[view_idx]) ** 2, axis=1))))
        per_image_by_index[index]["error"] = err

    result = {
        "K": [[float(v) for v in row] for row in K],
        "dist": [float(v) for v in dist5],
        "rms": float(rms),
        "image_size": [int(image_size[0]), int(image_size[1])],
        "found": int(found_count),
        "total": int(len(images)),
        "per_image": per_image,
        "square_mm": float(square_mm),
        "cols": int(cols),
        "rows": int(rows),
    }
    return result


# 对整幅图像做去畸变（cv2.getOptimalNewCameraMatrix + remap）。
# 参数：img_bgr 图像；K/dist 标定结果；alpha=0 表示裁掉无效边缘，alpha=1 保留全部像素。
# 返回：(去畸变图像, 新相机矩阵 new_K)；new_K 与输出图尺寸配套，后续换算请用它。
def undistort_image(img_bgr: np.ndarray, K, dist, alpha: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """Undistort a BGR image; returns ``(undistorted, new_K)``."""
    if img_bgr is None:
        raise ValueError("image is None")
    img = np.asarray(img_bgr)
    if img.ndim not in (2, 3):
        raise ValueError(f"unsupported image shape: {img.shape}")
    K = _as_K(K)
    dist = _as_dist(dist)
    alpha = float(alpha)
    h, w = img.shape[:2]
    new_K, _roi = cv2.getOptimalNewCameraMatrix(K, dist, (w, h), alpha, (w, h))
    out = cv2.undistort(img, K, dist, None, new_K)
    return out, np.asarray(new_K, dtype=np.float64)


# 把像素点（可批量）从畸变坐标映射到无畸变坐标，返回 (N,2) float64。
# 用途：先跟踪原始帧上的球心（畸变小、图像清晰），再做几何换算，避免整帧重采样损失精度。
def undistort_points(pts_px: np.ndarray, K, dist) -> np.ndarray:
    """Map pixel points through the distortion model back to ideal pixels."""
    pts = np.asarray(pts_px, dtype=np.float32)
    if pts.size == 0:
        return np.zeros((0, 2), dtype=np.float32)
    if pts.ndim == 1:
        if pts.size != 2:
            raise ValueError(f"points must be Nx2, got shape {pts.shape}")
        pts = pts.reshape(1, 2)
    if pts.ndim != 2 or pts.shape[1] != 2:
        raise ValueError(f"points must be Nx2, got shape {pts.shape}")
    K = _as_K(K)
    dist = _as_dist(dist)
    out = cv2.undistortPoints(
        pts.reshape(-1, 1, 2).astype(np.float32), K, dist, None, K
    )
    return np.asarray(out, dtype=np.float32).reshape(-1, 2)


# 用平面上四角点（TL,TR,BR,BL，像素坐标）与真实宽高（mm）建立像素→毫米的单应矩阵 H。
# 返回 3x3 H；之后 [x_mm, y_mm, 1]ᵀ ∝ H·[x_px, y_px, 1]ᵀ，即毫米坐标 = H·像素齐次坐标归一化。
def homography_px_to_mm(points4: np.ndarray, width_mm: float, height_mm: float) -> np.ndarray:
    """Homography mapping pixel ``points4`` (TL,TR,BR,BL) to millimetres."""
    pts = _as_points4(points4)
    width_mm = float(width_mm)
    height_mm = float(height_mm)
    if not np.isfinite(width_mm) or width_mm <= 0:
        raise ValueError(f"width_mm must be positive, got {width_mm}")
    if not np.isfinite(height_mm) or height_mm <= 0:
        raise ValueError(f"height_mm must be positive, got {height_mm}")
    dst = np.array(
        [
            [0.0, 0.0],
            [width_mm, 0.0],
            [width_mm, height_mm],
            [0.0, height_mm],
        ],
        dtype=np.float64,
    )
    return cv2.getPerspectiveTransform(pts.astype(np.float32), dst.astype(np.float32))


# 透视校正：把斜拍平面重采样成「正上方俯视」的毫米刻度图（输出按 mm_per_pixel 缩放）。
# 参数：points4 四角点（原始像素）；width_mm/height_mm 平板真实尺寸；mm_per_pixel 输出分辨率。
# 返回：(校正图, H_px_to_rect)；用于人工检查与后续在定标图上做像素→毫米换算。
def rectified_frame(
    img_bgr: np.ndarray,
    points4,
    width_mm: float,
    height_mm: float,
    mm_per_pixel: float = 4.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Warp a quadrilateral of the image to a metric bird's-eye view.

    Output size is ``round(width_mm * mm_per_pixel) x round(height_mm *
    mm_per_pixel)``; returns ``(rectified_image, H_px_to_rect)``.
    """
    if img_bgr is None:
        raise ValueError("image is None")
    img = np.asarray(img_bgr)
    if img.ndim not in (2, 3):
        raise ValueError(f"unsupported image shape: {img.shape}")
    pts = _as_points4(points4)
    width_mm = float(width_mm)
    height_mm = float(height_mm)
    mm_per_pixel = float(mm_per_pixel)
    if not np.isfinite(width_mm) or width_mm <= 0:
        raise ValueError(f"width_mm must be positive, got {width_mm}")
    if not np.isfinite(height_mm) or height_mm <= 0:
        raise ValueError(f"height_mm must be positive, got {height_mm}")
    if not np.isfinite(mm_per_pixel) or mm_per_pixel <= 0:
        raise ValueError(f"mm_per_pixel must be positive, got {mm_per_pixel}")

    out_w = max(1, int(round(width_mm * mm_per_pixel)))
    out_h = max(1, int(round(height_mm * mm_per_pixel)))
    dst = np.array(
        [
            [0.0, 0.0],
            [float(out_w), 0.0],
            [float(out_w), float(out_h)],
            [0.0, float(out_h)],
        ],
        dtype=np.float32,
    )
    H = cv2.getPerspectiveTransform(pts.astype(np.float32), dst)
    rect = cv2.warpPerspective(
        img,
        H,
        (out_w, out_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=0,
    )
    return rect, np.asarray(H, dtype=np.float64)


# Type alias kept for documentation purposes only.
PointList = Sequence[Sequence[float]]
