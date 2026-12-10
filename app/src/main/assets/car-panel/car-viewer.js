/* ============================================================
 * 3D 车模查看器（Three.js r128 + 程序化模型）
 * ------------------------------------------------------------
 * 依赖：全局 THREE、全局 CarModel（car-model.js）
 * 职责：把 CarModel.build() 的顶点数组变成可 360° 拖拽旋转的车模。
 *
 * 与「照片模式」的关系：两者并存。照片模式是默认（真实感最强），
 * 3D 模式是可选视图；WebGL 不可用时自动回落到照片，不报错。
 * ============================================================ */
(function (root) {
  'use strict';

  function hasWebGL() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext &&
        (c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) { return false; }
  }

  // 用画布生成一张「影棚」等距柱状贴图，给金属漆提供环境反射
  function makeEnvTexture() {
    var w = 512, h = 256;
    var cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    var g = cv.getContext('2d');
    var grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0.00, '#1b2430');   // 天顶
    grd.addColorStop(0.42, '#4a5766');
    grd.addColorStop(0.50, '#c9d4e2');   // 地平线亮带（车漆高光主要来源）
    grd.addColorStop(0.54, '#383f48');
    grd.addColorStop(1.00, '#070809');   // 地面
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    // 两盏柔光灯箱
    function lamp(cx, cy, rx, ry, alpha) {
      var rg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
      rg.addColorStop(0, 'rgba(255,252,244,' + alpha + ')');
      rg.addColorStop(1, 'rgba(255,252,244,0)');
      g.fillStyle = rg;
      g.save(); g.translate(cx, cy); g.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
      g.beginPath(); g.arc(0, 0, Math.max(rx, ry), 0, Math.PI * 2); g.fill(); g.restore();
    }
    lamp(w * 0.20, h * 0.30, 90, 60, 0.85);
    lamp(w * 0.74, h * 0.26, 70, 48, 0.55);
    var tex = new THREE.CanvasTexture(cv);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    return tex;
  }

  function create(container, opts) {
    opts = opts || {};
    if (!hasWebGL() || !root.THREE || !root.CarModel) return null;

    var W = container.clientWidth || 330;
    var H = container.clientHeight || 298;

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch (e) { return null; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W, H);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.98;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;';
    container.appendChild(renderer.domElement);

    var scene = new THREE.Scene();
    var pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    var envTex = makeEnvTexture();
    var envRT = pmrem.fromEquirectangular(envTex);
    scene.environment = envRT.texture;

    var camera = new THREE.PerspectiveCamera(30, W / H, 0.1, 100);

    // ---- 灯光：主光（投影）+ 补光 + 顶光，做出影棚层次 ----
    var key = new THREE.DirectionalLight(0xfff6e8, 1.45);
    key.position.set(-4.2, 6.0, 4.6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1; key.shadow.camera.far = 24;
    key.shadow.camera.left = -4.5; key.shadow.camera.right = 4.5;
    key.shadow.camera.top = 4.5; key.shadow.camera.bottom = -4.5;
    key.shadow.bias = -0.0012;
    key.shadow.radius = 3;
    scene.add(key);

    var rim = new THREE.DirectionalLight(0x9dc4ff, 0.85);
    rim.position.set(5.5, 2.6, -5.0);
    scene.add(rim);

    var fill = new THREE.DirectionalLight(0xffffff, 0.40);
    fill.position.set(2.0, 1.2, 6.0);
    scene.add(fill);

    scene.add(new THREE.HemisphereLight(0xbfd4ee, 0x1a1c20, 0.42));

    // ---- 车模 ----
    var car = new THREE.Group();
    var parts = root.CarModel.build();
    parts.forEach(function (p) {
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(p.verts, 3));
      var idx = [];
      p.faces.forEach(function (f) { idx.push(f[0], f[1], f[2]); });
      geo.setIndex(idx);
      geo.computeVertexNormals();
      var matOpt = {
        color: new THREE.Color(p.color == null ? '#c9ced6' : p.color),
        metalness: p.metal == null ? 0.5 : p.metal,
        roughness: p.rough == null ? 0.4 : p.rough,
        envMapIntensity: 0.95
      };
      if (p.emissive) {
        matOpt.emissive = new THREE.Color(p.color);
        matOpt.emissiveIntensity = p.emissive;
      }
      if (p.double) { matOpt.side = THREE.DoubleSide; }
      var mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial(matOpt));
      mesh.castShadow = !(p.double);   // 轮拱内衬是凹面，投影会变成一团黑
      mesh.receiveShadow = true;
      if (p.name === 'glass') { mesh.castShadow = false; }
      car.add(mesh);
    });
    scene.add(car);

    // ---- 地面投影（只显示阴影，不显示面）----
    var shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.ShadowMaterial({ opacity: 0.52 })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.0;
    shadowPlane.receiveShadow = true;
    scene.add(shadowPlane);

    // ---- 相机轨道参数 ----
    var az = opts.azimuth != null ? opts.azimuth : Math.PI * 0.82;  // 车头左前 3/4
    var el = opts.elevation != null ? opts.elevation : 0.26;
    var dist = opts.distance != null ? opts.distance : 8.2;
    var vAz = 0, vEl = 0;
    var AZ_LIMIT = 0;      // 0 = 允许完整 360°
    var EL_MIN = -0.06, EL_MAX = 1.18;

    function applyCam() {
      var ce = Math.cos(el);
      camera.position.set(
        Math.sin(az) * ce * dist,
        0.72 + Math.sin(el) * dist,
        Math.cos(az) * ce * dist
      );
      camera.lookAt(0, 0.72, 0);
    }
    applyCam();

    // ---- 交互 ----
    var dragging = false, lastX = 0, lastY = 0, lastT = 0, raf = 0, idle = 0;
    function toPoint(e) {
      var t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
      return { x: t.clientX || 0, y: t.clientY || 0 };
    }
    function down(e) {
      dragging = true; idle = 0;
      var p = toPoint(e); lastX = p.x; lastY = p.y; lastT = Date.now();
      vAz = 0; vEl = 0;
      container.classList.add('dragging');
      loop();
    }
    function move(e) {
      if (!dragging) return;
      var p = toPoint(e);
      var dx = p.x - lastX, dy = p.y - lastY;
      var now = Date.now(), dt = Math.max(1, now - lastT);
      az -= dx * 0.0085;
      el = Math.max(EL_MIN, Math.min(EL_MAX, el + dy * 0.0045));
      vAz = -dx * 0.0085 / dt * 16;
      vEl = dy * 0.0045 / dt * 16;
      lastX = p.x; lastY = p.y; lastT = now;
      applyCam();
      if (e.cancelable) e.preventDefault();
    }
    function up() {
      if (!dragging) return;
      dragging = false;
      container.classList.remove('dragging');
    }

    if ('onpointerdown' in window) {
      container.addEventListener('pointerdown', down);
      container.addEventListener('pointermove', move);
      container.addEventListener('pointerup', up);
      container.addEventListener('pointercancel', up);
    } else {
      container.addEventListener('touchstart', down, { passive: true });
      container.addEventListener('touchmove', move, { passive: false });
      container.addEventListener('touchend', up);
      container.addEventListener('mousedown', down);
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    }

    // ---- 渲染循环：拖拽后靠惯性滑行，静止 1.2 秒后停帧省电 ----
    function loop() {
      cancelAnimationFrame(raf);
      idle = 0;
      var step = function () {
        if (dragging) { idle = 0; }
        else if (Math.abs(vAz) > 0.0004 || Math.abs(vEl) > 0.0004) {
          az += vAz; el = Math.max(EL_MIN, Math.min(EL_MAX, el + vEl));
          vAz *= 0.92; vEl *= 0.92;
          applyCam();
        } else {
          vAz = 0; vEl = 0;
          idle++;
          if (idle > 72) { renderer.render(scene, camera); return; }  // 约 1.2 秒后停
        }
        renderer.render(scene, camera);
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }

    var api = {
      render: function () { renderer.render(scene, camera); },
      resize: function () {
        var w = container.clientWidth || W, h = container.clientHeight || H;
        if (!w || !h) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
      },
      setView: function (name) {
        if (name === 'top') { el = 1.10; az = Math.PI * 0.02; }
        else { el = 0.26; az = Math.PI * 0.82; }
        applyCam(); this.render();
      },
      setAngle: function (a, e) { az = a; if (e != null) el = e; vAz = vEl = 0; applyCam(); this.render(); },
      reset: function () { az = Math.PI * 0.82; el = 0.26; vAz = vEl = 0; applyCam(); this.render(); },
      state: function () { return { az: az, el: el, dist: dist }; },
      // 取整帧像素（base64 RGBA）。同一帧内读取，用于离线出图核对真实渲染结果
      capture: function () {
        renderer.render(scene, camera);
        var gl = renderer.getContext();
        var w = renderer.domElement.width, h = renderer.domElement.height;
        var buf = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        var s = '';
        var CH = 0x8000;
        for (var i = 0; i < buf.length; i += CH) {
          s += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
        }
        return { w: w, h: h, b64: btoa(s) };
      },
      // 自检：同一帧内渲染完立即读像素（事后读会因 drawingBuffer 已清空而全 0）
      probe: function () {
        renderer.render(scene, camera);
        var gl = renderer.getContext();
        var w = renderer.domElement.width, h = renderer.domElement.height;
        var S = 64, x0 = Math.max(0, Math.floor(w / 2) - S / 2), y0 = Math.max(0, Math.floor(h / 2) - S / 2);
        var buf = new Uint8Array(4 * S * S);
        gl.readPixels(x0, y0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        var nz = 0, sum = 0;
        for (var i = 0; i < buf.length; i += 4) {
          if (buf[i] || buf[i + 1] || buf[i + 2]) nz++;
          sum += buf[i] + buf[i + 1] + buf[i + 2];
        }
        return { nonzero: nz, total: S * S, avg: Math.round(sum / (S * S) / 3) };
      },
      dispose: function () {
        cancelAnimationFrame(raf);
        renderer.dispose();
        if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
      },
      started: loop
    };
    loop();
    return api;
  }

  root.CarViewer = { create: create, hasWebGL: hasWebGL };
})(typeof window !== 'undefined' ? window : this);
