"""Video I/O helpers (OpenCV based)."""

# 模块用途：视频文件探测与逐帧读取（OpenCV VideoCapture 封装）。
# 注意：手机慢动作视频容器里写的 fps 常常是 30/240 而非真实 960，必须由调用方/用户手动纠正，
#       否则速度、加速度与 U 曲线横轴会整体错位（本工具在 server.py 的 _guess_fps 中做了兜底）。
# 接口：probe_video() 读宽高/帧数/容器 fps；extract_frame() 取单帧；iter_frames() 顺序迭代。

from __future__ import annotations

import os
from typing import Iterator

import cv2
import numpy as np


# 读取视频元信息：宽、高、容器帧率 fps_reported、总帧数 frames。
# 注意：手机 960 fps 视频常把容器 fps 写成 30/240，真实帧率需另测（LED 频闪或自由落体标定）。
def probe_video(path: str) -> dict:
    """Return basic container info.

    {"width", "height", "fps_reported", "frames"}
    """
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise ValueError(f"cannot open video: {path}")
    try:
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    finally:
        cap.release()
    return {
        "width": width,
        "height": height,
        "fps_reported": fps,
        "frames": frames,
    }


# 内部工具：打开视频文件并检查是否成功（失败抛 RuntimeError）。
def _open(path: str) -> cv2.VideoCapture:
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise ValueError(f"cannot open video: {path}")
    return cap


# 按帧号取单帧（cv2 随机定位 + 读帧校验）。
# 参数：path 视频路径；index 帧号（0 起）。返回 BGR 图像；越界抛 IndexError。
def extract_frame(path: str, index: int = 0) -> np.ndarray:
    """Read one frame (BGR). Raises ValueError when the index is out of range."""
    cap = _open(path)
    try:
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if n and index >= n:
            raise ValueError(f"frame {index} out of range (total {n})")
        if index > 0 and not cap.set(cv2.CAP_PROP_POS_FRAMES, int(index)):
            raise ValueError(f"cannot seek to frame {index}")
        ok, frame = cap.read()
        if not ok or frame is None:
            raise ValueError(f"cannot read frame {index}")
        return frame
    finally:
        cap.release()


# 顺序迭代帧：start 起始帧、end 结束帧（不含），便于抽样分析而不必整段解码到内存。
def iter_frames(path: str, start: int = 0, end: int | None = None) -> Iterator[np.ndarray]:
    """Yield BGR frames in [start, end]; end=None means until EOF."""
    cap = _open(path)
    try:
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        start = max(0, int(start))
        stop = total if end is None else min(int(end), total) if total else int(end)
        if start:
            if not cap.set(cv2.CAP_PROP_POS_FRAMES, start):
                raise ValueError(f"cannot seek to frame {start}")
        frame = start
        while stop is None or frame < stop:
            ok, img = cap.read()
            if not ok or img is None:
                break
            yield img
            frame += 1
    finally:
        cap.release()


# 返回视频 (宽, 高)，用于分辨率自适应时缩放内参。
def video_size(path: str) -> tuple[int, int]:
    info = probe_video(path)
    return info["width"], info["height"]


# 返回视频总帧数。
def frame_count(path: str) -> int:
    return probe_video(path)["frames"]
