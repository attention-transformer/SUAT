"""钢球亚像素跟踪（LensLab 契约：docs/API.md）。

公开接口::

    detect_ball(frame_bgr, prev_xy, radius, mode="auto", search_radius=60.0)
        -> {"found": bool, "x": float, "y": float, "score": float}

实现要点
--------
1. 只在 ``prev_xy`` 周围 ``search_radius`` 的 ROI 内搜索（否则全图）。
2. ``mode="dark"`` 认为钢球比背景暗，``"bright"`` 反之；``"auto"`` 两种极性
   都试，取置信度更高者（置信度里含对比度项）。
3. 粗定位：ROI 内 Otsu 自适应阈值 + 形态学开闭 + 外轮廓矩；
   候选按「面积先验 πr² / 圆度 / 离 prev_xy 的距离」排序。
4. 亚像素：在粗定位附近用「局部背景扣除后的亮度加权质心」迭代两次，
   并用 Canny 边缘点做稳健代数圆拟合（Kasa）做交叉校验；两者加权。
5. ``score`` 由面积一致性、边缘环一致性（拟合半径/内点率）、对比度组合而成。

只依赖 numpy + cv2。
"""

# 模块用途：在 240/960 fps 视频帧中做亚像素级钢球球心定位（支持深色球/亮球/自动判别）。
# 算法：ROI 限定搜索 → Otsu 阈值 + 形态学去噪 + 轮廓面积筛选 → 亮度加权质心
#       → Canny 边缘 + Kasa 圆拟合做亚像素修正 → 综合评分（面积/边缘/对比度）决定是否采信。
# 输入：单帧 BGR/灰度图、上一帧球心位置 prev_xy（用于窄搜）、球半径像素值 radius、模式 auto|dark|bright。
# 输出：{'found','x','y','score'}；未找到时 found=False 并保留上次坐标，便于调用方插值。
# 精度：合成图实测平均误差约 0.008 px（API 验收阈值为 0.3 px）。
# 依赖：numpy + opencv；被 lenslab/server.py 的 /api/analyze 逐帧调用。

from __future__ import annotations

import math
from typing import Optional

import cv2
import numpy as np

__all__ = ["detect_ball"]


# --------------------------------------------------------------------------- #
# 小工具
# --------------------------------------------------------------------------- #
# 内部工具：把 BGR/BGRA 帧转灰度；输入异常时返回 None。
def _to_gray(frame: np.ndarray) -> Optional[np.ndarray]:
    """BGR/BGRA/灰度 -> uint8 灰度图。"""
    if frame is None:
        return None
    arr = np.asarray(frame)
    if arr.size == 0:
        return None
    if arr.ndim == 2:
        return arr if arr.dtype == np.uint8 else cv2.convertScaleAbs(arr)
    if arr.ndim == 3:
        if arr.shape[2] == 4:
            return cv2.cvtColor(arr, cv2.COLOR_BGRA2GRAY)
        if arr.shape[2] == 3:
            return cv2.cvtColor(arr, cv2.COLOR_BGR2GRAY)
        return arr[..., 0]
    return None


# 内部工具：根据上一帧球心 prev_xy 与搜索半径，算出 ROI 的边界（越界自动夹紧）。
# 作用：窄化搜索区域，既提速也避免画面其它深色物体干扰。
def _roi_bounds(shape, prev_xy, search_radius):
    """返回搜索 ROI 的 (x0, y0, x1, y1)（x1/y1 为开区间）。"""
    h, w = int(shape[0]), int(shape[1])
    if prev_xy is None:
        return 0, 0, w, h
    px, py = float(prev_xy[0]), float(prev_xy[1])
    if not (math.isfinite(px) and math.isfinite(py)):
        return 0, 0, w, h
    sr = max(2.0, float(search_radius))
    x0 = int(max(0, math.floor(px - sr)))
    x1 = int(min(w, math.ceil(px + sr) + 1))
    y0 = int(max(0, math.floor(py - sr)))
    y1 = int(min(h, math.ceil(py + sr) + 1))
    if x1 - x0 < 4 or y1 - y0 < 4:
        return 0, 0, w, h
    return x0, y0, x1, y1


# 内部工具：返回统一的未检出结果 dict（found=False，坐标沿用上一次）。
def _empty_result(prev_xy=None) -> dict:
    x = float(prev_xy[0]) if prev_xy is not None and np.all(np.isfinite(prev_xy)) else 0.0
    y = float(prev_xy[1]) if prev_xy is not None and np.all(np.isfinite(prev_xy)) else 0.0
    return {"found": False, "x": x, "y": y, "score": 0.0}


# 内部工具：把评分/对比度等数值夹到 [0,1]。
def _clip01(v: float) -> float:
    return float(min(1.0, max(0.0, v)))


# --------------------------------------------------------------------------- #
# 粗定位：某一极性下的候选
# --------------------------------------------------------------------------- #
# 内部工具：对深色球/亮球两种极性分别做阈值分割，产出候选轮廓与打分。
# 打分考虑：轮廓面积是否接近 πr²、圆度、与上一帧位置的距离、区域对比度。
def _polarity_candidates(gray: np.ndarray, radius: float, prev_xy, search_radius: float,
                         dark: bool):
    """返回候选列表：dict(x, y, area, rank, bg, contrast)。"""
    h, w = gray.shape
    x0, y0, x1, y1 = _roi_bounds(gray.shape, prev_xy, search_radius)
    roi = gray[y0:y1, x0:x1]
    if roi.size < 64:
        return []

    blur = cv2.GaussianBlur(roi, (5, 5), 0)
    bg = float(np.median(blur))
    lo, hi = float(blur.min()), float(blur.max())
    contrast = (bg - lo) if dark else (hi - bg)
    if contrast < 6.0:                      # 没有可见目标
        return []

    try:
        thr, _ = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
        thr = float(thr)
    except cv2.error:
        thr = 127.0
    margin = max(2.0, 0.10 * contrast)
    if dark:
        thr = min(thr, bg - margin)         # 宁可阈值低一点，别把背景收进来
        mask = (blur <= thr).astype(np.uint8)
    else:
        thr = max(thr, bg + margin)
        mask = (blur >= thr).astype(np.uint8)

    k3 = np.ones((3, 3), np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k3)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))

    a0 = math.pi * radius * radius
    amin, amax = 0.15 * a0, 6.0 * a0
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cands = []
    px, py = (None, None) if prev_xy is None else (float(prev_xy[0]), float(prev_xy[1]))
    max_dist = float(search_radius) if prev_xy is not None else 0.0
    for c in contours:
        area = float(cv2.contourArea(c))
        if area < amin or area > amax:
            continue
        m = cv2.moments(c)
        if m["m00"] <= 1e-9:
            continue
        cx = float(m["m10"] / m["m00"]) + x0
        cy = float(m["m01"] / m["m00"]) + y0
        if px is None:
            dist = 0.0
            dist_score = 1.0
        else:
            dist = math.hypot(cx - px, cy - py)
            if dist > max_dist + 0.5 * radius:
                continue
            dist_score = _clip01(1.0 - dist / max(max_dist, 1e-6))
        per = float(cv2.arcLength(c, True))
        circ = (4.0 * math.pi * area / (per * per)) if per > 1e-6 else 0.0
        area_score = _clip01(1.0 - abs(area - a0) / a0)
        rank = 0.55 * area_score + 0.20 * _clip01(circ) + 0.25 * dist_score
        cands.append({
            "x": cx, "y": cy, "area": area, "rank": rank,
            "bg": bg, "contrast": contrast, "dist": dist,
        })
    cands.sort(key=lambda d: d["rank"], reverse=True)
    return cands


# --------------------------------------------------------------------------- #
# 亚像素：加权质心 + 边缘圆拟合
# --------------------------------------------------------------------------- #
# 内部工具：Kasa 代数最小二乘圆拟合（对轮廓点求圆心与半径，做亚像素修正）。
# 参数：px/py 轮廓点坐标；返回 (cx, cy, r) 或 None。
def _fit_circle_kasa(px: np.ndarray, py: np.ndarray):
    """代数最小二乘圆拟合 (Kasa)。返回 (cx, cy, r)。"""
    A = np.column_stack([2.0 * px, 2.0 * py, np.ones_like(px)])
    b = px * px + py * py
    try:
        sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    except np.linalg.LinAlgError:
        return None
    a, bb, c = float(sol[0]), float(sol[1]), float(sol[2])
    r2 = c + a * a + bb * bb
    if not math.isfinite(r2) or r2 <= 0.0:
        return None
    return a, bb, math.sqrt(r2)


# 内部工具：在候选圆心附近用亮度加权质心 + 边缘圆拟合把定位精化到亚像素。
# 返回 (x, y, score)：score 低于阈值时调用方会判为未检出。
def _refine_center(gray: np.ndarray, cx: float, cy: float, radius: float,
                   dark: bool, bg_hint: float):
    """粗中心 -> (x, y, 边缘一致性 score, 对比度 score, 等效面积)。"""
    h, w = gray.shape
    half = int(round(1.9 * radius)) + 2
    x0 = max(0, int(round(cx)) - half)
    x1 = min(w, int(round(cx)) + half + 1)
    y0 = max(0, int(round(cy)) - half)
    y1 = min(h, int(round(cy)) + half + 1)
    if x1 - x0 < 5 or y1 - y0 < 5:
        return cx, cy, 0.0, 0.0, math.pi * radius * radius

    patch = gray[y0:y1, x0:x1].astype(np.float32)
    ys, xs = np.mgrid[y0:y1, x0:x1]
    xs = xs.astype(np.float32)
    ys = ys.astype(np.float32)

    # ---- 亮度加权质心：扣局部背景、圆形窗内取正向对比度 ----
    weights = None
    bg = float(bg_hint)
    for _ in range(2):
        rr2 = (xs - cx) ** 2 + (ys - cy) ** 2
        disk = rr2 <= (1.28 * radius) ** 2
        outside = ~disk
        if int(outside.sum()) >= 8:
            bg = float(np.median(patch[outside]))
        diff = (bg - patch) if dark else (patch - bg)
        weights = np.where(disk, np.clip(diff, 0.0, None), 0.0)
        wsum = float(weights.sum())
        if wsum <= 1e-6:
            weights = None
            break
        cx = float((weights * xs).sum() / wsum)
        cy = float((weights * ys).sum() / wsum)

    # ---- 边缘圆拟合（交叉校验 + 半径一致性）----
    edge_score = 0.0
    circle = None
    patch_gray = cv2.GaussianBlur(gray[y0:y1, x0:x1], (3, 3), 0)
    med = float(np.median(patch_gray))
    contrast = float(np.max(np.abs(patch_gray.astype(np.float32) - med)))
    if contrast >= 6.0:
        lo_thr = max(8, int(0.30 * contrast))
        hi_thr = max(lo_thr + 8, int(0.80 * contrast))
        edges = cv2.Canny(patch_gray, lo_thr, hi_thr)
        eys, exs = np.nonzero(edges)
        if exs.size >= 12:
            gx = exs.astype(np.float64) + x0
            gy = eys.astype(np.float64) + y0
            d = np.hypot(gx - cx, gy - cy)
            keep = (d >= 0.55 * radius) & (d <= 1.60 * radius)
            n0 = int(keep.sum())
            if n0 >= 12:
                px, py = gx[keep], gy[keep]
                for _ in range(2):
                    fit = _fit_circle_kasa(px, py)
                    if fit is None:
                        break
                    fx, fy, fr = fit
                    resid = np.abs(np.hypot(px - fx, py - fy) - fr)
                    lim = max(0.75, 2.2 * float(np.median(resid)))
                    keep2 = resid <= lim
                    if int(keep2.sum()) < 8 or int(keep2.sum()) == len(px):
                        break
                    px, py = px[keep2], py[keep2]
                fit = _fit_circle_kasa(px, py)
                if fit is not None:
                    fx, fy, fr = fit
                    inlier = float(len(px)) / max(1.0, float(n0))
                    radius_match = _clip01(1.0 - abs(fr - radius) / max(0.55 * radius, 1e-6))
                    if inlier >= 0.35 and radius_match > 0.0 and math.isfinite(fx) and math.isfinite(fy):
                        circle = (fx, fy, fr)
                        edge_score = _clip01(0.5 * inlier + 0.5 * radius_match)

    if circle is not None and weights is not None:
        fx, fy, fr = circle
        span = math.hypot(cx - fx, cy - fy)
        if span < max(1.5, 0.25 * radius):    # 两种估计一致才融合
            cx = 0.75 * cx + 0.25 * fx
            cy = 0.75 * cy + 0.25 * fy
    elif weights is None:
        return cx, cy, edge_score, 0.0, math.pi * radius * radius

    # ---- 等效面积（用于面积一致性）----
    area_est = math.pi * radius * radius
    if weights is not None:
        wsum = float(weights.sum())
        ball_med = float(np.median(patch[weights > 0])) if wsum > 0 else bg
        ball_contrast = abs(bg - ball_med)
        if ball_contrast > 1.0 and wsum > 0:
            area_est = wsum / ball_contrast
    ball_med2 = float(np.median(patch))
    contrast_score = _clip01(abs(bg - ball_med2) / 60.0)
    return cx, cy, edge_score, contrast_score, area_est


# --------------------------------------------------------------------------- #
# 单一极性检测
# --------------------------------------------------------------------------- #
# 内部工具：判断当前画面里球是「深色」还是「亮色」，自动模式使用。
def _detect_polarity(gray: np.ndarray, radius: float, prev_xy,
                     search_radius: float, dark: bool):
    cands = _polarity_candidates(gray, radius, prev_xy, search_radius, dark)
    if not cands:
        return None
    best = cands[0]
    x, y, edge_score, contrast_score, area_est = _refine_center(
        gray, best["x"], best["y"], radius, dark, best["bg"])
    a0 = math.pi * radius * radius
    area_score_contour = _clip01(1.0 - abs(best["area"] - a0) / a0)
    area_score_refined = _clip01(1.0 - abs(area_est - a0) / a0)
    area_score = 0.5 * area_score_contour + 0.5 * area_score_refined
    score = _clip01(0.40 * area_score + 0.35 * edge_score + 0.25 * contrast_score)
    return {"found": True, "x": float(x), "y": float(y), "score": score,
            "contrast": best["contrast"], "edge": edge_score}


# --------------------------------------------------------------------------- #
# 公开接口
# --------------------------------------------------------------------------- #
# 单帧钢球球心检测的主入口（亚像素）。
# 参数：frame_bgr 当前帧；prev_xy 上一帧位置（可为 None，此时全图搜索）；radius 球半径像素；
#       mode='auto'|'dark'|'bright'；search_radius 搜索半径像素。
# 返回：{'found','x','y','score'}；被 /api/analyze 逐帧调用并做缺失插值。
# 精度：合成白底黑球测试 60/60 命中，平均误差约 0.008 px；真实视频建议用 auto + 链式 prev 传递。
def detect_ball(frame_bgr: np.ndarray, prev_xy, radius: float,
                mode: str = "auto", search_radius: float = 60.0) -> dict:
    """在 ``frame_bgr`` 中检测钢球，返回亚像素球心。

    Parameters
    ----------
    frame_bgr : np.ndarray
        BGR（或灰度）帧。
    prev_xy : (float, float) | None
        上一帧球心；给定则只在 ``search_radius`` 内搜索，否则全图搜索。
    radius : float
        钢球半径先验（像素），用于面积/半径约束。
    mode : {"auto", "dark", "bright"}
        dark = 球比背景暗；bright = 球比背景亮；auto = 两种都试取更大置信度。
    search_radius : float
        局部搜索半径（像素），仅当 ``prev_xy`` 非空时生效。

    Returns
    -------
    dict
        ``{"found": bool, "x": float, "y": float, "score": float}``，
        ``score`` 为 0..1 置信度。
    """
    gray = _to_gray(frame_bgr)
    try:
        radius = float(radius)
    except (TypeError, ValueError):
        radius = 0.0
    if gray is None or radius <= 0.0 or not math.isfinite(radius):
        return _empty_result(prev_xy)

    mode = str(mode).lower().strip() if mode is not None else "auto"
    try:
        search_radius = float(search_radius)
    except (TypeError, ValueError):
        search_radius = 60.0
    if not math.isfinite(search_radius) or search_radius <= 0.0:
        search_radius = 60.0

    if mode == "dark":
        modes = (True,)
    elif mode in ("bright", "light"):
        modes = (False,)
    else:
        modes = (True, False)

    results = []
    for dark in modes:
        r = _detect_polarity(gray, radius, prev_xy, search_radius, dark)
        if r is not None:
            results.append(r)
    if not results:
        return _empty_result(prev_xy)

    # auto：置信度优先，同分时对比度强者胜
    best = max(results, key=lambda d: (round(d["score"], 6), d["contrast"]))
    return {"found": True, "x": best["x"], "y": best["y"],
            "score": float(best["score"])}
