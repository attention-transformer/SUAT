# LensLab · 手机镜头畸变校正与少帧轨迹分析

> 面向 IYPT 2027 第 16 题「Magnetic Carousel（磁转盘）」与大学物理「穿透性实验」的本地网页工具：
> 手机拍 240/960 fps 实验视频 → 棋盘格标定去畸变 → 亚像素钢球跟踪 → 速度/加速度反演 →
> 少帧预测误差 U 型曲线 → 方向判定（同向/反向/粘滑）→ 导出 CSV 与标注帧。
>
> 纯离线运行：Python 标准库 HTTP 服务 + OpenCV（后端）+ 原生 JavaScript（前端），
> 无 CDN、无框架、无第三方云服务；数据全部留在本机。

![轨迹分析页](docs/screenshots/04-analysis.png)

---

## 1. 这个项目是做什么用的（用途说明）

**要解决的问题**：用手机拍高速/慢动作视频做物理实验时，会碰到三个坑——

1. **手机镜头有畸变**：画面边缘的直线会弯曲、格子大小不一，用像素直接算距离会引入几个百分点的系统误差；
2. **帧率不可靠**：手机标称 960 fps，但视频容器里常写成 30/240 fps，甚至用插值伪造帧；
3. **少帧反演噪声大**：用少量帧做二阶差分求加速度会放大噪声（约 √6σ/Δt²），不能用「帧越多越好」的直觉。

**LensLab 把这些步骤串成一条流水线**：

| 步骤 | 做什么 | 对应页签 |
|---|---|---|
| ① 标定 | 用手机拍摄的棋盘格（本仓库示例为 10×7 方格 / 9×6 内角点）求解镜头内参 K 与畸变系数 dist，支持多姿态、多张图、分辨率自适应 | ① 标定台 |
| ② 去畸变 | 图片/视频帧去畸变；也可以浏览器内纯 JS 实时预览（标定参数变化即时可见） | ② 实时去畸变 / ③ 视频·图片去畸变 |
| ③ 定标 | 在平板画面点 4 个角点并输入真实宽高（mm）→ 像素坐标转毫米坐标 | ④ 轨迹分析 |
| ④ 跟踪 | 逐帧亚像素定位钢球球心（深色/亮色/自动；ROI 窄搜索；圆拟合 + 亮度加权质心） | ④ 轨迹分析 |
| ⑤ 分析 | 差分 / 二次拟合 / 卡尔曼三种方法算 v、a；扫 N 得 U 型误差曲线并给最少可靠帧数 N*；按速度比判方向 | ④ 轨迹分析 |
| ⑥ 导出 | `trajectory.csv`、`overlay.zip`（轨迹标注帧）、预览帧、结果 JSON | ④ 轨迹分析 |

**它不是什么**：不是通用视频编辑软件，也不做「一条龙科研分析」；它只专注「标定 → 跟踪 → 少帧预测/方向」这一条实验链路，并把所有中间量（角点、K/dist、像素-毫米 H、逐帧坐标、误差曲线）暴露出来，方便写实验报告时引用与复核。

---

## 2. 快速开始（Windows）

```powershell
# 1) 建议用虚拟环境（Python 3.10+）
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -i https://mirrors.aliyun.com/pypi/simple/ -r requirements.txt

# 2) 启动本地服务（默认 http://127.0.0.1:8765）
.\.venv\Scripts\python.exe -m lenslab.server --host 127.0.0.1 --port 8765

# 或直接双击 run.bat
```

浏览器打开 <http://127.0.0.1:8765> 即可使用。想给同一 Wi-Fi 下的手机/同学访问，用
`share-lan.bat`（监听 0.0.0.0，并打印局域网地址）；想临时给外网发链接，用 `public.bat`
（cloudflared 临时隧道，链接每次重启都会变，注意不要公开敏感数据）。

### 手机当电脑摄像头

- **DroidCam**（<https://www.dev47apps.com/>）：手机装 App，电脑装客户端，网页里选择对应摄像头；
- **Iriun**（<https://iriun.com/>）：装好即用；
- **IP Webcam**（安卓）：手机开热点/同 Wi-Fi，网页「摄像头预览」里填 `http://<手机IP>:8080/video` 走 MJPEG 代理。

### 一次完整实验的操作顺序

1. 打印棋盘格贴在硬板上 → 用手机以 10–20 个不同俯仰/旋转姿态拍 10–20 张，覆盖画面四角；
2. 「① 标定台」上传这些图 → 自动识别角点 → 标定 → 保存标定档（命名如 `phonelens-25C`）；
3. 拍摄实验视频（三脚架俯拍、固定曝光、背景铺网格/标尺），把手机慢动作文件拷到电脑；
4. 「③ 视频/图片去畸变」上传视频，确认 fps（**960 fps 视频请手动改帧率**）与首帧；
5. 「④ 轨迹分析」点选平板四角（TL→TR→BR→BL）+ 球心 → 设球半径、分析帧范围、N 范围 → 开始分析；
6. 看轨迹/速度/加速度曲线、U 型曲线（找 N*）、方向判定；下载 `trajectory.csv` 与 `overlay.zip`。

---

## 3. 目录结构

```
大学物理穿透性实验/
├─ README.md                  ← 本文件（用途、上手、结构、算法）
├─ run.bat                    ← 启动本地服务并打开浏览器
├─ share-lan.bat              ← 局域网共享（别人同一 Wi-Fi 可访问）
├─ public.bat                 ← 公网临时链接（cloudflared，链接会变）
├─ requirements.txt           ← numpy + opencv-python-headless
├─ lenslab/                   ← 后端（每个文件头部都有中文模块说明）
│  ├─ __init__.py
│  ├─ calibration.py          ← 标定 / 去畸变 / 单应性 / 透视校正
│  ├─ tracking.py             ← 亚像素球心检测
│  ├─ analysis.py             ← 速度加速度/少帧外推/U 曲线/方向判定
│  ├─ video.py                ← 视频探测与逐帧读取
│  └─ server.py               ← HTTP 服务与全部 API（/api/...）
├─ webapp/                     ← 前端（单页，4 页签）
│  ├─ index.html
│  ├─ app.js                  ← 全部交互与 canvas 绘图（头部有分区说明）
│  └─ styles.css
├─ docs/
│  ├─ API.md                  ← 接口契约（前后端唯一约定，含字段与公式）
│  ├─ existing_solutions.md    ← 现有工具调研（为什么没有直接用现成软件）
│  ├─ experiment_adaptation.md ← 与磁转盘实验的适配清单
│  └─ screenshots/            ← 4 页签截图
├─ calib_data/
│  └─ checkerboard_reference.jpg  ← 示例标定板照片（手机实拍，9×6 内角点）
└─ tools/                     ← 一次性/验证脚本
   ├─ make_synthetic_video.py ← 生成 600 帧合成视频（含真值，用于自检）
   ├─ e2e_test.py             ← 端到端验收（起服务、跑 21 项检查）
   ├─ http_smoke.py           ← 对运行中服务做接口冒烟
   ├─ scale_check.py          ← 标定/视频分辨率不一致时的自适性检查
   ├─ extract_docx.py         ← 提取 docx 文本（实验开题报告）
   └─ analyze_board.py        ← 标定板图像的单应性/直线度检查
```

> 代码注释说明见 [docs/代码注释导读.md](docs/代码注释导读.md)（每个模块看什么、阅读顺序、注释约定）。

---

## 4. 关键算法与参数（写报告可直接引用）

### 4.1 标定

- 模型：针孔相机 + 径向/切向畸变 `dist = [k1, k2, p1, p2, k3]`；
- 求解：多视图张氏标定（`cv2.calibrateCamera`），棋盘格内角点 9×6、方格边长默认 25 mm；
- 质量：合成数据 RMS≈0.42 px，内参恢复误差 <2%；手机实拍图片单应性重投影 RMS≈0.64 px，边缘直线度误差从 0.96 px 降到 0.32 px（约 3 倍改善）。

### 4.2 球心跟踪

- 流程：ROI 窄搜索 → Otsu 阈值 + 形态学 → 轮廓面积先验 → 亮度加权质心 → Canny/Kasa 圆拟合亚像素修正；
- 评分：`score = 0.40·面积 + 0.35·边缘 + 0.25·对比度`，低于阈值判为未检出（可插值）；
- 精度：合成 640×480 白底黑球 60/60 命中，平均误差约 **0.008 px**（验收阈值 0.3 px）；本机 960 fps 模型下，0.1 px ≈ 0.027 mm。

### 4.3 少帧反演与 U 型曲线

- 三种方法：`diff`（中心差分，噪声放大 √6σ/Δt²）、`poly2`（局部二次拟合窗口求导）、`kalman`（常加速度模型，实测调参 `q=1.0e8 mm²/s⁵`、`r=0.20 mm`）；
- U 型曲线：横轴 N（参与拟合的帧数），纵轴为外推 10 帧后的位置误差；N 太小噪声大、N 太大模型失配，故呈 U 型，最低点即最少可靠帧数 N*；
- 本项目实测（240 fps、σ=0.3 mm、R=30 mm 圆轨迹）：`diff` 最小 12.18 mm@N=10，`poly2` 1.47 mm@N=14，`kalman` 1.27 mm@N=14；960 fps 实测视频上 poly2/kalman 的 N* 约 15 帧（粘滑工况）或 27–28 帧（平稳工况）。

### 4.4 方向判定

- 用盘转速 `omega_rpm`（正=画面逆时针）与球平均角速度比较，按速度比 `f = v_ball / v_disk` 分类：
  同向 `f≈+1`、粘滑 `f≈0–0.5`、反向 `f≈-0.3`（视具体装置参数而变）；
- 经验区间（本实验参数）：同向 5–35 r/min、粘滑 40–60 r/min、反向 65–300 r/min；
- 输出 5 键覆盖率（同向/反向/粘滑/相对同向/相对反向）+ 分段表；建议用升速/降速双向扫描检查滞回。

---

## 5. 接口一览（详见 [docs/API.md](docs/API.md)）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/health` | 服务/模块状态 |
| POST | `/api/calib/detect?cols=9&rows=6` | 单张图标定角点检测 |
| POST | `/api/calib/run` | 多图标定，返回 K/dist/rms |
| GET/POST/DELETE | `/api/calib/list`、`/api/calib/save`、`/api/calib/<id>` | 标定档管理 |
| POST | `/api/calib/undistort` | 图片去畸变（PNG） |
| POST | `/api/video/probe` | 上传视频、探测元信息、返回首帧 |
| GET | `/api/video/frame?video_id&frame[&undistort&calib_id]` | 取帧（JPEG） |
| POST | `/api/analyze` | 核心分析：跟踪 + 状态 + U 曲线 + 方向 |
| GET | `/api/jobs/<id>/trajectory.csv`、`overlay.zip`、`result.json` | 下载分析产物 |

---

## 6. 自检与验收

```powershell
# 合成视频 + 真值（首次使用可先跑这个熟悉流程）
.\.venv\Scripts\python.exe tools\make_synthetic_video.py
# 端到端验收：自己起一个测试服务（8877 端口），21 项检查全 PASS
.\.venv\Scripts\python.exe tools\e2e_test.py
```

端到端验收覆盖：静态页面、`/api/health`、真图角点检测（54 点）、合成标定内参恢复（<2%）、标定档增删查、去畸变输出、视频探测、取帧、分析（跟踪误差中位数 0.41 px、方向判定 96.8%、U 曲线 84 行、CSV 601 行）。

---

## 7. 已知边界与注意事项

- **960 fps 必须核对**：容器 fps 常写 30/240，分析前务必手动改 fps；否则速度/加速度/U 曲线横轴整体错位；
- **标定板要覆盖画面四角**：畸变在边缘最大，标定图应包含边缘区域（≥画面 1/3），并用 10–20 张不同姿态；
- **视差**：球心离板面几毫米（球半径）会造成约 1–2% 的尺度误差，重要结果建议用实测球半径修正或压低相机；
- **光照**：固定曝光/白平衡、避免频闪；深色球配浅背景、浅色球配深背景更稳；
- **网络安全**：`public.bat` 的临时公网链接**没有登录鉴权**，只应临时给信得过的同学用，用完关掉窗口；本工具不采集任何数据上传，全部本地处理；
- 本仓库为课程/实验用途，界面与接口后续可能按实验需求调整。

---

## 8. 相关文档与调研

- 现有工具调研：[docs/existing_solutions.md](docs/existing_solutions.md)（结论：无一条龙现成工具；最接近 Tracker/Kinovea，但少帧 U 曲线与方向判定仍需自写）；
- 与磁转盘实验的适配：[docs/experiment_adaptation.md](docs/experiment_adaptation.md)；
- 代码注释导读：[docs/代码注释导读.md](docs/代码注释导读.md)。
