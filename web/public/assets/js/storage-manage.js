'use strict';
// ============ 存储管理 ============
// 按模块清点本地存储（localStorage / IndexedDB / Cache Storage / Cookie），
// 并支持选择性清除某一块，避免页面占用过多本地空间。
// 桌面端与手机端共用：自动挂载到设置面板 / 设置弹层中的容器。
window.StorageManager = (function () {

  function fmtBytes(n) {
    if (n === null || n === undefined || isNaN(n) || n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ---- localStorage 工具 ----
  function lsSize(keys) {
    var total = 0, count = 0;
    for (var i = 0; i < keys.length; i++) {
      var v = null;
      try { v = localStorage.getItem(keys[i]); } catch (e) { v = null; }
      if (v !== null) { count++; total += (keys[i].length + v.length) * 2; }
    }
    return { bytes: total, count: count };
  }
  function lsClear(keys) {
    for (var i = 0; i < keys.length; i++) {
      try { localStorage.removeItem(keys[i]); } catch (e) {}
    }
  }

  // ---- IndexedDB 通用读取（计数 + 可选字段字节求和）----
  function idbInfo(dbName, store, sumField) {
    return new Promise(function (resolve) {
      var req;
      try { req = indexedDB.open(dbName, 1); } catch (e) { resolve({ bytes: 0, count: 0 }); return; }
      req.onerror = function () { resolve({ bytes: 0, count: 0 }); };
      req.onsuccess = function (e) {
        var db = e.target.result;
        try {
          var tx = db.transaction(store, 'readonly');
          var st = tx.objectStore(store);
          var cnt = st.count();
          cnt.onsuccess = function () {
            var n = cnt.result || 0;
            if (!sumField || n === 0) { resolve({ bytes: 0, count: n }); return; }
            var total = 0;
            var cur = st.openCursor();
            cur.onsuccess = function (ev) {
              var c = ev.target.result;
              if (c) {
                var row = c.value;
                if (row && row[sumField] != null) {
                  if (typeof row[sumField] === 'number') total += row[sumField];
                  else if (row[sumField] && row[sumField].byteLength) total += row[sumField].byteLength;
                }
                c.continue();
              } else {
                resolve({ bytes: total, count: n });
              }
            };
            cur.onerror = function () { resolve({ bytes: 0, count: n }); };
          };
          cnt.onerror = function () { resolve({ bytes: 0, count: 0 }); };
        } catch (err) { resolve({ bytes: 0, count: 0 }); }
      };
    });
  }
  function idbDelete(dbName) {
    return new Promise(function (resolve) {
      try {
        var req = indexedDB.deleteDatabase(dbName);
        req.onsuccess = req.onerror = req.onblocked = function () { resolve(); };
      } catch (e) { resolve(); }
    });
  }

  // ---- Cache Storage（在线封面）----
  // 实际统计缓存响应字节数：优先读 content-length，否则读 blob 真实大小
  // （no-cors 产生的 opaque 响应在主流浏览器中 blob.size 即真实大小）。
  function cacheInfo(cacheName) {
    return new Promise(function (resolve) {
      if (!('caches' in window)) { resolve({ bytes: 0, count: 0 }); return; }
      caches.open(cacheName).then(function (c) {
        return c.keys().then(function (keys) {
          if (!keys.length) { resolve({ bytes: 0, count: 0 }); return; }
          var total = 0, done = 0;
          function finish() {
            done++;
            if (done >= keys.length) resolve({ bytes: total, count: keys.length });
          }
          keys.forEach(function (req) {
            c.match(req).then(function (res) {
              if (!res) { finish(); return; }
              var cl = res.headers ? res.headers.get('content-length') : null;
              if (cl && /^\d+$/.test(cl)) { total += parseInt(cl, 10); finish(); return; }
              // 读 blob 真实大小（含 opaque 响应）
              res.clone().blob().then(function (b) {
                total += (b && b.size) ? b.size : 0;
                finish();
              }).catch(function () { finish(); });
            }).catch(function () { finish(); });
          });
        });
      }).catch(function () { resolve({ bytes: 0, count: 0 }); });
    });
  }
  function cacheClear(cacheName) {
    return new Promise(function (resolve) {
      if (!('caches' in window)) { resolve(0); return; }
      caches.open(cacheName).then(function (c) {
        return c.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return c.delete(k); })).then(function () { resolve(keys.length); });
        });
      }).catch(function () { resolve(0); });
    });
  }

  // ---- 冷静期本地计数（Cookie）----
  function cooldownCookieCount() {
    var n = 0;
    try {
      document.cookie.split(';').forEach(function (p) {
        var k = p.split('=')[0].trim();
        if (/^ush_/.test(k)) n++;
      });
    } catch (e) {}
    return n;
  }
  function cooldownCookieClear() {
    try {
      document.cookie.split(';').forEach(function (p) {
        var k = p.split('=')[0].trim();
        if (/^ush_/.test(k)) {
          document.cookie = k + '=;path=/;expires=Thu,01 Jan 1970 00:00:00 GMT';
          document.cookie = k + '=;path=/;domain=' + location.hostname + ';expires=Thu,01 Jan 1970 00:00:00 GMT';
        }
      });
    } catch (e) {}
  }

  // ---- 模块注册表 ----
  var MODULES = [
    {
      id: 'prefs', name: '播放偏好', scope: 'localStorage',
      desc: '音量、播放模式、主题色等本地设置',
      keys: ['mp_volume', 'mp_play_mode', 'music-theme-color', 'mp_online_quality'],
      scan: function () { return lsSize(this.keys); },
      clear: function () { lsClear(this.keys); }
    },
    {
      id: 'settings', name: '播放器设置', scope: 'localStorage',
      desc: '频谱开关、外观等高级设置（mp_user_settings）',
      keys: ['mp_user_settings'],
      scan: function () { return lsSize(this.keys); },
      clear: function () { lsClear(this.keys); }
    },
    {
      id: 'playlists', name: '已保存在线歌单', scope: 'localStorage',
      desc: '你保存到本地的在线歌单与临时歌单',
      keys: ['mp_online_playlists_v2', 'mp_online_temp_playlist_v1'],
      scan: function () { return lsSize(this.keys); },
      clear: function () { lsClear(this.keys); }
    },
    {
      id: 'online_token', name: '在线音乐登录令牌', scope: 'localStorage',
      desc: '内部在线音乐 API 账号令牌（清除后需重新登录在线音乐）',
      keys: ['online_token'],
      scan: function () { return lsSize(this.keys); },
      clear: function () { lsClear(this.keys); }
    },
    {
      id: 'listen', name: '听歌打卡缓存', scope: 'localStorage + IndexedDB',
      desc: '未同步的听歌时长与本地打卡记录',
      keys: ['mp_pending_listen_seconds'],
      scan: function () {
        var ls = lsSize(this.keys);
        return idbInfo('MusicListenTime', 'sessions').then(function (d) {
          return { bytes: ls.bytes + d.bytes, count: ls.count + d.count };
        });
      },
      clear: function () { lsClear(this.keys); return idbDelete('MusicListenTime'); }
    },
    {
      id: 'audio', name: '音频缓存', scope: 'IndexedDB',
      desc: '加密缓存的本地音频（秒开播放）',
      available: function () { return !!window.AudioCache; },
      scan: function () { return idbInfo('MusicPlayerCache', 'songs', 'data'); },
      clear: function () { return window.AudioCache ? window.AudioCache.clear() : Promise.resolve(); }
    },
    {
      id: 'audio_mem', name: '已解码音频（内存）', scope: '内存',
      desc: '提前解密解码常驻内存的音频，切歌秒开；关闭即释放，不影响磁盘缓存',
      available: function () { return !!(window.AudioCache && window.AudioCache.decodedStats); },
      scan: function () {
        if (!window.AudioCache || !window.AudioCache.decodedStats) return Promise.resolve({ bytes: 0, count: 0 });
        var s = window.AudioCache.decodedStats();
        return Promise.resolve({ bytes: s.bytes || 0, count: s.count || 0 });
      },
      clear: function () {
        if (window.AudioCache && window.AudioCache.clearDecoded) window.AudioCache.clearDecoded();
        return Promise.resolve();
      }
    },
    {
      id: 'online_audio', name: '在线歌曲缓存', scope: 'IndexedDB',
      desc: '开启后下载到本地的在线歌曲音频（命中后免 API 直接播放）',
      available: function () { return !!window.OnlineAudioCache; },
      scan: function () {
        if (!window.OnlineAudioCache) return Promise.resolve({ bytes: 0, count: 0 });
        return window.OnlineAudioCache.size().then(function (s) {
          return { bytes: s.bytes || 0, count: s.count || 0 };
        });
      },
      clear: function () { return window.OnlineAudioCache ? window.OnlineAudioCache.clear() : Promise.resolve(); }
    },
    {
      id: 'video', name: '视频缓存', scope: 'IndexedDB',
      desc: '高潮段 / 背景视频缓存',
      available: function () { return !!window.VideoCache; },
      scan: function () { return idbInfo('MusicPlayerVideoCache', 'videos', 'size'); },
      clear: function () { return window.VideoCache ? window.VideoCache.clear() : Promise.resolve(); }
    },
    {
      id: 'images', name: '在线封面缓存', scope: 'Cache Storage',
      desc: '在线歌单封面图片缓存',
      available: function () { return !!window.MpImageCache; },
      scan: function () { return cacheInfo('mp-online-images'); },
      clear: function () { return window.MpImageCache ? window.MpImageCache.clear() : Promise.resolve(0); }
    },
    {
      id: 'cooldown', name: '冷静期本地计数', scope: 'Cookie',
      desc: '本地记录的冷静期触发次数（校验封禁用，清除不影响服务器记录）',
      scan: function () { return { bytes: 0, count: cooldownCookieCount() }; },
      clear: function () { cooldownCookieClear(); }
    }
  ];

  function activeModules() {
    return MODULES.filter(function (m) { return !m.available || m.available(); });
  }

  function scan() {
    var mods = activeModules();
    return Promise.all(mods.map(function (m) {
      return Promise.resolve(m.scan()).then(function (s) {
        return { id: m.id, name: m.name, desc: m.desc, scope: m.scope, bytes: s.bytes || 0, count: s.count || 0 };
      });
    }));
  }

  function clear(id) {
    var m = null;
    MODULES.forEach(function (x) { if (x.id === id) m = x; });
    if (!m) return Promise.resolve();
    return Promise.resolve(m.clear()).then(function () { return scan(); });
  }

  function clearAll() {
    var mods = activeModules();
    return Promise.all(mods.map(function (m) { return Promise.resolve(m.clear()); })).then(function () { return scan(); });
  }

  // ---- 渲染到容器 ----
  function renderInto(container, opts) {
    opts = opts || {};
    container.innerHTML = '';

    var totalEl = document.createElement('div');
    totalEl.className = 'sm-total';
    container.appendChild(totalEl);

    var listEl = document.createElement('div');
    listEl.className = 'sm-list';
    container.appendChild(listEl);

    var footEl = document.createElement('div');
    footEl.className = 'sm-foot';
    var clearAllBtn = document.createElement('button');
    clearAllBtn.type = 'button';
    clearAllBtn.className = 'sm-clear-all';
    clearAllBtn.textContent = '清空全部缓存';
    footEl.appendChild(clearAllBtn);
    container.appendChild(footEl);

    function refresh() {
      return scan().then(function (rows) {
        var total = 0;
        rows.forEach(function (r) { if (r.bytes) total += r.bytes; });
        totalEl.innerHTML = '<span class="sm-total-label">已用本地存储约</span>' +
          '<span class="sm-total-val">' + fmtBytes(total) + '</span>';
        listEl.innerHTML = '';
        if (!rows.length) {
          listEl.innerHTML = '<div class="sm-empty">未检测到可管理的本地存储</div>';
          return;
        }
        rows.forEach(function (r) {
          var sizeText;
          var unit = r.scope === 'Cache Storage' ? '张' : '项';
          if (r.bytes && r.bytes > 0) {
            sizeText = fmtBytes(r.bytes) + (r.count ? ' · ' + r.count + ' ' + unit : '');
          } else {
            sizeText = r.count ? (r.count + ' ' + unit) : '空';
          }
          var row = document.createElement('div');
          row.className = 'sm-row';
          row.innerHTML =
            '<div class="sm-info">' +
              '<div class="sm-name">' + esc(r.name) + '</div>' +
              '<div class="sm-desc">' + esc(r.desc) + '</div>' +
              '<div class="sm-scope">' + esc(r.scope) + ' · ' + sizeText + '</div>' +
            '</div>' +
            '<button type="button" class="sm-clear" data-id="' + esc(r.id) + '">清除</button>';
          listEl.appendChild(row);
        });
      });
    }

    listEl.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.sm-clear') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-id');
      btn.disabled = true;
      btn.textContent = '清除中…';
      clear(id).then(function () { return refresh(); }).then(function () {
        if (opts.onChange) opts.onChange();
      });
    });

    clearAllBtn.addEventListener('click', function () {
      clearAllBtn.disabled = true;
      clearAllBtn.textContent = '清空中…';
      clearAll().then(function () { return refresh(); }).then(function () {
        clearAllBtn.disabled = false;
        clearAllBtn.textContent = '清空全部缓存';
        if (opts.onChange) opts.onChange();
      });
    });

    return refresh();
  }

  // ---- 自动挂载 ----
  function init() {
    // 桌面端：设置面板新增「存储管理」标签页时，点击渲染
    var deskTab = document.querySelector('.settings-nav .nav-item[data-tab="storage"]');
    if (deskTab) {
      deskTab.addEventListener('click', function () {
        var root = document.getElementById('storage-manage-root');
        if (root) renderInto(root);
      });
    }
    // 手机端：设置弹层「存储管理」按钮打开弹层并渲染
    var openBtn = document.getElementById('m-storage-open');
    var sheet = document.getElementById('m-storage');
    if (openBtn && sheet) {
      openBtn.addEventListener('click', function () {
        sheet.classList.add('show');
        var root = document.getElementById('storage-manage-root');
        if (root) renderInto(root);
      });
      var closeBtn = document.getElementById('m-storage-close');
      if (closeBtn) closeBtn.addEventListener('click', function () { sheet.classList.remove('show'); });
      // 点击遮罩关闭
      sheet.addEventListener('click', function (e) {
        if (e.target === sheet) sheet.classList.remove('show');
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return { scan: scan, clear: clear, clearAll: clearAll, renderInto: renderInto, fmtBytes: fmtBytes, modules: MODULES };
})();
