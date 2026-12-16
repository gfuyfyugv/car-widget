/* ============================================================
 * 车模 3D 查看器（Three.js r147 全局版 + GLTFLoader）
 * 模型：./car.glb（2023 Chery Arrizo 8，Sketchfab @Ddiaz Design，CC BY-NC-SA 4.0）
 *
 * 交互：
 *   - 左右拖动：绕车身 360° 旋转（带惯性）
 *   - 上下拖动（鼠标）：微调俯仰
 *   - 双击 / 双击屏幕：复位到当前预设视角
 *   - 45° / 俯视 按钮：平滑切换预设机位（由 app.js 调 setView）
 * 降级：WebGL 不可用、或模型加载失败 → 不做任何事，页面保持原来的静态车图。
 * ============================================================ */
(function () {
  'use strict';
  if (typeof THREE === 'undefined' || !THREE.WebGLRenderer) return;

  var PRESETS = {
    '45': { yaw: -33, pitch: 77 },
    'top': { yaw: 180, pitch: 8 }
  };
  var DRAG_YAW = 0.42;     // 每像素横向拖动转过的角度
  var DRAG_PITCH = 0.16;   // 每像素纵向拖动改变俯仰的角度
  var PITCH_MIN = 10, PITCH_MAX = 86;

  var cv = {
    inited: false,
    ready: false,
    stage: null, canvas: null, loading: null, hint: null,
    renderer: null, scene: null, camera: null, model: null,
    fitCam: null, fitPts: null, fitMat: null, target: null, shadow: null,
    yaw: PRESETS['45'].yaw, pitch: PRESETS['45'].pitch, dist: 10,
    view: '45',
    w: 0, h: 0,
    dragging: false, activeId: null, lastX: 0, lastY: 0, lastT: 0,
    yawVel: 0,               // 惯性：度/秒
    anim: null,              // 视角切换动画
    raf: 0,
    touchTapT: 0, touchTapX: 0, touchTapY: 0,
    lastTs: 0
  };

  function $(id) { return document.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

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

  // 当前朝向下刚好不出画的最短距离：用采样后的车身实际顶点判断，任意角度都尽量占满画面
  var FIT_X = 0.95, FIT_Y = 0.92;
  function fitDistanceFor(yawDeg, pitchDeg) {
    var pts = cv.fitPts;
    if (!pts || !pts.length || !cv.target) return 10;
    var aspect = (cv.w > 0 && cv.h > 0) ? cv.w / cv.h : 0.46;
    var cam = cv.fitCam || (cv.fitCam = new THREE.PerspectiveCamera(30, aspect, 0.1, 300));
    cam.aspect = aspect; cam.near = 0.1; cam.far = 300; cam.fov = 30;
    cam.updateProjectionMatrix();
    var m = cv.fitMat || (cv.fitMat = new THREE.Matrix4());
    var e = m.elements;
    function fits(r) {
      placeCamera(cam, yawDeg, pitchDeg, r);
      m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        var w = e[3] * p.x + e[7] * p.y + e[11] * p.z + e[15];
        var x = e[0] * p.x + e[4] * p.y + e[8] * p.z + e[12];
        var y = e[1] * p.x + e[5] * p.y + e[9] * p.z + e[13];
        if (x > FIT_X * w || x < -FIT_X * w || y > FIT_Y * w || y < -FIT_Y * w) return false;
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
    if (!PRESETS[name]) return;
    cv.view = name;
    if (!cv.ready) return;
    animateTo(PRESETS[name].yaw, PRESETS[name].pitch, 620);
  }

  function resetView() {
    var p = PRESETS[cv.view] || PRESETS['45'];
    animateTo(p.yaw, p.pitch, 420);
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

  function onDown(e) {
    if (!cv.ready) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (cv.dragging) return;
    cv.anim = null;
    cv.yawVel = 0;
    cv.dragging = true;
    cv.activeId = e.pointerId;
    cv.lastX = e.clientX; cv.lastY = e.clientY; cv.lastT = now();
    cv.dragYaw = cv.yaw; cv.dragPitch = cv.pitch;
    cv.stage.classList.add('dragging');
    revealHint();
    try { cv.stage.setPointerCapture(e.pointerId); } catch (err) {}
    // 触屏双击复位
    if (e.pointerType === 'touch') {
      var t = now();
      if (t - cv.touchTapT < 320 && Math.abs(e.clientX - cv.touchTapX) < 26 && Math.abs(e.clientY - cv.touchTapY) < 26) {
        resetView();
        cv.touchTapT = 0;
        cv.dragging = false;
        cv.activeId = null;
        cv.stage.classList.remove('dragging');
        return;
      }
      cv.touchTapT = t; cv.touchTapX = e.clientX; cv.touchTapY = e.clientY;
    }
  }

  function onMove(e) {
    if (!cv.ready || !cv.dragging || e.pointerId !== cv.activeId) return;
    var dx = e.clientX - cv.lastX;
    var dy = e.clientY - cv.lastY;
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
    cv.dragging = false;
    cv.activeId = null;
    if (cv.stage) cv.stage.classList.remove('dragging');
    // 停顿太久再松手就不滑了
    if (now() - cv.lastT > 120) cv.yawVel = 0;
    cv.lastTs = 0;
    if (Math.abs(cv.yawVel) > 6) schedule(); else cv.yawVel = 0;
  }

  function onDblClick(e) {
    if (!cv.ready) return;
    e.preventDefault();
    resetView();
  }

  function onWheel(e) {
    // 不拦截页面滚动：3D 舞台本身不提供滚轮缩放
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
    scene.add(makeShadow());
    var camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    return { scene: scene, camera: camera };
  }

  function normalizeModel(model, renderer) {
    var isWebGL2 = renderer.capabilities && renderer.capabilities.isWebGL2;
    model.updateMatrixWorld(true);
    var box = new THREE.Box3().setFromObject(model);
    var center = new THREE.Vector3();
    box.getCenter(center);
    // 以车底中心为原点（模型本身单位已是米：≈2.10 × 1.49 × 4.76）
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

    // 取景采样点：遍历网格顶点、按全局步长抽样到 ~900 个点，比包围盒角点更贴合车身轮廓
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
    return {
      pts: pts,
      // 目标点略抬高 → 车在竖屏里落在画面中下部，上方给 HUD 留白，像停在展厅地面
      target: new THREE.Vector3(0, box.min.y + (box.max.y - box.min.y) * 0.42 + 0.55, 0)
    };
  }

  function fail(reason) {
    cv.ready = false;
    if (cv.loading) cv.loading.style.display = 'none';
    if (cv.stage) cv.stage.classList.remove('webgl-loading', 'webgl-ready');
    if (window.console && console.warn) console.warn('[CarViewer3D] fallback to static image:', reason || '');
  }

  function onLoaded(gltf) {
    try {
      var model = gltf.scene || gltf.scenes[0];
      if (!model) { fail('empty model'); return; }
      var info = normalizeModel(model, cv.renderer);
      cv.model = model;
      cv.fitPts = info.pts;
      cv.target = info.target;
      cv.scene.add(model);

      // 初始取景：按 45° 预设
      var p = PRESETS[cv.view] || PRESETS['45'];
      cv.yaw = p.yaw; cv.pitch = p.pitch;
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
        if (cv.loading) cv.loading.style.display = 'none';
        cv.stage.classList.remove('webgl-loading');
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

    stage.classList.add('webgl-loading');

    // 几何/贴图加载
    var loader = new THREE.GLTFLoader();
    var url = opts.modelUrl || './car.glb';
    try {
      loader.load(url, onLoaded, function (xhr) {
        if (cv.loading && xhr && xhr.total) {
          var pct = Math.min(99, Math.round(xhr.loaded / xhr.total * 100));
          var txt = cv.loading.querySelector('.car-loading-text');
          if (txt) txt.textContent = '3D 车模加载中 ' + pct + '%';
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
        var t = e.changedTouches[0]; if (t) endDrag({ pointerId: t.identifier });
      });
      stage.addEventListener('touchcancel', function (e) {
        var t = e.changedTouches[0]; if (t) endDrag({ pointerId: t.identifier });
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
    isReady: function () { return !!cv.ready; }
  };
})();
