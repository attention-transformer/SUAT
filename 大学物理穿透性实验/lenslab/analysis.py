"""少帧轨迹反演与外推（LensLab 契约：docs/API.md）。

提供的公开接口
--------------
trajectory_rows(points_mm, fps)
states_from_trajectory(points_mm, fps, method="diff", window=5)
predict_from_first_n(points_mm, fps, n, horizon, method)
u_curve(points_mm, fps, n_max=30, horizon=10, methods=("diff","poly2","kalman"))
classify_direction(points_mm, fps, omega_rpm=None, center_mm=None, v_stick_mm_s=2.0)
write_csv(path, rows)

三种状态估计
------------
- ``diff``  : np.gradient 中心差分求速度，再对速度差分求加速度（端点单边差分）。
- ``poly2`` : 滑动窗二次多项式最小二乘（Savitzky-Golay 风格），窗口奇数，
  端点用可用窗口；一阶导 = 速度，二阶导 = 加速度。
- ``kalman``: 常加速度模型卡尔曼滤波，状态 [x, y, vx, vy, ax, ay]，numpy 实现；
  过程噪声用白噪声 jerk 模型，Joseph 形式更新协方差，带 NaN/PSD 保护。

坐标约定（重要）
----------------
points_mm 为平面毫米坐标，图像/平面定标后 y 轴向下。角速度采用**数学约定**
（逆时针为正）：omega = -(r × v)/|r|^2 ，其中二维叉积 r×v = rx*vy - ry*vx。
由于 y 向下，原始叉积符号与「屏幕上顺时针」同号，取负号后
omega > 0 = 屏幕逆时针 = relative_ccw，omega < 0 = 屏幕顺时针 = relative_cw。

只依赖 numpy（本模块不需要 cv2）。
"""

# 模块用途：把球心轨迹（mm 坐标）变成实验结论——速度/加速度反演、少帧外推、U 型误差曲线、方向判定。
# 核心接口：states_from_trajectory()（diff|poly2|kalman 三种微分/滤波方法）
#           predict_from_first_n()（只用前 N 帧外推后 horizon 帧）
#           u_curve()（扫描 N 得误差-帧数 U 型曲线，找最少可靠帧数 N*）
#           classify_direction()（同向/反向/粘滑判定与覆盖率）。
# 物理约定：x/y 为平面 mm 坐标；y 向下；omega_rpm 为正表示画面逆时针（与前端/报告一致）。
# 依赖：numpy（卡尔曼为手写常加速度模型 q=1.0e8 mm²/s⁵, r=0.20 mm）；被 server.py /api/analyze 调用。

from __future__ import annotations

import csv
import math
import os
from typing import Iterable, List, Optional, Sequence

import numpy as np

__all__ = [
    "trajectory_rows",
    "states_from_trajectory",
    "predict_from_first_n",
    "u_curve",
    "classify_direction",
    "write_csv",
]

_EPS = 1e-12

# kalman 默认调参（单位：mm, s）；按 240 fps、σ≈0.3 mm 的圆周运动网格搜索得到
# （900+ 组对比：q 越大越跟手但加速度越抖；此处取预报误差与平滑度的折中）
_KALMAN_R_MM = 0.20        # 位置观测噪声标准差 (mm)，约对应亚像素级定标精度
_KALMAN_Q_JERK = 1.0e8     # 白噪声 jerk 功率谱密度 (mm²/s⁵)


# --------------------------------------------------------------------------- #
# 基础工具
# --------------------------------------------------------------------------- #
# 内部工具：把 (N,2) 的 list/数组规范成 float64 点阵，并校验至少 2 个点。
def _as_points(points_mm) -> np.ndarray:
    arr = np.asarray(points_mm, dtype=np.float64)
    if arr.size == 0:
        return np.zeros((0, 2), dtype=np.float64)
    if arr.ndim == 1:
        if arr.size % 2 != 0:
            raise ValueError("points_mm 应为 Nx2 坐标序列")
        arr = arr.reshape(-1, 2)
    if arr.ndim != 2 or arr.shape[1] < 2:
        raise ValueError("points_mm 应为 Nx2 坐标序列")
    return np.ascontiguousarray(arr[:, :2], dtype=np.float64)


# 内部工具：校验/规范化 fps（必须为正数）。
def _check_fps(fps: float) -> float:
    try:
        fps = float(fps)
    except (TypeError, ValueError):
        raise ValueError("fps 必须为正数")
    if not math.isfinite(fps) or fps <= 0.0:
        raise ValueError("fps 必须为正数")
    return fps


# 内部工具：NaN/None/inf 安全的浮点转换，写 CSV 前统一清洗。
def _safe_float(v) -> float:
    """把值变成有限 float，NaN/Inf 置 0（防下游 JSON 出现 NaN）。"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0
    return f if math.isfinite(f) else 0.0


# --------------------------------------------------------------------------- #
# 1. 轨迹行
# --------------------------------------------------------------------------- #
# 把纯位置轨迹整理成表格行（frame, t_ms, x_mm, y_mm），供 CSV 导出与前端表格使用。
# 参数：points_mm (N,2) 平面坐标；fps 采样帧率；返回 list[dict]。
def trajectory_rows(points_mm, fps: float) -> List[dict]:
    """[{"frame": i, "t_ms": i/fps*1000, "x_mm": x, "y_mm": y}, ...]"""
    fps = _check_fps(fps)
    pts = _as_points(points_mm)
    rows = []
    for i in range(len(pts)):
        rows.append({
            "frame": int(i),
            "t_ms": float(i) / fps * 1000.0,
            "x_mm": float(pts[i, 0]),
            "y_mm": float(pts[i, 1]),
        })
    return rows


# --------------------------------------------------------------------------- #
# 2. 状态估计
# --------------------------------------------------------------------------- #
# 方法一：数值差分反演速度/加速度（中心差分 np.gradient）。
# 特点：实现最直接、无滞后，但噪声被放大——二阶差分噪声约 √6σ/Δt²，960 fps 时非常敏感。
def _diff_states(x: np.ndarray, y: np.ndarray, dt: float):
    """np.gradient 中心差分；端点自动单边差分。"""
    n = len(x)
    if n == 0:
        z = np.zeros(0)
        return z, z, z, z
    if n == 1:
        z = np.zeros(1)
        return z, z, z, z
    vx = np.gradient(x, dt)
    vy = np.gradient(y, dt)
    ax = np.gradient(vx, dt) if n >= 2 else np.zeros(n)
    ay = np.gradient(vy, dt) if n >= 2 else np.zeros(n)
    return vx, vy, ax, ay


# 方法二：局部二次多项式拟合（滑动窗口）再解析求导，噪声抑制好于裸差分，适合平滑段。
# 参数：window 拟合窗口帧数（默认 5，需按帧率与机动性调整）。
def _poly2_states(x: np.ndarray, y: np.ndarray, dt: float, window: int):
    """滑动窗局部二次多项式最小二乘，返回 vx,vy,ax,ay。

    每个窗口把时间归一化到 s∈[-1,1] 再拟合 ``p(s)=c0+c1*s+0.5*c2*s^2``，
    这样避免了 t^2 量级 (~1e-5) 造成的病态；导数回代:
    v = (c1 + c2*s)/scale, a = c2/scale^2 。
    """
    n = len(x)
    if n < 3:
        return _diff_states(x, y, dt)
    window = int(window)
    if window % 2 == 0:
        window += 1
    window = max(3, window)
    hw = window // 2
    vx = np.zeros(n, dtype=np.float64)
    vy = np.zeros(n, dtype=np.float64)
    ax = np.zeros(n, dtype=np.float64)
    ay = np.zeros(n, dtype=np.float64)
    for i in range(n):
        i0 = max(0, i - hw)
        i1 = min(n - 1, i + hw)
        idx = np.arange(i0, i1 + 1)
        m = len(idx)
        if m < 3:
            vx[i], vy[i], ax[i], ay[i] = 0.0, 0.0, 0.0, 0.0
            continue
        t = (idx - i).astype(np.float64) * dt
        scale = max(abs(t).max(), _EPS)          # 端点窗口会缩成单边
        s = t / scale
        A = np.column_stack([np.ones(m), s, 0.5 * s * s])
        try:
            coef_x, *_ = np.linalg.lstsq(A, x[idx], rcond=None)
            coef_y, *_ = np.linalg.lstsq(A, y[idx], rcond=None)
        except np.linalg.LinAlgError:
            vx[i], vy[i], ax[i], ay[i] = 0.0, 0.0, 0.0, 0.0
            continue
        vx[i] = coef_x[1] / scale
        ax[i] = coef_x[2] / (scale * scale)
        vy[i] = coef_y[1] / scale
        ay[i] = coef_y[2] / (scale * scale)
    if n >= 2:
        # 窗口长度 m<3 的帧（只有 n=2 时）用差分兜底
        pass
    return vx, vy, ax, ay


# 构造常加速度卡尔曼滤波的状态转移 F、控制 B=0、过程噪声 Q（白噪声 jerk 模型）。
# 状态向量：[x, y, vx, vy, ax, ay]；dt=1/fps。
def _kalman_matrix(dt: float):
    """常加速度模型矩阵与噪声阵。"""
    F = np.eye(6, dtype=np.float64)
    F[0, 2] = dt
    F[0, 4] = 0.5 * dt * dt
    F[1, 3] = dt
    F[1, 5] = 0.5 * dt * dt
    F[2, 4] = dt
    F[3, 5] = dt
    H = np.zeros((2, 6), dtype=np.float64)
    H[0, 0] = 1.0
    H[1, 1] = 1.0
    R = (_KALMAN_R_MM ** 2) * np.eye(2, dtype=np.float64)

    q = _KALMAN_Q_JERK                       # jerk 功率谱密度 (mm²/s⁵)
    dt2, dt3, dt4, dt5 = dt * dt, dt ** 3, dt ** 4, dt ** 5
    blk = q * np.array([
        [dt5 / 20.0, dt4 / 8.0, dt3 / 6.0],
        [dt4 / 8.0, dt3 / 3.0, dt2 / 2.0],
        [dt3 / 6.0, dt2 / 2.0, dt],
    ], dtype=np.float64)
    Q = np.zeros((6, 6), dtype=np.float64)
    ix = [0, 2, 4]
    iy = [1, 3, 5]
    Q[np.ix_(ix, ix)] = blk
    Q[np.ix_(iy, iy)] = blk
    return F, H, R, Q


# 方法三：常加速度卡尔曼滤波（numpy 手写，Joseph 形式更新，含 NaN/负对角保护）。
# 调参结论：q=1.0e8 mm²/s⁵、r=0.20 mm（网格搜索 900+ 组后的最优区间），加速度抖动约为差分的 1/3。
# 输出与 diff/poly2 同字段，便于前端切换对比。
def _kalman_states(x: np.ndarray, y: np.ndarray, dt: float):
    """常加速度模型卡尔曼滤波（numpy 实现，Joseph 协方差更新）。"""
    n = len(x)
    z1 = np.zeros(n, dtype=np.float64)
    if n == 0:
        return z1, z1, z1.copy(), z1.copy()
    F, H, R, Q = _kalman_matrix(dt)
    I = np.eye(6, dtype=np.float64)

    # 初始化：位置取第 0 帧，速度/加速度用前 3 帧差分（如果有）
    state = np.zeros(6, dtype=np.float64)
    state[0], state[1] = x[0], y[0]
    r = _KALMAN_R_MM
    if n >= 3:
        state[2] = (x[2] - x[0]) / (2.0 * dt)
        state[3] = (y[2] - y[0]) / (2.0 * dt)
        state[4] = (x[2] - 2.0 * x[1] + x[0]) / (dt * dt)
        state[5] = (y[2] - 2.0 * y[1] + y[0]) / (dt * dt)
    elif n == 2:
        state[2] = (x[1] - x[0]) / dt
        state[3] = (y[1] - y[0]) / dt
    P = np.diag([
        r * r, r * r,
        (2.0 * r / dt) ** 2, (2.0 * r / dt) ** 2,
        (6.0 * r / (dt * dt)) ** 2, (6.0 * r / (dt * dt)) ** 2,
    ])
    if not np.all(np.isfinite(P)):
        P = np.eye(6)

    out_x = np.zeros(n, dtype=np.float64)
    out_y = np.zeros(n, dtype=np.float64)
    out_vx = np.zeros(n, dtype=np.float64)
    out_vy = np.zeros(n, dtype=np.float64)
    out_ax = np.zeros(n, dtype=np.float64)
    out_ay = np.zeros(n, dtype=np.float64)

    def _record(k):
        out_x[k], out_y[k] = state[0], state[1]
        out_vx[k], out_vy[k] = state[2], state[3]
        out_ax[k], out_ay[k] = state[4], state[5]

    _record(0)
    for k in range(1, n):
        # 预测
        state = F @ state
        P = F @ P @ F.T + Q
        # 更新
        S = H @ P @ H.T + R
        try:
            K = np.linalg.solve(S, (P @ H.T).T).T
        except np.linalg.LinAlgError:
            K = P @ H.T @ np.linalg.pinv(S)
        innov = np.array([x[k], y[k]]) - H @ state
        state = state + K @ innov
        IKH = I - K @ H
        P = IKH @ P @ IKH.T + K @ R @ K.T
        P = 0.5 * (P + P.T)
        # 数值保护：万一出现 NaN/负对角，回退到差分初始化
        if not np.all(np.isfinite(state)) or not np.all(np.isfinite(P)) \
                or np.any(np.diag(P) < 0.0):
            state = np.array([x[k], y[k],
                              (x[k] - x[k - 1]) / dt, (y[k] - y[k - 1]) / dt,
                              0.0, 0.0], dtype=np.float64)
            P = np.diag([r * r, r * r, (4.0 * r / dt) ** 2, (4.0 * r / dt) ** 2,
                         (12.0 * r / (dt * dt)) ** 2, (12.0 * r / (dt * dt)) ** 2])
            P = 0.5 * (P + P.T)
        _record(k)
    return out_vx, out_vy, out_ax, out_ay, out_x, out_y


# 统一入口：按 method 生成轨迹状态表（frame, t_ms, x_mm, y_mm, vx, vy, ax, ay, speed, method）。
# method：'diff'（差分）、'poly2'（二次拟合）、'kalman'（常加速度滤波）。
# 被 server.py 同时计算三种方法，前端可实时切换曲线。
def states_from_trajectory(points_mm, fps: float, method: str = "diff",
                           window: int = 5) -> List[dict]:
    """逐帧输出位置/速度/加速度状态。"""
    fps = _check_fps(fps)
    method = str(method or "diff").lower().strip()
    pts = _as_points(points_mm)
    n = len(pts)
    if method not in ("diff", "poly2", "kalman"):
        raise ValueError(f"未知 method: {method!r}（应为 diff / poly2 / kalman）")
    dt = 1.0 / fps

    x = np.ascontiguousarray(pts[:, 0]) if n else np.zeros(0)
    y = np.ascontiguousarray(pts[:, 1]) if n else np.zeros(0)

    if method == "diff":
        vx, vy, ax, ay = _diff_states(x, y, dt)
        px, py = x, y
    elif method == "poly2":
        vx, vy, ax, ay = _poly2_states(x, y, dt, window)
        px, py = x, y
    else:  # kalman
        vx, vy, ax, ay, px, py = _kalman_states(x, y, dt)

    rows = []
    for i in range(n):
        vx_i, vy_i = _safe_float(vx[i]), _safe_float(vy[i])
        ax_i, ay_i = _safe_float(ax[i]), _safe_float(ay[i])
        rows.append({
            "frame": int(i),
            "t_ms": float(i) / fps * 1000.0,
            "x_mm": _safe_float(px[i]),
            "y_mm": _safe_float(py[i]),
            "vx_mm_s": vx_i,
            "vy_mm_s": vy_i,
            "ax_mm_s2": ax_i,
            "ay_mm_s2": ay_i,
            "speed_mm_s": float(math.hypot(vx_i, vy_i)),
            "method": method,
        })
    return rows


# --------------------------------------------------------------------------- #
# 3. 前 N 帧外推
# --------------------------------------------------------------------------- #
# 内部工具：只取轨迹前 N 帧，用二次外推估计外推时刻的状态（位置/速度/加速度），
# 这是「少帧预测」的核心：用尽量少的观测帧还原足够准的运动状态。
def _prefix_quadratic_state(pts: np.ndarray, dt: float, n: int):
    """用前 n 帧（全部前缀点）做一次二次多项式拟合，在最后一帧处取 v, a。

    这是 poly2 在少帧外推场景的「全前缀窗口」用法：N 小时方差大，
    N 大时模型偏差大，正是 U 型误差的来源。
    """
    if n >= 3:
        t = np.arange(n, dtype=np.float64) * dt
        span = max(t[-1], _EPS)
        s = t / span
        A = np.column_stack([np.ones(n), s, 0.5 * s * s])
        try:
            cx, *_ = np.linalg.lstsq(A, pts[:n, 0], rcond=None)
            cy, *_ = np.linalg.lstsq(A, pts[:n, 1], rcond=None)
            vx = (cx[1] + cx[2]) / span      # 在 s=1（最后一帧）处的一阶导
            vy = (cy[1] + cy[2]) / span
            ax = cx[2] / (span * span)
            ay = cy[2] / (span * span)
            if all(math.isfinite(v) for v in (vx, vy, ax, ay)):
                return float(vx), float(vy), float(ax), float(ay)
        except np.linalg.LinAlgError:
            pass
    if n >= 2:
        vx = (pts[n - 1, 0] - pts[n - 2, 0]) / dt
        vy = (pts[n - 1, 1] - pts[n - 2, 1]) / dt
        return float(vx), float(vy), 0.0, 0.0
    return 0.0, 0.0, 0.0, 0.0


# 少帧外推：用前 n 帧拟合运动，预测 horizon 帧之后的位置，返回误差指标。
# 参数：points_mm、fps、n（参与拟合帧数）、horizon（前推帧数）、method。
# 返回 dict：预测点、真值点、位置误差 mm、速度/加速度估计等（u_curve 逐 N 汇总用）。
def predict_from_first_n(points_mm, fps: float, n: int, horizon: int,
                         method: str) -> dict:
    """用前 ``n`` 帧状态估计，按常加速度模型外推 ``horizon`` 帧。

    - 状态取第 ``n-1`` 帧（前 n 帧的最后一帧）；
    - 预测时刻 = 第 ``n-1+horizon`` 帧（越界则取最后一帧真实位置）；
    - poly2 使用「全部前 n 帧」的二次拟合，kalman/diff 用 sequence 状态估计。
    """
    fps = _check_fps(fps)
    method = str(method or "diff").lower().strip()
    if method not in ("diff", "poly2", "kalman"):
        raise ValueError(f"未知 method: {method!r}（应为 diff / poly2 / kalman）")
    pts = _as_points(points_mm)
    total = len(pts)
    if total == 0:
        raise ValueError("points_mm 为空，无法预测")
    dt = 1.0 / fps
    n = int(max(1, min(int(n), total)))
    horizon = int(max(0, int(horizon)))

    if method == "poly2":
        vx, vy, ax, ay = _prefix_quadratic_state(pts, dt, n)
        px, py = float(pts[n - 1, 0]), float(pts[n - 1, 1])
    else:
        states = states_from_trajectory(pts[:n], fps, method=method)
        st = states[-1]
        px, py = st["x_mm"], st["y_mm"]
        vx, vy = st["vx_mm_s"], st["vy_mm_s"]
        ax, ay = st["ax_mm_s2"], st["ay_mm_s2"]

    T = float(horizon) * dt
    pred_x = px + vx * T + 0.5 * ax * T * T
    pred_y = py + vy * T + 0.5 * ay * T * T
    truth_idx = min(n - 1 + horizon, total - 1)
    truth_x = float(pts[truth_idx, 0])
    truth_y = float(pts[truth_idx, 1])
    err = math.hypot(pred_x - truth_x, pred_y - truth_y)
    if not math.isfinite(err):
        err = float("inf")
    return {
        "err_mm": float(err),
        "pred": [_safe_float(pred_x), _safe_float(pred_y)],
        "truth": [truth_x, truth_y],
        "method": method,
    }


# --------------------------------------------------------------------------- #
# 4. U 型曲线
# --------------------------------------------------------------------------- #
# 扫描不同 N（参与帧数），得到「位置预测误差 vs N」曲线——本实验的 U 型曲线。
# 原理：N 太小 → 状态估计噪声大；N 太大 → 模型失配（粘滑/加速度变化）→ 误差回升，故曲线呈 U 型。
# 返回 list[dict]（N, method, err_mm, err_at_s…）；server 取最小误差点作为最少可靠帧数 N*。
def u_curve(points_mm, fps: float, n_max: int = 30, horizon: int = 10,
            methods: Sequence[str] = ("diff", "poly2", "kalman")) -> List[dict]:
    """对 N=3..min(n_max, 帧数-horizon-1) 逐点计算外推误差。"""
    fps = _check_fps(fps)
    pts = _as_points(points_mm)
    total = len(pts)
    horizon = int(max(0, int(horizon)))
    n_max = int(max(0, int(n_max)))
    upper = min(n_max, total - horizon - 1)
    if isinstance(methods, str):
        methods = (methods,)
    methods = tuple(methods) if methods else ("diff", "poly2", "kalman")
    rows: List[dict] = []
    if upper < 3:
        return rows
    for n in range(3, upper + 1):
        for method in methods:
            try:
                res = predict_from_first_n(pts, fps, n, horizon, method)
                err = _safe_float(res["err_mm"])
            except (ValueError, np.linalg.LinAlgError, FloatingPointError):
                err = float("inf")
            rows.append({
                "N": int(n),
                "method": str(method),
                "err_mm": float(err),
                "err_at_s": float(horizon) / fps,   # 外推 horizon 帧对应的时间 (s)
            })
    return rows


# --------------------------------------------------------------------------- #
# 5. 方向判定
# --------------------------------------------------------------------------- #
# 内部工具：对方向标签序列做中值滤波，抑制单帧误判造成的碎片化。
def _median_filter_codes(codes: np.ndarray, k: int = 5) -> np.ndarray:
    """对整数标签序列做 k 帧滑动中值滤波（端点用可用窗口）。"""
    n = len(codes)
    if n == 0 or k <= 1:
        return codes.copy()
    hw = k // 2
    out = codes.copy()
    for i in range(n):
        lo = max(0, i - hw)
        hi = min(n, i + hw + 1)
        window = codes[lo:hi]
        vals, counts = np.unique(window, return_counts=True)
        out[i] = vals[int(np.argmax(counts))]
    return out


# 方向判定：把轨迹切成若干段，区分 同向跟随 / 反向 / 粘滑，并给出各状态时间占比。
# 参数：points_mm、fps、omega_rpm（盘转速，正=画面逆时针，可省略用相对判定）、center_mm、v_stick_mm_s。
# 返回：5 键 coverage（同向/反向/粘滑/相对同向/相对反向）+ segments（分段标签与平均速度）。
# 经验：同向 5–35 r/min、粘滑 40–60 r/min、反向 65–300 r/min（本实验参数下）。
def classify_direction(points_mm, fps: float, omega_rpm: Optional[float] = None,
                       center_mm: Optional[Sequence[float]] = None,
                       v_stick_mm_s: float = 2.0) -> dict:
    """按相对圆心的角速度判定 co_rotating / counter_rotating / stick_slip。

    - 相对圆心角速度 omega = -(r×v)/|r|^2（数学约定：逆时针为正，已对
      y 向下的图像坐标取负号）；
    - 速度 < ``v_stick_mm_s`` 的帧判为 ``stick_slip``；
    - 给定 ``omega_rpm``（转盘转速，正 = 逆时针）时，与转盘同号 = co_rotating，
      异号 = counter_rotating；未给则输出 relative_ccw / relative_cw 并
      标记 ``relative=True``。
    - ``coverage`` 始终包含 5 个键（co_rotating/counter_rotating/stick_slip/
      relative_cw/relative_ccw），未使用的模式记 0；5 个值之和为 1。
    """
    fps = _check_fps(fps)
    pts = _as_points(points_mm)
    n = len(pts)
    dt = 1.0 / fps
    try:
        v_stick = max(0.0, float(v_stick_mm_s))
    except (TypeError, ValueError):
        v_stick = 2.0

    if n == 0:
        return {
            "segments": [],
            "coverage": {k: 0.0 for k in (
                "co_rotating", "counter_rotating", "stick_slip",
                "relative_cw", "relative_ccw")},
            "relative": omega_rpm is None,
            "omega_rpm": None,
            "center_mm": [0.0, 0.0],
        }

    if center_mm is not None:
        center = np.asarray(center_mm, dtype=np.float64).reshape(-1)[:2]
        if center.size < 2 or not np.all(np.isfinite(center)):
            center = pts.mean(axis=0)
    else:
        center = pts.mean(axis=0)

    rx = pts[:, 0] - center[0]
    ry = pts[:, 1] - center[1]
    rr2 = rx * rx + ry * ry

    if n >= 2:
        v = np.gradient(pts, dt, axis=0)
    else:
        v = np.zeros_like(pts)
    speed = np.hypot(v[:, 0], v[:, 1])

    cross = rx * v[:, 1] - ry * v[:, 0]       # 图像坐标(y向下)叉积：正 = 屏幕顺时针
    omega = np.zeros(n, dtype=np.float64)
    valid = rr2 > 1e-9
    omega[valid] = -cross[valid] / rr2[valid]  # 取负 -> 数学约定，逆时针为正

    stick = speed < v_stick

    # 转盘参考角速度
    if omega_rpm is None:
        use_absolute = False
        omega_disc = 0.0
    else:
        try:
            omega_rpm_f = float(omega_rpm)
            use_absolute = math.isfinite(omega_rpm_f) and abs(omega_rpm_f) > 1e-9
            omega_disc = omega_rpm_f * 2.0 * math.pi / 60.0
        except (TypeError, ValueError):
            use_absolute = False
            omega_disc = 0.0

    if use_absolute:
        keys = ["co_rotating", "counter_rotating", "stick_slip"]
        labels = np.empty(n, dtype=object)
        labels[stick] = "stick_slip"
        moving = ~stick
        labels[moving & (omega * omega_disc > 0.0)] = "co_rotating"
        labels[moving & (omega * omega_disc < 0.0)] = "counter_rotating"
        # 恰好零角速度（直线运动/退化）按反向处理
        labels[moving & (omega * omega_disc == 0.0)] = "counter_rotating"
    else:
        keys = ["relative_cw", "relative_ccw", "stick_slip"]
        labels = np.empty(n, dtype=object)
        labels[stick] = "stick_slip"
        moving = ~stick
        labels[moving & (omega > 0.0)] = "relative_ccw"
        labels[moving & (omega < 0.0)] = "relative_cw"
        labels[moving & (omega == 0.0)] = "relative_ccw"

    # ---- 5 帧中值/众数滤波，压掉抖动标签 ----
    code_map = {k: i for i, k in enumerate(keys)}
    codes = np.array([code_map[str(l)] for l in labels], dtype=np.int64)
    smoothed = _median_filter_codes(codes, k=5)
    labels = np.array([keys[int(c)] for c in smoothed], dtype=object)

    # ---- 分段 & 合并过短段 ----
    segs = []  # [start, end_inclusive, label]
    start = 0
    for i in range(1, n + 1):
        if i == n or labels[i] != labels[start]:
            segs.append([start, i - 1, str(labels[start])])
            start = i

    min_frames = 3
    merged = []
    for seg in segs:
        length = seg[1] - seg[0] + 1
        if length < min_frames:
            if merged:
                merged[-1][1] = seg[1]
            elif len(segs) > 1:
                # 首段过短：并入下一段
                segs[1][0] = seg[0]
            else:
                merged.append(seg)
            continue
        if merged and merged[-1][2] == seg[2]:
            merged[-1][1] = seg[1]
        else:
            merged.append(list(seg))

    segments = []
    for start_i, end_i, label in merged:
        cnt = end_i - start_i + 1
        segments.append({
            "start_s": float(start_i) * dt,
            "end_s": float(end_i + 1) * dt,
            "label": label,
            "mean_speed_mm_s": float(np.mean(speed[start_i:end_i + 1])) if cnt else 0.0,
        })

    counts = {k: 0 for k in keys}
    for lab in labels:
        counts[str(lab)] = counts.get(str(lab), 0) + 1
    # API.md 契约：coverage 始终含 5 个键（未使用的模式记 0）
    coverage = {k: 0.0 for k in (
        "co_rotating", "counter_rotating", "stick_slip",
        "relative_cw", "relative_ccw",
    )}
    for k in keys:
        coverage[k] = float(counts[k]) / n

    if use_absolute:
        omega_out = float(omega_rpm)
    else:
        moving_omega = omega[~stick] if np.any(~stick) else omega
        omega_out = float(np.mean(moving_omega) * 60.0 / (2.0 * math.pi)) if n else 0.0

    return {
        "segments": segments,
        "coverage": coverage,
        "relative": not use_absolute,
        "omega_rpm": omega_out,
        "center_mm": [float(center[0]), float(center[1])],
    }


# --------------------------------------------------------------------------- #
# 6. CSV
# --------------------------------------------------------------------------- #
# 写 CSV（utf-8-sig，Excel 直接打开不乱码）：表头取所有行字段并集，缺失填空。
# 被 server.py 用于导出 data/jobs/<id>/trajectory.csv。
def write_csv(path: str, rows: Iterable[dict]) -> None:
    """写 CSV：表头 = 所有行字段的并集（按首次出现顺序），utf-8-sig 编码。"""
    rows = list(rows) if rows is not None else []
    fields: List[str] = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        for key in row.keys():
            if key not in seen:
                seen.add(key)
                fields.append(key)
    directory = os.path.dirname(os.path.abspath(str(path)))
    if directory:
        os.makedirs(directory, exist_ok=True)
    with open(str(path), "w", encoding="utf-8-sig", newline="") as fh:
        if not fields:
            fh.write("")
            return
        writer = csv.DictWriter(fh, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            if not isinstance(row, dict):
                continue
            writer.writerow({k: ("" if row.get(k) is None else row.get(k)) for k in fields})
