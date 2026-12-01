# LensLab — 相机畸变校正与钢球轨迹分析工具（API 契约 v1）

目标：为 IYPT 2027「磁转盘钢球少帧轨迹预测与方向捕获」实验提供一条完整流水线：
手机摄像头连接电脑 → 棋盘格标定 → 去畸变/透视校正 → 像素→毫米 → 钢球亚像素跟踪 →
少帧状态反演（差分/多项式/卡尔曼）→ 轨迹外推与方向判定 → 误差-帧数 U 型曲线 → 导出 CSV。

运行方式：`python lenslab/server.py`，监听 `http://127.0.0.1:8765`，静态页面在 `webapp/`。
所有接口返回 JSON（除特别说明），错误返回 `{"ok": false, "error": "..."}`，HTTP 状态 400/500。

## 目录与分工（写作用域）

- `lenslab/calibration.py` + `tests/test_calibration.py` — 标定/去畸变/透视（calib 负责）
- `lenslab/tracking.py` + `lenslab/analysis.py` + `tests/test_tracking.py` — 跟踪与运动分析（tracker 负责）
- `lenslab/server.py` + `lenslab/video.py` — HTTP 服务与视频 I/O（Lead 负责）
- `webapp/index.html`、`webapp/app.js`、`webapp/styles.css` — 前端（frontend 负责）
- `docs/` — 说明与调研（researcher / Lead）
- `data/calibrations/*.json`、`data/jobs/<job_id>/` — 运行数据（server 负责）

Python 环境：`C:\Users\ASUS\Documents\deepseek-harness\default-workspace\.venv\Scripts\python.exe`，
已安装 `opencv-python-headless`、`numpy`。只依赖 numpy + cv2（不要引入 scipy、fastapi、flask）。

## 页面（frontend）

单页应用，中文界面，深色主题，四个 Tab：
1. **相机标定**：摄像头选择 + 实时预览（getUserMedia，手机用 DroidCam/Iriun 作为电脑摄像头）；
   棋盘格检测预览；批量拍摄/上传图片；执行标定；显示 RMS、K、畸变系数；保存标定档。
2. **实时去畸变**：摄像头预览可切换「原始 / 去畸变」，用标定档的 K、dist 在 Canvas 上逐帧
   remap（纯 JS 双线性采样，见下方 JS 参考实现）；可下载当前帧。
3. **视频/图片去畸变**：上传图片或视频，前后对比，下载处理结果（视频逐帧处理后打包 zip 或直接播放）。
4. **轨迹分析**：上传 960fps 视频 → 选标定档/是否去畸变 → 在首帧上点选 4 个平面角点并输入
   实际宽高（mm）→ 点选钢球初始位置/半径 → 分析 → 显示：轨迹图、速度曲线、方向判定、
   误差-帧数 U 型曲线、CSV 下载、叠加预览图。

## HTTP API

### 0. 通用
- `GET /api/health` → `{"ok": true, "opencv": "4.x", "version": "1.0"}`
- `GET /` → `webapp/index.html`（静态文件同源）

### 1. 标定（calib）
- `POST /api/calib/detect` — body: 原始图片字节（Content-Type: image/*），query: `cols=9&rows=6`
  → `{"ok":true,"found":true,"corners":[[x,y],...],"cols":9,"rows":6,"image_size":[w,h],"preview":"data:image/jpeg;base64,..."}`
  （`corners` 按行优先排列；`preview` 为画出角点的缩略图，最长边 ≤900px）
- `POST /api/calib/run` — body JSON：
  ```json
  {"cols":9,"rows":6,"square_mm":25,"images":[{"name":"1.jpg","data_base64":"..."}]}
  ```
  → `{"ok":true,"calibration":{"id":"cal_...","name":"","K":[[fx,0,cx],[0,fy,cy],[0,0,1]],
  "dist":[k1,k2,p1,p2,k3],"rms":0.23,"image_size":[w,h],"found":8,"total":10,
  "per_image":[{"index":0,"found":true,"error":0.19}],"square_mm":25,"cols":9,"rows":6}}`
  失败时 `ok:false, error` 说明哪一步失败（图片太少/检测不到角点等）。
- `GET /api/calib/list` → `{"ok":true,"calibrations":[{...同上不含 per_image...}]}`
- `POST /api/calib/save` — body `{"calibration":{...}}` → 落盘到 `data/calibrations/<id>.json`，返回 `{"ok":true,"id":"..."}`
- `DELETE /api/calib/<id>` → `{"ok":true}`
- `POST /api/calib/undistort` — body: 原始图片字节，query `calib_id=cal_xxx&alpha=0`
  → 返回 `image/png` 字节（去畸变图）。

**分辨率自适应（v1.1 起）**：若图片/视频宽高与标定档的 `image_size` 不一致，服务端按比例缩放
`K` 的 `fx/fy/cx/cy`（`dist` 不变：畸变系数作用于归一化坐标，与分辨率无关），再执行去畸变；
`/api/analyze` 会在 `notes` 里写明本次缩放。该假设只对「同一镜头焦距、画面未裁切」成立——
手机 960fps 若采用裁切画幅，必须用同一慢动作模式拍棋盘格重新标定。

### 2. 视频探测 / 抽帧（server）
- `POST /api/video/probe` — body: 原始视频字节（Content-Type: video/mp4），header `X-Filename: a.mp4`
  → `{"ok":true,"video_id":"vid_...","width":1920,"height":1080,"fps":960.0,
  "fps_reported":240.0,"frames":512,"duration_s":2.13,
  "frame0":"data:image/jpeg;base64,...","name":"a.mp4"}`
  （`fps_reported` 为容器元数据，手机慢动作常写 30/240；前端可让用户覆盖真实帧率，默认优先 reported>30 的值，
  解析不到时回退 960。`frame0` 为第一帧缩略图，最长边 ≤1100px。）
- `GET /api/video/frame?video_id=vid_...&frame=0` → `image/jpeg`（原始帧，最长边 ≤1100px）
- `GET /api/video/frame?video_id=...&frame=0&undistort=1&calib_id=cal_...` → 去畸变后的帧

### 3. 轨迹分析（server 编排 video + tracking + analysis）
- `POST /api/analyze` — body JSON：
  ```json
  {"video_id":"vid_...","calib_id":"cal_xxx","undistort":true,"fps":960,
   "frame_start":0,"frame_end":0,
   "plane":{"points":[[x1,y1],[x2,y2],[x3,y3],[x4,y4]],"width_mm":210,"height_mm":148},
   "ball":{"x":960,"y":540,"r":18,"mode":"auto"},
   "n_max":30,"horizon":10,"target_ring_mm":0}
  ```
  `plane.points` 为视频原始像素坐标中的四角（顺序 TL,TR,BR,BL）；`ball.r` 像素半径；
  `mode`: `auto|dark|bright`。`frame_end=0` 表示到最后一帧。
  → `{"ok":true,"job_id":"job_...","fps":960,"frame_start":0,"frame_end":511,
      "plane":{"H":[[...]x3],"mm_per_px":0.13,"rect_size":[900,640]},
      "trajectory":[{"frame":0,"t_ms":0.0,"x_px":... ,"y_px":...,"x_mm":...,"y_mm":...,"score":0.9}],
      "states":[{"frame":0,"t_ms":0,"x_mm":...,"y_mm":...,"vx_mm_s":...,"vy_mm_s":...,
                 "ax_mm_s2":...,"ay_mm_s2":...,"speed_mm_s":...,"method":"diff"}],
      "direction":{"segments":[{"start_s":0.0,"end_s":0.2,"label":"co_rotating","mean_speed_mm_s":...}],
                   "coverage":{"co_rotating":0.8,"counter_rotating":0.15,"stick_slip":0.05}},
      "u_curve":[{"N":2,"method":"diff","err_mm":1.2,"err_at_s":0.01}, ...],
      "best_n":{"N":6,"err_mm":0.45},
      "csv_url":"/api/jobs/job_.../trajectory.csv",
      "overlay_url":"/api/jobs/job_.../overlay.zip",
      "preview_frames":["data:image/jpeg;base64,...", ...],
      "notes":["..."]}`
- `GET /api/jobs/<job_id>/trajectory.csv` → text/csv（列：frame,t_ms,x_px,y_px,x_mm,y_mm,vx,vy,ax,ay,speed）
- `GET /api/jobs/<job_id>/overlay.zip` → 抽取的叠加预览帧（每 10 帧一张，画轨迹与球心）

### 4. 实时摄像头 MJPEG 代理（可选，手机 IP Webcam 用户）
- `GET /api/proxy/mjpeg?url=http://192.168.x.x:8080/video` → 代理 MJPEG 流（带 CORS，仅 GET）。
  前端也可以直接使用 `getUserMedia`（DroidCam/Iriun 虚拟摄像头），两种方式都保留。

## 数学约定

- 相机模型：OpenCV 针孔 + 径向/切向畸变 `k1,k2,p1,p2,k3`；`calibrateCamera` 默认 `flags=0`。
- 平面定标：`plane.points` 四角与 `width_mm×height_mm` 对应，服务端求 `H`（px→mm 平面），
  所有轨迹同时输出原始像素与毫米坐标；`mm_per_px = sqrt(A_px / (width_mm*height_mm))` 的倒数（示意）。
- 状态估计三种方法（analysis 模块）：
  - `diff`：式(6)(7) 两点/三点差分；
  - `poly2`：局部最小二乘二次多项式（窗口 N 帧，式 8 外推）；
  - `kalman`：常加速度模型（状态 [x,y,vx,vy,ax,ay]，过程噪声 q、观测噪声 r 可调）。
- U 型曲线：对 N ∈ [2, n_max]，只用前 N 帧估计 t=N 时刻状态，外推 horizon 帧后与真值比较，
  误差取欧氏距离（mm）；同时给出「到位时刻误差」与处理时延估计。
- 方向判定：以转盘转速 ω（rpm，前端可输入，默认从平面中心与轨迹角速度估计）区分
  `co_rotating / counter_rotating / stick_slip`（速度 < 阈值且加速度抖动大）。
  若未给 ω，则按轨迹相对圆心的角速度符号输出 `ccw/cw` 并标注 `relative`。

## 前端 JS 去畸变参考实现（实时预览用）

```js
// K: 3x3 row-major, dist: [k1,k2,p1,p2,k3]
function makeUndistortMap(w, h, K, dist) {
  const {fx, fy, cx, cy} = K; // 由 3x3 取
  const map = new Float32Array(w*h*2);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    let x = (u - cx)/fx, y = (v - cy)/fy;
    let r2 = x*x + y*y, r4 = r2*r2, r6 = r4*r2;
    const radial = 1 + k1*r2 + k2*r4 + k3*r6;
    const xd = x*radial + 2*p1*x*y + p2*(r2 + 2*x*x);
    const yd = y*radial + p1*(r2 + 2*y*y) + 2*p2*x*y;
    map[(v*w+u)*2]   = xd*fx + cx;  // 源像素坐标
    map[(v*w+u)*2+1] = yd*fy + cy;
  }
  return map;
}
// 每帧：对目标 canvas 每个像素做双线性采样（越界置黑），用 requestAnimationFrame 驱动
```

## Python 模块函数签名（必须一致）

`lenslab/calibration.py`：
```python
import numpy as np

def find_corners(gray: np.ndarray, cols: int, rows: int) -> tuple[bool, np.ndarray | None]
    # cols,rows 为内角点数；返回 (found, corners Nx2 float32) 并按行优先排列；内部做 cornerSubPix

def auto_grid_candidates(gray: np.ndarray) -> list[tuple[int, int]]
    # 猜测棋盘内角点数，按可能性排序（用于 UI 自动识别，如 [(9,6),(8,5),(6,4)]）

def calibrate(images: list[np.ndarray], cols: int, rows: int, square_mm: float) -> dict
    # 返回 API 中 calibration 对象（不含 id；server 补 id/name）：
    # {"K":[[..]x3],"dist":[k1,k2,p1,p2,k3],"rms":float,"image_size":[w,h],
    #  "found":int,"total":int,"per_image":[{"index":i,"found":bool,"error":float}],
    #  "square_mm":float,"cols":int,"rows":int}
    # 检测不到足够图片时 raise ValueError("...")

def undistort_image(img_bgr: np.ndarray, K, dist, alpha: float = 0.0) -> tuple[np.ndarray, np.ndarray]
    # 返回 (去畸变图, new_K)

def undistort_points(pts_px: np.ndarray, K, dist) -> np.ndarray  # pts Nx2 -> Nx2

def homography_px_to_mm(points4: np.ndarray, width_mm: float, height_mm: float) -> np.ndarray
    # points4 顺序 TL,TR,BR,BL -> 3x3 H: 像素 -> 毫米

def rectified_frame(img_bgr: np.ndarray, points4, width_mm, height_mm,
                    mm_per_pixel: float = 4.0) -> tuple[np.ndarray, np.ndarray]
    # 透视校正到正视图，输出图尺寸 (width_mm*mm_per_pixel, height_mm*mm_per_pixel)；
    # 返回 (校正图, H_px_to_rect)
```

`lenslab/tracking.py`：
```python
def detect_ball(frame_bgr: np.ndarray, prev_xy: tuple[float, float] | None,
                radius: float, mode: str = "auto",
                search_radius: float = 60.0) -> dict
    # 返回 {"found":bool,"x":float,"y":float,"score":float}；亚像素精度；
    # mode: auto/dark/bright；prev_xy 给定时只在附近搜索，否则全图找
```

`lenslab/analysis.py`：
```python
def trajectory_rows(points_mm: list[list[float]], fps: float) -> list[dict]
    # [{"frame":i,"t_ms":i/fps*1000,"x_mm":...,"y_mm":...}, ...]

def states_from_trajectory(points_mm, fps, method: str = "diff",
                           window: int = 5) -> list[dict]
    # 每帧 {"frame","t_ms","x_mm","y_mm","vx_mm_s","vy_mm_s","ax_mm_s2","ay_mm_s2",
    #       "speed_mm_s","method"}；method in diff/poly2/kalman

def predict_from_first_n(points_mm, fps, n: int, horizon: int, method: str) -> dict
    # 用前 n 帧估计 t_n 时刻状态，外推到 t_{n+horizon} 帧位置；
    # 返回 {"err_mm":float,"pred":[x,y],"truth":[x,y],"method":str}

def u_curve(points_mm, fps, n_max: int = 30, horizon: int = 10,
            methods=("diff","poly2","kalman")) -> list[dict]
    # 返回 [{"N":int,"method":str,"err_mm":float}, ...]（N 从 2 到 min(n_max, 帧数-horizon-1)）

def classify_direction(points_mm, fps, omega_rpm: float | None = None,
                       center_mm: list[float] | None = None,
                       v_stick_mm_s: float = 2.0) -> dict
    # 返回 {"segments":[{"start_s","end_s","label"}],
    #       "coverage":{"co_rotating":..,"counter_rotating":..,"stick_slip":..,"relative_cw":..,"relative_ccw":..},
    #       "relative":bool,"omega_rpm":...}
    # 未给 omega_rpm 时 label 用 relative_cw/relative_ccw；给了则用 co_rotating/counter_rotating/stick_slip

def write_csv(path: str, rows: list[dict]) -> None
```

`lenslab/video.py`（Lead）：
```python
def probe_video(path) -> dict          # {"width","height","fps_reported","frames"}
def iter_frames(path, start=0, end=None) -> Iterator[np.ndarray]
def extract_frame(path, index) -> np.ndarray
```

## 验收（Lead 最终测试）

1. `tests/` 全绿：标定合成图恢复 K 误差 <2%，去畸变后直线度改善；跟踪合成轨迹误差 <0.3px；
   U 型曲线在无噪声时为单调/在加噪时出现最小值。
2. 用 `calib_data/checkerboard_reference.jpg` 冒烟：`/api/calib/detect` 能检测到角点。
3. 用合成视频跑通 `/api/analyze`，CSV 可下载，方向判定与真值一致。
4. `Invoke-WebRequest http://127.0.0.1:8765/` 返回 200 且包含页面标题。
