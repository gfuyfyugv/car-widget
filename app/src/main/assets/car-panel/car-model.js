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

  var N = 64;   // 每个横截面采样点数

  /* ---------- 车身宽度随高度的分布（0=下沿，1=车顶）----------
   * 0.72 → 轮眉以下收进去，让轮胎露出来
   * 1.00 → 肩线最宽
   * 0.93 → 车顶微收（tumblehome）
   */
  var BODY_W = [
    [0.00, 0.80], [0.12, 0.885], [0.25, 0.955],
    [0.42, 0.988], [0.46, 0.986], [0.49, 1.022], [0.52, 0.988], [0.56, 0.992],  // 下部特征线
    [0.66, 1.000], [0.80, 0.994],
    [0.855, 0.984], [0.885, 1.030], [0.915, 0.986],  // 肩线（折痕）
    [0.94, 0.968], [1.00, 0.940]
  ];
  var GLASS_W = [[0.00, 0.99], [0.50, 0.97], [0.80, 0.90], [1.00, 0.86]];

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

  // 轮拱内衬：上半圈半圆柱，把挖开的洞封住
  function archWell(cx, cy, ra, z0, z1, seg) {
    var v = [], f = [];
    for (var i = 0; i <= seg; i++) {
      var t = Math.PI * (i / seg);
      var x = cx + Math.cos(t) * ra, y = cy + Math.sin(t) * ra;
      v.push(x, y, z0); v.push(x, y, z1);
    }
    for (var k = 0; k < seg; k++) {
      var a = k * 2, b = (k + 1) * 2;
      f.push([a, b, b + 1]); f.push([a, b + 1, a + 1]);
    }
    return { verts: v, faces: f };
  }

  /* ---------- 车身横截面表 ---------- */
  var BODY = [
    { x: -2.39, hw: 0.34, yb: 0.52, yt: 0.68 },   // 车鼻尖
    { x: -2.37, hw: 0.52, yb: 0.44, yt: 0.755 },   // 前脸平面
    { x: -2.34, hw: 0.70, yb: 0.36, yt: 0.795 },
    { x: -2.24, hw: 0.84, yb: 0.32, yt: 0.845 },
    { x: -2.08, hw: 0.895, yb: 0.30, yt: 0.875 },
    { x: -1.86, hw: 0.925, yb: 0.262, yt: 0.885 },  // 前轮眉（外扩）
    { x: -1.72, hw: 0.925, yb: 0.262, yt: 0.888 },
    { x: -1.49, hw: 0.905, yb: 0.262, yt: 0.892 },  // 前轴
    { x: -1.22, hw: 0.925, yb: 0.262, yt: 0.896 },  // 前轮眉后缘（外扩）
    { x: -1.05, hw: 0.905, yb: 0.262, yt: 0.90 },
    { x: -0.55, hw: 0.90,  yb: 0.30, yt: 0.915 },
    { x:  0.05, hw: 0.90,  yb: 0.30, yt: 0.922 },
    { x:  0.55, hw: 0.90,  yb: 0.30, yt: 0.923 },
    { x:  1.00, hw: 0.915, yb: 0.262, yt: 0.918 },   // 后轮眉前缘（外扩）
    { x:  1.30, hw: 0.925, yb: 0.262, yt: 0.912 },  // 后轴
    { x:  1.55, hw: 0.915, yb: 0.262, yt: 0.905 },  // 后轮眉后缘（外扩）
    { x:  1.85, hw: 0.885, yb: 0.30, yt: 0.888 },
    { x:  2.10, hw: 0.845, yb: 0.32, yt: 0.872 },
    { x:  2.28, hw: 0.775, yb: 0.36, yt: 0.852 },
    { x:  2.39, hw: 0.62,  yb: 0.44, yt: 0.838 }    // 车尾封口
  ];

  /* ---------- 座舱（溜背）---------- */
  var CABIN = [
    { x: -1.34, hw: 0.430, yt: 0.905 },   // 风挡与机盖的过渡
    { x: -1.18, hw: 0.540, yt: 0.918 },
    { x: -1.02, hw: 0.600, yt: 0.955 },   // 前风挡根
    { x: -0.86, hw: 0.686, yt: 1.075 },
    { x: -0.62, hw: 0.746, yt: 1.205 },
    { x: -0.30, hw: 0.782, yt: 1.300 },
    { x:  0.02, hw: 0.790, yt: 1.338 },
    { x:  0.36, hw: 0.790, yt: 1.346 },   // 车顶平台
    { x:  0.70, hw: 0.786, yt: 1.342 },
    { x:  1.02, hw: 0.760, yt: 1.312 },
    { x:  1.30, hw: 0.714, yt: 1.245 },
    { x:  1.56, hw: 0.644, yt: 1.125 },
    { x:  1.76, hw: 0.554, yt: 0.982 },
    { x:  1.94, hw: 0.430, yt: 0.905 },   // 后窗与尾箱的过渡
    { x:  2.08, hw: 0.330, yt: 0.892 }
  ];
  var BELT = 0.93;      // 腰线：座舱底面

  function build() {
    var parts = [];

    // ---- 车身（车漆）----
    parts.push({
      name: 'paint', color: '#c9ced6', metal: 0.88, rough: 0.30,
      geo: cutArches(
        loft(BODY.map(function (r) {
          return { x: r.x, ring: ring(r.hw, r.yb, r.yt, N, 4.2, BODY_W) };
        }), { frontInset: 0.015, backInset: -0.01 }),
        [[-1.49, 0.355], [1.30, 0.355]], R + 0.098, 0.58)
    });

    // ---- 座舱拆两段：下段玻璃 + 上段车漆车顶 ----
    var gRows = [], rRows = [];
    CABIN.forEach(function (r) {
      var h = r.yt - BELT;
      gRows.push({ x: r.x, ring: ring(r.hw * 0.995, BELT, BELT + h * 0.82, N, 2.6, GLASS_W) });
      rRows.push({ x: r.x, ring: ring(r.hw * 0.93, BELT + h * 0.76, r.yt, N, 2.6, GLASS_W) });
    });
    parts.push({ name: 'glass', color: '#12171d', metal: 0.25, rough: 0.06, geo: loft(gRows, {}) });
    parts.push({
      name: 'paint', color: '#c9ced6', metal: 0.88, rough: 0.30,
      geo: loft(rRows, { capFront: false, capBack: false })
    });

    // A/B/C 柱：把整块深色玻璃切成窗格。没有柱子时玻璃舱就是一个"黑罩子"，
    // 这是最伤真实感的一处，必须补。
    function pillarAt(xc, half) {
      var yt = 1.0, hw = 0.70;
      for (var i = 0; i < CABIN.length - 1; i++) {
        var a = CABIN[i], b = CABIN[i + 1];
        if (xc >= a.x && xc <= b.x) {
          var t = (xc - a.x) / (b.x - a.x);
          yt = a.yt + (b.yt - a.yt) * t;
          hw = a.hw + (b.hw - a.hw) * t;
          break;
        }
      }
      var h = yt - BELT;
      return loft([
        { x: xc - half, ring: ring(hw * 1.006, BELT, BELT + h * 0.86, N, 2.6, GLASS_W) },
        { x: xc + half, ring: ring(hw * 1.006, BELT, BELT + h * 0.86, N, 2.6, GLASS_W) }
      ], {});
    }
    parts.push({
      name: 'pillar', color: '#c2c7cf', metal: 0.85, rough: 0.32,
      geo: merge([pillarAt(-0.86, 0.030), pillarAt(0.14, 0.034), pillarAt(1.42, 0.048)])
    });

    // ---- 车轮 ----
    var X_F = -1.49, X_R = 1.30, ZW = 0.775, R = 0.355;
    var tires = [], rims = [];
    [[X_F, 1], [X_F, -1], [X_R, 1], [X_R, -1]].forEach(function (w) {
      var zc = w[1] * ZW;
      tires.push(wheel(w[0], R, zc, R, 0.12, 30));
      rims.push(wheel(w[0], R, zc + w[1] * 0.075, R * 0.60, 0.045, 24));
    });
    var wells = [];
    [[X_F, 1], [X_F, -1], [X_R, 1], [X_R, -1]].forEach(function (w) {
      wells.push(archWell(w[0], R, R + 0.095, w[1] * 0.58, w[1] * 0.95, 20));
      wells.push(archWell(w[0], R, R + 0.095, w[1] * 0.95, w[1] * 0.58, 20));
    });
    parts.push({ name: 'well', color: '#0d0f12', metal: 0.1, rough: 0.8, geo: merge(wells) });
    parts.push({ name: 'tire', color: '#16181c', metal: 0.04, rough: 0.88, geo: merge(tires) });
    parts.push({ name: 'rim', color: '#b4b9c0', metal: 0.95, rough: 0.18, geo: merge(rims) });

    // ---- 前格栅（梯形大嘴）----
    var gr = [];
    // 一片贴在前脸上的梯形板 + 几道横向饰条，保证在车身表面之外可见
    gr.push(box(-2.352, 0.575, 0, 0.030, 0.215, 0.620));
    for (var k = 0; k < 5; k++) {
      gr.push(box(-2.336, 0.492, 0, 0.020, 0.028, 0.580 - k * 0.040));
      gr.push(box(-2.336, 0.492 + k * 0.040, 0, 0.020, 0.014, 0.610 - k * 0.028));
    }
    parts.push({ name: 'grille', color: '#0b0d10', metal: 0.35, rough: 0.45, geo: merge(gr) });

    // ---- 大灯 / 尾灯 ----
    parts.push({
      name: 'lampF', color: '#e2ecff', metal: 0.1, rough: 0.12, emissive: 0.62,
      geo: merge([box(-2.310, 0.742, 0.480, 0.105, 0.056, 0.270),
                  box(-2.310, 0.742, -0.480, 0.105, 0.056, 0.270)])
    });
    parts.push({
      name: 'lampR', color: '#ff3340', metal: 0.1, rough: 0.18, emissive: 0.72,
      geo: merge([box(2.362, 0.800, 0, 0.045, 0.055, 1.00)])
    });

    // ---- 细节：后视镜 / 下唇 / 排气 ----
    parts.push({
      name: 'trim', color: '#31363d', metal: 0.55, rough: 0.42,
      geo: merge([
        box(-2.345, 0.455, 0, 0.055, 0.075, 0.86),   // 前下唇
        box(2.33, 0.475, 0, 0.07, 0.075, 0.98),     // 后扩散器
        box(2.34, 0.565, 0.36, 0.05, 0.05, 0.13),   // 排气 右
        box(2.34, 0.565, -0.36, 0.05, 0.05, 0.13),  // 排气 左
        box(-0.66, 0.945, 0.925, 0.055, 0.075, 0.13),  // 后视镜 右
        box(-0.66, 0.945, -0.925, 0.055, 0.075, 0.13)  // 后视镜 左
      ])
    });

    return parts.map(function (p) {
      return {
        name: p.name, color: p.color, metal: p.metal, rough: p.rough,
        emissive: p.emissive || 0, verts: p.geo.verts, faces: p.geo.faces
      };
    });
  }

  var api = { build: build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CarModel = api;
})(typeof window !== 'undefined' ? window : this);
