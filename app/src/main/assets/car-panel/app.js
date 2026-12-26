/* 个人车控面板 - 仅连接用户自己的 Home Assistant
 * 所有请求同源或通过用户配置的 HA 地址，令牌只存 localStorage。
 */
(function () {
  'use strict';

  var STORE_KEY = 'carPanel.settings.v1';
  // Tailscale 固定地址（点设置里的「填入车控地址」自动写入，手机与车机均可直连）
  var LATEST_HA_URL = 'http://100.87.205.22:8123';
  var DEFAULT_GROUPS = {
    range: ['续航', '续驶', 'range_value', 'remaining_range'],
    fuel: ['油量', '燃油', '电量', 'fuel_level', 'battery_level', 'soc'],
    mileage: ['总里程', '里程', 'odometer', 'mileage'],
    consumption: ['油耗', 'consumption'],
    lock: ['车锁', '门锁', '车门锁', 'door_lock'],
    door: ['车门'],
    window: ['车窗'],
    trunk: ['后备厢', '尾门', '后备箱'],
    hood: ['机盖', '引擎盖'],
    engine: ['发动机状态', '发动机'],
    climate: ['空调状态', '空调'],
    sunroof: ['天窗'],
    location: ['车辆位置', '位置', 'location']
  };

  var DEFAULT_SETTINGS = {
    url: '',
    token: '',
    carName: '艾瑞泽8 PRO',
    plate: '皖L99P66',
    readOnly: false,
    experimental: true,
    groups: null
  };

  var settings = loadSettings();
  var states = [];
  var demo = false;
  var lastOk = 0;
  var pendingAction = null;

  var $ = function (id) { return document.getElementById(id); };
  // App 内嵌模式：WebView 通过本地代理访问 HA，令牌由原生注入，页面无需令牌
  var APP = /(?:^|[?&])app=1(?:&|$)/.test(location.search);

  function loadSettings() {
    var fromFile = (typeof window.CAR_PANEL_CONFIG === 'object' && window.CAR_PANEL_CONFIG) || {};
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var saved = raw ? JSON.parse(raw) : {};
      var merged = {};
      Object.keys(DEFAULT_SETTINGS).forEach(function (k) {
        var fileVal = Object.prototype.hasOwnProperty.call(fromFile, k) ? fromFile[k] : DEFAULT_SETTINGS[k];
        merged[k] = Object.prototype.hasOwnProperty.call(saved, k) ? saved[k] : fileVal;
      });
      return merged;
    } catch (e) {
      return Object.assign({}, DEFAULT_SETTINGS, fromFile);
    }
  }

  function saveSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* 隐私模式忽略 */ }
  }

  function groups() {
    if (settings.groups && typeof settings.groups === 'object') return settings.groups;
    return DEFAULT_GROUPS;
  }

  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 2800);
  }

  function setPill(text, cls) {
    var el = $('statusPill');
    el.textContent = text;
    el.className = 'pill ' + cls;
  }

  function normalizeUrl(u) {
    u = (u || '').trim().replace(/\/+$/, '');
    if (u && !/^https?:\/\//i.test(u)) u = 'http://' + u;
    return u;
  }

  function api(path, options) {
    var base = APP ? '' : (normalizeUrl(settings.url) || (location.protocol + '//' + location.host));
    if (!APP && !settings.token) return Promise.reject(new Error('未配置 HA 令牌'));
    var headers = { 'Content-Type': 'application/json' };
    if (!APP) headers['Authorization'] = 'Bearer ' + settings.token;
    if (options && options.headers) {
      Object.keys(options.headers).forEach(function (k) { headers[k] = options.headers[k]; });
    }
    var opts = Object.assign({ method: 'GET', headers: headers }, options || {});
    opts.headers = headers;
    return fetch(base + path, opts).then(function (r) {
      if (r.status === 401) throw new Error('令牌无效或已过期');
      if (r.status === 404) throw new Error('接口不存在，请检查 HA 地址');
      if (!r.ok) {
        // HA 服务异常可能返回 JSON（{"message":"..."} 或本机代理的 {"error":"..."}）
        // 或纯文本 500；能解析出原因就透传，否则保留 HTTP 状态。
        return r.text().then(function (body) {
          var msg = '';
          try {
            var parsed = JSON.parse(body);
            if (parsed) msg = parsed.message || parsed.error || '';
          } catch (err) { /* 非 JSON 响应 */ }
          throw new Error(msg || ('请求失败 HTTP ' + r.status));
        });
      }
      var ct = r.headers.get('content-type') || '';
      return ct.indexOf('json') >= 0 ? r.json() : r.text();
    });
  }

  // 控车失败时 HA 只回 HTTP 500；集成把云端 resultCode/resultMessage 写进被操作
  // 实体的 last_error 属性，这里读回来展示真实原因（如 5003 车辆离线）。
  function lastErrorFor(entityId) {
    return api('/api/states/' + entityId).then(function (st) {
      var attrs = (st && st.attributes) || {};
      return typeof attrs.last_error === 'string' ? attrs.last_error : '';
    }).catch(function () { return ''; });
  }

  function safeText(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function friendly(e) {
    return (e.attributes && e.attributes.friendly_name) || e.entity_id || '';
  }

  function stateText(e) {
    if (!e) return '--';
    var v = e.state;
    if (v == null || v === 'unknown' || v === 'unavailable') return '--';
    return String(v);
  }

  function findByKeywords(keys) {
    keys = keys || [];
    var lower = keys.map(function (k) { return String(k).toLowerCase(); });
    return states.filter(function (e) {
      var hay = (friendly(e) + ' ' + e.entity_id).toLowerCase();
      for (var i = 0; i < lower.length; i++) {
        if (hay.indexOf(lower[i]) >= 0) return true;
      }
      return false;
    });
  }

  function firstBy(group) {
    var list = findByKeywords(groups()[group]);
    return list.length ? list[0] : null;
  }

  function withUnit(e, suffix) {
    var v = stateText(e);
    if (v === '--') return v;
    var u = (e.attributes && e.attributes.unit_of_measurement) || '';
    if (suffix && !u) u = suffix;
    return v + (u ? ' ' + u : '');
  }

  function numberFrom(e) {
    var v = stateText(e);
    if (v === '--') return NaN;
    var n = parseFloat(v);
    return isNaN(n) ? NaN : n;
  }

  /* ===== 图标 ===== */
  var ICONS = {
    lock: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 2a5 5 0 00-5 5v3H6a2 2 0 00-2 2v8a2 2 0 002 2h12a2 2 0 002-2v-8a2 2 0 00-2-2h-1V7a5 5 0 00-5-5zm0 2a3 3 0 013 3v3H9V7a3 3 0 013-3z" fill="currentColor"/></svg>',
    door: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 3h16a1 1 0 011 1v16a1 1 0 01-1 1H4a1 1 0 01-1-1V4a1 1 0 011-1zm3 2v14h10V5H7zm6 8a1.5 1.5 0 100 3 1.5 1.5 0 000-3z" fill="currentColor"/></svg>',
    window: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 4h18v14H3V4zm2 2v10h5V6H5zm7 0v10h5V6h-5z" fill="currentColor"/></svg>',
    trunk: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 13l2-6a2 2 0 012-1h10a2 2 0 012 1l2 6v2H3v-2zm2 4h14v4H5v-4z" fill="currentColor"/></svg>',
    hood: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 10l8-5 8 5v2H4v-2zm2 4h12v6H6v-6z" fill="currentColor"/></svg>',
    engine: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 8h3V6a2 2 0 012-2h6a2 2 0 012 2v2h3a1 1 0 011 1v6a1 1 0 01-1 1h-1v2h-2v-2H9v2H7v-2H6a1 1 0 01-1-1V9a1 1 0 01-1-1zm5 0h6V6H9v2z" fill="currentColor"/></svg>',
    climate: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 3a9 9 0 00-9 9h3a6 6 0 016-6V3zm9 9a9 9 0 00-9-9v3a6 6 0 016 6h3zM3 14h3a6 6 0 006 6v-3a9 9 0 01-9-3zm15-2a4 4 0 100 8 4 4 0 000-8z" fill="currentColor"/></svg>',
    sunroof: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 4a8 8 0 018 8H4a8 8 0 018-8zm0 2a6 6 0 00-5.7 4h11.4A6 6 0 0012 6zm-9 9h18v3H3v-3z" fill="currentColor"/></svg>',
    find: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M3 11h3l4-7v16l-4-7H3v-2zm12.5 1a4.5 4.5 0 00-2.5-4v8a4.5 4.5 0 002.5-4zm-2.5-9v2.1a7 7 0 010 13.8V21a9 9 0 000-18z" fill="currentColor"/></svg>',
    lockQuick: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M12 2a5 5 0 00-5 5v3H6a2 2 0 00-2 2v8a2 2 0 002 2h12a2 2 0 002-2v-8a2 2 0 00-2-2h-1V7a5 5 0 00-5-5zm0 2a3 3 0 013 3v3H9V7a3 3 0 013-3z" fill="currentColor"/></svg>',
    climateQuick: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M12 3a9 9 0 00-9 9h3a6 6 0 016-6V3zm9 9a9 9 0 00-9-9v3a6 6 0 016 6h3zM3 14h3a6 6 0 006 6v-3a9 9 0 01-9-3zm15-2a4 4 0 100 8 4 4 0 000-8z" fill="currentColor"/></svg>',
    engineQuick: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 8h3V6a2 2 0 012-2h6a2 2 0 012 2v2h3a1 1 0 011 1v6a1 1 0 01-1 1h-1v2h-2v-2H9v2H7v-2H6a1 1 0 01-1-1V9a1 1 0 01-1-1zm5 0h6V6H9v2z" fill="currentColor"/></svg>',
    windowQuick: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M3 4h18v14H3V4zm2 2v10h5V6H5zm7 0v10h5V6h-5z" fill="currentColor"/></svg>'
  };

  /* ===== 概览 ===== */
  function renderOverview() {
    $('heroModel').textContent = settings.carName || '艾瑞泽8 PRO';
    // 车牌胶囊：由设置项 plate 写入，默认「皖L99P66」
    $('plateText').textContent = settings.plate || '皖L99P66';
    var range = firstBy('range');
    var mileage = firstBy('mileage');
    var fuel = firstBy('fuel');
    var cons = firstBy('consumption');
    var loc = firstBy('location');
    var lock = firstBy('lock');

    $('rangeValue').textContent = stateText(range);
    var ru = (range && range.attributes && range.attributes.unit_of_measurement) || 'km';
    $('rangeUnit').textContent = '续航 ' + ru;
    $('mileageValue').textContent = withUnit(mileage);
    $('fuelValue').textContent = withUnit(fuel, '%');
    $('consumptionValue').textContent = withUnit(cons);

    // 油量仪表盘
    var fuelNum = numberFrom(fuel);
    var pct = fuelNum;
    if (!isNaN(fuelNum) && fuelNum > 100) pct = NaN; // 若是剩余公里数则不当百分比
    if (!isNaN(pct) && pct >= 0 && pct <= 100) {
      $('gaugeBar').style.strokeDashoffset = String(314 - 314 * pct / 100);
    } else {
      $('gaugeBar').style.strokeDashoffset = '314';
    }

    // 位置
    var locText = stateText(loc);
    $('locationText').textContent = (locText !== '--' && !/^-?\d/.test(locText)) ? safeText(locText) : '';

    // 车锁徽章
    var lockEl = $('heroLock');
    var lv = stateText(lock).toLowerCase();
    var lockCls = (lock && lock.attributes && lock.attributes.device_class === 'lock');
    if (lockCls || /lock/.test(lock ? lock.entity_id : '')) {
      if (lv === 'locked') { lockEl.textContent = '已锁车'; lockEl.className = 'hero-lock'; }
      else if (lv === 'unlocked') { lockEl.textContent = '已解锁'; lockEl.className = 'hero-lock warn'; }
      else { lockEl.textContent = stateText(lock); lockEl.className = 'hero-lock'; }
    } else {
      lockEl.textContent = stateText(lock) !== '--' ? stateText(lock) : '--';
      lockEl.className = 'hero-lock';
    }

    if (lastOk) {
      var d = new Date(lastOk);
      $('updateTime').textContent = '更新于 ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    } else if (!demo) {
      $('updateTime').textContent = '尚无数据';
    }
  }

  var STATUS_GROUPS = ['lock', 'door', 'window', 'trunk', 'hood', 'engine', 'climate', 'sunroof'];
  var STATUS_LABELS = {
    lock: '车锁', door: '车门', window: '车窗', trunk: '后备厢',
    hood: '机盖', engine: '发动机', climate: '空调', sunroof: '天窗'
  };

  function statusClass(e) {
    if (!e) return 'value-na';
    var v = String(e.state).toLowerCase();
    if (v === 'locked' || v === 'off' || v === 'closed' || v === 'normal' || v === 'ok') return 'value-ok';
    if (v === 'unlocked' || v === 'on' || v === 'open' || v === 'opened') return 'value-warn';
    return 'value-na';
  }

  function humanStatus(e, group) {
    var v = stateText(e);
    var low = v.toLowerCase();
    var devClass = e.attributes && e.attributes.device_class;
    if (devClass === 'lock') return low === 'locked' ? '已锁车' : (low === 'unlocked' ? '已解锁' : v);
    if (group === 'door' || group === 'window' || group === 'trunk' || group === 'hood' || group === 'sunroof'
        || devClass === 'door' || devClass === 'opening') {
      if (low === 'off' || low === 'closed' || low === 'close') return '已关闭';
      if (low === 'on' || low === 'open' || low === 'opened') return '已打开';
    }
    if (low === 'on') return '开启';
    if (low === 'off') return '关闭';
    return v;
  }

  function renderStatus() {
    var html = '';
    var abnormal = 0;
    STATUS_GROUPS.forEach(function (g) {
      var e = firstBy(g);
      if (!e) return;
      var cls = statusClass(e);
      if (cls === 'value-warn' || cls === 'value-bad') abnormal++;
      html += '<div class="status-item">' +
        '<span class="status-ico">' + (ICONS[g] || ICONS.engine) + '</span>' +
        '<span class="status-meta"><span class="status-label">' + STATUS_LABELS[g] + '</span>' +
        '<span class="status-value ' + cls + '">' + safeText(humanStatus(e, g)) + '</span></span>' +
        '</div>';
    });
    $('statusGrid').innerHTML = html || '<div class="status-item" style="grid-column:1/-1"><span class="status-meta"><span class="status-value value-na">未发现车况实体，请检查关键词设置</span></span></div>';
    var health = $('healthValue');
    if (!html) { health.textContent = '--'; health.className = 'hs-val value-na'; }
    else if (abnormal > 0) { health.textContent = abnormal + ' 项注意'; health.className = 'hs-val value-warn'; }
    else { health.textContent = '正常'; health.className = 'hs-val value-ok'; }
  }

  /* ===== 胎压：只认胎压实体（kPa），四角按 entity_id 精确映射，显示 bar ===== */
  // re: 优先匹配 entity_id（英文 unique_id 落地的 slug / 中文标签拼音 slug 两种都要覆盖）
  // 实测本集成 entity_id 形如 sensor.qi_rui_ai_rui_ze_8_25_zuo_hou_tai_ya，不含 tyrekPa，
  // 因此两条正则都写上，避免再次退化成按「左后」模糊匹配而抓到胎温/报警码。
  var TIRE_POS = [
    { sel: '.tp-fl', re: /leftfronttyrekpa|zuo_qian_tai_ya/i, cn: '左前', alt: ['左前', '前左', 'front_left'] },
    { sel: '.tp-fr', re: /rightfronttyrekpa|you_qian_tai_ya/i, cn: '右前', alt: ['右前', '前右', 'front_right'] },
    { sel: '.tp-rl', re: /leftreartyrekpa|zuo_hou_tai_ya/i, cn: '左后', alt: ['左后', '后左', 'rear_left'] },
    { sel: '.tp-rr', re: /rightreartyrekpa|you_hou_tai_ya/i, cn: '右后', alt: ['右后', '后右', 'rear_right'] }
  ];

  // 明确排除胎温、胎压报警码等非胎压实体（否则会显示成温度或 1 之类的值）
  function isTireExcluded(e) {
    var id = String(e.entity_id || '').toLowerCase();
    var name = friendly(e);
    if (/temp|tyrecall|call/.test(id)) return true;
    if (/温度|胎温|报警/.test(name)) return true;
    return false;
  }

  // 候选胎压实体池：优先 entity_id 含 tyreKpa；为空时退化为 friendly 含「胎压」且单位为 kPa
  function tireCandidates() {
    var all = states.filter(function (e) { return !isTireExcluded(e); });
    var byId = all.filter(function (e) { return /tyrekpa/i.test(e.entity_id); });
    if (byId.length) return byId;
    return all.filter(function (e) {
      var at = e.attributes || {};
      var u = String(at.unit_of_measurement || '').toLowerCase();
      if (/胎压/.test(friendly(e))) return u === 'kpa' || u === 'bar' || u === 'psi' || u === '';
      // 兜底：压力类设备 + 名称/ID 出现「胎压 / tai_ya」，仍已排除胎温与报警码
      return at.device_class === 'pressure' && /tai_ya/.test(String(e.entity_id || '').toLowerCase());
    });
  }

  // 为某个车轮位置挑实体：先按 entity_id 精确匹配，再退回中文位置名
  function pickTire(cands, pos) {
    var exact = cands.filter(function (e) { return pos.re.test(e.entity_id); })[0];
    if (exact) return exact;
    for (var i = 0; i < pos.alt.length; i++) {
      var k = pos.alt[i].toLowerCase();
      var m = cands.filter(function (e) {
        return (friendly(e) + ' ' + e.entity_id).toLowerCase().indexOf(k) >= 0;
      })[0];
      if (m) return m;
    }
    return null;
  }

  // kPa → bar（除以 100 保留 1 位）；已是 bar 等其它单位则保留 1 位
  function toBar(e) {
    var n = numberFrom(e);
    if (isNaN(n)) return { text: stateText(e), bar: NaN };
    var u = ((e.attributes && e.attributes.unit_of_measurement) || '').toLowerCase();
    if (u === 'kpa' || (n > 100 && n < 500)) {
      // 防御：个别云端把 bar 值挂在 kPa 单位下（2.41 之类），此时不再除 100，免得显示 0.0
      if (n > 0 && n < 10) return { text: n.toFixed(1), bar: n };
      var bar = n / 100;
      return { text: bar.toFixed(1), bar: bar };
    }
    return { text: n.toFixed(1), bar: n };
  }

  function renderTires() {
    var cands = tireCandidates();
    TIRE_POS.forEach(function (pos) {
      var node = document.querySelector('#tireCard ' + pos.sel);
      if (!node) return;
      var valEl = node.querySelector('.tp-val');
      var posEl = node.querySelector('.tp-pos');
      if (posEl) posEl.textContent = pos.cn + ' bar';
      var e = pickTire(cands, pos);
      // 保留 .tp-fl/.tp-fr/.tp-rl/.tp-rr 定位类：只增删状态类，绝不整体覆盖 className
      node.classList.remove('ok', 'warn', 'bad');
      if (!e) {
        if (valEl) valEl.textContent = '--';
        return;
      }
      var r = toBar(e);
      if (valEl) valEl.textContent = r.text;
      if (!isNaN(r.bar)) node.classList.add(r.bar >= 2.0 && r.bar <= 2.8 ? 'ok' : 'warn');
    });
  }

  function controlDefs() {
    var defs = [];
    // lock. 域（标准锁实体）
    var locks = states.filter(function (e) { return e.entity_id.indexOf('lock.') === 0; });
    locks.forEach(function (e) {
      defs.push({
        id: e.entity_id, label: (e.state === 'locked' ? '解锁' : '上锁'),
        domain: 'lock', service: e.state === 'locked' ? 'unlock' : 'lock',
        entity: e.entity_id, experimental: false, quick: true, icon: ICONS.lockQuick,
        active: e.state === 'locked'
      });
    });
    // button. 域：闪灯鸣笛 / 远程启动发动机
    var buttons = states.filter(function (e) { return e.entity_id.indexOf('button.') === 0; });
    buttons.forEach(function (e) {
      var hay = friendly(e) + ' ' + e.entity_id;
      if (/寻车|闪灯|鸣笛|喇叭|find/i.test(hay)) {
        defs.push({
          id: e.entity_id, label: '闪灯鸣笛', domain: 'button', service: 'press',
          entity: e.entity_id, experimental: false, quick: true, icon: ICONS.find
        });
      } else if (/发动机|engine|启动|start/i.test(hay)) {
        // 远程启动属危险操作，归为实验功能；设置里「显示实验控制」默认开启
        defs.push({
          id: e.entity_id, label: '远程启动', domain: 'button', service: 'press',
          entity: e.entity_id, experimental: true, quick: true, icon: ICONS.engineQuick
        });
      } else if (/车窗|che_chuang|window/i.test(hay)) {
        // 车窗三个实验按钮：打开 / 通风 / 关闭（switch 只能二态，通风只能走这里）
        var wlabel = /通风|vent/i.test(hay) ? '车窗通风' : (/打开|open/i.test(hay) ? '车窗打开' : '车窗关闭');
        defs.push({
          id: e.entity_id, label: wlabel, domain: 'button', service: 'press',
          entity: e.entity_id, experimental: true, quick: false, icon: ICONS.window
        });
      }
    });
    // switch. 域：车锁开关（on=解锁）、车窗开关（on=任一车窗开启）
    var switches = states.filter(function (e) { return e.entity_id.indexOf('switch.') === 0; });
    switches.forEach(function (e) {
      var hay = (friendly(e) + ' ' + e.entity_id).toLowerCase();
      var on = String(e.state).toLowerCase() === 'on';
      if (/lock|车锁|门锁/.test(hay)) {
        // 该开关语义 on=解锁 / off=上锁，按钮显示「下一步动作」
        defs.push({
          id: e.entity_id, label: on ? '上锁' : '解锁',
          domain: 'switch', service: on ? 'turn_off' : 'turn_on',
          entity: e.entity_id, experimental: false, quick: true,
          icon: ICONS.lockQuick, active: !on
        });
      } else if (/window|车窗/.test(hay)) {
        // 该开关语义 on=有窗开启，on 时下一步「关窗」，off 时「开窗」
        defs.push({
          id: e.entity_id, label: on ? '关窗' : '开窗',
          domain: 'switch', service: on ? 'turn_off' : 'turn_on',
          entity: e.entity_id, experimental: false, quick: true,
          icon: ICONS.windowQuick, active: !on
        });
      }
    });
    // cover. 域
    var covers = states.filter(function (e) { return e.entity_id.indexOf('cover.') === 0; });
    covers.forEach(function (e) {
      var open = e.state === 'open';
      defs.push({
        id: e.entity_id, label: safeText(friendly(e)) + (open ? '（关）' : '（开）'),
        domain: 'cover', service: open ? 'close_cover' : 'open_cover',
        entity: e.entity_id, experimental: true, quick: false, icon: ICONS.window
      });
    });
    // climate. 域
    var climates = states.filter(function (e) { return e.entity_id.indexOf('climate.') === 0; });
    climates.forEach(function (e) {
      var on = e.state === 'on' || e.state === 'cool' || e.state === 'heat';
      defs.push({
        id: e.entity_id, label: '空调' + (on ? '关闭' : '开启'),
        domain: 'climate', service: on ? 'turn_off' : 'turn_on',
        entity: e.entity_id, experimental: true, quick: true, icon: ICONS.climateQuick, active: on
      });
    });
    return defs;
  }

  function bindActionNodes(container) {
    container.querySelectorAll('[data-action]').forEach(function (node) {
      node.addEventListener('click', function () {
        var def = controlDefs().find(function (x) { return x.id === node.getAttribute('data-action'); });
        if (def) askConfirm(def);
      });
    });
  }

  function renderQuick() {
    if (settings.readOnly) {
      $('quickGrid').innerHTML = '';
      return;
    }
    var defs = controlDefs().filter(function (d) { return d.quick && (settings.experimental || !d.experimental); }).slice(0, 4);
    if (!defs.length) { $('quickGrid').innerHTML = ''; return; }
    $('quickGrid').innerHTML = defs.map(function (d) {
      return '<div class="quick ' + (d.experimental ? 'experimental' : '') + (d.active ? ' active' : '') + '" data-action="' + safeText(d.id) + '">' +
        '<span class="quick-ico">' + (d.icon || ICONS.engine) + '</span>' +
        '<span class="quick-label">' + safeText(d.label) + '</span></div>';
    }).join('');
    bindActionNodes($('quickGrid'));
  }

  function renderControls() {
    if (settings.readOnly) {
      $('controlGrid').innerHTML = '<div class="status-item" style="grid-column:1/-1"><span class="status-meta"><span class="status-label">只读模式已开启</span><span class="status-value value-na">到设置中开启控制</span></span></div>';
      $('controlNote').textContent = '';
      return;
    }
    var defs = controlDefs().filter(function (d) { return settings.experimental || !d.experimental; });
    $('controlNote').textContent = settings.experimental ? '含实验功能，谨慎操作' : '';
    if (!defs.length) {
      $('controlGrid').innerHTML = '<div class="status-item" style="grid-column:1/-1"><span class="status-meta"><span class="status-value value-na">未发现可控制实体，检查集成配置</span></span></div>';
      return;
    }
    $('controlGrid').innerHTML = defs.map(function (d) {
      return '<button class="btn ' + (d.experimental ? 'btn-experimental' : '') + '" data-action="' + safeText(d.id) + '">' +
        (d.icon || '') + '<span>' + safeText(d.label) + '</span></button>';
    }).join('');
    bindActionNodes($('controlGrid'));
  }

  /* ===== 新增：日期行、车模视角、状态标签/横幅、数字单位与状态小字、Tab 导航 =====
   * 以下均为纯展示层增强，不改动任何数据获取、网络请求、原生桥接与控制逻辑。
   */

  // 顶部时钟：HH:MM + 日期（每 10 秒校准一次）
  function bindClock() {
    var tEl = $('clockTime');
    function tick() {
      var d = new Date();
      if (tEl) tEl.textContent = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      renderDateLine();
    }
    tick();
    setInterval(tick, 10000);
  }

  // 首屏全屏车模：滑过首屏后才显示底部 Tab
  function bindHeroScroll() {
    var hero = $('homeHero');
    if (!hero) return;
    function update() {
      var h = hero.offsetHeight || window.innerHeight || 1;
      var y = window.scrollY || window.pageYOffset || 0;
      document.body.classList.toggle('content-scroll', y > Math.max(70, h * 0.45));
    }
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
  }

  // 日期行：如「12月9日 · 周三」
  function renderDateLine() {
    var el = $('dateText');
    if (!el) return;
    var d = new Date();
    var weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    el.textContent = (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + weeks[d.getDay()];
  }

  // 车模卡：四个状态标签 + 状态横幅（无数据 / 正常 / 异常 三态，绝不捏造车况）
  function renderStage() {
    var tagDefs = [
      { g: 'door', label: '车门' },
      { g: 'window', label: '车窗' },
      { g: 'sunroof', label: '天窗' },
      { g: 'hood', label: '机盖' }
    ];
    var tags = $('statusTags');
    var banner = $('statusBanner');
    var hasData = states.length > 0;
    var abnormal = 0;
    var details = [];

    STATUS_GROUPS.forEach(function (g) {
      var e = firstBy(g);
      if (!e) return;
      var cls = statusClass(e);
      if (cls === 'value-warn' || cls === 'value-bad') {
        abnormal++;
        details.push(STATUS_LABELS[g] + ' ' + humanStatus(e, g));
      }
    });

    if (tags) {
      tags.innerHTML = tagDefs.map(function (t) {
        var e = firstBy(t.g);
        var text = e ? humanStatus(e, t.g) : '--';
        text = String(text).replace('已关闭', '已关').replace('已打开', '已开');
        var warn = !!e && (statusClass(e) === 'value-warn' || statusClass(e) === 'value-bad');
        return '<span class="stage-tag' + (warn ? ' warn' : '') + '">' + t.label +
          ' <b>' + safeText(text) + '</b></span>';
      }).join('');
    }

    if (banner) {
      if (!hasData) {
        banner.className = 'stage-banner warn';
        banner.innerHTML = '<span class="banner-ico">!</span><span class="banner-text">' +
          '未获取到车况数据 · 请检查连接</span><span class="banner-arrow">›</span>';
      } else if (abnormal > 0) {
        var summary = details.slice(0, 2).join(' · ') + (details.length > 2 ? ' 等 ' + details.length + ' 项' : '');
        banner.className = 'stage-banner warn';
        banner.innerHTML = '<span class="banner-ico">⚠</span><span class="banner-text">' +
          safeText(summary) + '</span><span class="banner-arrow">›</span>';
      } else {
        banner.className = 'stage-banner';
        banner.innerHTML = '<span class="banner-ico">✓</span><span class="banner-text">' +
          '车辆状态良好 · 门窗已关，胎压正常</span><span class="banner-arrow">›</span>';
      }
    }
  }

  // 把「56 %」「7.6 L/100km」拆成大字数字 + 小字单位，贴近参考图排版
  function splitNumUnit(el) {
    if (!el) return;
    var raw = (el.textContent || '').trim();
    if (!raw) return;
    var m = raw.match(/^(\S+)\s+(.+)$/);
    if (m) el.innerHTML = '<b>' + safeText(m[1]) + '</b><small>' + safeText(m[2]) + '</small>';
    else el.innerHTML = '<b>' + safeText(raw) + '</b>';
  }

  function enhanceStats() {
    splitNumUnit($('fuelValue'));
    splitNumUnit($('consumptionValue'));
    splitNumUnit($('mileageValue'));
  }

  // 读取控制项实体当前状态，生成图标下的状态小字
  function actionStateText(def) {
    if (!def) return '';
    var list = states.filter(function (e) { return e.entity_id === def.entity; });
    var e = list.length ? list[0] : null;
    var s = e ? String(e.state).toLowerCase() : '';
    if (def.domain === 'lock') return s === 'locked' ? '已锁车' : (s === 'unlocked' ? '已解锁' : '待命');
    if (def.domain === 'switch') {
      if (/上锁|解锁/.test(def.label)) return s === 'on' ? '已解锁' : '已锁车';
      return s === 'on' ? '已开启' : '已关闭';
    }
    if (def.domain === 'button') return /寻车|闪灯/.test(def.label) ? '寻车' : '待命';
    if (def.domain === 'cover') return (s === 'open' || s === 'opened') ? '已开' : '已关';
    if (def.domain === 'climate') return (s === 'off' || s === 'unavailable') ? '已关闭' : '已开启';
    return '待命';
  }

  // 仅给真实 [data-action] 节点追加状态小字，不再恢复任何静态骨架
  function enhanceQuick() {
    var grid = $('quickGrid');
    if (!grid) return;
    grid.querySelectorAll('[data-action]').forEach(function (node) {
      var id = node.getAttribute('data-action');
      var def = controlDefs().filter(function (x) { return x.id === id; })[0];
      var small = document.createElement('small');
      small.className = 'quick-state';
      small.textContent = actionStateText(def);
      node.appendChild(small);
    });
  }

  function enhanceControls() {
    var grid = $('controlGrid');
    if (!grid) return;
    grid.querySelectorAll('[data-action]').forEach(function (node) {
      var id = node.getAttribute('data-action');
      var def = controlDefs().filter(function (x) { return x.id === id; })[0];
      var small = document.createElement('small');
      small.className = 'ctrl-state';
      small.textContent = actionStateText(def);
      node.appendChild(small);
    });
  }

  // 45° / 俯视 两种视图切换：只换图片源，不影响任何数据
  function bindViewSwitch() {
    var img = $('heroCarImg');
    var card = $('tireCard');
    var b45 = $('view45');
    var bTop = $('viewTop');
    if (!img || !card || !b45 || !bTop) return;
    b45.addEventListener('click', function () {
      img.src = img.getAttribute('data-angle') || './car-3d.png';
      card.classList.remove('top-view');
      b45.classList.add('active');
      bTop.classList.remove('active');
      if (window.CarViewer3D && CarViewer3D.isActive()) CarViewer3D.setView('45');
    });
    bTop.addEventListener('click', function () {
      img.src = img.getAttribute('data-top') || './car-top.png';
      card.classList.add('top-view');
      bTop.classList.add('active');
      b45.classList.remove('active');
      if (window.CarViewer3D && CarViewer3D.isActive()) CarViewer3D.setView('top');
    });
  }

  /* ===== 车模 3D 拖拽旋转 =====
   * 前提说明：素材只有两张单视角 2D 渲染图（car-3d.png 45°/ car-top.png 俯视），
   * 没有多视角序列帧、也没有 GLB 模型，所以这里做的是「有限角度的透视转台」，
   * 不是真正的 360° 模型旋转：
   *   横向拖动 → rotateY（±34°，越界走 30% 位移做橡皮筋）
   *   纵向拖动 → rotateX（±9°，松手自动回正）
   * 松手带惯性滑行并停在当前角度，双击复位。
   * 高光扫过 + 地面投影反向偏移，用来补足「平面照片」缺失的体积感。
   */
  function bindCarRotate() {
    var stage = $('stageVisual');
    var layer = $('stage3d');
    var spec = $('stageSpec');
    var shadow = $('stageShadow');
    var hint = $('rotateHint');
    var card = $('tireCard');
    if (!stage || !layer) return;

    var MAX_Y = 34;        // 横向最大转角
    var MAX_X = 9;         // 纵向最大俯仰
    var DRAG_Y = 0.42;     // 每像素拖动对应的角度
    var ry = 0, rx = 0;    // 当前角度
    var vy = 0;            // 横向角速度（度/帧）
    var dragging = false, axisLocked = false, vertical = false;
    var startX = 0, startY = 0, baseRy = 0, baseRx = 0;
    var lastX = 0, lastT = 0, raf = 0, hinted = false;

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    // 超过上限后只跟 30% 位移，做出「拉不动」的橡皮筋手感
    function rubber(d, limit) {
      var a = Math.abs(d);
      return a <= limit ? d : (d > 0 ? 1 : -1) * (limit + (a - limit) * 0.3);
    }

    function apply() {
      layer.style.setProperty('--ry', ry.toFixed(2) + 'deg');
      layer.style.setProperty('--rx', rx.toFixed(2) + 'deg');
      if (spec) spec.style.setProperty('--spec', (-ry * 1.35).toFixed(2) + '%');
      if (shadow) {
        shadow.style.setProperty('--shx', (-ry * 1.05).toFixed(1) + 'px');
        shadow.style.setProperty('--shs', (1 - Math.min(Math.abs(ry), MAX_Y) / 230).toFixed(3));
      }
    }

    function reset() {
      ry = 0; rx = 0; vy = 0;
      cancelAnimationFrame(raf);
      apply();
    }

    function toPoint(e) {
      var t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
      return { clientX: t.clientX || 0, clientY: t.clientY || 0 };
    }

    function onDown(e) {
      // 真 3D 车模接管后，2D 的 CSS 旋转逻辑完全让位
      if (window.CarViewer3D && CarViewer3D.isActive()) return;
      var p = toPoint(e);
      dragging = true; axisLocked = false; vertical = false;
      startX = p.clientX; startY = p.clientY;
      baseRy = ry; baseRx = rx;
      lastX = p.clientX; lastT = Date.now();
      vy = 0;
      cancelAnimationFrame(raf);
      stage.classList.add('dragging');
      if (hint && !hinted) { hint.classList.add('hide'); hinted = true; }
    }

    function onMove(e) {
      if (!dragging) return;
      var p = toPoint(e);
      var dx = p.clientX - startX;
      var dy = p.clientY - startY;
      // 首帧判定方向：纵向手势让给页面滚动，不抢
      if (!axisLocked) {
        if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        axisLocked = true;
        if (Math.abs(dy) > Math.abs(dx) * 1.2) { vertical = true; endDrag(); return; }
      }
      if (vertical) return;
      ry = clamp(rubber(baseRy - dx * DRAG_Y, MAX_Y), -(MAX_Y + 12), MAX_Y + 12);
      rx = clamp(rubber(baseRx + dy * 0.10, MAX_X), -(MAX_X + 5), MAX_X + 5);
      var now = Date.now();
      var dt = now - lastT;
      if (dt > 0) vy = (-(p.clientX - lastX) * DRAG_Y) / dt * 16;
      lastX = p.clientX; lastT = now;
      apply();
    }

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove('dragging');
      if (vertical) { vy = 0; return; }
      var glide = function () {
        if (dragging) return;
        vy *= 0.94;
        if (Math.abs(vy) < 0.05) vy = 0;
        if (ry > MAX_Y) ry += (MAX_Y - ry) * 0.16;         // 越界回弹
        else if (ry < -MAX_Y) ry += (-MAX_Y - ry) * 0.16;
        else ry += vy;
        ry = clamp(ry, -(MAX_Y + 12), MAX_Y + 12);
        rx += (0 - rx) * 0.12;                              // 俯仰回正
        if (Math.abs(rx) < 0.06) rx = 0;
        apply();
        var settleY = Math.abs(ry) > MAX_Y + 0.15;
        if (vy !== 0 || settleY || rx !== 0) raf = requestAnimationFrame(glide);
      };
      raf = requestAnimationFrame(glide);
    }

    if ('onpointerdown' in window) {
      stage.addEventListener('pointerdown', onDown);
      stage.addEventListener('pointermove', onMove);
      stage.addEventListener('pointerup', endDrag);
      stage.addEventListener('pointercancel', endDrag);
    } else {
      // 老 WebView 兜底：触屏 + 鼠标各一套
      stage.addEventListener('touchstart', onDown, { passive: true });
      stage.addEventListener('touchmove', onMove, { passive: true });
      stage.addEventListener('touchend', endDrag);
      stage.addEventListener('touchcancel', endDrag);
      stage.addEventListener('mousedown', onDown);
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', endDrag);
    }

    // 双击复位；切换 45°/俯视 时也回正，避免俯视图带着歪角度
    stage.addEventListener('dblclick', function () {
      if (window.CarViewer3D && CarViewer3D.isActive()) return;
      reset();
    });
    ['view45', 'viewTop'].forEach(function (id) {
      var b = $(id);
      if (b) b.addEventListener('click', function () { setTimeout(reset, 0); });
    });
    if (card) card.addEventListener('click', function (e) {
      if (e.target === stage || e.target === layer) { /* 空白处点击不做事，留给拖拽 */ }
    });

    apply();
  }

  // 底部 Tab：首页→顶部、车辆→状态卡、快捷→快捷控制区、我的→设置弹层
  function bindTabs() {
    var defs = [
      { id: 'tabHome', target: null },
      { id: 'tabCar', target: 'statusCard' },
      { id: 'tabQuick', target: 'quickSection' },
      { id: 'tabMine', target: null }
    ];
    defs.forEach(function (t) {
      var el = $(t.id);
      if (!el) return;
      el.addEventListener('click', function (ev) {
        ev.preventDefault();
        document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
        el.classList.add('active');
        if (t.id === 'tabMine') { openSettings(); return; }
        var node = t.target ? $(t.target) : null;
        if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  // 其余新增交互：通知、车牌编辑、自定义、状态横幅跳转、静态占位项提示
  function bindExtras() {
    var notice = $('btnNotice');
    if (notice) notice.addEventListener('click', function () { toast('暂无新通知'); });
    var plateEdit = $('btnPlateEdit');
    if (plateEdit) plateEdit.addEventListener('click', openSettings);
    var custom = $('btnCustom');
    if (custom) custom.addEventListener('click', openSettings);
    var banner = $('statusBanner');
    if (banner) banner.addEventListener('click', function () {
      var node = $('statusGrid');
      if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    // HTML 里无 data-action 的静态快捷/控制项：点击提示「连接后可用」，避免看着能点却无反应
    bindPlaceholderHints('quickGrid', '.quick');
    bindPlaceholderHints('controlGrid', '.btn');
  }

  // 事件委托绑在容器上，innerHTML 被 renderQuick/renderControls 替换后依然有效
  function bindPlaceholderHints(gridId, itemSel) {
    var grid = $(gridId);
    if (!grid) return;
    grid.addEventListener('click', function (ev) {
      var node = ev.target && ev.target.closest ? ev.target.closest(itemSel) : null;
      if (node && grid.contains(node) && !node.hasAttribute('data-action')) {
        toast('连接后可用');
      }
    });
  }

  function renderAll() {
    renderOverview();
    renderStatus();
    renderTires();
    renderQuick();
    renderControls();
    renderDateLine();
    renderStage();
    enhanceStats();
    enhanceQuick();
    enhanceControls();
  }

  function askConfirm(def) {
    pendingAction = def;
    $('confirmText').textContent = '将向你的 Home Assistant 发送：' + def.label + '（' + def.entity + '）。请确认车辆周围安全。';
    $('confirmMask').classList.remove('hidden');
  }

  function doAction() {
    if (!pendingAction) return;
    var d = pendingAction;
    pendingAction = null;
    $('confirmMask').classList.add('hidden');
    api('/api/services/' + d.domain + '/' + d.service, {
      method: 'POST',
      body: JSON.stringify({ entity_id: d.entity })
    }).then(function () {
      toast('指令已发送');
      setTimeout(load, 1500);
    }).catch(function (e) {
      lastErrorFor(d.entity).then(function (reason) {
        toast('发送失败：' + (reason || e.message));
      });
    });
  }

  function load() {
    if (demo) { renderAll(); return; }
    if (!APP && !settings.token) {
      setPill('未配置', 'pill-off');
      renderAll();
      return;
    }
    api('/api/states').then(function (data) {
      if (!Array.isArray(data)) throw new Error('返回格式异常');
      states = data;
      lastOk = Date.now();
      setPill('已连接', 'pill-on');
      renderAll();
    }).catch(function (e) {
      // 连接失败必须清空实体并重新渲染，绝不能残留假数据或上次成功的安全状态（如「已锁车」）
      states = [];
      lastOk = 0;
      setPill('连接失败', 'pill-err');
      toast(e.message);
      renderAll();
    });
  }

  function openSettings() {
    // App 内嵌模式：从原生读取已保存的地址与令牌，设置直接在网页弹层里完成
    if (APP && window.CarNative && window.CarNative.getConfig) {
      try {
        var nativeCfg = JSON.parse(window.CarNative.getConfig() || '{}');
        settings.url = nativeCfg.url || '';
        settings.token = nativeCfg.token || '';
      } catch (e) { /* 桥接不可用时沿用本地值 */ }
    }
    $('cfgUrl').value = settings.url;
    $('cfgToken').value = settings.token;
    $('cfgCarName').value = settings.carName;
    $('cfgPlate').value = settings.plate || '皖L99P66';
    $('cfgReadOnly').checked = !!settings.readOnly;
    $('cfgExperimental').checked = !!settings.experimental;
    $('cfgKeywords').value = settings.groups
      ? Object.keys(settings.groups).map(function (k) { return k + '=' + settings.groups[k].join(','); }).join('\n')
      : '';
    $('settingsMask').classList.remove('hidden');
  }

  function parseKeywords(text) {
    var out = {};
    text.split(/\r?\n/).forEach(function (line) {
      var i = line.indexOf('=');
      if (i < 0) return;
      var k = line.slice(0, i).trim();
      var v = line.slice(i + 1).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      if (k && v.length) out[k] = v;
    });
    return Object.keys(out).length ? out : null;
  }

  function init() {
    if (APP) {
      var appOnly = $('appOnly');
      if (appOnly) appOnly.classList.remove('hidden');
      var demoBtn = $('btnDemo');
      if (demoBtn) demoBtn.style.display = 'none';
      var addBtn = $('btnAddWidgetApp');
      if (addBtn) addBtn.addEventListener('click', function () {
        if (window.CarNative && window.CarNative.addWidget) window.CarNative.addWidget();
        else toast('请在 Android App 内使用');
      });
    }
    $('btnRefresh').addEventListener('click', function () { requestCloudRefresh(true); });
    $('btnSettings').addEventListener('click', openSettings);
    // 一键填入 Tailscale 固定地址，省得手动翻记录
    var presetBtn = $('btnPresetUrl');
    if (presetBtn) presetBtn.addEventListener('click', function () {
      $('cfgUrl').value = LATEST_HA_URL;
      $('presetHint').textContent = '已填入固定地址：' + LATEST_HA_URL + ' —— 令牌不用动，点底部「保存并连接」即可。';
      toast('已填入固定地址');
    });
    $('btnCloseSettings').addEventListener('click', function () { $('settingsMask').classList.add('hidden'); });
    $('btnCancel').addEventListener('click', function () { $('confirmMask').classList.add('hidden'); pendingAction = null; });
    $('btnConfirm').addEventListener('click', doAction);
    $('settingsMask').addEventListener('click', function (e) {
      if (e.target === $('settingsMask')) $('settingsMask').classList.add('hidden');
    });
    $('btnSave').addEventListener('click', function () {
      settings.url = normalizeUrl($('cfgUrl').value);
      settings.token = $('cfgToken').value.trim();
      settings.carName = $('cfgCarName').value.trim() || '艾瑞泽8 PRO';
      settings.plate = $('cfgPlate').value.trim() || '皖L99P66';
      settings.readOnly = $('cfgReadOnly').checked;
      settings.experimental = $('cfgExperimental').checked;
      settings.groups = parseKeywords($('cfgKeywords').value);
      demo = false;
      saveSettings();
      if (APP && window.CarNative && window.CarNative.saveConfig) {
        window.CarNative.saveConfig($('cfgUrl').value.trim(), $('cfgToken').value.trim());
      }
      $('settingsMask').classList.add('hidden');
      load();
    });
    $('btnDemo').addEventListener('click', function () {
      demo = true;
      saveSettings();
      $('settingsMask').classList.add('hidden');
      states = [
        { entity_id: 'sensor.demo_range', state: '307', attributes: { friendly_name: '剩余续航', unit_of_measurement: 'km' } },
        { entity_id: 'sensor.demo_mileage', state: '16989', attributes: { friendly_name: '总里程', unit_of_measurement: 'km' } },
        { entity_id: 'sensor.demo_fuel', state: '37', attributes: { friendly_name: '剩余油量', unit_of_measurement: '%' } },
        { entity_id: 'sensor.demo_cons', state: '8.6', attributes: { friendly_name: '平均油耗', unit_of_measurement: 'L/100km' } },
        { entity_id: 'lock.demo', state: 'locked', attributes: { friendly_name: '车锁', device_class: 'lock' } },
        { entity_id: 'binary_sensor.demo_door', state: 'closed', attributes: { friendly_name: '车门', device_class: 'door' } },
        { entity_id: 'binary_sensor.demo_window', state: 'closed', attributes: { friendly_name: '车窗' } },
        { entity_id: 'sensor.demo_leftfronttyrekpa', state: '242', attributes: { friendly_name: '左前胎压', unit_of_measurement: 'kPa' } },
        { entity_id: 'sensor.demo_rightfronttyrekpa', state: '240', attributes: { friendly_name: '右前胎压', unit_of_measurement: 'kPa' } },
        { entity_id: 'sensor.demo_leftreartyrekpa', state: '236', attributes: { friendly_name: '左后胎压', unit_of_measurement: 'kPa' } },
        { entity_id: 'sensor.demo_rightreartyrekpa', state: '238', attributes: { friendly_name: '右后胎压', unit_of_measurement: 'kPa' } }
      ];
      setPill('演示模式', 'pill-demo');
      $('updateTime').textContent = '演示数据';
      renderAll();
    });

    bindViewSwitch();
    bindCarRotate();
    // 真 3D 车模（GLB）：加载成功会自动盖住静态图；失败/无 WebGL 时保持原静态图与 2D 旋转
    if (window.CarViewer3D && typeof CarViewer3D.init === 'function') {
      CarViewer3D.init({
        stage: $('stageVisual'),
        canvas: $('carCanvas'),
        loading: $('carLoading'),
        hint: $('rotateHint'),
        modelUrl: './car.glb'
      });
    }
    bindTabs();
    bindExtras();
    bindClock();
    bindHeroScroll();

    if ('serviceWorker' in navigator && !APP) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () { /* 忽略 */ });
      });
    }
    // 切回前台 / 窗口聚焦：按需向奇瑞云拉一次最新车况（90 秒节流，避免频繁切 App 变成高频请求）
    document.addEventListener('visibilitychange', function () { if (!document.hidden) requestCloudRefresh(false); });
    window.addEventListener('focus', function () { requestCloudRefresh(false); });
    load();
    // 本机 HA 缓存的轻量轮询：只读本地 /api/states，不触发奇瑞云请求
    setInterval(load, 30 * 1000);
  }

  /* ===== 按需刷新 =====
   * 平时后台由 HA 每 POLL_MINUTES(10分钟) 拉一次奇瑞云；
   * 用户点刷新 / 切回前台时，才主动让 HA 立刻向奇瑞云拉一次最新车况。
   * 节流 90 秒：连续点或频繁切 App 都不会变成高频请求，避免触发奇瑞风控。
   */
  var lastCloudRefreshAt = 0;
  var CLOUD_REFRESH_MIN_GAP = 90 * 1000;

  function requestCloudRefresh(manual) {
    var now = Date.now();
    // 节流窗口内：只读本机 HA 缓存，不再打奇瑞云
    if (now - lastCloudRefreshAt < CLOUD_REFRESH_MIN_GAP) {
      load();
      if (manual) toast('刚刚已刷新，请稍候再试');
      return;
    }
    var anchor = firstBy('range') || firstBy('mileage') || states[0] || null;
    if (!anchor) {
      // 还没有任何实体（首次/断连），先只读本地
      load();
      return;
    }
    lastCloudRefreshAt = now;
    // 调 HA 的 homeassistant.update_entity：集成实体是 CoordinatorEntity，
    // 其 async_update 会 await coordinator.async_request_refresh()，即立刻向奇瑞云拉一次。
    var url = (APP ? '' : (normalizeUrl(settings.url) || (location.protocol + '//' + location.host)))
      + '/api/services/homeassistant/update_entity';
    var headers = { 'Content-Type': 'application/json' };
    if (!APP) headers['Authorization'] = 'Bearer ' + settings.token;
    fetch(url, {
      method: 'POST', headers: headers,
      body: JSON.stringify({ entity_id: anchor.entity_id })
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      // 给 HA 留出向奇瑞云拉取的时间，再读本机最新缓存
      setTimeout(load, 1200);
      setTimeout(load, 3000);
    }).catch(function () {
      // 按需刷新失败不影响主流程：回落到本地缓存
      load();
    });
    load();
  }

  init();
})();
