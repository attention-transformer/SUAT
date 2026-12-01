# LensLab × IYPT 2027「Magnetic carousel」实验适配

> 对应赛题：IYPT 2027 Problem 16 *Magnetic carousel*（[官方题目页](https://iypt.org/iypt-2027-problems/)）
> 对应开题报告：`docs/experiment_proposal.txt`（装置、三问、H1–H3、评价指标、六级技术路线）
> 对应工具契约：`docs/API.md`（http://127.0.0.1:8765，四个 Tab）
> 本文把报告的**每一条实验需求**翻译成「实验里怎么做 → 工具里点哪里/传什么 → 会踩什么坑」。

---

## 0. 总览：六级技术路线 ↔ LensLab 四个 Tab

| 报告中的阶段 | 实验动作 | LensLab 落点 | 产物 |
|---|---|---|---|
| ① 搭建与像素标定 | 装转盘、磁铁、亚克力板、钢球、标尺、LED | **Tab 1 相机标定**（+ Tab 2 实时检查） | `K`、`dist`、RMS、标定档 `calib_id` |
| ② 拍摄 | 手机 240/960fps 俯拍，三脚架，背景网格 | 手机本地录制 → **Tab 4 上传视频** | `video_id`、帧数、fps |
| ③ 逐帧提取 | 球心亚像素定位 | **Tab 4** 选球初始位置/半径/mode → `/api/analyze` | `trajectory.csv` |
| ④ 前 N 帧反演 | 差分/二次多项式/卡尔曼 → 常加速度 | Tab 4 的 `n_max`、`method`（diff/poly2/kalman） | `states`、`best_n` |
| ⑤ 外推与方向判定 | 预测后 10 帧 + 同向/反向/粘滑 | Tab 4 的 `horizon`、`omega_rpm`、`target_ring_mm` | `u_curve`、`direction` |
| ⑥ 对比验证与参数扫描 | 误差-帧数、ωc、成功率 | 重复 ③–⑤，导出 CSV 汇总 | 报告图表 |

**一句话**：Tab 1 解决「像素可信」，Tab 4 解决「轨迹 + 预测 + 判定」，中间的去畸变由 Tab 2/3 验证。Tab 2/3 不是装饰，是**标定质量的可视化验收**。

---

## 1. 物理装置

| 需求（报告） | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 电机转盘 0–300 r/min | PWM 调速；用反光贴/记号笔在盘边做 1 个标记 | Tab 4 的 `omega_rpm`（方向判定必需）；无则退化为 `relative_cw/ccw` | **不要信 PWM 标称值**：用视频实测（见 §6.1），电机负载下会掉速 |
| 8–12 个相邻异极钕磁铁 | 圆周均布，N/S 交替；间隙 d 一致 | 决定空间周期 λ = 2πR/N，进入 ωc 与 U 型解释 | 磁铁高度必须齐平；一颗翘起就会在轨迹上留下周期性「坑」 |
| 亚克力/玻璃板 3–5 mm | 覆盖磁铁上方，球在板上滚动 | 无 | 板要**中心+多点支撑**，否则自重挠曲改变球-磁铁间隙；用水平泡调平 |
| 若干钢球（示例 φ10 mm） | 同一颗球重复用，酒精擦净 | Tab 4 的 `ball.r`（像素半径） | 钢球镜面反光 → 优先背光/漫射环形光；检测用 `mode=dark`（暗球亮底） |
| 目标环 / 挡板 / 触发件 | 目标环画在板上，记录 `target_ring_mm` | Tab 4 的 `target_ring_mm`；闭环见 §7 | 目标环半径要与「预测误差 ~ 球径」可比，否则成功率没有区分度 |
| 平板水平度、初始位置 | 每组实验前用同一初始位置（画十字） | Tab 4 首帧点选球心 | 初始位置漂移会污染 U 型曲线的 N 依赖，务必固定 |

---

## 2. 拍摄

| 需求 | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 手机 240/960fps 俯拍 | 三脚架正上方俯拍；先 240fps 粗调，再 960fps 正式 | Tab 4 上传视频 → `/api/video/probe` → **手动覆盖 `fps`** | `probe.fps_reported` 常被手机写成 30/240，**必须改成 960**，否则所有速度/加速度错倍数 |
| 三脚架 | 云台锁死；拍摄全程不动 | 标定档 `calib_id` 与视频绑定 | 一旦碰了相机，`K` 作废，必须重标 |
| 标尺 | 放在**转盘平面内**、靠近运动区 | Tab 4 `plane.width_mm/height_mm` 的核对基准 | 标尺要贴板放，不能悬空；否则透视/视差会让 mm 尺度偏 |
| LED 补光 | 直流供电 LED 或高频（≥20 kHz）PWM 灯 | 无（影响检测稳定性） | 50/60 Hz 工频灯在 960fps 下出**横纹**，球心检测会跳 |
| 背景网格 | 打印网格纸贴板下/板上 | 人工核对透视与 mm/px | 网格线不要和球同灰度，避免阈值分割把线当球 |
| 960fps 画幅缩水 | 手机 960fps 常降到 720p 甚至更低，且**传感器裁切**（等效焦距变） | 标定必须用**同模式**拍棋盘格（见 §3） | **最容易翻车的一条**：用拍照模式的 K 去算 960fps 视频 = 系统性误差 |

---

## 3. 标定（Tab 1）

| 需求 | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 棋盘格 10×7 方格 | 用 `calib_data/checkerboard_reference.jpg` 打印/显示，实测方格边长 | Tab 1：`cols=9`、`rows=6`（**内角点数**，不是方格数）、`square_mm` 填实测值 | 10×7 方格 → 内角点 9×6；填反了会直接检测失败 |
| 多姿态 10~20 张 | 正对 + 上下左右倾斜 ±15°/±30°，绕光轴转 0/45/90° | Tab 1 批量拍摄/上传 → `/api/calib/run` | 姿态越分散，`fx/fy` 与畸变系数越可分；全都正对会把畸变和焦距耦合 |
| 覆盖画面边缘 | 让棋盘格出现在**四个角**，每张至少覆盖一个角 | Tab 1 检测预览 | 广角畸变在边缘最大；只在中心拍 = 边缘没约束，去畸变后边缘仍弯 |
| 占画面 ≥1/3 | 靠近拍，让格子占满画面主要区域 | 检测预览里的角点框 | 太小 → 角点亚像素精度差 → RMS 虚高 |
| 同分辨率/裁切/变焦 | 用**要拍实验的那个 960fps 模式**录一段静止棋盘格，再抽帧标定 | Tab 3 上传静态视频/图片；或先用 960fps 拍一张棋盘格 | 每个拍摄模式单独一套 `calib_id`；换模式=重标 |
| 验收 RMS | 看 Tab 1 显示的 RMS | `/api/calib/run` 返回 `calibration.rms` | 目标 **RMS ≤ 0.5 px**；> 1.0 px 必须重拍（多半是运动模糊或边缘没覆盖） |
| 去畸变验证 | Tab 2 实时切换「原始/去畸变」，看直线是否变直 | Tab 2（Canvas remap）；Tab 3 视频前后对比 | `alpha=0` 裁掉黑边、`alpha=1` 保留全画幅；测量用 `alpha=0` 更安全 |
| 像素 ↔ mm | 首帧点 4 个平面角点 TL,TR,BR,BL + 输入实际宽高 mm | Tab 4 `plane.points4` / `plane.width_mm` / `plane.height_mm` → 单应 | 四角尽量包住整个运动区；用标尺独立核对 mm/px |
| 球心高度视差 | 球心在板面上方 r 处 | 无（数学近似：针孔 + 平面单应） | r=5 mm、机高 300 mm 时，半径方向 ~1.7% 偏差（100 mm 处 ≈1.7 mm ≈ 8 px @0.2 mm/px）。**对策**：标定平面取球心高度，或按 `r/(h−r)` 修正 |

### 3.1 推荐的「一次拍对」流程

1. 架好三脚架与灯，锁定 960fps 模式与分辨率。
2. 在转盘位置放棋盘格，**录一段 2 s 的 960fps 视频**（静态）。
3. 用 Tab 3/FFmpeg 抽 10~20 帧 → Tab 1 上传 → 标定 → 保存 `calib_id`。
4. Tab 2 实时看边缘直线是否直；不直就补拍四角姿态。
5. 拿走棋盘格，放转盘，开始正式拍摄。**相机全程不动。**

---

## 4. 轨迹提取（Tab 4）

| 需求 | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 亚像素球心 | 高对比、短曝光、球占 10~30 px | Tab 4 `ball{x,y,r,mode}` → `/api/analyze` | 球太小（< 8 px）时亚像素没意义；球太大易与反光/网格混淆 |
| 暗球/亮球模式 | 背光 → 球暗（`dark`）；正面漫射光 → 球亮（`bright`） | `mode=auto / dark / bright` | 钢球镜面高光会让 `bright` 模式把高光当球心，优先 `dark` |
| 逐帧 CSV | 全段分析或分段 | `/api/jobs/<id>/trajectory.csv`，列：`frame,t_ms,x_px,y_px,x_mm,y_mm,vx,vy,ax,ay,speed` | `t_ms = frame/fps×1000`；若覆盖了 fps，先确认 CSV 里的时间轴跟着变 |
| 跟踪稳定性 | 先跑 20~30 帧看叠加预览 | 返回的 `overlay_url`、`preview_frames` | 搜索半径 ≈ 2× 每帧位移：300 r/min + 960fps ≈ 16 px/帧，240fps ≈ 65 px/帧 |
| 遮挡/丢帧 | 避免手、支架入镜 | `/api/analyze` 的 `notes` | 丢帧会在 `states` 里表现为加速度尖峰，U 型曲线会被污染 |

**精度验收**：球静止时连续 100 帧的 `(x_px,y_px)` 标准差应 **< 0.2 px**；达不到就先改光照/曝光，不要怪算法。

---

## 5. 少帧预测（Tab 4，对应报告问题一）

| 需求 | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 前 N 帧反演 | 只取轨迹开头 N 帧 | `/api/analyze` 的 `n_max`（默认 30）、`states_from_trajectory(method=...)` | N 从 2 扫到 `n_max` |
| 差分/二次多项式/卡尔曼 | 三种都跑，对比 | `method=diff / poly2 / kalman`，状态 `[x,y,vx,vy,ax,ay]` | `diff` 噪声最大但无偏；`poly2` 对匀速段最稳；`kalman` 需要合理过程噪声 |
| 常加速度外推 | 用第 N 帧状态外推 `horizon` 帧 | `horizon=10`（默认）→ `predict_from_first_n` | 对应报告式 (8) `x(t)=x0+v_n t+½a_n t²` |
| 误差-帧数 U 型 | 每个 N 算一次位置误差 | 返回 `u_curve`（N∈[2,n_max]） | N 小 → 差分噪声主导；N 大 → 磁力周期导致模型失配；**这就是 H1 的 U 型** |
| 定 N* | 取 U 型曲线**平台起点**，不要取单点最小 | `best_n` | 单点最小易过拟合；建议每组参数重复 ≥3 次取中位数（报告要求） |
| 误差归一化 | 位置误差 / 球径，或 cm | CSV 后处理 | 报告评价指标要求 cm 或球径，两个都存 |
| 到位时刻误差 | 预测到达目标环的时刻 vs 实测 | 需后处理（CSV + `target_ring_mm`） | 单位 ms；受 fps 量化（960fps → 1.04 ms/帧）限制 |
| 处理时延 | 记录 `/api/analyze` 墙钟时间 | 浏览器 Network 面板 / 服务端日志 | 离线分析 ≠ 实时；报「时延」必须写清是哪种 |

**建议扫描方案**：固定 `horizon=10`，`n_max=30`，每组 (ω, N_magnet, d) 重复 3 次，得到 3 条 U 型曲线取中位数 → 报 `N*` 与误差。

---

## 6. 方向判定与 ωc（对应报告问题二）

| 需求 | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 同向 / 反向 / 粘滑 | 从低速到高速扫 ω，观察球是跟着转、逆着转、还是粘住抖动 | `classify_direction(omega_rpm, center_mm, v_stick_mm_s=2.0)` → `co_rotating` / `counter_rotating` / `stick_slip` | 粘滑判据是「速度低于阈值且加速度抖动大」；阈值 2.0 mm/s 要按你的球/磁铁标定后调 |
| 转速实测 | 数磁铁过标记的频率 `f_pole` | 输入 `omega_rpm = 60·f_pole/N` | PWM 标称 ≠ 实际；负载/温漂会掉 5%~10% |
| 临界 ωc | 二分/扫频找「反向 ↔ 同向」切换点 | 无直接字段；用 `direction` 分类结果扫 | 报告式 (5)：`ω_c ≈ (2π/λ)·√(U0/m)`；λ = 2πR/N |
| U0 估计 | 由临界转速反解 U0/m ≈ (ω_c·λ/2π)² | 后处理 | 也可用低速摆动周期独立测 U0，两条路互相验证 |
| 判据展示 | 画 ω–方向 相图 | 导出 CSV 后作图 | 每个 ω 至少 3 次重复，避免把偶发粘滑当临界点 |

**示意量级**（R=100 mm、N=10、λ=62.8 mm）：若 `U0/m ≈ 0.1 m²/s²`，则 `ω_c ≈ 31.6 rad/s ≈ 302 r/min` —— 恰好落在 0–300 r/min 量程边缘。**这意味着你的 ωc 很可能在量程上限附近，扫描要覆盖到 300 r/min 并留余量**（换更小 R 或更强磁铁可把 ωc 拉进量程中部）。

---

## 7. 闭环捕获（对应报告问题三）

| 需求 | 实验中怎么做 | LensLab 对应 | 关键注意点 |
|---|---|---|---|
| 预测-触发 | 用前 N 帧预测到位时刻，触发挡板/电磁铁/声光提示 | **v1 没有触发接口**（API 文档中无 `/api/trigger`） | 现阶段：把 `best_n` + 预测到位时刻**导出**，由外部 Python/串口脚本触发；或人工按提示触发 |
| 成功率 ≥80% | 命中次数 / 总次数 | `target_ring_mm` 判命中（球心进入环内） | 每组 ≥3 次；记录失败原因（检测丢帧/预测超时/机械延迟） |
| 处理时延 | 从「拿到前 N 帧」到「算出预测」的时间 | `/api/analyze` 只分析 `frame_start..frame_end` 可缩短 | 960fps 全段解码很慢；闭环时只取前 N 帧 + ROI，目标 1–2 s 内出结果 |
| v2 建议接口 | — | `POST /api/predict/trigger`（入参 `video_id, n, horizon, target_ring_mm`，返回 `t_arrival_ms, x_mm, y_mm, confidence`） | 需要前端加「触发」按钮 + 后端加串口/HTTP 回调；**这是 v2 的明确增量** |

**时延预算（粗略）**：解码前 N 帧（N≈10，960fps ≈ 10 ms 素材）→ 检测 + 拟合 < 100 ms（Python/OpenCV 级）→ 预测 < 10 ms。真正的瓶颈是**视频解码与上传**，不是数学。若要做真·实时，必须改成「手机端只传 ROI 小图」或用 240fps 降级。

---

## 8. 手机当电脑摄像头（Tab 1 / Tab 2 的采集通道）

> 用途：Tab 1 现场标定预览、Tab 2 实时去畸变演示。
> **960fps 不能走 webcam 串流**（USB/WiFi 带宽与驱动都不支持），正式实验必须**手机本地录 960fps → 导入 Tab 4**。

### 8.1 DroidCam（推荐，最稳）

- **官网**：✅ [https://www.dev47apps.com/](https://www.dev47apps.com/)（新版入口 [droidcam.app](https://droidcam.app)）
- **形态**：手机 App（Android/iOS）+ Windows/Linux 客户端；WiFi 或 USB；默认端口 **4747**
- **步骤**：
  1. 手机装 DroidCam，电脑装 DroidCam Client；
  2. 手机与电脑同一 WiFi（或 USB 连接并开 USB 调试）；
  3. 手机 App 显示 IP，电脑客户端填 IP:4747（或选 USB）；
  4. 客户端出现预览后，浏览器打开 `http://127.0.0.1:8765` → Tab 1 → 摄像头下拉选 **DroidCam Source / DroidCam Webcam**；
  5. 分辨率选 640×480 或 1280×720，点「开始预览」→ 检测棋盘格 → 拍摄/上传 → 标定。
- **注意**：免费版为标准清晰度（Pro 才 HD）；帧率通常 30fps；**这条通道的 `K` 只属于这个虚拟摄像头分辨率，不能用于手机原生 960fps 视频**。

### 8.2 Iriun Webcam

- **官网**：✅ [https://iriun.com/](https://iriun.com/)
- **形态**：手机 App + Windows/macOS/Linux 驱动；WiFi/USB；支持较高分辨率
- **步骤**：手机装 Iriun Webcam → 电脑装 Iriun 驱动 → 同一 WiFi 自动发现（或 USB）→ 浏览器 Tab 1 摄像头下拉选 **Iriun Webcam** → 标定。
- **注意**：首次连接要在手机端允许；WiFi 模式延迟略高于 USB；同样只用于标定/演示。

### 8.3 IP Webcam（无需装 PC 客户端，走 HTTP）

- **应用页**：✅ [Google Play: IP Webcam](https://play.google.com/store/apps/details?id=com.pas.webcam)（作者 Pavel Khlebovich）
- **形态**：Android App，内置 HTTP 服务器，默认端口 **8080**
- **取流地址**：`http://<手机IP>:8080/video`（MJPEG 流）、`http://<手机IP>:8080/shot.jpg`（单帧 JPEG）
- **步骤**：
  1. 手机装 IP Webcam → 底部「Start server」；
  2. 记下屏幕上的 IP（如 192.168.1.23:8080）；
  3. 电脑浏览器先直接打开 `http://192.168.1.23:8080/video` 确认能看；
  4. LensLab 里用代理避开 CORS/混合内容：
     `http://127.0.0.1:8765/api/proxy/mjpeg?url=http://192.168.1.23:8080/video`
  5. Tab 1 若走代理模式，前端用该 MJPEG 作为预览源；标定检测仍走 `/api/calib/detect`。
- **注意**：手机与电脑必须同一局域网、关闭 AP 隔离；8080 被占可在 App 里改端口；**HTTP 页面在 localhost 下可正常 `getUserMedia`**，但若从别的机器访问 `http://<PC-IP>:8765` 会因非安全上下文拿不到摄像头。

### 8.4 三种方式对比

| 方式 | 端口/协议 | 需要 PC 客户端 | 分辨率 | 延迟 | 适用 |
|---|---|---|---|---|---|
| DroidCam | 4747 / WiFi·USB | ✅ | 免费版标准清晰度 | 低 | Tab 1 标定首选 |
| Iriun | 自动发现 / WiFi·USB | ✅ 驱动 | 较高（可 1080p） | 低 | 想要高清预览 |
| IP Webcam | 8080 / HTTP MJPEG | ❌ | 取决于手机 | 中 | 无法装客户端时 |

---

## 9. 参数速查与风险

### 9.1 转速 / 磁铁数 / 采样（R = 100 mm 示例）

| N（磁铁数） | λ = 2πR/N | 300 r/min 时 f_pole | 960fps 每周期帧数 | 240fps 每周期帧数 |
|---|---|---|---|---|
| 8 | 78.5 mm | 40 Hz | 24 | 6 |
| 10 | 62.8 mm | 50 Hz | 19.2 | 4.8 |
| 12 | 52.4 mm | 60 Hz | 16 | 4 |

- 每转帧数：960fps → `57600/rpm`；240fps → `14400/rpm`。300 r/min 时分别是 **192 帧/转** 与 **48 帧/转**。
- **240fps 在 50~60 Hz 驱动下只有 4~4.8 帧/周期，已贴近 Nyquist**：只能做粗测/演示，正式数据用 960fps。

### 9.2 三条关键风险（按严重度）

1. **960fps 模式的内参与拍照模式不同**（传感器裁切 + 分辨率变化）→ 用拍照模式的 `K` 会让去畸变和 mm 定标整体偏。**对策：用 960fps 模式拍静态棋盘格来标定**（§3.1）。
2. **240fps 欠采样 + 卷帘快门 + LED 频闪** → 轨迹出现假高频、方向判定误判。**对策：正式数据 960fps；曝光 ≤1/2000 s；LED 直流或高频 PWM。**
3. **球心高度视差 + 钢球镜面反光** → 亚像素偏差被当成物理效应（尤其影响 U 型曲线的 N*）。**对策：标定平面取球心高度或按 `r/(h−r)` 修正；背光/漫射光 + `mode=dark`；静止 100 帧标准差 <0.2 px 才开跑。**

### 9.3 实验前验收清单

- [ ] `probe.fps` 已手动改为 960（不是 30/240）
- [ ] `calib_id` 是用同模式（960fps、同分辨率）拍的棋盘格算的，RMS ≤ 0.5 px
- [ ] Tab 2 去畸变后，画面边缘直线肉眼变直
- [ ] 4 个平面角点包住运动区，`width_mm/height_mm` 与标尺核对误差 < 1%
- [ ] 静止球 100 帧球心标准差 < 0.2 px
- [ ] 每组参数重复 ≥ 3 次，`n_max=30`、`horizon=10` 固定后再扫 N
- [ ] 导出 `trajectory.csv`，字段含 `frame,t_ms,x_mm,y_mm,vx,vy,ax,ay,speed`
- [ ] 闭环测试记录成功率（≥80%）与时延（ms），失败原因分类

---

## 10. 与 API 的对照速查

| 实验动作 | 接口 / 字段 |
|---|---|
| 健康检查 | `GET /api/health` |
| 检测棋盘格 | `POST /api/calib/detect?cols=9&rows=6`（body=图片字节） |
| 执行标定 | `POST /api/calib/run`（`cols,rows,square_mm,images[]`）→ `calibration{K,dist,rms,...}` |
| 保存/列出标定档 | `POST /api/calib/save`、`GET /api/calib/list` |
| 图片去畸变 | `POST /api/calib/undistort?calib_id=...&alpha=0` |
| 视频探测 | `POST /api/video/probe` → `video_id,width,height,fps,fps_reported,frames` |
| 抽帧 | `GET /api/video/frame?video_id=...&frame=...&undistort=1&calib_id=...` |
| 轨迹+预测 | `POST /api/analyze`（`fps,plane{points4,width_mm,height_mm},ball{x,y,r,mode},n_max,horizon,target_ring_mm`） |
| 结果 | `trajectory / states / direction / u_curve / best_n / csv_url / overlay_url / notes` |
| CSV | `GET /api/jobs/<job_id>/trajectory.csv` |
| MJPEG 代理 | `GET /api/proxy/mjpeg?url=http://<手机IP>:8080/video` |
