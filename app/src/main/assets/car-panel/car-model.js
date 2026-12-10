/* ============================================================
 * 艾瑞泽8 PRO · 参数化三维车模
 * ------------------------------------------------------------
 * 纯几何生成，不依赖 Three.js：输出平铺顶点数组 + 三角面索引，
 * 渲染层（浏览器 Three.js / 校验用 Python 光栅化器）各自消费。
 * 好处：模型就是这份代码本身，不存在 GLB 与代码两份数据不同步，
 * 体积也只有几十 KB（对比动辄数 MB 的摄影级 GLB）。
 *
 * 坐标系：X 车长（车头 -X，车尾 +X），Y 向上，Z 车宽。单位：米。
 * 整车 4.78 × 1.84 × 1.47，轴距 2.79。
 *
 * 关键设计（第一版踩过的坑）：
 *  1) 横截面必须有「腰线」——下沿内收、肩部最宽、车顶微收。
 *     否则横截面就是一条肥皂，车轮会被车身整个埋掉。
 *  2) 玻璃舱拆成两段：下段深色玻璃 + 上段车漆车顶。
 *     整舱都用深色会像扣了个黑头盔。
 * ============================================================ */
(function (root) {
  'use strict';

  var N = 96;   // 每个横截面采样点数（洞沿锯齿直接由它决定，别调小）

  /* ---------- 车身宽度随高度的分布（0=下沿，1=车顶）----------
   * 0.72 → 轮眉以下收进去，让轮胎露出来
   * 1.00 → 肩线最宽
   * 0.93 → 车顶微收（tumblehome）
   */
  var BODY_W = [
    [0.00, 0.880],   // 下沿：侧裙斜切，比中部内收约 9cm
    [0.10, 0.965],
    [0.24, 0.992],   // 轮拱高度附近几乎是整车最宽，车轮才能被"包"住
    [0.50, 0.986],   // 门板（微凹）
    [0.74, 0.990],
    [0.865, 0.982],
    [0.905, 1.008],  // 肩线：全程唯一一条折痕
    [0.945, 0.972],  // 窗台以上收进（tumblehome）
    [1.00, 0.938]
  ];
  // 侧窗要"上下接近平行"，否则玻璃舱就是个大圆泡；
  // 顶部 0.855 给出 tumblehome（车顶比腰线窄约 15%）
  var GLASS_W = [[0.00, 0.985], [0.30, 0.978], [0.78, 0.900], [1.00, 0.855]];

  function lerpProfile(table, u) {
    u = u < 0 ? 0 : (u > 1 ? 1 : u);
    for (var i = 0; i < table.length - 1; i++) {
      var a = table[i], b = table[i + 1];
      if (u >= a[0] && u <= b[0]) {
        var t = (u - a[0]) / (b[0] - a[0] || 1);
        return a[1] + (b[1] - a[1]) * t;
      }
    }
    return table[table.length - 1][1];
  }

  /* ---------- 横截面 ---------- */
  function ring(hw, yb, yt, n, e, prof) {
    var cy = (yb + yt) / 2, hh = (yt - yb) / 2;
    var pts = [];
    for (var i = 0; i < n; i++) {
      var t = (i / n) * Math.PI * 2;
      var c = Math.cos(t), s = Math.sin(t);
      var z = hw * Math.sign(c) * Math.pow(Math.abs(c), 2 / e);
      var yn = Math.sign(s) * Math.pow(Math.abs(s), 2 / e);       // -1..1
      var y = cy + hh * yn;
      var u = yn * 0.5 + 0.5;                                     // 0..1
      pts.push([z * lerpProfile(prof, u), y]);
    }
    return pts;
  }

  /* ---------- 沿 X 蒙皮 ---------- */
  function loft(sections, opt) {
    opt = opt || {};
    var verts = [], faces = [], n = sections[0].ring.length;
    sections.forEach(function (sec) {
      for (var i = 0; i < n; i++) verts.push(sec.x, sec.ring[i][1], sec.ring[i][0]);
    });
    for (var k = 0; k < sections.length - 1; k++) {
      var a = k * n, b = (k + 1) * n;
      for (var i = 0; i < n; i++) {
        var j = (i + 1) % n;
        faces.push([a + i, b + i, b + j]);
        faces.push([a + i, b + j, a + j]);
      }
    }
    function cap(idx, flip, inset) {
      var base = idx * n, cy = 0, cz = 0;
      for (var i = 0; i < n; i++) { cy += sections[idx].ring[i][1]; cz += sections[idx].ring[i][0]; }
      cy /= n; cz /= n;
      var ci = verts.length / 3;
      verts.push(sections[idx].x + (inset || 0), cy, cz);
      for (var i2 = 0; i2 < n; i2++) {
        var p = base + i2, q = base + (i2 + 1) % n;
        faces.push(flip ? [ci, q, p] : [ci, p, q]);
      }
    }
    if (opt.capFront !== false) cap(0, true, opt.frontInset);
    if (opt.capBack !== false) cap(sections.length - 1, false, opt.backInset);
    return { verts: verts, faces: faces };
  }

  function merge(list) {
    var verts = [], faces = [];
    list.forEach(function (m) {
      var off = verts.length / 3;
      for (var i = 0; i < m.verts.length; i++) verts.push(m.verts[i]);
      m.faces.forEach(function (f) { faces.push([f[0] + off, f[1] + off, f[2] + off]); });
    });
    return { verts: verts, faces: faces };
  }

  function box(cx, cy, cz, sx, sy, sz) {
    var hx = sx / 2, hy = sy / 2, hz = sz / 2, v = [];
    [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]].forEach(function (p) {
      v.push(cx + p[0] * hx, cy + p[1] * hy, cz + p[2] * hz);
    });
    return { verts: v, faces: [[0,1,2],[0,2,3],[4,6,5],[4,7,6],[0,4,5],[0,5,1],
                               [1,5,6],[1,6,2],[2,6,7],[2,7,3],[3,7,4],[3,4,0]] };
  }

  /* ---------- 车轮（轴向 Z）---------- */
  function wheel(cx, cy, cz, r, halfW, seg) {
    var v = [], f = [];
    var ri = r * 0.60;                       // 轮毂内圈
    for (var i = 0; i < seg; i++) {
      var t = i / seg * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
      v.push(cx + c * r, cy + s * r, cz - halfW);        // 0 胎外左
      v.push(cx + c * r, cy + s * r, cz + halfW);        // 1 胎外右
      v.push(cx + c * ri, cy + s * ri, cz + halfW * 0.9); // 2 轮毂外
      v.push(cx + c * ri, cy + s * ri, cz - halfW * 0.9); // 3 轮毂内
    }
    for (var i2 = 0; i2 < seg; i2++) {
      var j = (i2 + 1) % seg;
      var A = i2 * 4, B = j * 4;
      f.push([A, A + 1, B + 1], [A, B + 1, B]);                       // 胎面
      f.push([A + 2, B + 1, A + 1], [A + 2, B + 2, B + 1]);           // 外侧胎壁→轮毂
      f.push([A, B, B + 3], [A, B + 3, A + 3]);                       // 内侧
      f.push([A + 3, B + 3, B + 2], [A + 3, B + 2, A + 2]);           // 轮毂内壁
    }
    // 轮毂中心盘
    var ci = v.length / 3;
    v.push(cx, cy, cz + halfW * 0.96);
    var rs = v.length / 3;
    for (var i3 = 0; i3 < seg; i3++) {
      var t3 = i3 / seg * Math.PI * 2;
      v.push(cx + Math.cos(t3) * ri * 0.94, cy + Math.sin(t3) * ri * 0.94, cz + halfW * 0.96);
    }
    for (var i4 = 0; i4 < seg; i4++) f.push([ci, rs + i4, rs + (i4 + 1) % seg]);
    return { verts: v, faces: f };
  }

  /* ---------- 轮拱 ----------
   * 真车轮拱是在车身上开一个洞、再加内衬。纯放样做不到，所以：
   *   ① 按「距轮心半径 < ra 且位于侧面」把车身三角面挖掉；
   *   ② 补一张暗色半圆柱内衬把洞封住，避免看穿车身。
   * 这是让车"像车"最关键的一步。
   */
  function cutArches(geo, centers, ra, zMin) {
    var keep = [];
    geo.faces.forEach(function (f) {
      var cx = 0, cy = 0, cz = 0;
      cx = (geo.verts[f[0]*3] + geo.verts[f[1]*3] + geo.verts[f[2]*3]) / 3;
      cy = (geo.verts[f[0]*3+1] + geo.verts[f[1]*3+1] + geo.verts[f[2]*3+1]) / 3;
      cz = (geo.verts[f[0]*3+2] + geo.verts[f[1]*3+2] + geo.verts[f[2]*3+2]) / 3;
      var hit = false;
      for (var i = 0; i < centers.length; i++) {
        var dx = cx - centers[i][0], dy = cy - centers[i][1];
        if (Math.abs(cz) > zMin && dx*dx + dy*dy < ra*ra) { hit = true; break; }
      }
      if (!hit) keep.push(f);
    });
    return { verts: geo.verts, faces: keep };
  }

  // 轮拱内衬：圆柱面，把挖开的洞封住。默认包到轮心下方一点，
  // 否则从一个偏低的角度能从洞口看穿车身。
  function archWell(cx, cy, ra, z0, z1, seg, t0, t1) {
    // 默认只扫到车身下沿为止（约 -0.07π），再往下会从车底戳出来变成黑片子
    t0 = (t0 == null) ? -0.07 * Math.PI : t0;
    t1 = (t1 == null) ? 1.07 * Math.PI : t1;
    var v = [], f = [];
    for (var i = 0; i <= seg; i++) {
      var t = t0 + (t1 - t0) * (i / seg);
      var x = cx + Math.cos(t) * ra, y = cy + Math.sin(t) * ra;
      v.push(x, y, z0); v.push(x, y, z1);
    }
    for (var k = 0; k < seg; k++) {
      var a = k * 2, b = (k + 1) * 2;
      f.push([a, b, b + 1]); f.push([a, b + 1, a + 1]);
    }
    return { verts: v, faces: f };
  }

  /* ---------- 车身横截面表 ----------
   * 轮拱区（x≈-1.9..-1.1 / 0.9..1.6）必须加密：挖洞是按三角面重心判定的，
   * 截面间距大于洞半径的一半时，洞口就会变成阶梯锯齿。
   */
  var BODY = [
    { x: -2.400, hw: 0.660, yb: 0.420, yt: 0.820 },   // 车鼻（立起来，不做成子弹头）
    { x: -2.372, hw: 0.830, yb: 0.355, yt: 0.880 },   // 前脸平面（格栅所在）
    { x: -2.340, hw: 0.876, yb: 0.320, yt: 0.900 },
    { x: -2.240, hw: 0.900, yb: 0.300, yt: 0.918 },
    { x: -2.080, hw: 0.900, yb: 0.300, yt: 0.898 },
    { x: -1.940, hw: 0.918, yb: 0.278, yt: 0.918 },
    { x: -1.840, hw: 0.924, yb: 0.270, yt: 0.930 },   // 前轮眉外扩
    { x: -1.720, hw: 0.924, yb: 0.266, yt: 0.940 },
    { x: -1.600, hw: 0.918, yb: 0.264, yt: 0.948 },
    { x: -1.490, hw: 0.906, yb: 0.264, yt: 0.952 },   // 前轴
    { x: -1.380, hw: 0.916, yb: 0.264, yt: 0.962 },
    { x: -1.280, hw: 0.924, yb: 0.266, yt: 0.976 },
    { x: -1.180, hw: 0.918, yb: 0.270, yt: 0.992 },   // 风挡根 / cowl
    { x: -1.050, hw: 0.906, yb: 0.276, yt: 1.002 },
    { x: -0.550, hw: 0.900, yb: 0.292, yt: 1.008 },
    { x:  0.050, hw: 0.900, yb: 0.300, yt: 1.010 },   // 肩线最高处
    { x:  0.550, hw: 0.900, yb: 0.300, yt: 1.008 },
    { x:  0.920, hw: 0.908, yb: 0.288, yt: 1.002 },
    { x:  1.020, hw: 0.914, yb: 0.280, yt: 0.996 },
    { x:  1.150, hw: 0.922, yb: 0.272, yt: 0.988 },
    { x:  1.300, hw: 0.924, yb: 0.268, yt: 0.978 },   // 后轴
    { x:  1.420, hw: 0.920, yb: 0.270, yt: 0.966 },
    { x:  1.550, hw: 0.912, yb: 0.274, yt: 0.952 },
    { x:  1.720, hw: 0.898, yb: 0.290, yt: 0.932 },
    { x:  1.920, hw: 0.874, yb: 0.312, yt: 0.910 },
    { x:  2.100, hw: 0.845, yb: 0.336, yt: 0.888 },
    { x:  2.260, hw: 0.800, yb: 0.372, yt: 0.866 },
    { x:  2.360, hw: 0.740, yb: 0.412, yt: 0.848 },
    { x:  2.400, hw: 0.660, yb: 0.455, yt: 0.832 }    // 车尾封口（不做尖角）
  ];

  // 车身在任意 x 处的顶面高度 = 腰线。玻璃舱直接坐在它上面，
  // 不再用一个常数 BELT（上一版 BELT≈机盖高度，导致整个玻璃舱像吹起来的气泡）。
  function bodyYt(x) {
    if (x <= BODY[0].x) return BODY[0].yt;
    for (var i = 0; i < BODY.length - 1; i++) {
      var a = BODY[i], b = BODY[i + 1];
      if (x >= a.x && x <= b.x) {
        var t = (x - a.x) / (b.x - a.x || 1);
        return a.yt + (b.yt - a.yt) * t;
      }
    }
    return BODY[BODY.length - 1].yt;
  }

  /* ---------- 座舱（溜背）---------- */
  var CABIN = [
    { x: -1.380, hw: 0.700, yt: 0.968 },   // 风挡与机盖的过渡
    { x: -1.150, hw: 0.760, yt: 1.020 },   // 前风挡根
    { x: -0.950, hw: 0.808, yt: 1.128 },
    { x: -0.720, hw: 0.840, yt: 1.258 },
    { x: -0.460, hw: 0.855, yt: 1.372 },
    { x: -0.180, hw: 0.858, yt: 1.420 },
    { x:  0.100, hw: 0.858, yt: 1.432 },
    { x:  0.420, hw: 0.855, yt: 1.434 },   // 车顶平台
    { x:  0.720, hw: 0.845, yt: 1.426 },
    { x:  0.960, hw: 0.822, yt: 1.400 },
    { x:  1.220, hw: 0.780, yt: 1.340 },
    { x:  1.460, hw: 0.720, yt: 1.240 },
    { x:  1.660, hw: 0.650, yt: 1.118 },
    { x:  1.840, hw: 0.560, yt: 0.988 },
    { x:  1.960, hw: 0.440, yt: 0.918 }    // 后窗与尾箱的过渡
  ];
  var BELT_FRAC = 0.84;   // 玻璃占整个玻璃舱高度的比例

  /* ---------- 整车硬点常量 ----------
   * 上一版这里出过一个致命 bug：R 写在了使用它的代码下面，var 提升后
   * R 是 undefined，挖洞半径算出 NaN；cutArches 里 dist < NaN 恒为假，
   * 于是一个三角面都没被挖掉——轮拱看起来就是"贴在完整车身表面的暗色
   * 半圆筒"。常量必须前置。
   */
  var X_F = -1.49, X_R = 1.30, R = 0.355;
  var ZW = 0.648;              // 轮心到中线距离（轮距 1.30m）：轮胎必须明显内缩，才不像贴上去的
  var TIRE_HW = 0.128;         // 轮胎半宽（胎宽 0.256）
  var Z_SKIN = 0.812;          // 内衬外端止于此（比车身表面小 7mm，避免从洞口戳出来）
  var RA_CUT = R + 0.030;      // 挖洞半径：比轮胎大 3cm，接近真车间隙
  var RA_WELL = R + 0.090;     // 内衬半径必须【大于】挖洞半径，才能盖住阶梯状洞沿（否则露黑块）
  var lastCut = 0;

  function build() {
    var parts = [];

    // ---- 车身（车漆）----
    var bodyGeo = loft(BODY.map(function (r) {
      return { x: r.x, ring: ring(r.hw, r.yb, r.yt, N, 5.0, BODY_W) };
    }), { frontInset: 0.015, backInset: -0.012 });
    var before = bodyGeo.faces.length;
    bodyGeo = cutArches(bodyGeo, [[X_F, R], [X_R, R]], RA_CUT, 0.60);
    lastCut = before - bodyGeo.faces.length;
    parts.push({ name: 'paint', color: '#c9ced6', metal: 0.88, rough: 0.30, geo: bodyGeo });

    // ---- 座舱拆两段：下段玻璃 + 上段车漆车顶 ----
    // 底面直接取车身顶面（腰线），玻璃舱就"坐"在肩线上，而不是从气泡里长出来
    var gRows = [], rRows = [];
    CABIN.forEach(function (r) {
      var y0 = bodyYt(r.x);
      var h = r.yt - y0;
      gRows.push({ x: r.x, ring: ring(r.hw, y0, y0 + h * BELT_FRAC, N, 6.0, GLASS_W) });
      rRows.push({ x: r.x, ring: ring(r.hw * 0.985, y0 + h * (BELT_FRAC - 0.06), r.yt, N, 5.4, GLASS_W) });
    });
    parts.push({ name: 'glass', color: '#12171d', metal: 0.25, rough: 0.06, geo: loft(gRows, {}) });
    parts.push({
      name: 'paint', color: '#c9ced6', metal: 0.88, rough: 0.30,
      geo: loft(rRows, { capFront: false, capBack: false })
    });

    // A/B/C 柱：把整块深色玻璃切成窗格。没有柱子时玻璃舱就是一个"黑罩子"。
    function pillarAt(xc, half) {
      var hw = 0.70, yt = 1.0;
      for (var i = 0; i < CABIN.length - 1; i++) {
        var a = CABIN[i], b = CABIN[i + 1];
        if (xc >= a.x && xc <= b.x) {
          var t = (xc - a.x) / (b.x - a.x || 1);
          yt = a.yt + (b.yt - a.yt) * t;
          hw = a.hw + (b.hw - a.hw) * t;
          break;
        }
      }
      var y0 = bodyYt(xc), h = yt - y0;
      return loft([
        { x: xc - half, ring: ring(hw * 1.010, y0, y0 + h * (BELT_FRAC + 0.02), N, 6.0, GLASS_W) },
        { x: xc + half, ring: ring(hw * 1.010, y0, y0 + h * (BELT_FRAC + 0.02), N, 6.0, GLASS_W) }
      ], {});
    }
    parts.push({
      name: 'pillar', color: '#c2c7cf', metal: 0.85, rough: 0.32,
      geo: merge([pillarAt(-0.88, 0.028), pillarAt(0.16, 0.032), pillarAt(1.44, 0.046)])
    });

    // ---- 车轮 + 轮拱内衬 ----
    var tires = [], rims = [], wells = [];
    [[X_F, 1], [X_F, -1], [X_R, 1], [X_R, -1]].forEach(function (w) {
      var zc = w[1] * ZW;
      tires.push(wheel(w[0], R, zc, R, TIRE_HW, 32));
      // 轮毂必须探出轮胎自带的中心盘（cz ± halfW*0.96），否则整个轮心是一片黑
      rims.push(wheel(w[0], R, zc + w[1] * 0.096, R * 0.58, 0.040, 26));
      wells.push(archWell(w[0], R, RA_WELL, w[1] * (ZW - TIRE_HW - 0.035), w[1] * Z_SKIN, 24));
    });
    // 内衬是开口圆柱面，内外都要能看见 → double
    parts.push({ name: 'well', color: '#0b0d10', metal: 0.10, rough: 0.85, double: true, geo: merge(wells) });
    parts.push({ name: 'tire', color: '#16181c', metal: 0.04, rough: 0.88, geo: merge(tires) });
    parts.push({ name: 'rim', color: '#b4b9c0', metal: 0.95, rough: 0.18, geo: merge(rims) });

    // ---- 前格栅（宽嘴）----
    var gr = [];
    gr.push(box(-2.410, 0.600, 0, 0.026, 0.240, 1.120));   // 主嘴，落在车鼻封口面上
    for (var k = 0; k < 5; k++) {
      gr.push(box(-2.396, 0.500, 0, 0.020, 0.028, 1.050 - k * 0.058));
      gr.push(box(-2.396, 0.500 + k * 0.044, 0, 0.020, 0.013, 1.030 - k * 0.050));
    }
    // 灯腔：深色凹槽。没有它，白色大灯贴在银色车身上等于隐形
    gr.push(box(-2.398, 0.762, 0.470, 0.104, 0.076, 0.360));
    gr.push(box(-2.398, 0.762, -0.470, 0.104, 0.076, 0.360));
    parts.push({ name: 'grille', color: '#0b0d10', metal: 0.35, rough: 0.45, geo: merge(gr) });

    // ---- 大灯 / 尾灯 ----
    parts.push({
      name: 'lampF', color: '#e2ecff', metal: 0.1, rough: 0.12, emissive: 0.62,
      geo: merge([box(-2.402, 0.762, 0.470, 0.090, 0.048, 0.300),
                  box(-2.402, 0.762, -0.470, 0.090, 0.048, 0.300)])
    });
    parts.push({
      name: 'lampR', color: '#ff3340', metal: 0.1, rough: 0.18, emissive: 0.72,
      geo: merge([box(2.396, 0.760, 0, 0.050, 0.060, 1.040)])
    });

    // ---- 细节：前下唇 / 后扩散器 / 排气 ----
    parts.push({
      name: 'trim', color: '#31363d', metal: 0.55, rough: 0.42,
      geo: merge([
        box(-2.372, 0.418, 0, 0.050, 0.070, 0.940),     // 前下唇
        box(2.385, 0.480, 0, 0.060, 0.075, 0.950),      // 后扩散器
        box(2.396, 0.520, 0.340, 0.050, 0.048, 0.120),  // 排气 右
        box(2.396, 0.520, -0.340, 0.050, 0.048, 0.120)  // 排气 左
      ])
    });

    return parts.map(function (p) {
      return {
        name: p.name, color: p.color, metal: p.metal, rough: p.rough,
        emissive: p.emissive || 0, double: !!p.double,
        verts: p.geo.verts, faces: p.geo.faces
      };
    });
  }

  var api = {
    build: build,
    // 供自检脚本使用：确认轮拱真的挖掉了三角面（历史上这里是 0）
    stats: function () { return { archCutFaces: lastCut }; }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CarModel = api;
})(typeof window !== 'undefined' ? window : this);
