/* ============================================================
 * 车模 3D 查看器（Three.js r147 全局版 + GLTFLoader）
 * 模型：./car.glb（2023 Chery Arrizo 8，Sketchfab @Ddiaz Design，CC BY-NC-SA 4.0）
 *       彩蛋模型 ./gunslinger.glb（Dark Nun Gunslinger，Sketchfab @Lucia Nasser，CC BY 4.0）
 *
 * 交互：
 *   - 左右拖动：绕车身 360° 旋转（带惯性）
 *   - 上下拖动（鼠标）：微调俯仰
 *   - 双击 / 双击屏幕：复位到当前预设视角
 *   - 三连击（700ms 内快速点三下）：车模 ⇄ 彩蛋模型（彩蛋模型按需懒加载，之后常驻内存秒切）
 *   - 45° / 俯视 按钮：平滑切换预设机位（由 app.js 调 setView，作用于当前激活模型）
 * 降级：WebGL 不可用、或车模加载失败 → 不做任何事，页面保持原来的静态车图。
 *       彩蛋模型加载失败 → 保持当前车模，不影响页面与已有功能。
 * ============================================================ */
(function () {
  'use strict';
  if (typeof THREE === 'undefined' || !THREE.WebGLRenderer) return;

  // 两个模型各自的取景 / 预设视角 / 地面投影参数
  //   targetRatio / targetLift：取景目标点 = min.y + h * targetRatio + targetLift（抬高目标点 → 模型落在画面中下部）
  //   bounds：fitDistanceFor 的 NDC 安全框（x 左右对称；top / bottom 分别对应上 / 下边界，bottom 为负数）
  var SPECS = {
    car: {
      url: './car.glb',
      label: '3D 车模加载中',
      presets: {
        '45': { yaw: -33, pitch: 77 },
        'top': { yaw: 180, pitch: 8 }
      },
      defaultView: '45',
      targetRatio: 0.42,
      targetLift: 0.55,
      bounds: { x: 0.95, top: 0.92, bottom: -0.92 },
      shadowScale: [1, 1],
      shadowOpacity: 0.95
    },
    bonus: {
      url: './gunslinger.glb',
      label: '彩蛋模型加载中',
      presets: {
        '45': { yaw: 68, pitch: 80 },
        'top': { yaw: 90, pitch: 8 }
      },
      defaultView: '45',
      // 人形模型：目标点在模型高度一半（人物居中），上方给 HUD 留白、下方不压到底部渐隐
      targetRatio: 0.5,
      targetLift: 0,
      bounds: { x: 0.88, top: 0.66, bottom: -0.80 },
      shadowScale: [0.11, 0.16],
      shadowOpacity: 0.55
    }
  };

  var DRAG_YAW = 0.42;     // 每像素横向拖动转过的角度
  var DRAG_PITCH = 0.16;   // 每像素纵向拖动改变俯仰的角度
  var PITCH_MIN = 10, PITCH_MAX = 86;

  // 三连击手势参数
  var TAP_MOVE = 14;        // 单次点击内按下→抬起允许的最大位移（px），超过算拖动
  var TAP_MAX_MS = 450;     // 单次点击最长按压时长
  var TAP_RADIUS = 30;      // 相邻两次点击落点允许的偏移（px）
  var TAP_GAP_MS = 360;     // 相邻两次点击的最大间隔（同时兼容原双击 320ms）
  var TRIPLE_WINDOW = 700;  // 三连击总窗口
  var DOUBLE_RESET_MS = 320; // 触屏双击复位窗口（沿用 v10.1）
  var DOUBLE_RESET_DELAY = 220; // 双击复位延迟：给第 3 下留出触发机会，三连击时不播放多余的复位动画

  var cv = {
    inited: false,
    ready: false,
    stage: null, canvas: null, loading: null, hint: null,
    renderer: null, scene: null, camera: null, model: null,
    fitCam: null, fitPts: null, fitMat: null, target: null, shadow: null,
    yaw: SPECS.car.presets['45'].yaw, pitch: SPECS.car.presets['45'].pitch, dist: 10,
    view: '45',
    mode: 'car',             // 'car' | 'bonus'
    cache: {},               // { car: { model, pts, target }, bonus: {...} }
    bounds: SPECS.car.bounds,
    bonusLoading: false,
    w: 0, h: 0,
    dragging: false, activeId: null, lastX: 0, lastY: 0, lastT: 0,
    yawVel: 0,               // 惯性：度/秒
    anim: null,              // 视角切换动画
    raf: 0,
    downX: 0, downY: 0, downT: 0, moved: false,
    tapCount: 0, tapLastT: 0, tapStartT: 0, tapX: 0, tapY: 0,
    resetTimer: 0,
    lastTs: 0
  };

  function $(id) { return document.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
  function activeSpec() { return SPECS[cv.mode] || SPECS.car; }
  function activePresets() { return activeSpec().presets; }

  /* ---------- 相机取景 ---------- */
  function camDirection(yawDeg, pitchDeg) {
    var y = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
    // pitch 从 +Y 轴量起：pitch=90 平视，pitch 越小越接近俯视
    return new THREE.Vector3(
      Math.sin(p) * Math.sin(y),
      Math.cos(p),
      Math.sin(p) * Math.cos(y)
    );
  }

  function placeCamera(cam, yawDeg, pitchDeg, dist) {
    var dir = camDirection(yawDeg, pitchDeg);
    cam.position.copy(dir).multiplyScalar(dist).add(cv.target);
    cam.lookAt(cv.target);
    cam.updateMatrixWorld(true);
  }

  // 当前朝向下刚好不出画的最短距离：用采样后的模型实际顶点判断，任意角度都尽量占满画面
  function fitDistanceFor(yawDeg, pitchDeg) {
    var pts = cv.fitPts;
    if (!pts || !pts.length || !cv.target) return 10;
    var aspect = (cv.w > 0 && cv.h > 0) ? cv.w / cv.h : 0.46;
    var cam = cv.fitCam || (cv.fitCam = new THREE.PerspectiveCamera(30, aspect, 0.1, 300));
    cam.aspect = aspect; cam.near = 0.1; cam.far = 300; cam.fov = 30;
    cam.updateProjectionMatrix();
    var m = cv.fitMat || (cv.fitMat = new THREE.Matrix4());
    var e = m.elements;
    var b = cv.bounds || SPECS.car.bounds;
    var FX = b.x, TOP = b.top, BOT = b.bottom;
    function fits(r) {
      placeCamera(cam, yawDeg, pitchDeg, r);
      m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        var w = e[3] * p.x + e[7] * p.y + e[11] * p.z + e[15];
        var x = e[0] * p.x + e[4] * p.y + e[8] * p.z + e[12];
        var y = e[1] * p.x + e[5] * p.y + e[9] * p.z + e[13];
        if (x > FX * w || x < -FX * w || y > TOP * w || y < BOT * w) return false;
      }
      return true;
    }
    var r = 4;
    for (var i = 0; i < 60 && !fits(r); i++) r *= 1.08;
    var lo = r / 1.08, hi = r, mid;
    for (var k = 0; k < 11; k++) {
      mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid; else lo = mid;
    }
    return hi;
  }

  function updateDist() {
    cv.dist = fitDistanceFor(cv.yaw, cv.pitch) * 1.015;
  }

  function applyCamera() {
    if (!cv.camera) return;
    placeCamera(cv.camera, cv.yaw, cv.pitch, cv.dist);
  }

  /* ---------- 渲染（按需，不空转耗电） ---------- */
  function renderNow() {
    if (!cv.ready || !cv.renderer) return;
    applyCamera();
    cv.renderer.render(cv.scene, cv.camera);
  }

  function schedule(ms) {
    if (cv.raf) return;
    cv.raf = requestAnimationFrame(function (ts) {
      cv.raf = 0;
      tick(ts);
    });
  }

  function tick(ts) {
    if (!cv.ready) return;
    var t = typeof ts === 'number' ? ts : now();
    var dt = cv.lastTs ? Math.min(0.05, Math.max(0.001, (t - cv.lastTs) / 1000)) : 0.016;
    cv.lastTs = t;
    var more = false;

    if (cv.anim) {
      var a = cv.anim;
      var k = clamp((t - a.t0) / a.dur, 0, 1);
      var e = 1 - Math.pow(1 - k, 3);   // easeOutCubic
      cv.yaw = a.y0 + (a.y1 - a.y0) * e;
      cv.pitch = a.p0 + (a.p1 - a.p0) * e;
      updateDist();
      if (k >= 1) { cv.yaw = a.y1; cv.pitch = a.p1; updateDist(); cv.anim = null; }
      else more = true;
    } else if (!cv.dragging && Math.abs(cv.yawVel) > 6) {
      cv.yaw += cv.yawVel * dt;
      cv.yawVel *= Math.exp(-3.4 * dt);   // 阻尼滑行
      if (Math.abs(cv.yawVel) <= 6) cv.yawVel = 0;
      updateDist();
      more = true;
    } else {
      cv.yawVel = 0;
    }

    renderNow();
    if (more) schedule();
    else cv.lastTs = 0;
  }

  /* ---------- 视角切换 ---------- */
  function animateTo(yaw1, pitch1, dur) {
    if (!cv.ready) return;
    var y0 = cv.yaw;
    var delta = ((yaw1 - y0) % 360 + 540) % 360 - 180;   // 走最短路径
    var p0 = cv.pitch;
    cv.yawVel = 0;
    cv.anim = {
      t0: now(), dur: dur || 560,
      y0: y0, y1: y0 + delta,
      p0: p0, p1: pitch1
    };
    schedule();
  }

  function setView(name) {
    var ps = activePresets();
    if (!ps[name]) return;
    cv.view = name;
    if (!cv.ready) return;
    animateTo(ps[name].yaw, ps[name].pitch, 620);
  }

  function resetView() {
    var ps = activePresets();
    var p = ps[cv.view] || ps['45'];
    animateTo(p.yaw, p.pitch, 420);
  }

  /* ---------- 模型切换（车模 ⇄ 彩蛋模型） ---------- */
  function applyShadow() {
    if (!cv.shadow) return;
    var spec = activeSpec();
    var s = spec.shadowScale || [1, 1];
    cv.shadow.scale.set(s[0], s[1], 1);
    if (cv.shadow.material) cv.shadow.material.opacity = spec.shadowOpacity != null ? spec.shadowOpacity : 0.95;
  }

  // 激活已缓存的模型：切换 scene 里的模型、取景参数，并把视角复位到该模型的默认预设
  function activateEntry(mode, viewName) {
    var entry = cv.cache[mode];
    if (!entry || !entry.model) return false;
    clearResetTimer();
    var spec = SPECS[mode] || SPECS.car;
    if (cv.model && cv.model !== entry.model && cv.model.parent === cv.scene) cv.scene.remove(cv.model);
    if (entry.model.parent !== cv.scene) cv.scene.add(entry.model);

    cv.mode = mode;
    cv.model = entry.model;
    cv.fitPts = entry.pts;
    cv.target = entry.target;
    cv.bounds = spec.bounds;
    cv.view = viewName || spec.defaultView;
    var ps = spec.presets;
    var p = ps[cv.view] || ps['45'];
    cv.yaw = p.yaw;
    cv.pitch = p.pitch;
    cv.yawVel = 0;
    cv.anim = null;
    cv.lastTs = 0;
    applyShadow();

    resize();
    if (!cv.w) { cv.w = (cv.stage && cv.stage.clientWidth) || 360; cv.h = (cv.stage && cv.stage.clientHeight) || 600; }
    if (cv.camera) {
      cv.camera.aspect = cv.w / cv.h;
      cv.camera.updateProjectionMatrix();
    }
    updateDist();
    if (cv.ready) renderNow();
    return true;
  }

  function showLoading(text) {
    if (cv.loading) {
      cv.loading.style.display = '';
      var txt = cv.loading.querySelector('.car-loading-text');
      if (txt && text) txt.textContent = text;
    }
    if (cv.stage) cv.stage.classList.add('webgl-loading');
  }

  function hideLoading() {
    if (cv.loading) cv.loading.style.display = 'none';
    if (cv.stage) cv.stage.classList.remove('webgl-loading');
  }

  // 懒加载彩蛋模型：第一次三连击才请求 ./gunslinger.glb，之后常驻内存秒切
  function loadBonus() {
    if (cv.cache.bonus) { activateEntry('bonus', SPECS.bonus.defaultView); return; }
    if (cv.bonusLoading) return;
    var spec = SPECS.bonus;
    cv.bonusLoading = true;
    showLoading(spec.label + '…');
    var loader = new THREE.GLTFLoader();
    try {
      loader.load(spec.url, function (gltf) {
        cv.bonusLoading = false;
        try {
          var entry = buildEntry(gltf, spec);
          if (!entry) { hideLoading(); return; }
          cv.cache.bonus = entry;
          hideLoading();
          activateEntry('bonus', spec.defaultView);
        } catch (err) {
          hideLoading();
          if (window.console && console.warn) console.warn('[CarViewer3D] bonus model error:', err && err.message);
        }
      }, function (xhr) {
        if (!cv.loading || !xhr || !xhr.total) return;
        var pct = Math.min(99, Math.round(xhr.loaded / xhr.total * 100));
        var txt = cv.loading.querySelector('.car-loading-text');
        if (txt) txt.textContent = spec.label + ' ' + pct + '%';
      }, function (err) {
        // 加载失败：保持当前车模，不影响页面与已有功能
        cv.bonusLoading = false;
        hideLoading();
        if (window.console && console.warn) console.warn('[CarViewer3D] bonus model load failed:', err && err.message ? err.message : err);
      });
    } catch (err) {
      cv.bonusLoading = false;
      hideLoading();
      if (window.console && console.warn) console.warn('[CarViewer3D] bonus model load failed:', err && err.message);
    }
  }

  function toggleMode() {
    if (!cv.ready) return;
    clearResetTimer();
    if (cv.mode === 'bonus') activateEntry('car', SPECS.car.defaultView);
    else loadBonus();
  }

  /* ---------- 尺寸变化 ---------- */
  function resize() {
    if (!cv.renderer || !cv.stage) return;
    var w = cv.stage.clientWidth, h = cv.stage.clientHeight;
    if (w < 10 || h < 10) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cv.w === w && cv.h === h && cv.canvas.width === pw && cv.canvas.height === ph) return;
    cv.w = w; cv.h = h;
    cv.renderer.setPixelRatio(dpr);
    cv.renderer.setSize(w, h, false);
    if (cv.camera) {
      cv.camera.aspect = w / h;
      cv.camera.updateProjectionMatrix();
    }
    if (cv.ready) {
      if (cv.camera) cv.camera.updateProjectionMatrix();
      updateDist();
      renderNow();
    }
  }

  /* ---------- 拖动交互 ---------- */
  function revealHint() {
    if (cv.hint) cv.hint.classList.add('hide');
  }

  // 点击计数：触屏双击复位（沿用 v10.1）；700ms 内三连击切换模型
  function registerTap(x, y) {
    var t = now();
    var near = cv.tapCount > 0 &&
      (t - cv.tapLastT) <= TAP_GAP_MS &&
      (t - cv.tapStartT) <= TRIPLE_WINDOW &&
      Math.abs(x - cv.tapX) <= TAP_RADIUS &&
      Math.abs(y - cv.tapY) <= TAP_RADIUS;
    if (near) {
      cv.tapCount++;
    } else {
      cv.tapCount = 1;
      cv.tapStartT = t;
      cv.tapX = x; cv.tapY = y;
    }
    cv.tapLastT = t;

    if (cv.tapCount >= 3) {
      cv.tapCount = 0; cv.tapLastT = 0; cv.tapStartT = 0;
      toggleMode();
      return;
    }
    if (cv.tapCount === 2 && (t - cv.tapStartT) <= DOUBLE_RESET_MS) {
      // 双击复位延迟 220ms 生效：如果紧接着来了第 3 下（三连击）就取消复位，避免多余的视角动画
      clearResetTimer();
      cv.resetTimer = setTimeout(function () {
        cv.resetTimer = 0;
        if (!cv.ready || cv.dragging) return;
        resetView();
      }, DOUBLE_RESET_DELAY);
    }
  }

  function clearResetTimer() {
    if (cv.resetTimer) { clearTimeout(cv.resetTimer); cv.resetTimer = 0; }
  }

  function onDown(e) {
    if (!cv.ready) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (cv.dragging) return;
    clearResetTimer();   // 新的触摸/拖动开始：取消还没生效的双击复位
    cv.anim = null;
    cv.yawVel = 0;
    cv.dragging = true;
    cv.activeId = e.pointerId;
    cv.lastX = e.clientX; cv.lastY = e.clientY; cv.lastT = now();
    cv.downX = e.clientX; cv.downY = e.clientY; cv.downT = cv.lastT; cv.moved = false;
    cv.dragYaw = cv.yaw; cv.dragPitch = cv.pitch;
    cv.stage.classList.add('dragging');
    revealHint();
    try { cv.stage.setPointerCapture(e.pointerId); } catch (err) {}
  }

  function onMove(e) {
    if (!cv.ready || !cv.dragging || e.pointerId !== cv.activeId) return;
    var dx = e.clientX - cv.lastX;
    var dy = e.clientY - cv.lastY;
    // 记录是否已经超出「点击」的位移容差：超过即视为拖动，不参与三连击判定
    if (!cv.moved && (Math.abs(e.clientX - cv.downX) > TAP_MOVE || Math.abs(e.clientY - cv.downY) > TAP_MOVE)) {
      cv.moved = true;
    }
    if (!dx && !dy) return;
    var t = now();
    var dt = Math.max(1, t - cv.lastT);
    cv.dragYaw -= dx * DRAG_YAW;
    cv.dragPitch = clamp(cv.dragPitch - dy * DRAG_PITCH, PITCH_MIN, PITCH_MAX);
    cv.yaw = cv.dragYaw;
    cv.pitch = cv.dragPitch;
    // 记录角速度（度/秒），松手后做惯性
    var inst = (-dx * DRAG_YAW) / dt * 1000;
    cv.yawVel = cv.yawVel * 0.55 + inst * 0.45;
    cv.lastX = e.clientX; cv.lastY = e.clientY; cv.lastT = t;
    updateDist();
    renderNow();
  }

  function endDrag(e) {
    if (!cv.dragging) return;
    if (e && e.pointerId !== undefined && cv.activeId !== null && e.pointerId !== cv.activeId) return;
    var wasTap = false;
    var cancelled = !!(e && (e.type === 'pointercancel' || e.type === 'touchcancel'));
    if (!cancelled && !cv.moved && e && typeof e.clientX === 'number') {
      var dur = now() - cv.downT;
      if (dur <= TAP_MAX_MS &&
          Math.abs(e.clientX - cv.downX) <= TAP_MOVE &&
          Math.abs(e.clientY - cv.downY) <= TAP_MOVE) {
        wasTap = true;
      }
    }
    cv.dragging = false;
    cv.activeId = null;
    if (cv.stage) cv.stage.classList.remove('dragging');
    // 停顿太久再松手就不滑了
    if (now() - cv.lastT > 120) cv.yawVel = 0;
    cv.lastTs = 0;
    if (Math.abs(cv.yawVel) > 6) schedule(); else cv.yawVel = 0;

    if (wasTap) {
      // 只有真正只有点击（无位移）才计入双击/三连击；拖动后松手清空计数
      registerTap(e.clientX, e.clientY);
    } else if (cv.moved || cancelled) {
      cv.tapCount = 0; cv.tapLastT = 0; cv.tapStartT = 0;
      clearResetTimer();
    }
  }

  function onDblClick(e) {
    if (!cv.ready) return;
    e.preventDefault();
    clearResetTimer();
    resetView();
  }

  /* ---------- 场景与模型 ---------- */
  function makeShadow() {
    var c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(128, 64, 6, 128, 64, 122);
    grd.addColorStop(0, 'rgba(0,0,0,0.58)');
    grd.addColorStop(0.55, 'rgba(0,0,0,0.30)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 128);
    var tex = new THREE.CanvasTexture(c);
    var mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.95 });
    var mesh = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.5), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, 0.004, 0);
    mesh.renderOrder = -1;
    return mesh;
  }

  function setupScene(renderer) {
    var scene = new THREE.Scene();
    // 影棚环境贴图：车漆金属反射靠它，否则车身会发黑
    try {
      var pmrem = new THREE.PMREMGenerator(renderer);
      var envScene = new THREE.RoomEnvironment();
      var envRT = pmrem.fromScene(envScene, 0.04);
      scene.environment = envRT.texture;
      pmrem.dispose();
    } catch (err) {
      // 环境贴图失败不影响渲染，只是车漆偏暗
    }
    var shadow = makeShadow();
    scene.add(shadow);
    var camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    return { scene: scene, camera: camera, shadow: shadow };
  }

  function normalizeModel(model, renderer, spec) {
    spec = spec || SPECS.car;
    var isWebGL2 = renderer.capabilities && renderer.capabilities.isWebGL2;
    model.updateMatrixWorld(true);
    var box = new THREE.Box3().setFromObject(model);
    var center = new THREE.Vector3();
    box.getCenter(center);
    // 以模型底面中心为原点（车模单位已是米：≈2.10 × 1.49 × 4.76）
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= box.min.y;
    model.updateMatrixWorld(true);
    box.setFromObject(model);

    // 非 WebGL2 设备：把折射玻璃降级成普通半透明玻璃，避免渲染异常
    model.traverse(function (o) {
      if (!o.isMesh || !o.material) return;
      var mats = Array.isArray(o.material) ? o.material : [o.material];
      for (var i = 0; i < mats.length; i++) {
        var m = mats[i];
        if (!isWebGL2 && m.transmission && m.transmission > 0) {
          m.transmission = 0;
          m.transparent = true;
          m.opacity = 0.32;
          m.depthWrite = false;
          m.metalness = 0;
          m.roughness = 0.08;
          if (m.color) m.color.setRGB(0.015, 0.02, 0.028);
          m.needsUpdate = true;
        }
        if (m.envMapIntensity !== undefined && m.metalness !== undefined && m.metalness > 0.5) {
          m.envMapIntensity = 1.12;
        }
      }
    });

    // 取景采样点：遍历网格顶点、按全局步长抽样到 ~900 个点，比包围盒角点更贴合模型轮廓
    var meshes = [], total = 0;
    model.traverse(function (o) {
      if (!o.isMesh || !o.geometry) return;
      var pos = o.geometry.attributes && o.geometry.attributes.position;
      if (!pos || !pos.count) return;
      meshes.push(o); total += pos.count;
    });
    var pts = [], vtx = new THREE.Vector3();
    var stride = Math.max(1, Math.floor(total / 900));
    for (var mi = 0; mi < meshes.length; mi++) {
      var mesh = meshes[mi], pos = mesh.geometry.attributes.position;
      for (var i = 0; i < pos.count; i += stride) {
        vtx.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        pts.push(vtx.clone());
      }
    }
    var h = box.max.y - box.min.y;
    return {
      pts: pts,
      // 目标点按模型尺寸抬高 → 模型在竖屏里落在画面中下部，上方给 HUD 留白
      target: new THREE.Vector3(0, box.min.y + h * spec.targetRatio + (spec.targetLift || 0), 0)
    };
  }

  function buildEntry(gltf, spec) {
    var model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
    if (!model) return null;
    var info = normalizeModel(model, cv.renderer, spec);
    return { model: model, pts: info.pts, target: info.target };
  }

  function fail(reason) {
    cv.ready = false;
    if (cv.loading) cv.loading.style.display = 'none';
    if (cv.stage) cv.stage.classList.remove('webgl-loading', 'webgl-ready');
    if (window.console && console.warn) console.warn('[CarViewer3D] fallback to static image:', reason || '');
  }

  function onLoaded(gltf) {
    try {
      var spec = SPECS.car;
      var entry = buildEntry(gltf, spec);
      if (!entry) { fail('empty model'); return; }
      cv.cache.car = entry;
      cv.mode = 'car';
      cv.model = entry.model;
      cv.fitPts = entry.pts;
      cv.target = entry.target;
      cv.bounds = spec.bounds;
      cv.scene.add(entry.model);

      // 初始取景：按 45° 预设
      cv.view = spec.defaultView;
      var p = spec.presets[cv.view] || spec.presets['45'];
      cv.yaw = p.yaw; cv.pitch = p.pitch;
      applyShadow();
      resize();
      if (!cv.w) { cv.w = cv.stage.clientWidth || 360; cv.h = cv.stage.clientHeight || 298; }
      cv.camera.aspect = cv.w / cv.h;
      cv.camera.updateProjectionMatrix();
      updateDist();
      cv.ready = true;
      renderNow();
      // 再多渲染一帧确保贴图/编译完成后再揭开，避免闪烁
      requestAnimationFrame(function () {
        if (!cv.ready) return;
        renderNow();
        hideLoading();
        cv.stage.classList.add('webgl-ready');
      });
    } catch (err) {
      fail(err && err.message);
    }
  }

  function init(opts) {
    if (cv.inited) return;
    opts = opts || {};
    var stage = opts.stage || $('stageVisual');
    var canvas = opts.canvas || $('carCanvas');
    if (!stage || !canvas) return;
    cv.inited = true;
    cv.stage = stage;
    cv.canvas = canvas;
    cv.loading = opts.loading || $('carLoading');
    cv.hint = opts.hint || $('rotateHint');

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: canvas, antialias: true, alpha: true,
        powerPreference: 'high-performance'
      });
    } catch (err) {
      fail('WebGL unavailable');
      return;
    }
    if (!renderer || !renderer.getContext()) { fail('no WebGL context'); return; }

    cv.renderer = renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.28;

    var built = setupScene(renderer);
    cv.scene = built.scene;
    cv.camera = built.camera;
    cv.shadow = built.shadow;

    stage.classList.add('webgl-loading');

    // 几何/贴图加载（车模）
    var loader = new THREE.GLTFLoader();
    var spec = SPECS.car;
    var url = opts.modelUrl || spec.url;
    try {
      loader.load(url, onLoaded, function (xhr) {
        if (cv.loading && xhr && xhr.total) {
          var pct = Math.min(99, Math.round(xhr.loaded / xhr.total * 100));
          var txt = cv.loading.querySelector('.car-loading-text');
          if (txt) txt.textContent = spec.label + ' ' + pct + '%';
        }
      }, function (err) {
        fail(err && err.message ? err.message : 'load error');
      });
    } catch (err) {
      fail(err && err.message);
    }

    // 交互：stage 上统一代理（app.js 的 2D 旋转会在 active 时自动让位）
    if (window.PointerEvent) {
      stage.addEventListener('pointerdown', onDown);
      stage.addEventListener('pointermove', onMove);
      stage.addEventListener('pointerup', endDrag);
      stage.addEventListener('pointercancel', endDrag);
      stage.addEventListener('lostpointercapture', endDrag);
    } else {
      // 老 WebView 兜底
      stage.addEventListener('mousedown', function (e) {
        e.pointerId = 1; e.pointerType = 'mouse'; onDown(e);
        function mm(ev) { ev.pointerId = 1; onMove(ev); }
        function mu(ev) { ev.pointerId = 1; endDrag(ev); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); }
        window.addEventListener('mousemove', mm);
        window.addEventListener('mouseup', mu);
      });
      stage.addEventListener('touchstart', function (e) {
        var t = e.touches[0]; if (!t) return;
        onDown({ pointerId: t.identifier, pointerType: 'touch', clientX: t.clientX, clientY: t.clientY });
      }, { passive: true });
      stage.addEventListener('touchmove', function (e) {
        var t = e.touches[0]; if (!t) return;
        if (cv.dragging) e.preventDefault();
        onMove({ pointerId: t.identifier, clientX: t.clientX, clientY: t.clientY });
      }, { passive: false });
      stage.addEventListener('touchend', function (e) {
        var t = e.changedTouches[0];
        if (t) endDrag({ pointerId: t.identifier, type: 'touchend', clientX: t.clientX, clientY: t.clientY });
      });
      stage.addEventListener('touchcancel', function (e) {
        var t = e.changedTouches[0];
        if (t) endDrag({ pointerId: t.identifier, type: 'touchcancel', clientX: t.clientX, clientY: t.clientY });
      });
    }
    stage.addEventListener('dblclick', onDblClick);

    // 尺寸变化：CSS 切换俯视加高、旋屏、WebView resize 都要重排
    if (window.ResizeObserver) {
      new ResizeObserver(function () { resize(); }).observe(stage);
    }
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', function () { setTimeout(resize, 320); });

    // WebGL 上下文丢失 → 回落静态图
    canvas.addEventListener('webglcontextlost', function (ev) {
      ev.preventDefault();
      fail('context lost');
    });
  }

  window.CarViewer3D = {
    init: init,
    setView: setView,
    reset: resetView,
    isActive: function () { return !!cv.ready; },
    isReady: function () { return !!cv.ready; },
    getMode: function () { return cv.mode; },
    isBonus: function () { return cv.mode === 'bonus'; }
  };
})();
