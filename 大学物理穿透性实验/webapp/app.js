/* LensLab front-end — vanilla JS (IIFE), no build step, no external deps.
 * All HTTP calls follow docs/API.md exactly. Canvas work:
 *   - Tab 2: pure-JS undistortion (makeUndistortMap + bilinear remap) per API.md reference.
 *   - Tab 4: hand-drawn charts (trajectory / speed / accel / U-curve).
 */

/* ============================================================================
 * LensLab 前端（原生 JavaScript，无框架、无构建步骤、无外部依赖）
 *
 * 页面结构（4 个页签，见 index.html）：
 *   ① 标定台     —— 摄像头取帧/上传棋盘格照片 → /api/calib/detect 看角点 → /api/calib/run 标定
 *   ② 实时去畸变 —— 浏览器内纯 JS 逐像素重映射（makeUndistortMap + bilinearRemap），实时预览
 *   ③ 视频/图片去畸变 —— 上传 240/960 fps 视频 → 逐帧去畸变 → 抽帧/下载
 *   ④ 轨迹分析   —— 点选平板四角与球心 → /api/analyze → 速度/加速度曲线、U 型曲线、方向判定、CSV
 *
 * 与后端的唯一契约：docs/API.md（所有请求/响应字段以它为准）。
 * 图表全部手绘在 <canvas> 上（plotLine/niceScale），因此离线可用、体积小。
 * ========================================================================== */
(function () {
  'use strict';

  /* ============================== helpers ============================== */
  // $：DOM 简写。
  const $ = (id) => document.getElementById(id);
  // $$：querySelectorAll 简写。
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const TAU = Math.PI * 2;
  // clamp：数值夹紧。
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // fmt：安全数字格式化（NaN/空显示 —）。
  const fmt = (v, d) => (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d == null ? 2 : d);
  // trimNum：去掉多余尾随零。
  const trimNum = (v, d) => {
    const s = Number(v).toFixed(d == null ? 2 : d);
    return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  };
  // fmtTick：坐标轴刻度格式化。
  const fmtTick = (v) => {
    if (!isFinite(v)) return '';
    const a = Math.abs(v);
    if (a >= 1000) return String(Math.round(v));
    if (a >= 100) return v.toFixed(0);
    if (a >= 1) return trimNum(v, 2);
    if (v === 0) return '0';
    return trimNum(v, 3);
  };
  // numVal：读取输入框数值（带默认值）。
  const numVal = (id, def) => {
    const v = parseFloat($(id).value);
    return isFinite(v) ? v : def;
  };
  // intVal：读取整数输入。
  const intVal = (id, def) => {
    const v = parseInt($(id).value, 10);
    return isFinite(v) ? v : def;
  };
  // pct：百分比格式化。
  const pct = (v) => {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return ((v > 1.5 ? v : v * 100)).toFixed(1) + '%';
  };
  // stripDataUrl：去掉 dataURL 前缀，得到 base64。
  const stripDataUrl = (durl) => {
    const i = (durl || '').indexOf(',');
    return i >= 0 ? durl.slice(i + 1) : durl;
  };
  // dataUrlToBlob：dataURL → Blob（下载图片用）。
  const dataUrlToBlob = (durl) => {
    const m = /^data:([^;,]+)?(;base64)?,/.exec(durl || '');
    const mime = (m && m[1]) || 'image/jpeg';
    const bin = atob(stripDataUrl(durl));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  };
  // readAsDataURL：File → dataURL（上传图片用）。
  const readAsDataURL = (file) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('读取本地文件失败'));
    fr.readAsDataURL(file);
  });
  // loadImage：加载 Image 对象（canvas 绘制前等待）。
  const loadImage = (src) => new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('图片加载失败'));
    im.src = src;
  });
  // dist2：两点距离。
  const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // debounce：防抖。
  const debounce = (fn, ms) => {
    let t = 0;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(self, args), ms);
    };
  };

  /* ============================== toast / status ============================== */
  // toast：右上角轻提示。
  function toast(msg, kind, ms) {
    const host = $('toastHost');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || 'info');
    el.textContent = msg;
    host.appendChild(el);
    const life = ms || (kind === 'err' ? 6000 : 3400);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 300);
    }, life);
  }
  // showError：错误提示（含后端返回的 detail）。
  function showError(err) {
    const msg = err && err.message ? err.message : String(err);
    toast('错误：' + msg, 'err', 6500);
  }
  // setStatus：设置状态徽标文本/颜色。
  function setStatus(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'status-line' + (kind ? ' ' + kind : '');
  }

  // run：包装按钮点击：禁用按钮 + 统一异常提示。
  async function run(btn, fn) {
    const prev = btn ? btn.disabled : false;
    if (btn) { btn.disabled = true; btn.classList.add('loading'); }
    try {
      return await fn();
    } catch (e) {
      showError(e);
      return undefined;
    } finally {
      if (btn) { btn.classList.remove('loading'); btn.disabled = prev; }
    }
  }

  /* ============================== API ============================== */
  // api：统一 fetch 封装：JSON 请求/响应、错误抛出、超时处理。
  async function api(path, opts) {
    let res;
    try {
      res = await fetch(path, opts || {});
    } catch (e) {
      throw new Error('无法连接后端，请确认已运行 python lenslab/server.py（http://127.0.0.1:8765）');
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      let msg = 'HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : '');
      if (ct.indexOf('application/json') >= 0) {
        try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (e) { /* ignore */ }
      }
      throw new Error(msg);
    }
    if (ct.indexOf('application/json') >= 0) {
      const j = await res.json();
      if (j && j.ok === false) throw new Error(j.error || '请求失败');
      return j;
    }
    return res;
  }
  // apiJson：发 JSON POST 的便捷封装。
  const apiJson = (path, body) => api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  /* ============================== state ============================== */
  const state = {
    calibList: [],
    calibration: null,
    lastCalibration: null,
    healthOk: false,
    cam: { stream: null },
    live: {
      stream: null, image: null, imageUrl: '', pw: 0, ph: 0,
      map: null, srcCanvas: null, srcCtx: null, dst: null, dstCtx: null,
      raf: 0, showUndistort: true, hold: false, frames: 0, t0: 0, ms: 0, frameN: 0
    },
    samples: [],
    sampleSeq: 0,
    activeSampleId: null,
    media: { videoId: '', probe: null, frame: 0, imageUrl: '', frameUrl: '' },
    analysis: {
      videoId: '', probe: null, frameImg: null, points: [], ball: null,
      hover: null, dragging: null, result: null, method: 'poly2'
    }
  };

  const DIR_LABEL = {
    co_rotating: '同向共转',
    counter_rotating: '反向转动',
    stick_slip: '黏滑/打滑',
    relative_cw: '相对顺时针',
    relative_ccw: '相对逆时针'
  };
  const DIR_COLOR = {
    co_rotating: '#22d3ee',
    counter_rotating: '#f472b6',
    stick_slip: '#fbbf24',
    relative_cw: '#60a5fa',
    relative_ccw: '#a78bfa'
  };
  const CHART_COLORS = ['#22d3ee', '#a78bfa', '#fbbf24', '#34d399', '#f472b6'];

  /* ============================== modal ============================== */
  // openModal：打开图片放大弹窗。
  function openModal(src, title) {
    const img = $('modalImg');
    $('modalTitle').textContent = title || '预览';
    img.src = src;
    $('modal').classList.remove('hidden');
  }
  // closeModal：关闭弹窗。
  function closeModal() {
    $('modal').classList.add('hidden');
    $('modalImg').removeAttribute('src');
  }

  /* ============================== backend health ============================== */
  let healthBusy = false;
  // checkHealth：启动时探测 /api/health，显示 OpenCV 版本与模块状态。
  async function checkHealth() {
    if (healthBusy) return state.healthOk;
    healthBusy = true;
    const dot = $('backendDot'), txt = $('backendText');
    try {
      const j = await api('/api/health');
      state.healthOk = !!(j && j.ok);
      dot.className = 'dot ok';
      txt.textContent = '后端在线' + (j.opencv ? ' · OpenCV ' + j.opencv : '');
      return true;
    } catch (e) {
      state.healthOk = false;
      dot.className = 'dot err';
      txt.textContent = '后端未连接（python lenslab/server.py）';
      return false;
    } finally {
      healthBusy = false;
    }
  }

  /* ============================== calibrations ============================== */
  // refreshCalibList：刷新标定档下拉列表（并恢复上次选择）。
  async function refreshCalibList(preferId, silent) {
    const sel = $('calibSelect');
    try {
      const j = await api('/api/calib/list');
      state.calibList = Array.isArray(j.calibrations) ? j.calibrations : [];
    } catch (e) {
      state.calibList = [];
      if (!silent) showError(e);
    }
    const wanted = preferId || (state.calibration && state.calibration.id) || sel.value;
    sel.innerHTML = '';
    if (!state.calibList.length) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = '（无标定档，请先在①相机标定中生成）';
      sel.appendChild(o);
    }
    state.calibList.forEach((c) => {
      const o = document.createElement('option');
      o.value = c.id;
      const rms = isFinite(c.rms) ? Number(c.rms).toFixed(3) : '?';
      o.textContent = (c.name || c.id) + ' · RMS ' + rms;
      sel.appendChild(o);
    });
    if (wanted && state.calibList.some((c) => c.id === wanted)) sel.value = wanted;
    applyCalibration(sel.value);
  }

  // applyCalibration：选中某标定档后，把 K/dist 应用到前端实时去畸变。
  function applyCalibration(id) {
    const cal = state.calibList.find((c) => c.id === id) || null;
    state.calibration = cal;
    const has = !!cal;

    // Tab 2
    const toggle = $('liveUndistortToggle');
    if (toggle) {
      toggle.disabled = !has;
      if (!has) {
        toggle.checked = false;
        state.live.showUndistort = false;
      } else {
        state.live.showUndistort = true;
        toggle.checked = true;
        rebuildLiveMap();
        if (state.live.image) renderLive();
      }
    }
    $('liveCompareBtn').disabled = !has;
    $('liveCalibHint').textContent = has
      ? '当前标定档：' + (cal.name || cal.id) + '（K/dist 已就绪，可去畸变）'
      : '当前标定档：未选择（仅能显示原始画面，请在顶部下拉中选择或先完成标定）';

    // Tab 3
    if (state.media.videoId && state.media.probe) {
      // refresh current frame pair with the new calibration
      showMediaFrame(state.media.frame);
    }

    // Tab 4
    analyzeCalibHint();
    updateAnalyzeButtons();
    updateLiveButtons();

    // header: delete is only valid for a real selected calibration (also
    // covers programmatic selection after save / page load, which fires no
    // "change" event on the <select>)
    const delBtn = $('calibDeleteBtn');
    if (delBtn) delBtn.disabled = !has;
  }

  // analyzeCalibHint：提示当前视频/图片尺寸与标定尺寸的缩放关系。
  function analyzeCalibHint() {
    const el = $('analysisCalibHint');
    const chk = $('analysisUndistort');
    if (!el) return;
    if (state.calibration) {
      el.textContent = '当前标定档：' + (state.calibration.name || state.calibration.id) + (chk && chk.checked ? '（分析前将去畸变）' : '');
    } else {
      el.textContent = '未选择标定档（分析将使用原始帧；勾选去畸变需先在顶部选择标定档）';
      if (chk) chk.checked = false;
    }
  }

  // deleteCalibration：删除当前标定档。
  async function deleteCalibration() {
    const cal = state.calibration;
    if (!cal) { toast('当前没有选中的标定档', 'warn'); return; }
    try {
      await run($('calibDeleteBtn'), async () => {
        if (!window.confirm('确定删除标定档「' + (cal.name || cal.id) + '」？此操作不可撤销。')) return;
        await api('/api/calib/' + encodeURIComponent(cal.id), { method: 'DELETE' });
        state.calibration = null;
        toast('已删除标定档', 'ok');
        await refreshCalibList();
      });
    } finally {
      $('calibDeleteBtn').disabled = !state.calibration;
    }
  }

  /* ============================== tabs ============================== */
  // switchTab：切换 4 个页签，并触发对应初始化。
  function switchTab(name) {
    $$('#tabNav .tab').forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('main .panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
    if (name === 'live') {
      prepareLive();
      renderLive();
    } else if (name === 'analyze') {
      drawPicker();
      if (state.analysis.result) setTimeout(drawAllCharts, 30);
    }
  }

  /* ============================== Tab 1: camera ============================== */
  // enumerateCameras：枚举摄像头设备（getUserMedia）。
  async function enumerateCameras(selectEl) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      selectEl.innerHTML = '';
      const o = document.createElement('option');
      o.value = '';
      o.textContent = '当前环境不支持摄像头枚举（需 localhost/https）';
      selectEl.appendChild(o);
      return [];
    }
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (e) { devices = []; }
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const prev = selectEl.value;
    selectEl.innerHTML = '';
    if (!cams.length) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = '（未发现摄像头）';
      selectEl.appendChild(o);
      return [];
    }
    cams.forEach((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || ('摄像头 ' + (i + 1));
      selectEl.appendChild(o);
    });
    if (prev && cams.some((d) => d.deviceId === prev)) selectEl.value = prev;
    return cams;
  }

  // mediaErr：getUserMedia 错误码 → 中文提示。
  function mediaErr(e) {
    if (!e) return '未知错误';
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
      return '摄像头权限被拒绝（浏览器仅在 localhost/https 下允许摄像头）';
    }
    if (e.name === 'NotFoundError' || e.name === 'DevicesNotFoundError') {
      return '未找到摄像头设备（手机请安装 DroidCam / Iriun 并确认已启动）';
    }
    if (e.name === 'NotReadableError' || e.name === 'TrackStartError') return '摄像头被其他程序占用';
    if (e.name === 'OverconstrainedError') return '所选摄像头不支持该分辨率';
    return e.message || String(e);
  }

  // camConstraints：构造摄像头约束（指定 deviceId/分辨率）。
  function camConstraints(deviceId) {
    const base = { audio: false, video: { width: { ideal: 1280 }, height: { ideal: 720 } } };
    if (deviceId) base.video.deviceId = { exact: deviceId };
    return base;
  }

  // startCam：Tab1 打开摄像头。
  async function startCam() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('当前环境不支持 getUserMedia（需 localhost/https）', 'err');
      return;
    }
    stopLiveCamera();
    const btn = $('camStart');
    try {
      const stream = await navigator.mediaDevices.getUserMedia(camConstraints($('camSelect').value));
      state.cam.stream = stream;
      const v = $('camVideo');
      v.srcObject = stream;
      try { await v.play(); } catch (e) { /* autoplay guard */ }
      $('camEmpty').classList.add('hidden');
      $('camStart').disabled = true;
      $('camStop').disabled = false;
      $('camSnap').disabled = false;
      toast('摄像头已开启', 'ok');
      await enumerateCameras($('camSelect'));
    } catch (e) {
      showError(new Error(mediaErr(e)));
    } finally {
      void btn;
    }
  }

  // stopCam：Tab1 关闭摄像头。
  function stopCam() {
    if (state.cam.stream) {
      state.cam.stream.getTracks().forEach((t) => t.stop());
      state.cam.stream = null;
    }
    const v = $('camVideo');
    if (v) v.srcObject = null;
    $('camEmpty').classList.remove('hidden');
    $('camStart').disabled = false;
    $('camStop').disabled = true;
    $('camSnap').disabled = true;
  }

  /* ============================== Tab 1: samples ============================== */
  // activeSample：当前选中的标定采样图索引。
  function activeSample() {
    return state.samples.find((s) => s.id === state.activeSampleId) || null;
  }

  // addSampleFromDataUrl：把一张采样图加入列表（限制数量、生成缩略图）。
  async function addSampleFromDataUrl(dataUrl, name) {
    const img = await loadImage(dataUrl);
    const s = {
      id: 's' + (++state.sampleSeq),
      name: name || ('image_' + state.sampleSeq + '.jpg'),
      dataUrl,
      w: img.naturalWidth,
      h: img.naturalHeight,
      selected: true,
      detected: false
    };
    state.samples.push(s);
    if (!state.activeSampleId) state.activeSampleId = s.id;
    renderSamples();
  }

  // renderSamples：渲染标定采样缩略图卡片。
  function renderSamples() {
    const grid = $('sampleGrid');
    if (!grid) return;
    grid.innerHTML = '';
    if (!state.samples.length) {
      const d = document.createElement('div');
      d.className = 'empty-hint';
      d.textContent = '还没有采样图片。可用摄像头拍摄，或上传棋盘格照片（建议 10~20 张，覆盖画面四角、不同倾角）。';
      grid.appendChild(d);
    }
    state.samples.forEach((s) => {
      const item = document.createElement('div');
      item.className = 'sample-item' + (s.id === state.activeSampleId ? ' active' : '') + (s.selected ? '' : ' off');
      item.title = s.name + '\n' + s.w + '×' + s.h;

      const img = document.createElement('img');
      img.src = s.dataUrl;
      img.alt = s.name;
      item.appendChild(img);

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'pick';
      cb.checked = s.selected;
      cb.title = '是否参与标定';
      cb.addEventListener('click', (ev) => ev.stopPropagation());
      cb.addEventListener('change', () => {
        s.selected = cb.checked;
        item.classList.toggle('off', !s.selected);
        updateSampleButtons();
      });
      item.appendChild(cb);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = '✕';
      del.title = '删除这张';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.samples = state.samples.filter((x) => x.id !== s.id);
        if (state.activeSampleId === s.id) {
          state.activeSampleId = state.samples.length ? state.samples[0].id : null;
        }
        renderSamples();
      });
      item.appendChild(del);

      const meta = document.createElement('div');
      meta.className = 'meta';
      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = s.name;
      meta.appendChild(nm);
      if (s.detected) {
        const flag = document.createElement('span');
        flag.className = 'det-flag';
        flag.textContent = '✓ 角点';
        meta.appendChild(flag);
      }
      item.appendChild(meta);

      item.addEventListener('click', () => {
        state.activeSampleId = s.id;
        renderSamples();
      });
      grid.appendChild(item);
    });
    updateSampleButtons();
  }

  // updateSampleButtons：按采样数量更新按钮可用状态。
  function updateSampleButtons() {
    const total = state.samples.length;
    const sel = state.samples.filter((s) => s.selected).length;
    $('sampleCount').textContent = total + ' 张 / 已选 ' + sel;
    $('detectBtn').disabled = !state.activeSampleId;
    $('runCalibBtn').disabled = sel < 1;
    $('sampleClear').disabled = !total;
    $('sampleSelectAll').disabled = !total;
    $('sampleSelectNone').disabled = !total;
  }

  // snapSample：从摄像头抓一帧作为标定采样。
  async function snapSample() {
    const v = $('camVideo');
    if (!state.cam.stream || !v.videoWidth) { toast('请先开启摄像头预览', 'warn'); return; }
    const cv = document.createElement('canvas');
    cv.width = v.videoWidth;
    cv.height = v.videoHeight;
    cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
    const durl = cv.toDataURL('image/jpeg', 0.92);
    await addSampleFromDataUrl(durl, 'snap_' + Date.now() + '.jpg');
    toast('已加入采样列表', 'ok');
  }

  /* ============================== Tab 1: detect / calibrate ============================== */
  // detectCorners：调用 /api/calib/detect：看棋盘格角点是否识别成功（前端画标记）。
  async function detectCorners() {
    const s = activeSample();
    if (!s) { toast('请先在左侧采样列表中选择一张图片', 'warn'); return; }
    const cols = intVal('calibCols', 9);
    const rows = intVal('calibRows', 6);
    const status = $('calibStatus');
    setStatus(status, '正在检测棋盘格角点（cols=' + cols + ', rows=' + rows + '）…', 'warn');
    const blob = dataUrlToBlob(s.dataUrl);
    const j = await api('/api/calib/detect?cols=' + cols + '&rows=' + rows, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'image/jpeg' },
      body: blob
    });
    s.detected = !!(j && j.found);
    renderSamples();

    if (!j || !j.found) {
      setStatus(status, '未检测到 ' + cols + '×' + rows + ' 个内角点：请检查行列数、图片清晰度与棋盘格是否完整。', 'warn');
      if (j && j.preview) openModal(j.preview, '角点检测：未找到');
      return;
    }
    const img = await loadImage(s.dataUrl);
    const maxW = 900;
    const sc = Math.min(1, maxW / img.naturalWidth);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * sc));
    cv.height = Math.max(1, Math.round(img.naturalHeight * sc));
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    const isz = Array.isArray(j.image_size) ? j.image_size : [img.naturalWidth, img.naturalHeight];
    const kx = cv.width / (isz[0] || img.naturalWidth);
    const ky = cv.height / (isz[1] || img.naturalHeight);
    const corners = Array.isArray(j.corners) ? j.corners : [];
    ctx.lineWidth = 1.4;
    corners.forEach((c, i) => {
      const x = c[0] * kx, y = c[1] * ky;
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, TAU);
      ctx.fillStyle = i === 0 ? '#fbbf24' : '#22d3ee';
      ctx.fill();
      if (i === 0 || i === corners.length - 1) {
        ctx.fillStyle = '#e6e9f0';
        ctx.font = '13px ui-monospace, Consolas, monospace';
        ctx.fillText('#' + i, x + 6, y - 6);
      }
    });
    openModal(cv.toDataURL('image/jpeg', 0.9), '角点检测：' + corners.length + ' 个（' + cols + '×' + rows + '，按行优先）');
    setStatus(status, '角点检测成功：' + corners.length + ' 个（' + cols + '×' + rows + '）。可继续检测其他图片，或开始标定。', 'ok');
  }

  // runCalibration：调用 /api/calib/run：多图标定，返回 K/dist/rms。
  async function runCalibration() {
    const selected = state.samples.filter((s) => s.selected);
    if (selected.length < 3) {
      toast('至少选择 3 张图片（推荐 10 张以上、不同姿态）', 'warn');
      return;
    }
    const cols = intVal('calibCols', 9);
    const rows = intVal('calibRows', 6);
    const square = numVal('calibSquare', 25);
    setStatus($('calibStatus'), '正在标定 ' + selected.length + ' 张图片（' + cols + '×' + rows + '，方格 ' + square + ' mm）…', 'warn');
    const body = {
      cols,
      rows,
      square_mm: square,
      images: selected.map((s) => ({ name: s.name, data_base64: stripDataUrl(s.dataUrl) }))
    };
    const j = await apiJson('/api/calib/run', body);
    const cal = j.calibration;
    if (!cal) throw new Error('后端未返回 calibration 对象');
    state.lastCalibration = cal;
    renderCalibration(cal);
    setStatus($('calibStatus'), '标定完成：RMS ' + fmt(cal.rms, 4) + ' px，有效图片 ' + cal.found + '/' + cal.total +
      (cal.rms > 1 ? '（RMS 偏大，建议补拍四角与倾斜姿态的图片）' : ''), cal.rms > 1 ? 'warn' : 'ok');
  }

  // renderCalibration：展示标定结果（内参、畸变、RMS、每图状态）。
  function renderCalibration(cal) {
    $('calibResult').classList.remove('hidden');
    $('resultRms').textContent = fmt(cal.rms, 4) + ' px';
    $('resultFound').textContent = (cal.found != null ? cal.found : '?') + ' / ' + (cal.total != null ? cal.total : '?');
    $('resultSize').textContent = Array.isArray(cal.image_size) ? cal.image_size.join(' × ') : '—';
    $('resultSquare').textContent = fmt(cal.square_mm, 2) + ' mm';
    $('resultId').textContent = cal.id || '（未保存）';

    const K = cal.K || [];
    let html = '<thead><tr><th></th><th>col 1</th><th>col 2</th><th>col 3</th></tr></thead><tbody>';
    for (let r = 0; r < 3; r++) {
      html += '<tr><th>' + ['row 0', 'row 1', 'row 2'][r] + '</th>';
      for (let c = 0; c < 3; c++) {
        const v = K[r] && K[r][c];
        html += '<td>' + (isFinite(v) ? Number(v).toFixed(4) : '—') + '</td>';
      }
      html += '</tr>';
    }
    html += '</tbody>';
    $('kTable').innerHTML = html;

    const names = ['k1', 'k2', 'p1', 'p2', 'k3'];
    const dist = Array.isArray(cal.dist) ? cal.dist : [];
    $('distBox').innerHTML = names.map((n, i) =>
      '<div class="dist-item"><span class="k">' + n + '</span>' + (isFinite(dist[i]) ? Number(dist[i]).toExponential(3) : '—') + '</div>'
    ).join('');

    const per = Array.isArray(cal.per_image) ? cal.per_image : [];
    let t = '<thead><tr><th>#</th><th>检测</th><th>误差 px</th></tr></thead><tbody>';
    if (!per.length) {
      t += '<tr><td colspan="3">（后端未返回逐图数据）</td></tr>';
    }
    per.forEach((p) => {
      t += '<tr><td>' + p.index + '</td><td class="' + (p.found ? 'ok' : 'bad') + '">' +
        (p.found ? '✓' : '✗') + '</td><td>' + (isFinite(p.error) ? Number(p.error).toFixed(3) : '—') + '</td></tr>';
    });
    t += '</tbody>';
    $('perImageTable').innerHTML = t;

    if (!$('calibSaveName').value) {
      $('calibSaveName').value = cal.name || ('calib_' + (cal.cols || 9) + 'x' + (cal.rows || 6) + '_' +
        new Date().toISOString().slice(0, 16).replace(/[-:T]/g, ''));
    }
    $('calibSaveBtn').disabled = false;
  }

  // saveCalibration：调用 /api/calib/save：命名保存标定档。
  async function saveCalibration() {
    const cal = state.lastCalibration;
    if (!cal) { toast('请先完成一次标定', 'warn'); return; }
    const input = $('calibSaveName');
    const name = (input.value || '').trim() ||
      ('calib_' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, ''));
    const toSave = Object.assign({}, cal, { name });
    const j = await apiJson('/api/calib/save', { calibration: toSave, name });
    if (j && j.calibration) state.lastCalibration = j.calibration;
    toast('标定档已保存：' + name, 'ok');
    await refreshCalibList(j.id || cal.id);
    applyCalibration($('calibSelect').value);
    input.value = name;
  }

  /* ============================== Tab 2: live undistortion ============================== */
  // makeUndistortMap：纯 JS 计算去畸变映射表（与 OpenCV 同一畸变模型，按分辨率缩放 K）。
  function makeUndistortMap(w, h, K, dist) {
    const fx = K.fx, fy = K.fy, cx = K.cx, cy = K.cy;
    const k1 = dist[0] || 0, k2 = dist[1] || 0, p1 = dist[2] || 0, p2 = dist[3] || 0, k3 = dist[4] || 0;
    const map = new Float32Array(w * h * 2);
    for (let v = 0; v < h; v++) {
      for (let u = 0; u < w; u++) {
        const x = (u - cx) / fx, y = (v - cy) / fy;
        const r2 = x * x + y * y, r4 = r2 * r2, r6 = r4 * r2;
        const radial = 1 + k1 * r2 + k2 * r4 + k3 * r6;
        const xd = x * radial + 2 * p1 * x * y + p2 * (r2 + 2 * x * x);
        const yd = y * radial + p1 * (r2 + 2 * y * y) + 2 * p2 * x * y;
        const o = (v * w + u) * 2;
        map[o] = xd * fx + cx;
        map[o + 1] = yd * fy + cy;
      }
    }
    return map;
  }

  // bilinearRemap：用映射表做双线性重采样（浏览器里实时去畸变的核心循环）。
  function bilinearRemap(src, map, dst, w, h) {
    const sw = src.width, sh = src.height, sd = src.data, dd = dst.data;
    for (let v = 0; v < h; v++) {
      const row = v * w;
      for (let u = 0; u < w; u++) {
        const idx = row + u;
        const mx = map[idx * 2], my = map[idx * 2 + 1];
        const di = idx * 4;
        if (!(mx >= 0 && my >= 0 && mx <= sw - 1 && my <= sh - 1)) {
          dd[di] = 4; dd[di + 1] = 6; dd[di + 2] = 9; dd[di + 3] = 255;
          continue;
        }
        const x0 = mx | 0, y0 = my | 0;
        const x1 = x0 + 1 < sw ? x0 + 1 : x0;
        const y1 = y0 + 1 < sh ? y0 + 1 : y0;
        const ax = mx - x0, ay = my - y0;
        const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
        const i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
        const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay);
        const w01 = (1 - ax) * ay, w11 = ax * ay;
        dd[di] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
        dd[di + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
        dd[di + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
        dd[di + 3] = 255;
      }
    }
  }

  // liveDims：计算实时预览的目标尺寸。
  function liveDims() {
    const L = state.live;
    if (L.stream) {
      const v = $('liveVideo');
      return [v.videoWidth || 0, v.videoHeight || 0];
    }
    if (L.image) return [L.image.naturalWidth || 0, L.image.naturalHeight || 0];
    return [0, 0];
  }

  // prepareLive：准备实时去畸变画布/映射表。
  function prepareLive() {
    const L = state.live;
    const dims = liveDims();
    const sw = dims[0], sh = dims[1];
    if (!sw || !sh) return false;
    const scale = Math.min(1, 960 / sw);
    const pw = Math.max(2, Math.round(sw * scale));
    const ph = Math.max(2, Math.round(sh * scale));
    const cv = $('liveCanvas');
    if (L.pw !== pw || L.ph !== ph) {
      L.pw = pw;
      L.ph = ph;
      cv.width = pw;
      cv.height = ph;
      L.dstCtx = cv.getContext('2d');
      L.dst = L.dstCtx.createImageData(pw, ph);
      L.srcCanvas = document.createElement('canvas');
      L.srcCanvas.width = pw;
      L.srcCanvas.height = ph;
      L.srcCtx = L.srcCanvas.getContext('2d', { willReadFrequently: true });
      L.map = null;
    }
    $('liveRes').textContent = pw + ' × ' + ph;
    rebuildLiveMap();
    return true;
  }

  // rebuildLiveMap：标定档变化或尺寸变化时重建映射表。
  function rebuildLiveMap() {
    const L = state.live;
    const cal = state.calibration;
    if (!L.pw || !cal || !Array.isArray(cal.K) || !cal.K[0]) { L.map = null; return; }
    const isz = Array.isArray(cal.image_size) ? cal.image_size : [L.pw, L.ph];
    const sx = isz[0] ? L.pw / isz[0] : 1;
    const sy = isz[1] ? L.ph / isz[1] : 1;
    const K = {
      fx: cal.K[0][0] * sx,
      fy: cal.K[1][1] * sy,
      cx: cal.K[0][2] * sx,
      cy: cal.K[1][2] * sy
    };
    const dist = Array.isArray(cal.dist) ? cal.dist : [0, 0, 0, 0, 0];
    L.map = makeUndistortMap(L.pw, L.ph, K, dist);
  }

  // renderLive：把当前视频帧去畸变并画到 canvas。
  function renderLive() {
    const L = state.live;
    const cv = $('liveCanvas');
    if (!cv || !L.pw) return;
    const srcEl = L.stream ? $('liveVideo') : L.image;
    if (!srcEl) return;
    if (L.stream && (!srcEl.videoWidth || srcEl.readyState < 2)) return;

    const undist = !!(L.showUndistort && L.map && !L.hold);
    const t0 = performance.now();
    try {
      if (undist) {
        L.srcCtx.drawImage(srcEl, 0, 0, L.pw, L.ph);
        const srcData = L.srcCtx.getImageData(0, 0, L.pw, L.ph);
        bilinearRemap(srcData, L.map, L.dst, L.pw, L.ph);
        L.dstCtx.putImageData(L.dst, 0, 0);
      } else {
        L.dstCtx.drawImage(srcEl, 0, 0, L.pw, L.ph);
      }
    } catch (e) {
      // tainted canvas / decode issue — fall back to raw drawing
      try { L.dstCtx.drawImage(srcEl, 0, 0, L.pw, L.ph); } catch (e2) { /* ignore */ }
    }
    const dt = performance.now() - t0;
    L.ms = L.ms ? L.ms * 0.72 + dt * 0.28 : dt;
    L.frameN = (L.frameN || 0) + 1;
    if (L.frameN % 6 === 1) $('liveMs').textContent = L.ms.toFixed(1) + ' ms';
    $('liveModeBadge').textContent = undist ? '去畸变' : '原始';

    if (L.stream) {
      L.frames++;
      const now = performance.now();
      if (!L.t0) L.t0 = now;
      if (now - L.t0 >= 500) {
        const fps = L.frames * 1000 / (now - L.t0);
        $('liveFps').textContent = fps.toFixed(0) + ' fps';
        L.frames = 0;
        L.t0 = now;
      }
    } else {
      $('liveFps').textContent = '静态图';
    }
  }

  // liveTick：requestAnimationFrame 主循环节拍。
  function liveTick() {
    const L = state.live;
    if (!L.stream) return;
    renderLive();
    L.raf = requestAnimationFrame(liveTick);
  }

  // startLiveLoop：启动实时循环。
  function startLiveLoop() {
    const L = state.live;
    if (L.raf) cancelAnimationFrame(L.raf);
    L.raf = requestAnimationFrame(liveTick);
  }

  // updateLiveButtons：更新实时页签按钮状态。
  function updateLiveButtons() {
    const L = state.live;
    const hasSrc = !!(L.stream || L.image);
    $('liveDownload').disabled = !hasSrc;
    $('liveUndistortToggle').disabled = !state.calibration;
    if (!state.calibration) {
      $('liveUndistortToggle').checked = false;
      L.showUndistort = false;
    } else {
      $('liveUndistortToggle').checked = L.showUndistort;
    }
    $('liveSourceInfo').textContent = L.stream
      ? '输入源：摄像头 ' + ($('liveCamSelect').selectedOptions[0] ? $('liveCamSelect').selectedOptions[0].textContent : '')
      : (L.image ? '输入源：静态图片' + (L.imageUrl ? '' : '') : '未选择输入源');
  }

  // startLiveCamera：Tab2 打开摄像头。
  async function startLiveCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('当前环境不支持 getUserMedia（需 localhost/https）', 'err');
      return;
    }
    stopCam();
    try {
      const stream = await navigator.mediaDevices.getUserMedia(camConstraints($('liveCamSelect').value));
      state.live.stream = stream;
      state.live.image = null;
      const v = $('liveVideo');
      v.srcObject = stream;
      v.onloadedmetadata = () => {
        prepareLive();
        renderLive();
        startLiveLoop();
      };
      try { await v.play(); } catch (e) { /* ignore */ }
      $('liveCamStart').disabled = true;
      $('liveCamStop').disabled = false;
      updateLiveButtons();
      toast('实时摄像头已开启', 'ok');
      await enumerateCameras($('liveCamSelect'));
    } catch (e) {
      showError(new Error(mediaErr(e)));
    }
  }

  // stopLiveCamera：Tab2 关闭摄像头。
  function stopLiveCamera() {
    const L = state.live;
    if (L.raf) { cancelAnimationFrame(L.raf); L.raf = 0; }
    if (L.stream) {
      L.stream.getTracks().forEach((t) => t.stop());
      L.stream = null;
    }
    const v = $('liveVideo');
    if (v) {
      v.srcObject = null;
      v.onloadedmetadata = null;
    }
    if ($('liveCamStart')) $('liveCamStart').disabled = false;
    if ($('liveCamStop')) $('liveCamStop').disabled = true;
    if (!L.image) {
      $('liveModeBadge').textContent = '原始';
      $('liveMs').textContent = '—';
      $('liveFps').textContent = '—';
    }
    updateLiveButtons();
  }

  // loadLiveImage：Tab2 载入本地图片做去畸变演示。
  async function loadLiveImage(file) {
    stopLiveCamera();
    const durl = await readAsDataURL(file);
    const img = await loadImage(durl);
    const L = state.live;
    if (L.imageUrl) URL.revokeObjectURL(L.imageUrl);
    L.image = img;
    L.imageUrl = durl;
    $('liveSourceInfo').textContent = '输入源：图片 ' + file.name + '（' + img.naturalWidth + '×' + img.naturalHeight + '）';
    prepareLive();
    L.showUndistort = $('liveUndistortToggle').checked;
    renderLive();
    updateLiveButtons();
  }

  // downloadLiveFrame：下载当前去畸变帧。
  async function downloadLiveFrame() {
    const cv = $('liveCanvas');
    if (!cv || !cv.width) { toast('没有可下载的帧', 'warn'); return; }
    cv.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'lenslab_frame_' + Date.now() + '.png';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }, 'image/png');
  }

  /* ============================== Tab 3: media ============================== */
  // undistortImageFile：Tab3：单张图片去畸变（调用后端，保留原分辨率）。
  async function undistortImageFile(file) {
    if (!state.calibration) throw new Error('请先在顶部选择一个标定档');
    const q = '/api/calib/undistort?calib_id=' + encodeURIComponent(state.calibration.id) + '&alpha=0';
    const res = await api(q, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'image/jpeg' },
      body: file
    });
    return await res.blob();
  }

  // onMediaImage：Tab3 选择图片后的处理入口。
  async function onMediaImage(file) {
    const info = $('mediaImageInfo');
    const before = $('mediaImageBefore');
    const after = $('mediaImageAfter');
    if (state.media.imageUrl) URL.revokeObjectURL(state.media.imageUrl);
    state.media.imageUrl = URL.createObjectURL(file);
    before.src = state.media.imageUrl;
    after.removeAttribute('src');
    $('mediaImageDownload').disabled = true;
    setStatus(info, '已选择图片 ' + file.name + '，正在调用后端去畸变…', 'warn');
    try {
      const blob = await undistortImageFile(file);
      if (state.media.frameUrl) URL.revokeObjectURL(state.media.frameUrl);
      state.media.frameUrl = URL.createObjectURL(blob);
      after.src = state.media.frameUrl;
      $('mediaImageDownload').disabled = false;
      setStatus(info, '去畸变完成：' + (state.calibration.name || state.calibration.id) + ' · ' + file.name, 'ok');
    } catch (e) {
      setStatus(info, '去畸变失败：' + e.message, 'err');
      showError(e);
    }
  }

  // downloadMediaImage：下载去畸变后的图片。
  function downloadMediaImage() {
    const url = state.media.frameUrl;
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = 'undistorted_' + Date.now() + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // probeVideoFile：Tab3 上传视频 → /api/video/probe → 显示元信息与首帧。
  async function probeVideoFile(file) {
    const m = /\.([a-zA-Z0-9]+)$/.exec(file.name || '');
    const ext = m && m[1] ? m[1].toLowerCase().replace(/[^a-z0-9]/g, '') : 'mp4';
    const asciiName = 'upload_' + Date.now() + '.' + (ext || 'mp4');
    const j = await api('/api/video/probe', {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'video/mp4', 'X-Filename': asciiName },
      body: file
    });
    if (!j || !j.ok) throw new Error((j && j.error) || '视频探测失败');
    if (!j.video_id) throw new Error('后端未返回 video_id');
    return j;
  }

  // probeMetaText：把视频元信息格式化成中文说明。
  function probeMetaText(j) {
    const bits = [];
    if (j.name) bits.push(j.name);
    if (j.width && j.height) bits.push(j.width + '×' + j.height);
    if (j.frames) bits.push(j.frames + ' 帧');
    if (isFinite(j.duration_s)) bits.push(Number(j.duration_s).toFixed(2) + ' s');
    if (isFinite(j.fps)) bits.push('fps ' + trimNum(j.fps, 2));
    if (isFinite(j.fps_reported) && Math.abs(j.fps_reported - j.fps) > 0.01) {
      bits.push('fps_reported ' + trimNum(j.fps_reported, 2) + '（已换算）');
    }
    return bits.join(' · ');
  }

  // mediaFrameUrl：构造某帧的 JPEG 请求地址（可选去畸变）。
  function mediaFrameUrl(frame, undistort) {
    const m = state.media;
    let u = '/api/video/frame?video_id=' + encodeURIComponent(m.videoId) + '&frame=' + frame;
    if (undistort && state.calibration) {
      u += '&undistort=1&calib_id=' + encodeURIComponent(state.calibration.id);
    }
    return u;
  }

  // showMediaFrame：按滑杆帧号取帧并显示。
  function showMediaFrame(idx) {
    const m = state.media;
    if (!m.videoId || !m.probe) return;
    const maxIdx = Math.max(0, (m.probe.frames || 1) - 1);
    const f = clamp(Math.round(idx), 0, maxIdx);
    m.frame = f;
    $('frameIndex').value = f;
    $('frameSlider').value = f;
    const before = $('frameBefore');
    const after = $('frameAfter');
    before.src = mediaFrameUrl(f, false) + '&t=' + Date.now();
    if (state.calibration) {
      after.src = mediaFrameUrl(f, true) + '&t=' + Date.now();
      $('exportDownloadFrame').disabled = false;
    } else {
      after.removeAttribute('src');
      $('exportDownloadFrame').disabled = true;
    }
    $('mediaVideoMeta').textContent = probeMetaText(m.probe) + ' · 当前帧 ' + f + ' / ' + maxIdx;
  }

  // onMediaVideo：Tab3 选择视频后的处理入口。
  async function onMediaVideo(file) {
    const meta = $('mediaVideoMeta');
    meta.textContent = '正在上传并探测视频 ' + file.name + ' …';
    const j = await probeVideoFile(file);
    state.media.videoId = j.video_id;
    state.media.probe = j;
    state.media.frame = 0;
    const maxIdx = Math.max(0, (j.frames || 1) - 1);
    const slider = $('frameSlider');
    slider.min = 0;
    slider.max = maxIdx;
    slider.value = 0;
    meta.textContent = probeMetaText(j);
    showMediaFrame(0);
    toast('视频已载入：共 ' + (j.frames || '?') + ' 帧', 'ok');
  }

  // downloadCurrentUndistortedFrame：下载当前去畸变帧（原分辨率）。
  function downloadCurrentUndistortedFrame() {
    const after = $('frameAfter');
    if (!after.src || !state.calibration) { toast('请先选择标定档并加载帧', 'warn'); return; }
    fetch(after.src, { cache: 'no-store' }).then((r) => r.blob()).then((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'frame_' + state.media.frame + '_undistorted.jpg';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }).catch(showError);
  }

  /* ============================== charts ============================== */
  // canvas2d：取 canvas 的 2D 上下文（按 devicePixelRatio 适配）。
  function canvas2d(canvas) {
    const rect = canvas.getBoundingClientRect();
    let cssW = Math.round(rect.width || 0);
    if (!cssW && canvas.parentElement) cssW = canvas.parentElement.clientWidth || 600;
    const cssH = Math.round(rect.height || 0) || 240;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(120, Math.round(cssW * dpr));
    canvas.height = Math.max(90, Math.round(cssH * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    return { ctx: ctx, w: cssW, h: cssH };
  }

  // centerText：在 canvas 中间画提示文字。
  function centerText(ctx, w, h, text) {
    ctx.fillStyle = '#0d1015';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#6b7385';
    ctx.font = '12px "Segoe UI","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2);
  }

  // niceScale：计算好看的坐标轴刻度（1/2/5 步进）。
  function niceScale(min, max, count) {
    if (!isFinite(min) || !isFinite(max)) { min = 0; max = 1; }
    if (min === max) {
      const d = Math.abs(min) || 1;
      min -= d * 0.5;
      max += d * 0.5;
    }
    const span = max - min;
    const rawStep = span / Math.max(2, count || 5);
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const norm = rawStep / mag;
    let step = mag;
    if (norm <= 1) step = mag;
    else if (norm <= 2) step = 2 * mag;
    else if (norm <= 2.5) step = 2.5 * mag;
    else if (norm <= 5) step = 5 * mag;
    else step = 10 * mag;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step * 0.5 && ticks.length < 200; v += step) {
      ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
    }
    return { min: lo, max: hi, ticks: ticks };
  }

  // plotLine：手绘折线图：网格、刻度、图例、高亮点；轨迹/速度/加速度/U 曲线共用。
  function plotLine(canvas, series, opts) {
    opts = opts || {};
    const c = canvas2d(canvas);
    const ctx = c.ctx, w = c.w, h = c.h;
    ctx.fillStyle = '#0d1015';
    ctx.fillRect(0, 0, w, h);
    const sets = (series || []).filter((s) => s && s.points && s.points.length);
    if (!sets.length) { centerText(ctx, w, h, opts.empty || '暂无数据'); return; }
    const pad = Object.assign({ l: 58, r: 18, t: opts.legend === false ? 16 : 32, b: 40 }, opts.pad || {});

    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    sets.forEach((s) => s.points.forEach((p) => {
      if (!isFinite(p.x) || !isFinite(p.y)) return;
      if (p.x < xmin) xmin = p.x;
      if (p.x > xmax) xmax = p.x;
      if (p.y < ymin) ymin = p.y;
      if (p.y > ymax) ymax = p.y;
    }));
    if (!isFinite(xmin)) { centerText(ctx, w, h, opts.empty || '暂无数据'); return; }
    if (opts.xRange) { xmin = opts.xRange[0]; xmax = opts.xRange[1]; }
    if (opts.yRange) { ymin = opts.yRange[0]; ymax = opts.yRange[1]; }
    if (opts.zeroY) { if (ymin > 0) ymin = 0; if (ymax < 0) ymax = 0; }

    const xs = niceScale(xmin, xmax, opts.xTicks || 6);
    const ys = niceScale(ymin, ymax, opts.yTicks || 5);
    const plotW = Math.max(10, w - pad.l - pad.r);
    const plotH = Math.max(10, h - pad.t - pad.b);
    const xr = (xs.max - xs.min) || 1, yr = (ys.max - ys.min) || 1;
    const px = (v) => pad.l + (v - xs.min) / xr * plotW;
    const py = (v) => opts.invertY
      ? pad.t + (v - ys.min) / yr * plotH
      : pad.t + plotH - (v - ys.min) / yr * plotH;

    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'middle';

    xs.ticks.forEach((v) => {
      const X = px(v);
      ctx.strokeStyle = 'rgba(42,47,58,0.8)';
      ctx.beginPath(); ctx.moveTo(X, pad.t); ctx.lineTo(X, pad.t + plotH); ctx.stroke();
      ctx.fillStyle = '#6b7385';
      ctx.textAlign = 'center';
      ctx.fillText(fmtTick(v), X, h - pad.b + 14);
    });
    ctx.textAlign = 'right';
    ys.ticks.forEach((v) => {
      const Y = py(v);
      ctx.strokeStyle = 'rgba(42,47,58,0.8)';
      ctx.beginPath(); ctx.moveTo(pad.l, Y); ctx.lineTo(pad.l + plotW, Y); ctx.stroke();
      ctx.fillStyle = '#6b7385';
      ctx.fillText(fmtTick(v), pad.l - 8, Y);
    });
    ctx.strokeStyle = '#39404e';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, plotW, plotH);

    if (opts.xLabel) {
      ctx.fillStyle = '#8b93a7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(opts.xLabel, pad.l + plotW / 2, h - 6);
    }
    if (opts.yLabel) {
      ctx.save();
      ctx.translate(13, pad.t + plotH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#8b93a7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(opts.yLabel, 0, 0);
      ctx.restore();
    }

    sets.forEach((s, si) => {
      const color = s.color || CHART_COLORS[si % CHART_COLORS.length];
      const pts = s.points.filter((p) => isFinite(p.x) && isFinite(p.y));
      if (!pts.length) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = s.width || 1.6;
      if (!opts.dots) {
        ctx.beginPath();
        pts.forEach((p, i) => {
          const X = px(p.x), Y = py(p.y);
          if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
        });
        ctx.stroke();
      } else {
        pts.forEach((p) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(px(p.x), py(p.y), 1.7, 0, TAU);
          ctx.fill();
        });
        if (pts.length > 1) {
          ctx.globalAlpha = 0.55;
          ctx.beginPath();
          pts.forEach((p, i) => {
            const X = px(p.x), Y = py(p.y);
            if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
          });
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    });

    if (opts.markers) {
      opts.markers.forEach((mk) => {
        if (!mk || !isFinite(mk.x) || !isFinite(mk.y)) return;
        const X = px(mk.x), Y = py(mk.y);
        const color = mk.color || '#ffffff';
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(X - 6, Y); ctx.lineTo(X + 6, Y);
        ctx.moveTo(X, Y - 6); ctx.lineTo(X, Y + 6);
        ctx.stroke();
        if (mk.label) {
          ctx.font = '11px ui-monospace, Consolas, monospace';
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          const tw = ctx.measureText(mk.label).width;
          const tx = clamp(X + 9, pad.l + 2, pad.l + plotW - tw - 2);
          const ty = clamp(Y - 17, pad.t + 2, pad.t + plotH - 14);
          ctx.fillText(mk.label, tx, ty);
        }
      });
    }

    if (opts.legend !== false && sets.length > 1) {
      let lx = pad.l + 4;
      ctx.font = '11px ui-monospace, Consolas, monospace';
      ctx.textBaseline = 'middle';
      sets.forEach((s, si) => {
        const color = s.color || CHART_COLORS[si % CHART_COLORS.length];
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(lx, 12); ctx.lineTo(lx + 16, 12); ctx.stroke();
        ctx.fillStyle = '#8b93a7';
        ctx.textAlign = 'left';
        ctx.fillText(s.name || ('series ' + si), lx + 21, 12);
        lx += 30 + ctx.measureText(s.name || '').width;
      });
    }
  }

  /* ============================== Tab 4: picker ============================== */
  const PICK_NAMES = ['左上 TL', '右上 TR', '右下 BR', '左下 BL'];

  // drawPicker：在「点选四角/球心」画布上绘制提示与已完成点。
  function drawPicker() {
    const cv = $('pickCanvas');
    if (!cv) return;
    const a = state.analysis;
    if (!a.frameImg) {
      if (cv.width !== 960 || cv.height !== 400) { cv.width = 960; cv.height = 400; }
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#0b0d11';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = '#6b7385';
      ctx.font = '13px "Segoe UI","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('请先上传慢动作视频（probe 成功后自动载入首帧）', cv.width / 2, cv.height / 2);
      return;
    }
    const iw = a.frameImg.naturalWidth, ih = a.frameImg.naturalHeight;
    if (cv.width !== iw || cv.height !== ih) { cv.width = iw; cv.height = ih; }
    const ctx = cv.getContext('2d');
    ctx.drawImage(a.frameImg, 0, 0, iw, ih);
    const unit = Math.max(2, iw * 0.002);
    const R = Math.max(9, iw * 0.011);

    const pts = a.points;
    if (pts.length) {
      ctx.save();
      ctx.strokeStyle = 'rgba(34,211,238,0.92)';
      ctx.lineWidth = unit;
      ctx.beginPath();
      pts.forEach((p, i) => { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
      if (pts.length === 4) ctx.closePath();
      ctx.stroke();
      if (pts.length === 4) {
        ctx.fillStyle = 'rgba(34,211,238,0.10)';
        ctx.fill();
      }
      pts.forEach((p, i) => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, R, 0, TAU);
        ctx.fillStyle = 'rgba(34,211,238,0.92)';
        ctx.fill();
        ctx.fillStyle = '#04141a';
        ctx.font = 'bold ' + Math.round(R * 1.25) + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), p.x, p.y + 1);
        if (i < PICK_NAMES.length) {
          ctx.fillStyle = '#a5f3fc';
          ctx.font = Math.round(R * 1.05) + 'px "Segoe UI","Microsoft YaHei",sans-serif';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(PICK_NAMES[i], p.x + R + 6, p.y - R);
        }
      });
      ctx.restore();
    }

    if (a.ball) {
      ctx.save();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = unit;
      ctx.beginPath();
      ctx.arc(a.ball.x, a.ball.y, Math.max(4, a.ball.r), 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(a.ball.x - R, a.ball.y); ctx.lineTo(a.ball.x + R, a.ball.y);
      ctx.moveTo(a.ball.x, a.ball.y - R); ctx.lineTo(a.ball.x, a.ball.y + R);
      ctx.stroke();
      ctx.fillStyle = 'rgba(251,191,36,0.9)';
      ctx.font = Math.round(R * 1.05) + 'px "Segoe UI","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('钢球 r=' + Math.round(a.ball.r) + ' px', a.ball.x + a.ball.r + 6, a.ball.y - R);
      ctx.restore();
    } else if (pts.length === 4 && a.hover) {
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = 'rgba(251,191,36,0.7)';
      ctx.lineWidth = unit;
      ctx.beginPath();
      ctx.arc(a.hover.x, a.hover.y, Math.max(4, numVal('ballRadius', 18)), 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
  }

  // pickerPos：鼠标/触摸坐标 → canvas 像素坐标（考虑缩放）。
  function pickerPos(cv, ev) {
    const r = cv.getBoundingClientRect();
    return {
      x: (ev.clientX - r.left) * cv.width / (r.width || 1),
      y: (ev.clientY - r.top) * cv.height / (r.height || 1)
    };
  }

  // updatePickUI：更新点选进度与按钮可用状态。
  function updatePickUI() {
    const a = state.analysis;
    const hint = $('pickHint');
    if (!a.frameImg) {
      hint.textContent = '尚未载入视频。请先上传视频。';
    } else if (a.points.length < 4) {
      hint.textContent = '请点击第 ' + (a.points.length + 1) + ' 个平面角点：「' + PICK_NAMES[a.points.length] + '」（按顺时针 TL→TR→BR→BL）';
    } else if (!a.ball) {
      hint.textContent = '4 个角点已就绪。请点击钢球的初始位置（球心），圆半径可在下方输入或拖动调整。';
    } else {
      hint.textContent = '已就绪：可拖动角点/球心/圆边微调，然后点击「开始分析」。';
    }
    $('pickUndo').disabled = !(a.points.length || a.ball);
    $('pickResetBall').disabled = !a.ball;
    $('pickReset').disabled = !(a.points.length || a.ball);
    updateAnalyzeButtons();
  }

  // updateAnalyzeButtons：按输入完整度更新「开始分析」按钮状态。
  function updateAnalyzeButtons() {
    const a = state.analysis;
    const chk = $('analysisUndistort');
    const ready = !!(a.videoId && a.points.length === 4 && a.ball);
    $('analyzeBtn').disabled = !ready;
    if (!chk) return;
    chk.disabled = !state.calibration;
  }

  // onPickDown：点选事件：依次收集 4 个角点 + 球心。
  function onPickDown(ev) {
    const a = state.analysis;
    if (!a.frameImg) return;
    const cv = $('pickCanvas');
    const p = pickerPos(cv, ev);
    const hitR = Math.max(14, cv.width * 0.016);
    for (let i = 0; i < a.points.length; i++) {
      if (dist2(a.points[i], p) < hitR) {
        a.dragging = { type: 'plane', i: i };
        try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        return;
      }
    }
    if (a.ball) {
      const d = dist2(a.ball, p);
      if (d < hitR) {
        a.dragging = { type: 'ball' };
        try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        return;
      }
      if (Math.abs(d - a.ball.r) < hitR * 0.9) {
        a.dragging = { type: 'radius' };
        try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        return;
      }
    }
    if (a.points.length < 4) {
      a.points.push({ x: p.x, y: p.y });
    } else if (!a.ball) {
      a.ball = { x: p.x, y: p.y, r: Math.max(4, numVal('ballRadius', 18)) };
      $('ballRadius').value = trimNum(a.ball.r, 1);
    }
    a.hover = p;
    updatePickUI();
    drawPicker();
  }

  // onPickMove：点选过程跟随绘制。
  function onPickMove(ev) {
    const a = state.analysis;
    if (!a.frameImg) return;
    const cv = $('pickCanvas');
    const p = pickerPos(cv, ev);
    if (a.dragging) {
      if (a.dragging.type === 'plane') {
        a.points[a.dragging.i] = { x: p.x, y: p.y };
      } else if (a.dragging.type === 'ball' && a.ball) {
        a.ball.x = p.x;
        a.ball.y = p.y;
      } else if (a.dragging.type === 'radius' && a.ball) {
        a.ball.r = Math.max(4, dist2(a.ball, p));
        $('ballRadius').value = trimNum(a.ball.r, 1);
      }
      drawPicker();
      return;
    }
    a.hover = p;
    if (a.points.length === 4 && !a.ball) drawPicker();
  }

  // onPickUp：结束点选。
  function onPickUp() {
    state.analysis.dragging = null;
  }

  // loadAnalysisVideo：Tab4 上传/载入视频并取首帧用于点选。
  async function loadAnalysisVideo(file) {
    const meta = $('analysisVideoMeta');
    meta.textContent = '正在上传并探测视频 ' + file.name + ' …';
    $('analysisResult').classList.add('hidden');
    state.analysis.result = null;
    const j = await probeVideoFile(file);
    const a = state.analysis;
    a.videoId = j.video_id;
    a.probe = j;
    a.points = [];
    a.ball = null;
    a.hover = null;

    let fps = null;
    if (isFinite(j.fps) && j.fps > 0) fps = Number(j.fps);
    else if (isFinite(j.fps_reported) && j.fps_reported > 30) fps = j.fps_reported;
    if (!fps) fps = 960;
    $('analysisFps').value = Math.round(fps * 100) / 100;

    meta.textContent = probeMetaText(j);
    const frameUrl = '/api/video/frame?video_id=' + encodeURIComponent(j.video_id) + '&frame=0&t=' + Date.now();
    a.frameImg = await loadImage(frameUrl);
    if (!$('ballRadius').value || Number($('ballRadius').value) <= 0) {
      $('ballRadius').value = Math.max(6, Math.round(Math.max(j.width || 960, j.height || 540) * 0.015));
    }
    drawPicker();
    updatePickUI();
    const fpsWarn = (isFinite(j.fps_reported) && j.fps_reported > 0 && Math.abs(j.fps_reported - fps) > 0.01)
      ? '（fps_reported=' + trimNum(j.fps_reported, 2) + '，已由后端换算）'
      : '';
    setStatus($('analyzeStatus'), '已载入：' + (j.width || '?') + '×' + (j.height || '?') + '，' + (j.frames || '?') +
      ' 帧，默认 fps=' + trimNum(fps, 2) + fpsWarn + '。手机 960fps 常被容器写成 30，请核对后手动改正。请依次点选 4 个平面角点。', 'ok');
  }

  // runAnalysis：调用 /api/analyze：逐帧跟踪 + 状态计算 + U 曲线 + 方向判定，渲染所有结果。
  async function runAnalysis() {
    const a = state.analysis;
    if (!a.videoId) { toast('请先上传视频', 'warn'); return; }
    if (a.points.length !== 4) { toast('请点选 4 个平面角点', 'warn'); return; }
    if (!a.ball) { toast('请点选钢球初始位置', 'warn'); return; }
    const cv = $('pickCanvas');
    const scaleX = (a.probe && a.probe.width ? a.probe.width : cv.width) / cv.width;
    const scaleY = (a.probe && a.probe.height ? a.probe.height : cv.height) / cv.height;
    const undist = !!($('analysisUndistort').checked && state.calibration);
    if ($('analysisUndistort').checked && !state.calibration) {
      toast('勾选了去畸变，但未选择标定档', 'warn');
      return;
    }
    const wmm = numVal('planeWidth', 210);
    const hmm = numVal('planeHeight', 148);
    if (!(wmm > 0 && hmm > 0)) { toast('plane 的宽高必须为正数（mm）', 'warn'); return; }

    const body = {
      video_id: a.videoId,
      undistort: undist,
      fps: numVal('analysisFps', 960),
      frame_start: 0,
      frame_end: 0,
      plane: {
        points: a.points.map((p) => [p.x * scaleX, p.y * scaleY]),
        width_mm: wmm,
        height_mm: hmm
      },
      ball: {
        x: a.ball.x * scaleX,
        y: a.ball.y * scaleY,
        r: Math.max(2, a.ball.r * (scaleX + scaleY) / 2),
        mode: $('analysisBallMode').value || 'auto'
      },
      n_max: Math.max(2, intVal('analysisNmax', 30)),
      horizon: Math.max(0, intVal('analysisHorizon', 10)),
      target_ring_mm: Math.max(0, numVal('analysisTargetRing', 0))
    };
    if (state.calibration) body.calib_id = state.calibration.id;

    const statusEl = $('analyzeStatus');
    const t0 = Date.now();
    setStatus(statusEl, '正在分析：跟踪钢球、反演速度/加速度、外推并评估 U 型曲线…', 'warn');
    const timer = setInterval(() => {
      setStatus(statusEl, '正在分析… 已用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s（帧数越多越慢）', 'warn');
    }, 700);
    try {
      const j = await apiJson('/api/analyze', body);
      if (!j || !j.ok) throw new Error((j && j.error) || '分析失败');
      renderAnalysis(j);
      const n = (j.trajectory || []).length;
      setStatus(statusEl, '分析完成：job ' + j.job_id + '，轨迹点 ' + n + ' 个，用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s', 'ok');
      toast('分析完成，结果已显示', 'ok');
    } finally {
      clearInterval(timer);
    }
  }

  /* ============================== Tab 4: results ============================== */
  // drawTrajectory：绘制轨迹缩略图（mm 坐标，等比例）。
  function drawTrajectory(res) {
    const traj = Array.isArray(res.trajectory) ? res.trajectory : [];
    const pts = traj.map((p) => ({
      x: p.x_mm != null ? p.x_mm : p.x_px,
      y: p.y_mm != null ? p.y_mm : p.y_px
    })).filter((p) => isFinite(p.x) && isFinite(p.y));
    const markers = [];
    if (pts.length) {
      markers.push({ x: pts[0].x, y: pts[0].y, color: '#34d399', label: '起点' });
      markers.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, color: '#f472b6', label: '终点' });
    }
    plotLine($('trajCanvas'), [{ name: '轨迹', color: '#22d3ee', points: pts }], {
      dots: true,
      invertY: true,
      xLabel: 'x (mm)',
      yLabel: 'y (mm)',
      markers: markers,
      empty: '没有轨迹数据'
    });
    $('trajCount').textContent = pts.length ? pts.length + ' 个点' : '';
  }

  // statesFor：取出当前 method 对应的状态表。
  function statesFor(res) {
    const method = state.analysis.method;
    const by = res && res.states_by_method;
    if (by && Array.isArray(by[method]) && by[method].length) return by[method];
    const all = res && Array.isArray(res.states) ? res.states : [];
    const filtered = all.filter((s) => !s.method || s.method === method);
    return filtered.length ? filtered : all;
  }

  // methodNames：规范化后端返回的方法名列表。
  function methodNames(res) {
    const names = [];
    const add = (m) => { if (m && names.indexOf(m) < 0) names.push(m); };
    if (res.states_by_method && typeof res.states_by_method === 'object') {
      Object.keys(res.states_by_method).forEach(add);
    }
    (res.states || []).forEach((s) => add(s && s.method));
    (res.u_curve || []).forEach((u) => add(u && u.method));
    return names;
  }

  // sortMethods：按 diff/poly2/kalman 固定顺序排序。
  function sortMethods(methods) {
    const order = ['diff', 'poly2', 'kalman'];
    return methods.sort((a, b) => {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
    });
  }

  function drawSpeedAccel(res) {
    const rows = statesFor(res).filter((s) => s && isFinite(s.t_ms));
    const t = (r) => (isFinite(r.t_ms) ? r.t_ms : 0) / 1000;
    const speedPts = rows.map((r) => ({ x: t(r), y: r.speed_mm_s }));
    const accPts = rows.map((r) => {
      const ax = isFinite(r.ax_mm_s2) ? r.ax_mm_s2 : 0;
      const ay = isFinite(r.ay_mm_s2) ? r.ay_mm_s2 : 0;
      return { x: t(r), y: Math.hypot(ax, ay) };
    });
    plotLine($('speedCanvas'), [{ name: 'speed', color: '#22d3ee', points: speedPts }], {
      xLabel: '时间 (s)', yLabel: '速率 (mm/s)', legend: false, zeroY: true,
      empty: '该 method 无 states 数据'
    });
    plotLine($('accelCanvas'), [{ name: '|a|', color: '#f472b6', points: accPts }], {
      xLabel: '时间 (s)', yLabel: '|a| (mm/s²)', legend: false, zeroY: true,
      empty: '该 method 无 states 数据'
    });
  }

  function renderUCurveLegend(series) {
    const host = $('ucurveLegend');
    if (!host) return;
    host.innerHTML = '';
    series.forEach((s) => {
      const item = document.createElement('span');
      item.className = 'item';
      const sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = s.color;
      item.appendChild(sw);
      let best = null;
      s.points.forEach((p) => { if (!best || p.y < best.y) best = p; });
      const txt = s.name + (best ? ' · 最小 ' + fmt(best.y, 3) + ' mm @ N=' + best.x : '');
      item.appendChild(document.createTextNode(txt));
      host.appendChild(item);
    });
  }

  function drawUCurve(res) {
    const groups = {};
    (res.u_curve || []).forEach((u) => {
      if (!u || !isFinite(u.N) || !isFinite(u.err_mm)) return;
      (groups[u.method] = groups[u.method] || []).push({ x: u.N, y: u.err_mm });
    });
    const order = ['diff', 'poly2', 'kalman'];
    const methods = Object.keys(groups).sort((a, b) => {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
    });
    const series = methods.map((m, i) => ({
      name: m,
      color: CHART_COLORS[i % CHART_COLORS.length],
      points: groups[m].sort((a, b) => a.x - b.x)
    }));
    const markers = [];
    if (res.best_n && isFinite(res.best_n.N) && isFinite(res.best_n.err_mm)) {
      markers.push({
        x: res.best_n.N, y: res.best_n.err_mm, color: '#34d399',
        label: '最优 N=' + res.best_n.N + ' · ' + fmt(res.best_n.err_mm, 3) + ' mm' +
          (res.best_n.method ? ' · ' + res.best_n.method : '')
      });
    }
    plotLine($('ucurveCanvas'), series, {
      dots: true,
      legend: false,
      zeroY: true,
      xLabel: 'N（使用帧数）',
      yLabel: '外推误差 err (mm)',
      markers: markers,
      empty: '没有 U 型曲线数据'
    });
    renderUCurveLegend(series);
    $('bestNHint').textContent = res.best_n
      ? '最优 N=' + res.best_n.N + ' · err=' + fmt(res.best_n.err_mm, 3) + ' mm' +
        (res.best_n.method ? ' · method=' + res.best_n.method : '')
      : '（后端未返回 best_n）';
  }

  function renderStatesTable(res) {
    const table = $('statesTable');
    const all = statesFor(res);
    const rows = all.slice(0, 30);
    const cols = ['#', 't (s)', 'x (mm)', 'y (mm)', 'vx', 'vy', 'ax', 'ay', '|v|', 'method'];
    const total = (res.states_by_method && res.states_by_method[state.analysis.method] ? res.states_by_method[state.analysis.method].length : all.length);
    let html = '<thead><tr>' + cols.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>';
    if (!rows.length) {
      html += '<tr><td colspan="' + cols.length + '">该 method 无 states 数据（后端可能只输出一种方法）</td></tr>';
    }
    rows.forEach((r, i) => {
      html += '<tr>' +
        '<td>' + (r.frame != null ? r.frame : i) + '</td>' +
        '<td>' + fmt((isFinite(r.t_ms) ? r.t_ms : 0) / 1000, 3) + '</td>' +
        '<td>' + fmt(r.x_mm, 2) + '</td>' +
        '<td>' + fmt(r.y_mm, 2) + '</td>' +
        '<td>' + fmt(r.vx_mm_s, 1) + '</td>' +
        '<td>' + fmt(r.vy_mm_s, 1) + '</td>' +
        '<td>' + fmt(r.ax_mm_s2, 1) + '</td>' +
        '<td>' + fmt(r.ay_mm_s2, 1) + '</td>' +
        '<td>' + fmt(r.speed_mm_s, 1) + '</td>' +
        '<td>' + (r.method || '—') + '</td>' +
        '</tr>';
    });
    html += '</tbody>';
    table.innerHTML = html;
    $('tableMethodHint').textContent = 'method = ' + state.analysis.method + ' · 显示 ' + rows.length + ' / ' + total + ' 行';
  }

  function summaryItems(res) {
    const nFrames = isFinite(res.n_frames) ? res.n_frames : (res.trajectory || []).length;
    const plane = res.plane || {};
    const rect = Array.isArray(plane.rect_size)
      ? plane.rect_size.map((v) => fmt(v, 1)).join(' × ') + ' mm'
      : '—';
    const items = [
      ['帧率', fmt(res.fps, 1) + ' fps'],
      ['帧区间', (res.frame_start != null ? res.frame_start : '?') + ' – ' + (isFinite(res.frame_end) && res.frame_end > 0 ? res.frame_end - 1 : '?')],
      ['分析帧数', String(nFrames)],
      ['平面尺度', isFinite(plane.mm_per_px) ? fmt(plane.mm_per_px, 4) + ' mm/px' : '—'],
      ['平面尺寸', rect],
      ['最优 N', res.best_n ? String(res.best_n.N) + (res.best_n.method ? ' · ' + res.best_n.method : '') : '—'],
      ['最小误差', res.best_n ? fmt(res.best_n.err_mm, 3) + ' mm' : '—'],
      ['轨迹点', String((res.trajectory || []).length)]
    ];
    const host = $('resultSummary');
    host.innerHTML = '';
    items.forEach((it) => {
      const d = document.createElement('div');
      d.className = 'kpi';
      const l = document.createElement('span');
      l.className = 'kpi-label';
      l.textContent = it[0];
      const v = document.createElement('span');
      v.className = 'kpi-value';
      v.textContent = it[1];
      d.appendChild(l);
      d.appendChild(v);
      host.appendChild(d);
    });
  }

  function renderDirection(dir) {
    const segs = (dir && Array.isArray(dir.segments)) ? dir.segments : [];
    const cov = (dir && dir.coverage) ? dir.coverage : {};
    const timeline = $('directionTimeline');
    timeline.innerHTML = '';
    const total = segs.length ? (segs[segs.length - 1].end_s || 0) : 0;
    segs.forEach((s) => {
      const d = document.createElement('div');
      d.className = 'seg ' + (DIR_COLOR[s.label] ? 'seg-' + s.label : 'seg-other');
      const span = Math.max(0, (s.end_s || 0) - (s.start_s || 0));
      d.style.width = total > 0 ? (span / total * 100).toFixed(3) + '%' : (100 / segs.length).toFixed(3) + '%';
      d.title = fmt(s.start_s, 2) + '–' + fmt(s.end_s, 2) + ' s · ' + (DIR_LABEL[s.label] || s.label || '?') +
        (isFinite(s.mean_speed_mm_s) ? ' · ' + fmt(s.mean_speed_mm_s, 1) + ' mm/s' : '');
      timeline.appendChild(d);
    });
    $('directionTotal').textContent = total ? total.toFixed(2) + ' s' : '—';

    const keys = Object.keys(cov).filter((k) => isFinite(cov[k]));
    const nonzero = keys.filter((k) => cov[k] > 0.0005);
    const shown = nonzero.length ? nonzero : keys;
    const dominant = shown.slice().sort((a, b) => cov[b] - cov[a])[0];
    const relative = dir && dir.relative === true || !!(cov.relative_cw != null || cov.relative_ccw != null);
    let text = relative
      ? '未提供转盘转速 ω：方向按轨迹相对圆心的角速度符号判定为 relative_cw / relative_ccw。'
      : '方向判定标签：co_rotating（同向共转）/ counter_rotating（反向）/ stick_slip（黏滑打滑）。';
    if (dominant) text += ' 主导状态：' + (DIR_LABEL[dominant] || dominant) + '（' + pct(cov[dominant]) + '）。';
    if (relative && dir && isFinite(dir.omega_rpm)) {
      text += ' 后端由轨迹估计 ω ≈ ' + fmt(dir.omega_rpm, 2) + ' rpm（仅参考；若已知转盘转速，可在后端请求中传 omega_rpm 得到同向/反向判定）。';
    }
    if (!segs.length) text = '后端未返回方向分段。';
    $('directionNote').textContent = text;

    const order = ['co_rotating', 'counter_rotating', 'stick_slip', 'relative_cw', 'relative_ccw'];
    const host = $('directionCoverage');
    host.innerHTML = '';
    const covKeys = order.filter((k) => shown.indexOf(k) >= 0);
    covKeys.forEach((k) => {
      const row = document.createElement('div');
      row.className = 'cov-row';
      const lab = document.createElement('span');
      lab.className = 'cov-label';
      lab.textContent = DIR_LABEL[k] || k;
      const bar = document.createElement('div');
      bar.className = 'cov-bar';
      const fill = document.createElement('div');
      fill.className = 'cov-fill';
      fill.style.background = DIR_COLOR[k] || '#64748b';
      const v = cov[k] > 1.5 ? cov[k] / 100 : cov[k];
      fill.style.width = (clamp(v, 0, 1) * 100).toFixed(1) + '%';
      bar.appendChild(fill);
      const p = document.createElement('span');
      p.className = 'cov-pct';
      p.textContent = pct(cov[k]);
      row.appendChild(lab);
      row.appendChild(bar);
      row.appendChild(p);
      host.appendChild(row);
    });
  }

  function buildMethodSwitch(res) {
    const host = $('methodSwitch');
    host.innerHTML = '';
    const methods = sortMethods(methodNames(res));
    if (!methods.length) methods.push('poly2');
    const preferred = methods.indexOf('poly2') >= 0 ? 'poly2' : methods[0];
    if (methods.indexOf(state.analysis.method) < 0) state.analysis.method = preferred;
    methods.forEach((m) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = m;
      if (m === state.analysis.method) b.classList.add('active');
      b.addEventListener('click', () => {
        state.analysis.method = m;
        $$('button', host).forEach((x) => x.classList.toggle('active', x.textContent === m));
        const r = state.analysis.result;
        if (r) {
          drawSpeedAccel(r);
          renderStatesTable(r);
        }
      });
      host.appendChild(b);
    });
  }

  function renderPreviewFrames(frames) {
    const host = $('previewFrames');
    host.innerHTML = '';
    const list = Array.isArray(frames) ? frames : [];
    if (!list.length) {
      const d = document.createElement('div');
      d.className = 'empty-hint';
      d.textContent = '后端未返回叠加预览帧（overlay.zip 中按若干帧间隔抽取了预览图）。';
      host.appendChild(d);
      return;
    }
    list.forEach((src, i) => {
      const img = document.createElement('img');
      img.src = src;
      img.alt = '预览帧 ' + i;
      img.loading = 'lazy';
      img.addEventListener('click', () => openModal(src, '叠加预览帧 ' + (i + 1)));
      host.appendChild(img);
    });
  }

  function renderNotes(notes) {
    const host = $('notesList');
    host.innerHTML = '';
    const list = Array.isArray(notes) ? notes : [];
    const ul = document.createElement('ul');
    if (!list.length) {
      const li = document.createElement('li');
      li.textContent = '（后端未返回 notes）';
      ul.appendChild(li);
    }
    list.forEach((n) => {
      const li = document.createElement('li');
      li.textContent = n;
      ul.appendChild(li);
    });
    host.appendChild(ul);
  }

  function drawAllCharts() {
    const res = state.analysis.result;
    if (!res) return;
    const panel = $('panel-analyze');
    if (panel && !panel.classList.contains('active')) return;
    if ($('analysisResult').classList.contains('hidden')) return;
    drawTrajectory(res);
    drawSpeedAccel(res);
    drawUCurve(res);
    renderStatesTable(res);
  }

  function renderAnalysis(res) {
    state.analysis.result = res;
    $('analysisResult').classList.remove('hidden');
    $('resultJobId').textContent = res.job_id || '—';

    const csv = res.csv_url || (res.job_id ? '/api/jobs/' + res.job_id + '/trajectory.csv' : '#');
    const zip = res.overlay_url || (res.job_id ? '/api/jobs/' + res.job_id + '/overlay.zip' : '#');
    $('downloadCsv').href = csv;
    $('downloadOverlay').href = zip;
    $('downloadOverlay').classList.toggle('hidden', !res.overlay_url);

    const link = $('overlayLink');
    if (res.overlay_url) {
      link.href = res.overlay_url;
      link.classList.remove('hidden');
    } else {
      link.classList.add('hidden');
    }

    summaryItems(res);
    renderDirection(res.direction);
    buildMethodSwitch(res);
    renderPreviewFrames(res.preview_frames);
    renderNotes(res.notes);
    drawAllCharts();

    $('analysisResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ============================== wiring ============================== */
  function initHeader() {
    $('calibSelect').addEventListener('change', (e) => {
      applyCalibration(e.target.value);
      $('calibDeleteBtn').disabled = !state.calibration;
      if (state.calibration) toast('当前标定档：' + (state.calibration.name || state.calibration.id), 'ok', 2200);
    });
    $('calibRefreshBtn').addEventListener('click', () => {
      run($('calibRefreshBtn'), async () => { await refreshCalibList(); });
    });
    $('calibDeleteBtn').addEventListener('click', deleteCalibration);
    $('calibDeleteBtn').disabled = true;
  }

  function initCalibTab() {
    $('camRefresh').addEventListener('click', () => enumerateCameras($('camSelect')));
    $('camStart').addEventListener('click', startCam);
    $('camStop').addEventListener('click', stopCam);
    $('camSnap').addEventListener('click', () => { run($('camSnap'), snapSample); });

    $('sampleUpload').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      setStatus($('calibStatus'), '正在读取 ' + files.length + ' 张图片…', 'warn');
      try {
        for (const f of files) {
          const durl = await readAsDataURL(f);
          await addSampleFromDataUrl(durl, f.name);
        }
        setStatus($('calibStatus'), '已加入 ' + files.length + ' 张图片（共 ' + state.samples.length + ' 张采样）。', 'ok');
        toast('已加入 ' + files.length + ' 张图片', 'ok');
      } catch (err) {
        showError(err);
      }
    });
    $('sampleSelectAll').addEventListener('click', () => {
      state.samples.forEach((s) => { s.selected = true; });
      renderSamples();
    });
    $('sampleSelectNone').addEventListener('click', () => {
      state.samples.forEach((s) => { s.selected = false; });
      renderSamples();
    });
    $('sampleClear').addEventListener('click', () => {
      if (!state.samples.length) return;
      if (!window.confirm('清空全部 ' + state.samples.length + ' 张采样图片？')) return;
      state.samples = [];
      state.activeSampleId = null;
      renderSamples();
    });

    $('detectBtn').addEventListener('click', async () => {
      await run($('detectBtn'), detectCorners);
      updateSampleButtons();
    });
    $('runCalibBtn').addEventListener('click', async () => {
      await run($('runCalibBtn'), runCalibration);
      updateSampleButtons();
    });
    $('calibSaveBtn').addEventListener('click', async () => {
      await run($('calibSaveBtn'), saveCalibration);
    });

    $('mjpegOpen').addEventListener('click', () => {
      const u = ($('mjpegUrl').value || '').trim();
      if (!u) { toast('请填写手机 IP Webcam 的 MJPEG 地址', 'warn'); return; }
      $('mjpegImg').src = '/api/proxy/mjpeg?url=' + encodeURIComponent(u) + '&t=' + Date.now();
      $('mjpegBox').classList.remove('hidden');
      toast('正在通过同源代理加载 MJPEG（仅预览；采样请用虚拟摄像头）', 'ok', 4200);
    });
    $('mjpegClose').addEventListener('click', () => {
      $('mjpegBox').classList.add('hidden');
      $('mjpegImg').removeAttribute('src');
    });

    renderSamples();
    enumerateCameras($('camSelect'));
    enumerateCameras($('liveCamSelect'));
  }

  function initLiveTab() {
    $('liveCamRefresh').addEventListener('click', () => enumerateCameras($('liveCamSelect')));
    $('liveCamStart').addEventListener('click', startLiveCamera);
    $('liveCamStop').addEventListener('click', stopLiveCamera);

    $('liveImageInput').addEventListener('change', async (e) => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (!f) return;
      try { await loadLiveImage(f); } catch (err) { showError(err); }
    });

    $('liveUndistortToggle').addEventListener('change', (e) => {
      state.live.showUndistort = e.target.checked;
      if (state.live.image) renderLive();
    });
    $('liveCompareBtn').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      state.live.hold = true;
      if (state.live.image) renderLive();
    });
    const release = () => {
      if (!state.live.hold) return;
      state.live.hold = false;
      if (state.live.image) renderLive();
    };
    $('liveCompareBtn').addEventListener('pointerup', release);
    $('liveCompareBtn').addEventListener('pointerleave', release);
    $('liveCompareBtn').addEventListener('pointercancel', release);

    $('liveDownload').addEventListener('click', downloadLiveFrame);

    $('liveFps').textContent = '—';
    $('liveMs').textContent = '—';
    updateLiveButtons();
  }

  function initMediaTab() {
    $('mediaImageInput').addEventListener('change', async (e) => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (!f) return;
      await onMediaImage(f);
    });
    $('mediaImageDownload').addEventListener('click', downloadMediaImage);

    $('mediaVideoInput').addEventListener('change', async (e) => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (!f) return;
      try {
        await run($('mediaVideoInput').closest('.btn') || null, async () => { await onMediaVideo(f); });
      } catch (err) { showError(err); }
    });

    const load = () => showMediaFrame(intVal('frameIndex', 0));
    $('frameLoad').addEventListener('click', load);
    $('frameIndex').addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });
    $('framePrev').addEventListener('click', () => showMediaFrame(state.media.frame - 1));
    $('frameNext').addEventListener('click', () => showMediaFrame(state.media.frame + 1));
    $('frameSlider').addEventListener('input', (e) => showMediaFrame(parseInt(e.target.value, 10) || 0));
    $('frameBefore').addEventListener('error', () => toast('原始帧加载失败（视频可能已失效，请重新上传）', 'err'));
    $('frameAfter').addEventListener('error', () => toast('去畸变帧加载失败（请检查标定档）', 'err'));

    $('videoExportBtn').addEventListener('click', () => {
      const n = $('videoExportNotice');
      n.classList.toggle('hidden');
      if (!n.classList.contains('hidden')) n.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    $('exportDownloadFrame').addEventListener('click', downloadCurrentUndistortedFrame);
    $('exportGotoAnalysis').addEventListener('click', () => switchTab('analyze'));
  }

  function initAnalyzeTab() {
    $('analysisVideoInput').addEventListener('change', async (e) => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (!f) return;
      const prev = $('analysisVideoMeta').textContent;
      try {
        await run(null, async () => { await loadAnalysisVideo(f); });
      } catch (err) {
        $('analysisVideoMeta').textContent = prev;
        showError(err);
      }
    });

    const cv = $('pickCanvas');
    cv.addEventListener('pointerdown', onPickDown);
    cv.addEventListener('pointermove', onPickMove);
    cv.addEventListener('pointerup', onPickUp);
    cv.addEventListener('pointercancel', onPickUp);
    cv.addEventListener('pointerleave', () => {
      state.analysis.hover = null;
      if (state.analysis.points.length === 4 && !state.analysis.ball) drawPicker();
    });

    $('ballRadius').addEventListener('input', () => {
      const a = state.analysis;
      if (a.ball) {
        a.ball.r = Math.max(4, numVal('ballRadius', 18));
        drawPicker();
      }
    });

    $('pickUndo').addEventListener('click', () => {
      const a = state.analysis;
      if (a.ball) a.ball = null;
      else if (a.points.length) a.points.pop();
      updatePickUI();
      drawPicker();
    });
    $('pickResetBall').addEventListener('click', () => {
      state.analysis.ball = null;
      updatePickUI();
      drawPicker();
    });
    $('pickReset').addEventListener('click', () => {
      state.analysis.points = [];
      state.analysis.ball = null;
      updatePickUI();
      drawPicker();
    });

    $('analysisUndistort').addEventListener('change', () => {
      analyzeCalibHint();
      if ($('analysisUndistort').checked && !state.calibration) {
        toast('请先在顶部选择一个标定档', 'warn');
        $('analysisUndistort').checked = false;
        analyzeCalibHint();
      }
    });
    $('analyzeBtn').addEventListener('click', async () => {
      await run($('analyzeBtn'), runAnalysis);
      updateAnalyzeButtons();
    });

    drawPicker();
    updatePickUI();
    analyzeCalibHint();
  }

  function initModal() {
    $$('[data-close="modal"]').forEach((el) => el.addEventListener('click', closeModal));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeModal();
    });
  }

  function init() {
    initModal();
    initHeader();
    initCalibTab();
    initLiveTab();
    initMediaTab();
    initAnalyzeTab();
    $$('#tabNav .tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    checkHealth().then((ok) => {
      if (ok) refreshCalibList(null, true);
    });
    setInterval(checkHealth, 12000);

    window.addEventListener('focus', () => {
      if (!state.healthOk) checkHealth();
    });
    window.addEventListener('resize', debounce(() => {
      if (state.analysis.result) drawAllCharts();
      if (state.analysis.frameImg) drawPicker();
    }, 200));
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        enumerateCameras($('camSelect'));
        enumerateCameras($('liveCamSelect'));
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
