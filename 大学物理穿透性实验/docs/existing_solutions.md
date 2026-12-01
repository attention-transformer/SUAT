# LensLab 现成方案调研（Existing Solutions）

> 调研时间：2026-11-12。方法：`web_search` 多 query 并行 + `web_fetch` 实际打开页面核验。
> **本机网络对部分域名不可达**（github.com、docs.opencv.org、mathworks.com、physlets.org 等），下表逐条标注实测状态；标 ✅ 的是本次真正返回 200 且有正文的链接，标 ❌ 的不要当成可用链接引用。

---

## 0. 一句话结论

**没有任何一个现成网站或软件能一条龙完成**「手机广角/鱼眼去畸变 + 棋盘格标定 + 960fps 钢球亚像素跟踪 + 前 N 帧反推 + 常加速度外推 + U 型误差曲线定 N* + 同向/反向/粘滑判定 + 捕获闭环」。

**最接近的是 [Kinovea](https://www.kinovea.org/)**（免费、有镜头畸变标定、半自动轨迹、CSV 导出、支持慢动作时间标定），但它**不去畸变图像本身、不做少帧预测、没有 U 型曲线和触发闭环**。

因此结论是：**LensLab 自研预测链路不可替代；现成工具的正确用法是「标定交叉校验 + 跟踪抽样复核 + 答辩演示」。**

---

## 1. 评测口径

| 维度 | 判定标准 |
|---|---|
| 畸变模型 | 是否支持 OpenCV 针孔 `K + [k1,k2,p1,p2,k3]` 或鱼眼/等距模型 |
| 棋盘格 | 能否吃 10×7 方格棋盘格（或等价标定图案）完成标定 |
| 960fps | 只要求**能导入手机拍好的 960fps 文件**；不要求实时采集（手机先拍、后导入） |
| 轨迹 | 能否输出逐帧球心坐标 / 轨迹数据 |
| 预测 | 是否有少帧反推、外推、误差-帧数曲线、方向判定 |
| 成本/可得性 | 免费与否、本机能否访问、是否 Windows 可用 |

---

## 2. 逐项评估

### 2.1 OpenCV 标定模块与官方示例（开源库）

- **名称**：OpenCV `calib3d`（`calibrateCamera` / `fisheye::calibrate` / `undistort` / `findChessboardCorners`）
- **URL**：✅ [方形棋盘格标定教程（OpenCV 4.11 中文镜像）](https://docs.opencv.tw/4.11.0/dc/d43/tutorial_camera_calibration_square_chess.html)、✅ [fisheye 模块文档](https://docs.opencv.tw/4.11.0/db/d58/group__calib3d__fisheye.html)
  （官方 `docs.opencv.org` 本机 **403** ❌，故用可访问的 4.11 镜像；两份内容一致）
- **形态**：开源库 + 教程代码（C++/Python），无 GUI
- **畸变 + 棋盘格**：✅ 针孔 5 参数与鱼眼 4 参数（θd = θ(1+k1θ²+k2θ⁴+k3θ⁶+k4θ⁸)）都支持；`cornerSubPix` 亚像素
- **960fps**：❌ 本身不读视频；需自己 `VideoCapture` 抽帧，手机慢动作的 HEVC 帧率元数据常错，必须手动指定 fps
- **免费**：✅ Apache-2.0
- **局限**：无界面、无跟踪、无预测；鱼眼 vs 针孔模型要自己试；边缘必须有棋盘格覆盖
- **对 LensLab**：**这就是后端 `calibration.py` 的底层**，不是竞品，是依赖

### 2.2 自写 Python/OpenCV 脚本

- **名称**：各类「chessboard → K/dist → undistort」脚本（GitHub 上一抓一大把，但本机 **github.com 全域不可达**，无法给出可点击的可用仓库）
- **URL**：以 2.1 的官方教程为准 ✅
- **形态**：开源脚本
- **畸变 + 棋盘格**：✅（取决于脚本质量）
- **960fps**：⚠️ 需自己处理帧率元数据
- **免费**：✅
- **局限**：只到「出 K/dist」为止，**没有跟踪与预测**；质量参差
- **对 LensLab**：LensLab 本身就是「这类脚本 + Web 界面 + 预测层」的产品化

### 2.3 MATLAB Camera Calibrator

- **名称**：MATLAB Camera Calibrator App（Computer Vision Toolbox）
- **URL**：❌ [官方文档页](https://www.mathworks.com/help/vision/ug/camera-calibration.html) —— 本机实测 **HTTP 403**（Akamai 拦截），页面存在但本次**无法验证内容**
- **形态**：商业桌面 App（MATLAB 生态）
- **畸变 + 棋盘格**：✅ 棋盘格/圆点；单相机、立体；鱼眼另有 `fisheyeCalibrator` App
- **960fps**：❌ 能 `VideoReader` 读，但无跟踪/预测，需另写脚本
- **免费**：❌（MATLAB + Computer Vision Toolbox 授权）
- **局限**：收费、无预测、无法批量跑实验；本机不可验证
- **对 LensLab**：仅作**标定结果对照**（同一批图算 RMS 与 K，比 OpenCV 是否偏）

### 2.4 Camera Calibration Toolbox for Matlab（Caltech / Bouguet）

- **名称**：Camera Calibration Toolbox for Matlab（Jean-Yves Bouguet）
- **URL**：✅ [原主页](https://www.vision.caltech.edu/bouguetj/calib_doc/) —— 实测 200，但内容已变成「**本页已归档**」提示
- **形态**：开源 MATLAB 工具箱（2000 年代）
- **畸变 + 棋盘格**：✅ 针孔 + 径向/切向畸变；鱼眼 ❌
- **960fps**：❌
- **免费**：✅
- **局限**：**已停止维护并归档**，只跑得动旧版 MATLAB；无跟踪/预测
- **对 LensLab**：不推荐，只作为「经典方法出处」引用（与 Brown & Cox 2009 综述同一时期）

### 2.5 Kalibr

- **名称**：Kalibr（ETH Zurich ASL）
- **URL**：❌ [github.com/ethz-asl/kalibr](https://github.com/ethz-asl/kalibr) —— 本机 **fetch failed（域名不可达）**，无法验证
- **形态**：开源命令行工具（ROS 生态）
- **畸变 + 棋盘格**：✅ 多相机 + IMU 联合标定，支持 pinhole / omni-radtan / equidistant，棋盘格与 AprilTag
- **960fps**：❌ 处理的是图像序列/rosbag，无轨迹预测
- **免费**：✅
- **局限**：ROS 依赖、Windows 原生支持差、无 GUI、无预测；本机不可达
- **对 LensLab**：若以后要多机位 + IMU 才考虑；单手机标定没必要

### 2.6 COLMAP

- **名称**：COLMAP（Structure-from-Motion / MVS）
- **URL**：✅ [https://colmap.github.io/](https://colmap.github.io/)（实测版本 4.3.0.dev）
- **形态**：免费开源（BSD），GUI + CLI
- **畸变 + 棋盘格**：⚠️ 能估相机内参，但用的是**多视角自然照片**的 SfM，不是棋盘格标定；相机模型含 SIMPLE_RADIAL / OPENCV / FISHEYE 等
- **960fps**：❌ 完全不处理视频时序
- **免费**：✅
- **局限**：重、慢、配置繁琐；内参与棋盘格标定不同源，不能替代；对「俯拍平面 + 静止相机」是杀鸡用牛刀
- **对 LensLab**：不用

### 2.7 Agisoft Metashape / Agisoft Lens

- **名称**：Agisoft Metashape（原 PhotoScan）
- **URL**：✅ [https://www.agisoft.com/](https://www.agisoft.com/)
- **形态**：商业摄影测量软件（Standard / Pro）
- **畸变 + 棋盘格**：⚠️ 摄影测量内参估计；不是棋盘格标定流程
- **960fps**：❌
- **免费**：❌
- **局限**：贵、重、面向三维重建
- **Agisoft Lens**：曾有免费独立镜头标定工具，但 **已被 Agisoft 停止独立发布**（Kinovea 手册明确写了 "no longer published by Agisoft"），**不要再把它当可用方案**；Kinovea 仍保留其 XML 导入通道

### 2.8 Tracker（Open Source Physics）

- **名称**：Tracker Video Analysis and Modeling Tool 6.3.5
- **URL**：✅ [ComPADRE 详情页（含 Win/Mac/Linux 安装包）](https://www.compadre.org/osp/items/detail.cfm?ID=7365)；主页 `https://opensourcephysics.github.io/tracker-website/` 属 github.io，**本机不可达**
- **形态**：免费开源桌面（GPLv3，Java + Xuggle），跨平台
- **畸变 + 棋盘格**：⚠️ 有标定棒/透视/坐标变换，但**没有镜头畸变模型**（不能去鱼眼）
- **960fps**：✅ 能导入视频并手动设置帧率/步长（依赖 Xuggle 解码）
- **跟踪**：手动 + 内置 autotracker（半自动），可叠加动力学模型（dynamic model）做拟合
- **免费**：✅
- **局限**：无畸变校正（必须先有去畸变视频）；逐帧人工干预多；无少帧反推/U 型/闭环；数据导出靠 Data 视图复制
- **对 LensLab**：**最适合做「人工抽样复核」和答辩演示**（把 LensLab 导出的轨迹/预测叠加到视频上对比）

### 2.9 Kinovea ★ 最接近

- **名称**：Kinovea（2025.2）
- **URL**：✅ [官网](https://www.kinovea.org/)、✅ [功能页](https://www.kinovea.org/features.html)、✅ [手册首页](https://www.kinovea.org/help/en/index.html)、✅ [镜头畸变标定手册](https://www.kinovea.org/help/en/measurement/lensdistortion.html)、✅ [轨迹跟踪手册](https://www.kinovea.org/help/en/measurement/trajectory.html)
- **形态**：免费开源（GPL）桌面软件，Windows 安装包（无官方 Linux/macOS 版）
- **畸变 + 棋盘格**：✅ `Tools ▸ Camera calibration`：可手调 k1/k2 目视对齐、可用 **Distortion grid 手动打点**由程序解算 fx/fy/cx/cy/k1/k2/k3/p1/p2，也可导入 Agisoft Lens XML。**关键限制：图像本身不去畸变，只把坐标按畸变模型校正**（手册原文 "The images themselves are not rectified"）
- **960fps**：✅ 用 FFmpeg 读任意视频；慢动作可做**时间标定**（把时间尺度设成拍摄帧率），速度/加速度才能出真实单位
- **跟踪**：半自动（自动候选点 + 手动修正），可显示速度/加速度、可拟合旋转圆
- **免费**：✅
- **局限**：① 不导出/不重建去畸变视频（LensLab 需要图像域 remap，这点不能替代）② 半自动逐帧，960fps 长序列人力成本高 ③ **无少帧反推、无 U 型曲线、无方向判据、无触发闭环** ④ 无 Python API，只有命令行/复制数据
- **对 LensLab**：**最佳交叉校验工具**——用同一段视频比 K/dist、比球心坐标、比速度曲线；也可用于答辩现场演示「轨迹 + 速度」

### 2.10 ImageJ / Fiji + MTrackJ

- **名称**：Fiji（ImageJ 发行版）+ MTrackJ 插件
- **URL**：✅ [Fiji](https://imagej.net/software/fiji/)、✅ [MTrackJ 插件页](https://imagej.net/plugins/mtrackj)（更新站为 ImageScience）
- **形态**：免费开源（GPL）桌面，Java
- **畸变 + 棋盘格**：❌ MTrackJ 无标定；Fiji 需另装畸变校正插件，且不产出 OpenCV 参数
- **960fps**：⚠️ 需先转成图像序列（FFmpeg 抽帧）再导入
- **跟踪**：MTrackJ 为**手动 5D 跟踪**（逐帧点选），精度取决于人手
- **免费**：✅
- **局限**：全手动、无预测、无 GUI 工作流整合；只适合少量帧复核
- **对 LensLab**：用于「挑 10~20 帧人工点球心」作 ground truth，验证 LensLab 亚像元检测偏差

### 2.11 Photron PFV / PFA、TEMA（付费）

- **名称**：Photron FASTCAM Viewer (PFV)、Photron FASTCAM Analysis (PFA)；TEMA（Image Systems，Photron 渠道分销）
- **URL**：✅ [https://photron.com/](https://photron.com/)、✅ [PFV 软件页](https://photron.com/pfv/)、✅ [PFA 软件页](https://photron.com/pfa2/)；❌ `https://photron.com/tema/` 实测 **404**
- **形态**：商业桌面软件，通常与高速相机绑定/需授权
- **畸变 + 棋盘格**：⚠️ 有标定/跟踪模块，但面向其自家相机
- **960fps**：✅（本来就是干这个的）
- **免费**：❌
- **局限**：价格与授权门槛高；不对手机视频做「广角畸变 + 少帧预测」；TEMA 正确入口不在 photron.com/tema/
- **对 LensLab**：**买不起也不必要**；仅在写论文对比「专业高速摄影方案」时提一句

### 2.12 GoPro / DJI 官方畸变校正

- **名称**：GoPro Player / GoPro 社区「去鱼眼」方案；DJI Mimo 的畸变校正
- **URL**：✅ [GoPro 社区讨论（如何去掉视频鱼眼）](https://community.gopro.com/s/question/0D53b00008yyg0ICAQ/how-to-remove-fisheye-effect-from-videos?language=en_US)
- **形态**：厂商 App / 桌面软件
- **畸变 + 棋盘格**：⚠️ 只对**自家相机、固定镜头档位**做去鱼眼，不给参数、不吃棋盘格
- **960fps**：⚠️ 仅自家相机文件
- **免费**：✅（但绑定硬件）
- **局限**：**手机拍的 960fps 完全用不上**；不同焦段/裁切无法覆盖
- **对 LensLab**：只作「消费级去畸变长什么样」的参考，不能当标定工具

### 2.13 在线工具

| 名称 | URL | 形态 | 畸变+棋盘格 | 960fps | 免费 | 主要局限 |
|---|---|---|---|---|---|---|
| AutoCalib | ✅ [online-camera-calibration.com](https://online-camera-calibration.com/) | 在线网站 | ✅ 但**不需要棋盘格**：拍 4–30 张有纹理的平整表面，针孔或鱼眼模型，输出 JSON | ❌ | ✅ | 图片 10 分钟后删除；闭源；精度/可重复性不如棋盘格；无跟踪 |
| calibDB | ✅ [calibdb.net](https://www.calibdb.net/) | 在线服务 + 标定库（WebAssembly 浏览器内算） | ✅ 宣称约 2 分钟出内参 | ❌ | ✅ | 只给内参；无轨迹/预测；文档与导出格式需自行确认 |
| CalibON | ❌ `https://musabali314.github.io/CalibON/` **404** | 原为 GitHub 源码，无托管站 | — | ❌ | — | **实际不可用**（无网页、GitHub 本机也不可达） |
| camera-calibration.com | ❌ `https://www.camera-calibration.com/` **DNS 无法解析** | — | — | — | — | **站点已失效**，勿引用 |
| "OpenCV online" 类 | — | — | — | — | — | 没有稳定的官方在线标定站；不要用不明来源的网页工具 |

### 2.14 采集通道（不是标定工具）

DroidCam / Iriun / IP Webcam 只解决「手机画面进电脑」，不解决畸变与预测。用法见 [experiment_adaptation.md](experiment_adaptation.md) §8。

---

## 3. 可达性核验表（本次实测）

| # | 候选 | URL | 状态 |
|---|---|---|---|
| 1 | Kinovea 官网 | [kinovea.org](https://www.kinovea.org/) | ✅ 200 |
| 2 | Kinovea 畸变标定手册 | [lensdistortion.html](https://www.kinovea.org/help/en/measurement/lensdistortion.html) | ✅ 200 |
| 3 | Kinovea 轨迹手册 | [trajectory.html](https://www.kinovea.org/help/en/measurement/trajectory.html) | ✅ 200 |
| 4 | Tracker（ComPADRE） | [ID=7365](https://www.compadre.org/osp/items/detail.cfm?ID=7365) | ✅ 200 |
| 5 | OpenCV 标定教程（镜像） | [tutorial_camera_calibration_square_chess](https://docs.opencv.tw/4.11.0/dc/d43/tutorial_camera_calibration_square_chess.html) | ✅ 200 |
| 6 | OpenCV fisheye 文档（镜像） | [group__calib3d__fisheye](https://docs.opencv.tw/4.11.0/db/d58/group__calib3d__fisheye.html) | ✅ 200 |
| 7 | COLMAP | [colmap.github.io](https://colmap.github.io/) | ✅ 200 |
| 8 | Agisoft Metashape | [agisoft.com](https://www.agisoft.com/) | ✅ 200 |
| 9 | Photron PFV | [photron.com/pfv](https://photron.com/pfv/) | ✅ 200 |
| 10 | AutoCalib | [online-camera-calibration.com](https://online-camera-calibration.com/) | ✅ 200 |
| 11 | calibDB | [calibdb.net](https://www.calibdb.net/) | ✅ 200 |
| 12 | Fiji | [imagej.net/software/fiji](https://imagej.net/software/fiji/) | ✅ 200 |
| 13 | MTrackJ | [imagej.net/plugins/mtrackj](https://imagej.net/plugins/mtrackj) | ✅ 200 |
| 14 | Caltech 工具箱（已归档页） | [calib_doc](https://www.vision.caltech.edu/bouguetj/calib_doc/) | ✅ 200（内容为归档提示） |
| 15 | GoPro 社区去鱼眼帖 | [community.gopro.com 讨论](https://community.gopro.com/s/question/0D53b00008yyg0ICAQ/how-to-remove-fisheye-effect-from-videos?language=en_US) | ✅ 200 |
| 16 | OpenCV 官方文档站 | [docs.opencv.org](https://docs.opencv.org/) | ❌ 403（本机） |
| 17 | MATLAB Camera Calibrator | [mathworks 文档](https://www.mathworks.com/help/vision/ug/camera-calibration.html) | ❌ 403（本机） |
| 18 | Kalibr | [github.com/ethz-asl/kalibr](https://github.com/ethz-asl/kalibr) | ❌ fetch failed（域不可达） |
| 19 | Tracker 主页 | [tracker-website](https://opensourcephysics.github.io/tracker-website/) | ❌ 不可达（github.io） |
| 20 | CalibON | [CalibON](https://musabali314.github.io/CalibON/) | ❌ 404 |
| 21 | camera-calibration.com | [camera-calibration.com](https://www.camera-calibration.com/) | ❌ DNS 解析失败 |
| 22 | Photron TEMA | [photron.com/tema](https://photron.com/tema/) | ❌ 404 |
| 23 | ImageJ 旧站 | [imagej.nih.gov/ij](https://imagej.nih.gov/ij/) | ❌ 404（已迁至 imagej.net） |

---

## 4. 功能对比表

| 工具 | 形态 | 免费 | 棋盘格标定 | 鱼眼/广角模型 | 处理 960fps 文件 | 轨迹跟踪 | 少帧预测/U 型 | 导出 CSV | 本机可用 |
|---|---|---|---|---|---|---|---|---|---|
| **LensLab（自研）** | Web 工具 | ✅ | ✅ | ✅ 针孔+fisheye | ✅ | ✅ 自动 | ✅ | ✅ | ✅ |
| Kinovea | 桌面 | ✅ | ⚠️ 手动打点 | ✅ 畸变系数 | ✅ | ⚠️ 半自动 | ❌ | ✅ | ✅ |
| Tracker | 桌面 | ✅ | ⚠️ 标定棒/透视 | ❌ | ✅ | ⚠️ 半自动 | ❌ | ⚠️ 复制 | ✅ |
| OpenCV 库 | 代码 | ✅ | ✅ | ✅ | ⚠️ 自写 | ❌ | ❌ | ❌ | ✅ |
| MATLAB Calibrator | 商业 App | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ 403 |
| Caltech 工具箱 | MATLAB | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | 归档 |
| Kalibr | CLI/ROS | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| COLMAP | 桌面/CLI | ✅ | ⚠️ SfM 内参 | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ |
| Metashape | 商业 | ❌ | ⚠️ 摄影测量 | ✅ | ❌ | ❌ | ❌ | ❌ | 部分 |
| Fiji + MTrackJ | 桌面 | ✅ | ❌ | ❌ | ⚠️ 抽帧 | ⚠️ 全手动 | ❌ | ⚠️ | ✅ |
| Photron PFV/PFA | 商业 | ❌ | ⚠️ | ⚠️ | ✅ | ✅ | ❌ | ✅ | 需授权 |
| AutoCalib | 在线 | ✅ | ❌ 无需棋盘格 | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ |
| calibDB | 在线 | ✅ | ✅ | ⚠️ | ❌ | ❌ | ❌ | ❌ | ✅ |
| GoPro/DJI 校正 | 厂商 App | ✅ | ❌ | ⚠️ 固定档位 | ❌ | ❌ | ❌ | ❌ | 不适用 |

> 说明：「✅」= 原生支持；「⚠️」= 部分/需变通；「❌」= 不支持。

---

## 5. 结论：哪些能替代、哪些只能互补、为什么不直接用

### 5.1 能直接替代 LensLab 的吗？

**没有。** 没有任何候选同时具备：① 图像域去畸变输出、② 自动亚像素球心、③ 前 N 帧反推 + 外推、④ 误差-帧数 U 型曲线与 N*、⑤ 方向判定、⑥ 预测-触发闭环。

最接近的 **Kinovea 只能替代「标定系数的独立核算 + 轨迹/速度的独立复核 + CSV 对照」**，而且它 **不导出 rectified 视频**，所以连 Tab3（视频去畸变）都替代不了。

### 5.2 只能互补（推荐组合，按优先级）

1. **Kinovea** —— 同一段 960fps 视频，用它做时间标定 + 半自动跟踪，导 CSV，与 LensLab 的 `trajectory.csv` 逐帧比 x/y/速度；再用它的镜头标定解一组 k1..p2 与 LensLab 的 `K/dist` 对照。**这是最有价值的一步**，能直接支撑报告里「标定与跟踪可信」。
2. **Fiji + MTrackJ** —— 抽 10~20 帧人工点球心，作为球心检测的 ground truth，量 LensLab 的亚像素偏差（目标 < 0.2 px）。
3. **AutoCalib / calibDB** —— 只用手机随手拍几张平整纹理，快速拿一组内参做 sanity check；**不要**用它的结果替代棋盘格标定（精度与模型都不同源）。
4. **Tracker** —— 答辩演示：把轨迹和常加速度外推曲线叠加到视频上，动态模型可现场展示「预测 vs 实测」。
5. **DroidCam / Iriun / IP Webcam** —— 采集通道，供 Tab1 实时预览与现场标定，详见实验适配文档 §8。

### 5.3 为什么不能直接拿现成工具做主线

1. **图像域去畸变缺失**：Kinovea 只校正坐标（手册明说图像不 rectified）；Tracker/Fiji 根本没有畸变模型。而 LensLab 需要在去畸变后的画面上做跟踪与叠加预览。
2. **手机 960fps 的帧率元数据是坏的**：容器常写成 30/240 fps，必须手动覆盖；多数工具没有这个入口，速度/加速度会整体错倍数。
3. **少帧反推与 U 型曲线是本题的核心创新点**：现成工具全是「先有完整轨迹再分析」，没有「只用前 N 帧预测后 10 帧」的接口，更没有 N* 的自动扫描。
4. **闭环捕获需要毫秒级触发**：Photo/TEMA 级别的方案要绑定专用高速相机与授权，手机方案必须自研轻量管线。
5. **可得性**：MATLAB/Kalibr/COLMAP 要么收费、要么本机不可达、要么配置成本远超收益；失效站点（camera-calibration.com、CalibON）不能写进方案。

### 5.4 给 LensLab 的 3 条落地建议

1. Tab1 标定完成后，把 `K/dist` 导出成 **OpenCV YAML**，同时在文档里给出「用 Kinovea 手工解一遍」的对照步骤——评审最认这种双工具交叉验证。
2. Tab4 的 `trajectory.csv` 增加一列 `source`（`lenslab` / `kinovea` / `manual`），方便把三种来源拼进同一张误差表。
3. 在 `docs/` 里保留本文件的「可达性核验表」，答辩时直接说明「为什么不直接用 Kinovea」——这比声称「没有现成方案」更有说服力。
