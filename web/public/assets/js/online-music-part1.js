/**
 * 在线音乐搜索与播放模块
 * 依赖：app.js（API、State、toast、parseLrc、ensureAudio、curAudio）
 */
'use strict';

  // ============ 状态 ============
  var omState = {
    source: 'kw',
    page: 1,
    keyword: '',
    results: [],
    currentSong: null,
    isPlaying: false,
    rendered: false,     // 是否已渲染过当前结果（避免重复渲染导致封面重复加载）
    renderedIds: null,   // 上次渲染的结果指纹
    tempList: [],        // 在线临时歌单：本次会话播放过的在线歌曲（刷新页面即清空，内存态）
    savedList: null,     // （兼容保留）旧版单份保存
    savedPlaylists: [],  // 已保存到 localStorage 的多个在线歌单 [{key,name,time,songs}]
    viewKey: null,       // 主歌单区当前视图：null=本地歌单；'__online_temp__'=在线临时；'__online_saved_<key>'=已保存在线歌单
    // ===== 排行榜 =====
    mode: 'search',      // 'search' | 'board' | 'songlist'
    boards: [],          // 当前平台榜单列表 [{name, bangid}]
    currentBoard: null,  // 选中的榜单 {name, bangid}
    boardAll: [],        // 当前榜单全部歌曲（客户端分页，避免一次渲染几百条卡死）
    boardPage: 1,        // 榜单当前页（1 起）
    // ===== 歌单 =====
    tags: [],            // 分类标签 [{id, name, list:[{id,name}]}]（list 为可选子分类）
    tagsView: 'root',    // 'root'=顶层分类；'sub'=当前分类的子标签
    currentTag: null,    // 选中的顶层分类 {id, name, list}
    currentSubTag: null, // 选中的子分类 id（字符串，可能为数字或中文）
    songLists: [],       // 歌单列表 [{id, name, author, play_count, img, total, time}]
    songListPage: 1,     // 歌单列表当前页
    songListHasMore: false, // 歌单列表是否还有下一页
    currentSongList: null,  // 进入详情的歌单 {id, source, name}；非 null 表示正在看详情
    songListDetail: [],  // 歌单详情歌曲（复用 song 结构）
    songListDetailPage: 1,  // 歌单详情当前页
    songListDetailHasMore: false,
    // ===== 榜单顺序播放队列 =====
    boardPlaylist: null, // 当前作为播放队列的榜单：{key,name,source,bangid,songs:[...]}（songs 为整张榜单全部歌曲）
    boardPlayIndex: -1,  // 当前播放歌曲在 boardPlaylist.songs 中的全局下标（跨页连续）
    boardPlaylists: [],  // 已保存的榜单命名歌单（独立维护，不并入通用"在线歌单"）；名称=「榜单·<名称>·<平台>」
  };

  // 临时歌单本地存储 key（仅存浏览器 localStorage，不与服务器交互）
  var TEMP_PLAYLIST_LS_KEY = 'mp_online_temp_playlist_v1';
  // 多歌单本地存储 key（允许保存多个在线歌单，自动出现在歌单下拉里）
  var SAVED_PLAYLISTS_LS_KEY = 'mp_online_playlists_v2';
  var SAVED_PLAYLISTS_MAX = 20;   // 最多保留 20 个已保存歌单，超出删最旧

  // 封面图内存缓存，避免同一 URL 反复请求
  var coverCache = {};

  // 已尝试的音源（换源时跳过）
  var triedSources = {};

  // 多音源回退列表：默认值为极端兜底（仅当后台配置缺失 / 库未初始化时使用，正常不会触发）。
  // 实际音源来自内部 custom-source API（127.0.0.1:9527/api/custom-source/list）解析结果，
  // 经后台下发（含管理员对音源 / 平台的禁用配置）：
  //   桌面端经 api/settings.php → State.settings.online_custom_sources；
  //   移动端经 mobile.php 注入的 window.__ONLINE_SOURCES__。
  // 每个音源对象：{ id, name, version, supportedSources, enabled, disabledPlatforms }
  var FALLBACK_SOURCES_DEFAULT = [
    '星海音乐源',
    '长青SVIP音源',
    'HYWmusic_beta_公益测试',
    'K×H测试',
    'lx-玉宁熙-Pro',
    '聚合API接口 (CF)',
  ];

  // 读取在线音源配置（custom-source API 解析 + 管理员禁用），过滤掉被整体禁用的音源。
  // 返回启用中的音源对象数组：{ id, name, version, supportedSources, disabledPlatforms }
  function getOnlineSourcesConfig() {
    var arr = (window.State && window.State.settings && window.State.settings.online_custom_sources)
      || window.__ONLINE_SOURCES__ || null;
    if (Array.isArray(arr) && arr.length) {
      var list = arr.filter(function (s) { return s && s.enabled !== false; });
      if (list.length) return list;
    }
    // 兜底：内置默认音源名（无平台禁用信息）
    return FALLBACK_SOURCES_DEFAULT.map(function (n) {
      return { id: n, name: n, version: '', supportedSources: [], disabledPlatforms: [] };
    });
  }

  // 兼容旧调用：返回启用的音源名数组
  function getFallbackSources() {
    return getOnlineSourcesConfig().map(function (s) { return s.name; });
  }

  var SOURCE_NAMES = {
    kw: '酷我',
    kg: '酷狗',
    tx: 'QQ',
    wy: '网易',
    mg: '咪咕',
    qs: '汽水',
  };

  // ============ 在线歌曲本地缓存 ============
  // 缓存的是「浏览器已直连下载的在线音频字节」（非加密），命中后直接本地播放，
  // 跳过 API 解析直链、且因是同源 blob 可接入 WebAudio 出频谱。
  // 仅在「开启在线歌曲缓存」且播放源带 CORS（stage1 成功 → onlineSpectrumDisabled=false）时写入，
  // 因为跨域无 CORS 头的音频浏览器无法读取字节（fetch 会被拦截）。
  // 命中判定：歌手 + 歌名 + 时长 完全一致，并带上所选音质（最高音质 / FLAC 占用更大）。
  var OAC_DB_NAME = 'OnlineMusicAudioCache';
  var OAC_DB_VERSION = 1;
  var OAC_STORE = 'audio';

  function oac_openDB() {
    if (oac_openDB._p) return oac_openDB._p;
    oac_openDB._p = new Promise(function (resolve, reject) {
      var req = indexedDB.open(OAC_DB_NAME, OAC_DB_VERSION);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(OAC_STORE)) {
          db.createObjectStore(OAC_STORE, { keyPath: 'cacheKey' });
        }
      };
      req.onsuccess = function (e) { resolve(e.target.result); };
      req.onerror = function (e) { reject(e.target.error); };
    });
    return oac_openDB._p;
  }

  function oac_normalizeArtist(a) {
    if (Array.isArray(a)) return a.map(function (x) { return x.name || x; }).join('/');
    return a || '';
  }
  // 歌曲唯一身份：歌手 + 歌名 + 时长。三段都非空才认为可可靠命中。
  function oac_songIdentity(song) {
    var artist = oac_normalizeArtist(song.singer || song.artist || '');
    var name = song.name || song.songName || song.title || '';
    var dur = song.duration || song.interval || song.dt || song.durationMs || '';
    return String(artist) + '###' + String(name) + '###' + String(dur);
  }
  function oacHasIdentity(song) {
    var p = oac_songIdentity(song).split('###');
    return !!(p[0] && p[1] && p[2]);
  }
  function oac_key(song, quality) {
    var id = oac_songIdentity(song);
    var h = 0;
    for (var i = 0; i < id.length; i++) {
      h = (h * 31 + id.charCodeAt(i)) | 0;
    }
    return String(quality || '128k') + '|' + (h >>> 0) + '|' + id.length;
  }

  function oac_get(song, quality) {
    return new Promise(function (resolve) {
      oac_openDB().then(function (db) {
        var tx = db.transaction(OAC_STORE, 'readonly');
        var req = tx.objectStore(OAC_STORE).get(oac_key(song, quality));
        req.onsuccess = function (e) {
          var row = e.target.result;
          resolve(row ? row : null);
        };
        req.onerror = function () { resolve(null); };
      }).catch(function () { resolve(null); });
    });
  }
  function oac_set(song, quality, arrayBuffer, mime) {
    return new Promise(function (resolve) {
      oac_openDB().then(function (db) {
        var row = {
          cacheKey: oac_key(song, quality),
          data: arrayBuffer,
          mime: mime || 'audio/mpeg',
          quality: quality || '128k',
          title: song.name || song.songName || song.title || '',
          artist: oac_normalizeArtist(song.singer || song.artist || ''),
          source: song.source || omState.source,
          savedAt: Date.now()
        };
        var tx = db.transaction(OAC_STORE, 'readwrite');
        tx.objectStore(OAC_STORE).put(row);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      }).catch(function () { resolve(false); });
    });
  }
  function oac_delete(song, quality) {
    return new Promise(function (resolve) {
      oac_openDB().then(function (db) {
        var tx = db.transaction(OAC_STORE, 'readwrite');
        tx.objectStore(OAC_STORE).delete(oac_key(song, quality));
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      }).catch(function () { resolve(); });
    });
  }
  function oac_clearAll() {
    return new Promise(function (resolve) {
      oac_openDB().then(function (db) {
        var tx = db.transaction(OAC_STORE, 'readwrite');
        tx.objectStore(OAC_STORE).clear();
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      }).catch(function () { resolve(); });
    });
  }
  function oac_count() {
    return new Promise(function (resolve) {
      oac_openDB().then(function (db) {
        var tx = db.transaction(OAC_STORE, 'readonly');
        var req = tx.objectStore(OAC_STORE).count();
        req.onsuccess = function () { resolve(req.result || 0); };
        req.onerror = function () { resolve(0); };
      }).catch(function () { resolve(0); });
    });
  }

  // 是否开启在线歌曲缓存（默认关闭）。存于 localStorage mp_user_    }

    // 统计在线音频缓存总字节数（data 为 ArrayBuffer，取 byteLength 求和）
    function oac_size() {
      return new Promise(function (resolve) {
        oac_openDB().then(function (db) {
          var tx = db.transaction(OAC_STORE, 'readonly');
          var st = tx.objectStore(OAC_STORE);
          var cntReq = st.count();
          cntReq.onsuccess = function () {
            var n = cntReq.result || 0;
            if (n === 0) { resolve({ bytes: 0, count: 0 }); return; }
            var total = 0;
            var cur = st.openCursor();
            cur.onsuccess = function (ev) {
              var c = ev.target.result;
              if (c) {
                var row = c.value;
                if (row && row.data && row.data.byteLength) total += row.data.byteLength;
                c.continue();
              } else {
                resolve({ bytes: total, count: n });
              }
            };
            cur.onerror = function () { resolve({ bytes: 0, count: n }); };
          };
          cntReq.onerror = function () { resolve({ bytes: 0, count: 0 }); };
        }).catch(function () { resolve({ bytes: 0, count: 0 }); });
      });
    }

    // 是否开启在线歌曲缓存（默认关闭）。存于 localStorage mp_user_settings.online_cache（1/0）。
  function getUserOnlineCacheEnabled() {
    try {
      var ls = loadLocalSettings();
      return !!(ls && ls.online_cache === 1);
    } catch (e) { return false; }
  }

  // 后台抓取在线音频字节写入缓存（仅 CORS 可用时）；blob: 链接不重复抓取。
  function cacheOnlineSongBytes(song, quality, url) {
    if (!getUserOnlineCacheEnabled()) return;
    if (!oacHasIdentity(song)) return;
    if (!url || url.indexOf('blob:') === 0) return; // 已是从本地缓存来的，不再写一遍
    try {
      fetch(url, { mode: 'cors' }).then(function (r) {
        if (!r.ok) return null;
        return r.arrayBuffer();
      }).then(function (buf) {
        if (buf && buf.byteLength) oac_set(song, quality, buf, 'audio/mpeg');
      }).catch(function () {});
    } catch (e) {}
  }

  window.OnlineAudioCache = {
    get: oac_get, set: oac_set, delete: oac_delete, clear: oac_clearAll, count: oac_count, size: oac_size,
    keyOf: oac_key, identity: oac_songIdentity, hasIdentity: oacHasIdentity,
    isEnabled: getUserOnlineCacheEnabled
  };

  // ============ DOM ============

  function getEl(id) {
    var el = document.getElementById(id);
    if (!el) console.warn('[OnlineMusic] element not found: ' + id);
    return el;
  }

  // ============ 打开/关闭弹窗 ============
  function openModal() {
    var modal = getEl('online-music-modal');
    if (!modal) return;
    modal.classList.add('show');
    var input = getEl('om-search-input');
    if (input) { input.focus(); }
  }

  function closeModal() {
    var modal = getEl('online-music-modal');
    if (modal) modal.classList.remove('show');
  }

  function stopOnlinePlayback() {
    omState.isPlaying = false;
    omState.currentSong = null;
    State.onlinePlaying = false;
    State.onlineSpectrumDisabled = false;
    try {
      var a = State.audio;
      if (a) { a.pause(); a.removeAttribute('src'); a.load(); }
    } catch (e) {}
    renderResults(omState.results);
    // 退出在线播放：临时歌单"仅使用在线歌曲时显示"，同步隐藏
    refreshOnlineView();
  }

  // ============ 搜索 ============
  async function doSearch() {
    var input = getEl('om-search-input');
    if (!input) return;
    var keyword = input.value.trim();
    if (!keyword) { toast('请输入搜索关键词'); return; }

    omState.keyword = keyword;
    omState.page = 1;
    resetRenderCache();

    await fetchResults();
  }

  async function fetchResults() {
    var loadingEl = getEl('om-loading');
    var resultsEl = getEl('om-results');
    var emptyEl = getEl('om-empty');
    var paginationEl = getEl('om-pagination');

    if (loadingEl) loadingEl.classList.add('show');
    if (resultsEl) resultsEl.innerHTML = '';
    if (emptyEl) emptyEl.classList.remove('show');
    if (paginationEl) paginationEl.classList.remove('show');

    try {
      var url = 'api/online_music.php?action=search' +
        '&name=' + encodeURIComponent(omState.keyword) +
        '&source=' + encodeURIComponent(omState.source) +
        '&page=' + omState.page +
        '&pages=' + PAGE_SIZE;
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);
      var timedOut = !!(r && r.error === 'timeout');

      if (loadingEl) loadingEl.classList.remove('show');

      if (r.error) {
        var msg = timedOut ? '搜索超时（第三方接口响应较慢），请重试' : (r.message || '搜索失败');
        toast(msg);
        if (emptyEl) { emptyEl.querySelector('.om-empty-text').textContent = msg; emptyEl.classList.add('show'); }
        return;
      }

      var list = extractSongList(r);

      omState.results = list;

      renderResults(list);
      renderPagination(r);
    } catch (e) {
      if (loadingEl) loadingEl.classList.remove('show');
      if (emptyEl) { emptyEl.querySelector('.om-empty-text').textContent = '搜索请求失败'; emptyEl.classList.add('show'); }
    }
  }

  // 从搜索 / 排行榜列表响应中提取歌曲数组（兼容多种返回结构）
  function extractSongList(r) {
    if (!r) return [];
    if (Array.isArray(r)) return r;
    if (Array.isArray(r.data)) return r.data;
    if (Array.isArray(r.list)) return r.list;
    if (r.data && Array.isArray(r.data.list)) return r.data.list;
    if (r.data && Array.isArray(r.data.songs)) return r.data.songs;
    if (Array.isArray(r.songs)) return r.songs;
    return [];
  }

  // 搜索新关键词时清空渲染指纹，强制重建列表
  function resetRenderCache() {
    omState.renderedIds = null;
  }

  // ============ 渲染结果 ============
  function renderResults(list) {
    var resultsEl = getEl('om-results');
    var emptyEl = getEl('om-empty');
    if (!resultsEl) return;

    if (!list || list.length === 0) {
      resultsEl.innerHTML = '';
      omState.renderedIds = null;
      if (emptyEl) emptyEl.classList.add('show');
      return;
    }

    if (emptyEl) emptyEl.classList.remove('show');

    // 生成当前结果列表的指纹：songmid + name 的组合
    var ids = list.map(function(s) {
      return (s.songmid || s.songId || s.mid || s.id || '') + '|' + (s.name || s.songName || s.title || '');
    }).join('||');

    // 如果列表内容没变（只是播放状态变化），只更新 class 不重建 DOM
    if (omState.renderedIds === ids) {
      // 只更新 playing 状态
      var items = resultsEl.querySelectorAll('.om-result-item');
      items.forEach(function(item) {
        var idx = parseInt(item.dataset.idx, 10);
        var isPlaying = omState.currentSong && list[idx] &&
          (omState.currentSong.songmid === (list[idx].songmid || list[idx].songId || list[idx].mid || list[idx].id || ''));
        item.classList.toggle('playing', !!isPlaying);

        // 更新播放按钮图标
        var playBtn = item.querySelector('.om-play-btn');
        if (playBtn) {
          playBtn.innerHTML = isPlaying
            ? '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z"/></svg>'
            : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
        }
      });
      return;
    }

    // 列表内容变了，全量重建
    omState.renderedIds = ids;
    resultsEl.innerHTML = list.map(function (song, i) {
      var name = song.name || song.songName || song.title || '未知歌曲';
      var singer = song.singer || song.artist || song.artists || '';
      if (Array.isArray(singer)) singer = singer.map(function (a) { return a.name || a; }).join(' / ');
      var albumName = song.albumName || song.album || '';
      var source = song.source || omState.source;
      var songmid = song.songmid || song.songId || song.mid || song.id || '';

      var img = extractCover(song);
      // 标记已缓存的封面
      var songData = escapeAttr(JSON.stringify(song));
      var isPlaying = omState.currentSong && omState.currentSong.songmid === songmid;

      // 使用缓存标记：如果已加载过该图，用 data-src 延迟加载模式避免重复请求
      var coverHtml;
      if (img) {
        if (coverCache[img]) {
          // 已缓存过，直接用 img 但不重复请求（浏览器会命中缓存）
          coverHtml = '<img class="om-cover" src="' + escHtml(img) + '" data-cover="' + escHtml(img) + '" loading="lazy">';
        } else {
          coverCache[img] = true;
          coverHtml = '<img class="om-cover" src="' + escHtml(img) + '" data-cover="' + escHtml(img) + '" loading="lazy" onerror="this.outerHTML=\'<div class=om-cover-placeholder><svg viewBox=\\\'0 0 24 24\\\'><path d=\\\'M12 3v10.55A4 4 0 1014 17V7h4V3h-6z\\\'/></svg></div>\'">';
        }
      } else {
        coverHtml = '<div class="om-cover-placeholder"><svg viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z"/></svg></div>';
      }

      var playIcon = isPlaying
        ? '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';

      return '<div class="om-result-item' + (isPlaying ? ' playing' : '') + '" data-idx="' + i + '" data-song="' + songData + '">' +
        coverHtml +
        '<div class="om-result-info">' +
          '<div class="om-result-title">' + escHtml(name) + '</div>' +
          '<div class="om-result-meta">' + escHtml(singer || '未知歌手') + (albumName ? ' - ' + escHtml(albumName) : '') +
            '<span class="om-source-badge">' + (SOURCE_NAMES[source] || source) + '</span>' +
          '</div>' +
        '</div>' +
        '<button class="om-play-btn">' + playIcon + '</button>' +
      '</div>';
    }).join('');

    var items = resultsEl.querySelectorAll('.om-result-item');
    items.forEach(function (item) {
      item.addEventListener('click', function () {
        var idx = parseInt(this.dataset.idx, 10);
        playOnlineSong(idx);
      });
    });
    // 在线歌单封面：未命中 SW 缓存则用原图并后台缓存，下次进入同一榜单直接从缓存读取
    if (window.MpImageCache) MpImageCache.apply(resultsEl);
  }

  // ============ 分页 ============
  // 统一分页 UI：totalPages<=1 时隐藏分页条；搜索与排行榜共用
  // unknownTotal=true 表示总页数未知（歌单列表/详情），显示「第 X 页 / 更多」且下一页常开，直到 hasMore=false
  function updatePaginationUI(page, totalPages, unknownTotal) {
    var paginationEl = getEl('om-pagination');
    var pageInfo = getEl('om-page-info');
    var prevBtn = getEl('om-prev');
    var nextBtn = getEl('om-next');
    if (!paginationEl) return;

    if (!totalPages || totalPages <= 1) {
      paginationEl.classList.remove('show');
      return;
    }
    paginationEl.classList.add('show');
    if (pageInfo) pageInfo.textContent = unknownTotal ? ('第 ' + page + ' 页 / 更多') : ('第 ' + page + ' 页 / 共 ' + totalPages + ' 页');
    if (prevBtn) prevBtn.disabled = page <= 1;
    if (nextBtn) nextBtn.disabled = unknownTotal ? false : (page >= totalPages);
  }

  // 从搜索响应计算总页数（兼容多种结构），服务器未返回则回 0
  function computeSearchTotalPages(r) {
    if (!r) return 0;
    var tp = 0;
    if (r.totalPages) tp = parseInt(r.totalPages, 10);
    else if (r.data && r.data.totalPages) tp = parseInt(r.data.totalPages, 10);
    else if (r.total) tp = Math.ceil(parseInt(r.total, 10) / PAGE_SIZE);
    else if (r.data && r.data.total) tp = Math.ceil(parseInt(r.data.total, 10) / PAGE_SIZE);
    return tp > 0 ? tp : 0;
  }

  function renderPagination(r) {
    var tp = computeSearchTotalPages(r);
    if (tp <= 0) {
      // 服务器未返回总页数：用本页结果数推断（不足一页即无下一页）
      var hasMore = omState.results.length >= PAGE_SIZE;
      updatePaginationUI(omState.page, hasMore ? omState.page + 1 : omState.page);
      return;
    }
    updatePaginationUI(omState.page, tp);
  }

  function prevPage() {
    if (omState.mode === 'board') {
      if (omState.boardPage <= 1) return;
      omState.boardPage--;
      renderBoardPage();
      return;
    }
    if (omState.mode === 'songlist') {
      if (omState.currentSongList) {
        if (omState.songListDetailPage <= 1) return;
        fetchSongListDetail(omState.songListDetailPage - 1);
      } else {
        if (omState.songListPage <= 1) return;
        var tagId = omState.currentSubTag != null ? omState.currentSubTag : (omState.currentTag ? omState.currentTag.id : '');
        fetchSongLists(omState.songListPage - 1, tagId);
      }
      return;
    }
    if (omState.page <= 1) return;
    omState.page--;
    fetchResults();
  }

  function nextPage() {
    if (omState.mode === 'board') {
      var totalPages = Math.ceil((omState.boardAll || []).length / PAGE_SIZE) || 1;
      if (omState.boardPage >= totalPages) return;
      omState.boardPage++;
      renderBoardPage();
      return;
    }
    if (omState.mode === 'songlist') {
      if (omState.currentSongList) {
        if (!omState.songListDetailHasMore) return;
        fetchSongListDetail(omState.songListDetailPage + 1);
      } else {
        if (!omState.songListHasMore) return;
        var tagId2 = omState.currentSubTag != null ? omState.currentSubTag : (omState.currentTag ? omState.currentTag.id : '');
        fetchSongLists(omState.songListPage + 1, tagId2);
      }
      return;
    }
    // 搜索：本页结果不足一页则无下一页
    if (omState.results.length < PAGE_SIZE) return;
    omState.page++;
    fetchResults();
  }

  // ============ 排行榜 ============
  // 流程：选平台(omState.source) → 拉该平台榜单列表(boards: name/bangid) →
  //       点选榜单 → 拉该榜单全部歌曲(list) → 复用搜索的渲染/播放逻辑。
  // 分页：list 可能一次返回几百首，只渲染当前页（默认前 30）的信息与封面，翻页再取，避免卡死。

  // 从榜单列表响应中提取 [{name, bangid}]（兼容多种返回结构）
  // 榜单列表解析：内部 API 返回结构为
  //   { list: [ { id: "tx__4", name: "流行指数榜", bangid: "4" }, ... ], source: "tx" }
  // 其中 name 用于前端展示，bangid 用于拉取该榜单歌曲详情；source 为平台标识。
  function normalizeBoards(r) {
    var arr = [];
    if (Array.isArray(r)) {
      arr = r;
    } else if (Array.isArray(r.list)) {
      // 标准结构：{ list: [...] }
      arr = r.list;
    } else if (r.data && Array.isArray(r.data.list)) {
      arr = r.data.list;
    } else if (Array.isArray(r.data)) {
      arr = r.data;
    } else if (Array.isArray(r.boards)) {
      arr = r.boards;
    } else if (r.data && Array.isArray(r.data.boards)) {
      arr = r.data.boards;
    } else if (r && typeof r === 'object') {
      // 兜底：取第一个数组成员
      for (var k in r) { if (Array.isArray(r[k])) { arr = r[k]; break; } }
    }

    var respSource = (r && typeof r === 'object' && typeof r.source === 'string') ? r.source : '';

    return arr.map(function (it) {
      if (typeof it === 'string') return { name: it, bangid: it };
      if (it && typeof it === 'object') {
        return {
          id: it.id != null ? String(it.id) : '',
          name: it.name || it.bangName || it.bangname || it.title || '',
          bangid: String(it.bangid || it.bangId || it.bid || it.id || ''),
          source: respSource, // 携带平台标识，openBoard 优先使用，避免平台不一致拉错源
        };
      }
      return { name: String(it), bangid: String(it) };
    }).filter(function (b) { return b.name && b.bangid; });
  }

  async function fetchBoards() {
    var boardsEl = getEl('om-boards');
    if (boardsEl) { boardsEl.innerHTML = '<div class="om-boards-loading">加载榜单中...</div>'; boardsEl.classList.add('show'); }

    try {
      var url = 'api/online_music.php?action=boards&source=' + encodeURIComponent(omState.source);
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);

      if (r.error) {
        if (boardsEl) boardsEl.innerHTML = '<div class="om-boards-loading">榜单加载失败，请重试</div>';
        return;
      }

      var list = normalizeBoards(r);
      omState.boards = list;
      renderBoards(list);
    } catch (e) {
      if (boardsEl) boardsEl.innerHTML = '<div class="om-boards-loading">榜单加载失败</div>';
    }
  }

  function renderBoards(list) {
    var boardsEl = getEl('om-boards');
    if (!boardsEl) return;

    if (!list || list.length === 0) {
      boardsEl.innerHTML = '<div class="om-boards-loading">该平台暂无榜单</div>';
      return;
    }

    boardsEl.innerHTML = list.map(function (b, i) {
      var active = (omState.currentBoard && omState.currentBoard.bangid === b.bangid) ? ' active' : '';
      return '<button type="button" class="om-board-chip' + active + '" data-i="' + i + '">' + escHtml(b.name) + '</button>';
    }).join('');

    var chips = boardsEl.querySelectorAll('.om-board-chip');
    chips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        var i = parseInt(this.dataset.i, 10);
        openBoard(list[i]);
      });
    });
  }

  async function openBoard(board) {
    if (!board) return;
    omState.currentBoard = board;
    omState.boardPage = 1;
    omState.boardLoading = true; // 后台拉全页期间：分页显示「更多」而非固定总页数
    renderBoards(omState.boards); // 刷新高亮

    // 优先使用榜单自带的平台标识（来自 boards 响应），回退到当前平台 tab
    var boardSource = board.source || omState.source;

    var resultsEl = getEl('om-results');
    var emptyEl = getEl('om-empty');
    var loadingEl = getEl('om-loading');
    var paginationEl = getEl('om-pagination');
    if (loadingEl) loadingEl.classList.add('show');
    if (resultsEl) resultsEl.innerHTML = '';
    if (emptyEl) emptyEl.classList.remove('show');
    if (paginationEl) paginationEl.classList.remove('show');

    try {
      var url = 'api/online_music.php?action=list' +
        '&source=' + encodeURIComponent(boardSource) +
        '&bangid=' + encodeURIComponent(board.bangid) +
        '&page=1&pages=' + PAGE_SIZE;
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);

      if (loadingEl) loadingEl.classList.remove('show');

      if (r.error) {
        toast(r.message || '榜单歌曲加载失败');
        return;
      }

      var list = extractSongList(r);
      // 榜单接口可能不返回 source，统一补上当前平台，确保后续播放/歌词走对应源
      list.forEach(function (s) { if (!s.source) s.source = omState.source; });
      omState.boardAll = list;
      renderBoardPage();
      // 后台拉取榜单后续所有页，补全「全部歌曲」到命名歌单（不阻塞播放）
      loadBoardAllPages();
    } catch (e) {
      if (loadingEl) loadingEl.classList.remove('show');
    }
  }

  // 渲染当前选中的榜单的第 boardPage 页（每页 PAGE_SIZE 首，默认前 30）
  function renderBoardPage() {
    var all = omState.boardAll || [];
    var totalPages = Math.ceil(all.length / PAGE_SIZE) || 1;
    if (omState.boardPage > totalPages) omState.boardPage = totalPages;
    if (omState.boardPage < 1) omState.boardPage = 1;

    var slice = all.slice((omState.boardPage - 1) * PAGE_SIZE, omState.boardPage * PAGE_SIZE);
    omState.results = slice; // 供点击播放 / 当前播放高亮使用
    resetRenderCache();       // 翻页时内容变化，强制重建列表（避免复用旧 DOM 导致封面不刷新）
    renderResults(slice);
    updatePaginationUI(omState.boardPage, totalPages, !!omState.boardLoading);
  }

  // 平台中文名（用于命名歌单后缀）
  function sourceLabel(source) {
    return SOURCE_NAMES[source] || source || '';
  }

  // 把当前榜单/歌单存为命名歌单（名称=「歌单名称 平台」），并设为顺序播放队列。
  // key 以 source+id 去重：同一歌单反复点歌只保留一条，且每次刷新 songs（歌单可能更新）。
  function ensureCollectionPlaylist(collection, songs, keyPrefix) {
    if (!collection) return;
    var src = collection.source || omState.source;
    var id = collection.bangid || collection.id || '';
    var rawName = collection.name || collection.songListName || '未知歌单';
    var name = rawName + ' ' + sourceLabel(src);
    var key = (keyPrefix || 'collection_') + src + '_' + id;
    var found = null;
    for (var i = 0; i < omState.boardPlaylists.length; i++) {
      if (omState.boardPlaylists[i].key === key) { found = omState.boardPlaylists[i]; break; }
    }
    if (found) {
      found.name = name;
      found.source = src;
      found.id = id;
      found.songs = (songs || []).slice();
    } else {
      omState.boardPlaylists.push({
        key: key,
        name: name,
        source: src,
        id: id,
        songs: (songs || []).slice(),
      });
    }
    // 顺序播放队列直接指向当前歌单（引用同一条，便于续播）
    omState.boardPlaylist = (found || omState.boardPlaylists[omState.boardPlaylists.length - 1]);
    // 歌单仅当前会话有效：不持久化到 localStorage，刷新页面即清空
    refreshPlaylistSelect();
  }

  // 把当前榜单存为命名歌单
  function ensureBoardPlaylist() {
    if (!omState.currentBoard) return;
    ensureCollectionPlaylist(omState.currentBoard, omState.boardAll, 'board_');
  }

  // 把当前歌单详情存为命名歌单（异步拉取全部页到 songs）
  function ensureSongListPlaylist() {
    if (!omState.currentSongList) return;
    ensureCollectionPlaylist(omState.currentSongList, omState.songListDetail, 'songlist_');
    // 后台继续拉取后续页并追加到该歌单，实现「全部歌曲」
    loadSongListAllPages();
  }

  // 后台顺序拉取歌单详情全部页，追加到当前命名歌单（不阻塞播放）
  async function loadSongListAllPages() {
    var sl = omState.currentSongList;
    if (!sl) return;
    var src = sl.source || omState.source;
    var id = sl.id;
    var page = (omState.songListDetailPage || 1) + 1;
    var acc = omState.songListDetail ? omState.songListDetail.slice() : [];
    var seen = {};
    acc.forEach(function (s) { seen[songKey(s)] = true; });
    while (page <= 300) {
      try {
        var url = 'api/online_music.php?action=songlist_detail' +
          '&source=' + encodeURIComponent(src) +
          '&id=' + encodeURIComponent(id) +
          '&page=' + page +
          '&pages=' + PAGE_SIZE;
        var r = await getWithTimeout(url, SEARCH_TIMEOUT);
        var list = extractSongList(r).map(function (s) { s.source = s.source || src; return s; });
        if (!list.length) break;
        var added = 0;
        list.forEach(function (s) {
          var k = songKey(s);
          if (seen[k]) return;
          seen[k] = true;
          acc.push(s);
          added++;
        });
        // 同步到当前命名歌单
        var key = 'songlist_' + src + '_' + id;
        var bp = findBoardByKey(key);
        if (bp) bp.songs = acc.slice();
        if (omState.boardPlaylist && omState.boardPlaylist.key === key) {
          omState.boardPlaylist.songs = acc.slice();
        }
        // 如果当前正在看该歌单视图，刷新显示
        if (omState.mode === 'songlist' && omState.viewKey === '__online_board_' + key + '__') {
          renderOnlineView();
        }
        if (added === 0) break;
        page++;
      } catch (e) {
        break;
      }
    }
  }

  // 后台顺序拉取榜单全部页，追加到 boardAll；命名歌单（boardPlaylist.songs）随 boardAll 增长自动补全
  async function loadBoardAllPages() {
    var board = omState.currentBoard;
    if (!board) return;
    var src = board.source || omState.source;
    var id = board.bangid;
    var page = 2;
    while (page <= 300) {
      try {
        var url = 'api/online_music.php?action=list' +
          '&source=' + encodeURIComponent(src) +
          '&bangid=' + encodeURIComponent(id) +
          '&page=' + page +
          '&pages=' + PAGE_SIZE;
        var r = await getWithTimeout(url, SEARCH_TIMEOUT);
        var list = extractSongList(r);
        if (!list.length) break;
        list.forEach(function (s) { if (!s.source) s.source = omState.source; });
        var seen = {};
        omState.boardAll.forEach(function (s) { seen[songKey(s)] = true; });
        var added = 0;
        list.forEach(function (s) {
          if (seen[songKey(s)]) return;
          seen[songKey(s)] = true;
          omState.boardAll.push(s);
          added++;
        });
        var key = 'board_' + src + '_' + id;
        var bp = findBoardByKey(key);
        if (bp) bp.songs = omState.boardAll.slice();
        if (omState.boardPlaylist && omState.boardPlaylist.key === key) {
          omState.boardPlaylist.songs = omState.boardAll.slice();
        }
        if (omState.mode === 'board' && omState.viewKey === '__online_board_' + key + '__') {
          renderBoardPage();
        }
        if (added === 0 || list.length < PAGE_SIZE) break;
        page++;
      } catch (e) {
        break;
      }
    }
    // 全部页拉取完毕：清除加载标记，若仍在看该榜单则刷新分页为真实总页数
    omState.boardLoading = false;
    if (omState.mode === 'board' && omState.currentBoard && omState.currentBoard.bangid === id) {
      renderBoardPage();
    }
  }

  function findBoardByKey(key) {
    for (var i = 0; i < omState.boardPlaylists.length; i++) {
      if (omState.boardPlaylists[i].key === key) return omState.boardPlaylists[i];
    }
    return null;
  }

  // 当前是否处于「榜单顺序播放」中
  function isBoardPlaying() {
    return !!(State.onlinePlaying && omState.boardPlaylist && omState.boardPlaylist.songs && omState.boardPlaylist.songs.length);
  }

  // 确保命名歌单 bp.songs[index] 已加载：缺失则按需请求对应页并合并进 bp.songs（按页定位填充）。
  // 解决「歌单详情仅加载当前页 / 后台全量拉取尚未完成」时跨页切歌取到空对象导致加载失败的问题。
  async function ensureOnlineSongAt(bp, index) {
    if (!bp) return null;
    if (bp.songs && bp.songs[index]) return bp.songs[index];
    var page = Math.floor(index / PAGE_SIZE) + 1;
    return await loadPageIntoBp(bp, page, index);
  }

  async function loadPageIntoBp(bp, page, index) {
    if (!bp.key) return null;
    var list = null;
    if (bp.key.indexOf('songlist_') === 0) {
      if (!omState.currentSongList) return null;
      var sl = omState.currentSongList;
      var url = 'api/online_music.php?action=songlist_detail' +
        '&source=' + encodeURIComponent(sl.source) +
        '&id=' + encodeURIComponent(sl.id) +
        '&page=' + page + '&pages=' + PAGE_SIZE;
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);
      list = extractSongList(r).map(function (s) { s.source = s.source || sl.source; return s; });
    } else if (bp.key.indexOf('board_') === 0) {
      var b = omState.currentBoard;
      if (!b) return null;
      var bsrc = b.source || omState.source;
      var bid = b.bangid;
      var url2 = 'api/online_music.php?action=list' +
        '&source=' + encodeURIComponent(bsrc) +
        '&bangid=' + encodeURIComponent(bid) +
        '&page=' + page + '&pages=' + PAGE_SIZE;
      var r2 = await getWithTimeout(url2, SEARCH_TIMEOUT);
      list = extractSongList(r2).map(function (s) { if (!s.source) s.source = bsrc; return s; });
    } else {
      return null;
    }
    if (!list || !list.length) return null;
    if (!bp.songs) bp.songs = [];
    var acc = bp.songs.slice();
    var start = (page - 1) * PAGE_SIZE;
    for (var i = 0; i < list.length; i++) {
      var gi = start + i;
      if (gi >= acc.length) acc.push(list[i]);
      else if (!acc[gi]) acc[gi] = list[i];
    }
    bp.songs = acc;
    return (typeof index === 'number') ? (bp.songs[index] || null) : null;
  }

  // 榜单/歌单顺序播放：播完一首自动续播下一首；跨页时自动翻页加载再播
  async function advanceBoardPlayback() {
    var bp = omState.boardPlaylist;
    if (!bp || !bp.songs || !bp.songs.length) return;
    var next = omState.boardPlayIndex + 1;
    // 跨页 / 后台全量未拉完：该下标歌曲尚未进入 bp.songs，先按需拉取对应页再播放
    var target = bp.songs[next];
    if (!target) {
      target = await ensureOnlineSongAt(bp, next);
      if (!target) { toast('本歌单已播放完毕'); return; }
    }
    // 下一首落在不同页：若正在看榜单/歌单视图，自动翻页加载该页再播
    var nextPage = Math.floor(next / PAGE_SIZE) + 1;
    if (omState.mode === 'board' && omState.boardPage !== nextPage) {
      omState.boardPage = nextPage;
      renderBoardPage(); // 更新 omState.results 为下一页的 30 首，供列表高亮
    } else if (omState.mode === 'songlist' && omState.currentSongList && omState.songListDetailPage !== nextPage) {
      omState.songListDetailPage = nextPage;
      await fetchSongListDetail(nextPage); // 从服务器加载该页再播
    }
    omState.boardPlayIndex = next;
    playOnlineSongObj(target, { boardKey: bp.key, index: next });
  }

  // 桌面端底部栏 / 全屏的上一首·下一首：在线播放时走在线队列（榜单续播 / 临时歌单队列），
  // 避免误触本地歌单进度（State.index 在在线播放时仍可能指向上一首本地歌的下标）。
  function playOnlineNext() {
    if (!State.onlinePlaying) return false;
    var bp = omState.boardPlaylist;
    if (bp && bp.songs && bp.songs.length && omState.boardPlayIndex >= 0) {
      advanceBoardPlayback();
      return true;
    }
    if (omState.tempList && omState.tempList.length) {
      var i = omState.tempList.indexOf(omState.currentSong);
      if (i < 0) { playOnlineSongObj(omState.tempList[0]); return true; }
      if (i < omState.tempList.length - 1) { playOnlineSongObj(omState.tempList[i + 1]); return true; }
    }
    return false;
  }
  function playOnlinePrev() {
    if (!State.onlinePlaying) return false;
    var bp = omState.boardPlaylist;
    if (bp && bp.songs && bp.songs.length && omState.boardPlayIndex > 0) {
      omState.boardPlayIndex--;
      playOnlineSongObj(bp.songs[omState.boardPlayIndex], { boardKey: bp.key, index: omState.boardPlayIndex });
      return true;
    }
    if (omState.tempList && omState.tempList.length) {
      var i = omState.tempList.indexOf(omState.currentSong);
      if (i > 0) { playOnlineSongObj(omState.tempList[i - 1]); return true; }
    }
    return false;
  }

  // 计算「下一首」在线歌曲对象（榜单/歌单顺序队列或临时歌单队列）
  async function getNextOnlineSong() {
    var bp = omState.boardPlaylist;
    if (bp && bp.songs && bp.songs.length && omState.boardPlayIndex >= 0) {
      var n = omState.boardPlayIndex + 1;
      var t = bp.songs[n];
      if (!t) t = await ensureOnlineSongAt(bp, n);
      return t || null;
    }
    if (omState.tempList && omState.tempList.length) {
      var i = omState.tempList.indexOf(omState.currentSong);
      if (i >= 0 && i < omState.tempList.length - 1) return omState.tempList[i + 1];
    }
    return null;
  }

  // 预加载下一首在线歌曲：在后台解析下一首的播放链接并（可选）写入本地缓存，
  // 让切歌时「播放完成前」就已就绪，过渡更顺滑。仅对随机/列表模式生效（单曲循环不预加载）。
  async function preloadNextOnlineSong() {
    try {
      var nextSong = await getNextOnlineSong();
      if (!nextSong) return;
      if (nextSong._prefetchedUrl || nextSong._prefetchTried) return;
      nextSong._prefetchTried = true; // 无论成败只尝试一次，避免 timeupdate 反复打接口
      var quality = getUserQualityLevel();
      var url = await getSongUrlPreferred(nextSong, null, quality);
      if (url) {
        nextSong._prefetchedUrl = url;
        // 若开启本地缓存，顺带后台抓取字节写入缓存（同源直连，命中后下次直出）
        if (getUserOnlineCacheEnabled() && !State.onlineSpectrumDisabled) {
          cacheOnlineSongBytes(nextSong, quality, url);
        }
      }
    } catch (e) {}
  }

  // 在线单曲循环：从头重播当前歌曲，不重新获取歌词（歌词已在首次播放该歌时加载）
  function replayCurrentOnline() {
    if (!omState.currentSong) return;
    // 标记：本次重播复用已加载歌词，loadOnlineLyric 内据此跳过重新拉取
    omState._skipLyricFor = songKey(omState.currentSong);
    // 保留当前队列上下文（榜单顺序队列 / 临时歌单），避免重播时退出队列
    if (omState.boardPlaylist && omState.boardPlayIndex >= 0) {
      playOnlineSongObj(omState.currentSong, { boardKey: omState.boardPlaylist.key, index: omState.boardPlayIndex });
    } else {
      playOnlineSongObj(omState.currentSong, { replay: true });
    }
  }

  // 从主歌单下拉打开某个已保存的榜单歌单（作为顺序播放队列）
  function openBoardPlaylist(key) {
    var bp = findBoardByKey(key);
    if (!bp) return;
    omState.boardPlaylist = bp;
    omState.boardPlayIndex = -1;
    omState.viewKey = '__online_board_' + key + '__';
    renderOnlineView();
    refreshPlaylistSelect();
  }

  // ============ 歌单（分类 -> 列表 -> 详情）============
  // 流程：进入歌单模式 -> 拉分类标签(tags) -> 选分类/官方最热 -> 拉歌单列表(songList/list)
  //       -> 点歌单 -> 拉详情(songList/detail) -> 复用搜索渲染/播放逻辑。
  // 分页：列表/详情靠"翻到空页则回退上一页 + toast"判断到尾。

  function normalizeTags(r) {
    var arr = [];
    if (Array.isArray(r)) arr = r;
    else if (Array.isArray(r.tags)) arr = r.tags;
    else if (r.data && Array.isArray(r.data.tags)) arr = r.data.tags;
    else if (Array.isArray(r.list)) arr = r.list;
    else if (r.data && Array.isArray(r.data.list)) arr = r.data.list;
    else if (r && typeof r === 'object') {
      for (var k in r) { if (Array.isArray(r[k])) { arr = r[k]; break; } }
    }
    return arr.map(function (it) {
      if (!it || typeof it !== 'object') return null;
      var list = Array.isArray(it.list) ? it.list.map(function (s) {
        return { id: s != null && s.id != null ? String(s.id) : '', name: s != null ? (s.name || '') : '' };
      }).filter(function (s) { return s.id !== ''; }) : [];
      return {
        id: it.id != null ? String(it.id) : '',
        name: it.name || it.tagName || it.title || '',
        list: list,
      };
    }).filter(function (t) { return t && t.name; });
  }

  async function fetchTags() {
    var boardsEl = getEl('om-boards');
    if (boardsEl) { boardsEl.innerHTML = '<div class="om-boards-loading">加载分类中...</div>'; boardsEl.classList.add('show'); }
    try {
      var url = 'api/online_music.php?action=songlist_tags&source=' + encodeURIComponent(omState.source);
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);
      if (r.error) {
        if (boardsEl) boardsEl.innerHTML = '<div class="om-boards-loading">分类加载失败，请重试</div>';
        return;
      }
      omState.tags = normalizeTags(r);
      omState.tagsView = 'root';
      renderTagChips();
    } catch (e) {
      if (boardsEl) boardsEl.innerHTML = '<div class="om-boards-loading">分类加载失败</div>';
    }
  }

  function renderTagChips() {
    var boardsEl = getEl('om-boards');
    if (!boardsEl) return;

    var html = '';
    var hotActive = (omState.currentTag === null && omState.currentSubTag === null) ? ' active' : '';
    html += '<button type="button" class="om-board-chip' + hotActive + '" data-tag="__hot__">官方最热</button>';

    if (omState.tagsView === 'sub' && omState.currentTag) {
      html += '<button type="button" class="om-board-chip" data-tag="__back__">← 分类</button>';
      (omState.currentTag.list || []).forEach(function (s) {
        var active = (omState.currentSubTag === s.id) ? ' active' : '';
        html += '<button type="button" class="om-board-chip' + active + '" data-sub="' + escHtml(s.id) + '">' + escHtml(s.name) + '</button>';
      });
    } else {
      omState.tags.forEach(function (t) {
        var active = (omState.currentTag && omState.currentTag.id === t.id) ? ' active' : '';
        html += '<button type="button" class="om-board-chip' + active + '" data-tagid="' + escHtml(t.id) + '">' + escHtml(t.name) + '</button>';
      });
    }

    boardsEl.innerHTML = html;
    boardsEl.classList.add('show');

    var chips = boardsEl.querySelectorAll('.om-board-chip');
    chips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        var dt = chip.getAttribute('data-tag');
        if (dt === '__hot__') { selectHot(); return; }
        if (dt === '__back__') {
          omState.tagsView = 'root';
          omState.currentTag = null;
          omState.currentSubTag = null;
          renderTagChips();
          return;
        }
        if (chip.hasAttribute('data-sub')) { selectSubTag(chip.getAttribute('data-sub')); return; }
        if (chip.hasAttribute('data-tagid')) {
          var id = chip.getAttribute('data-tagid');
          var tag = null;
          for (var i = 0; i < omState.tags.length; i++) { if (omState.tags[i].id === id) { tag = omState.tags[i]; break; } }
          selectTag(tag);
          return;
        }
      });
    });
  }

  function selectHot() {
    omState.currentTag = null;
    omState.currentSubTag = null;
    omState.tagsView = 'root';
    renderTagChips();
    fetchSongLists(1, '');
  }

  function selectTag(tag) {
    if (!tag) return;
    omState.currentTag = tag;
    omState.currentSubTag = null;
    if (tag.list && tag.list.length) {
      // 有子分类：展示子标签，不直接拉列表
      omState.tagsView = 'sub';
      renderTagChips();
    } else {
      omState.tagsView = 'root';
      renderTagChips();
      fetchSongLists(1, tag.id);
    }
  }

  function selectSubTag(subId) {
    if (!subId) return;
    omState.currentSubTag = subId;
    renderTagChips();
    fetchSongLists(1, subId);
  }

  function normalizeSongLists(r) {
    var arr = [];
    if (Array.isArray(r)) arr = r;
    else if (Array.isArray(r.list)) arr = r.list;
    else if (r.data && Array.isArray(r.data.list)) arr = r.data.list;
    else if (Array.isArray(r.data)) arr = r.data;
    else if (Array.isArray(r.songLists)) arr = r.songLists;
    else if (r.data && Array.isArray(r.data.songLists)) arr = r.data.songLists;
    else if (r && typeof r === 'object') {
      for (var k in r) { if (Array.isArray(r[k])) { arr = r[k]; break; } }
    }
    return arr.map(function (it) {
      if (!it || typeof it !== 'object') return null;
      return {
        id: it.id != null ? String(it.id) : '',
        name: it.name || it.title || '',
        author: it.author || it.creator || it.username || '',
        play_count: it.play_count != null ? it.play_count : (it.playCount != null ? it.playCount : ''),
        img: (function (u) {
          // 交给 imgSrc：http -> https，酷我/酷狗走本站图片代理（它们的 https 不稳定）
          return (typeof imgSrc === 'function') ? imgSrc(u || '') : (u || '');
        })(it.img || it.pic || it.cover || it.picUrl || ''),
        total: it.total != null ? it.total : '',
        time: it.time != null ? it.time : '',
      };
    }).filter(function (s) { return s && s.id; });
  }

  async function fetchSongLists(page, tagId) {
    omState.songListPage = page;
    omState.currentSongList = null; // 回到列表视图

    var resultsEl = getEl('om-results');
    var emptyEl = getEl('om-empty');
    var loadingEl = getEl('om-loading');
    var paginationEl = getEl('om-pagination');
    if (loadingEl) loadingEl.classList.add('show');
    if (emptyEl) emptyEl.classList.remove('show');
    if (paginationEl) paginationEl.classList.remove('show');

    try {
      var url = 'api/online_music.php?action=songlist_list' +
        '&source=' + encodeURIComponent(omState.source) +
        '&tagId=' + encodeURIComponent(tagId) +
        '&sortId=hot' +
        '&page=' + page +
        '&pages=' + PAGE_SIZE;
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);
      if (loadingEl) loadingEl.classList.remove('show');

      if (r.error) {
        toast('歌单加载失败');
        return;
      }

      var list = normalizeSongLists(r);

      // 翻页后为空：回退上一页并提示
      if (list.length === 0 && page > 1) {
        omState.songListPage = page - 1;
        toast('已到达最后一页');
        return;
      }

      omState.songLists = list;
      // 只要当前页有数据且达到一页，就允许继续翻页；到空页自然回退
      omState.songListHasMore = list.length > 0 && list.length >= PAGE_SIZE;
      renderSongLists(list);
      updatePaginationUI(omState.songListPage, omState.songListHasMore ? omState.songListPage + 1 : omState.songListPage, true);
    } catch (e) {
      if (loadingEl) loadingEl.classList.remove('show');
      toast('歌单加载失败');
    }
  }

  function renderSongLists(list) {
    var resultsEl = getEl('om-results');
    var emptyEl = getEl('om-empty');
    if (!resultsEl) return;

    if (!list || list.length === 0) {
      resultsEl.innerHTML = '';
      if (emptyEl) { emptyEl.querySelector('.om-empty-text').textContent = '该分类暂无歌单'; emptyEl.classList.add('show'); }
      return;
    }
    if (emptyEl) emptyEl.classList.remove('show');

    resultsEl.innerHTML = list.map(function (sl, i) {
      // 交给 imgSrc：http -> https，酷我/酷狗走本站图片代理（它们的 https 不稳定）
      var img = (typeof imgSrc === 'function') ? imgSrc(sl.img || '') : (sl.img || '');
      var coverHtml = img
        ? '<img class="om-sl-cover" src="' + escHtml(img) + '" loading="lazy" onerror="this.outerHTML=\'<div class=\\\'om-sl-cover ph\\\'></div>\'">'
        : '<div class="om-sl-cover ph"></div>';
      var pc = sl.play_count != null && sl.play_count !== '' ? sl.play_count : '0';
      var total = sl.total != null && sl.total !== '' ? sl.total : '0';
      return '<div class="om-sl-item" data-i="' + i + '">' +
        coverHtml +
        '<div class="om-sl-info">' +
          '<div class="om-sl-name">' + escHtml(sl.name || '未知歌单') + '</div>' +
          '<div class="om-sl-meta">作者：' + escHtml(sl.author || '未知') + ' · 播放：' + escHtml(String(pc)) + ' · 歌曲数：' + escHtml(String(total)) + '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    var items = resultsEl.querySelectorAll('.om-sl-item');
    items.forEach(function (item) {
      item.addEventListener('click', function () {
        var i = parseInt(this.dataset.i, 10);
        openSongListDetail(omState.songLists[i]);
      });
    });
  }

  function openSongListDetail(sl) {
    if (!sl) return;
    omState.currentSongList = { id: sl.id, source: omState.source, name: sl.name };
    omState.songListDetailPage = 1;
    fetchSongListDetail(1);
    var backEl = getEl('om-songlist-back');
    if (backEl) backEl.classList.add('show');
  }

  async function fetchSongListDetail(page) {
    if (!omState.currentSongList) return;
    omState.songListDetailPage = page;

    var resultsEl = getEl('om-results');
    var emptyEl = getEl('om-empty');
    var loadingEl = getEl('om-loading');
    var paginationEl = getEl('om-pagination');
    if (loadingEl) loadingEl.classList.add('show');
    if (emptyEl) emptyEl.classList.remove('show');
    if (paginationEl) paginationEl.classList.remove('show');

    try {
      var url = 'api/online_music.php?action=songlist_detail' +
        '&source=' + encodeURIComponent(omState.currentSongList.source) +
        '&id=' + encodeURIComponent(omState.currentSongList.id) +
        '&page=' + page +
        '&pages=' + PAGE_SIZE;
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);
      if (loadingEl) loadingEl.classList.remove('show');

      if (r.error) {
        toast('歌单详情加载失败');
        return;
      }

      var list = extractSongList(r).map(function (s) {
        s.source = s.source || omState.currentSongList.source;
        return s;
      });

      // 翻页后为空：回退上一页并提示
      if (list.length === 0 && page > 1) {
        omState.songListDetailPage = page - 1;
        toast('已到达最后一页');
        return;
      }

      omState.songListDetail = list;
      // 只要当前页有数据且达到一页，就允许继续翻页；到空页自然回退
      omState.songListDetailHasMore = list.length > 0 && list.length >= PAGE_SIZE;
      omState.results = list; // 供点击播放 / 当前播放高亮使用
      resetRenderCache();
      renderResults(list);
      updatePaginationUI(omState.songListDetailPage, omState.songListDetailHasMore ? omState.songListDetailPage + 1 : omState.songListDetailPage, true);
    } catch (e) {
      if (loadingEl) loadingEl.classList.remove('show');
      toast('歌单详情加载失败');
    }
  }

  function backToSongLists() {
    omState.currentSongList = null;
    var backEl = getEl('om-songlist-back');
    if (backEl) backEl.classList.remove('show');
    renderSongLists(omState.songLists);
    updatePaginationUI(omState.songListPage, omState.songListHasMore ? omState.songListPage + 1 : omState.songListPage, true);
  }

  // 在用户点击同步时机播放一段静音，解锁音频元素播放权限；
  // 后续异步获取 URL 再 play() 时，浏览器不会以"非用户手势"拒绝。
  var SILENT_MP3 = 'data:audio/mp3;base64,//NExAAAAANIAAAAAExBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//NExAAAAANIAAAAAExBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
  function unlockAudioGesture() {
    var a = ensureRawAudioForOnline();
    if (!a) return;
    try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {}
    a.src = SILENT_MP3;
    a.loop = false;
    try { var p = a.play(); if (p && p.catch) p.catch(function(){}); } catch (e) {}
  }

  // ============ 播放在线歌曲 ============
  async function playOnlineSong(idx) {
    unlockAudioGesture();
    if (idx < 0 || idx >= omState.results.length) return;
    var song = omState.results[idx];

    // 榜单/歌单模式：把整张集合设为顺序播放队列，并记录当前歌曲的全局下标（跨页连续）
    if (omState.mode === 'board' && omState.boardAll && omState.boardAll.length) {
      ensureBoardPlaylist();
      omState.boardPlayIndex = (omState.boardPage - 1) * PAGE_SIZE + idx;
    } else if (omState.mode === 'songlist' && omState.currentSongList) {
      ensureSongListPlaylist();
      omState.boardPlayIndex = (omState.songListDetailPage - 1) * PAGE_SIZE + idx;
    } else {
      // 非榜单/歌单（搜索 / 已保存歌单等）：退出顺序播放队列
      omState.boardPlaylist = null;
      omState.boardPlayIndex = -1;
    }

    omState.currentSong = song;
    omState.isPlaying = true;

    renderResults(omState.results);

    stopCurrentPlayback();
    clearErrorRow();
    triedSources = {};
    State.onlinePlaying = true;
    // 进入在线播放：榜单/歌单模式保持在该歌单视图（高亮当前播放），否则切到「在线临时歌单」视图
    if ((omState.mode === 'board' || omState.mode === 'songlist') && omState.boardPlaylist) {
      omState.viewKey = '__online_board_' + omState.boardPlaylist.key + '__';
      renderOnlineView();
      refreshPlaylistSelect();
    } else {
      autoOpenTempView();
    }

    // 进入在线播放：立即加载背景图（不等音频链接解析、不等音频就绪），
    // 并清空上一首本地歌曲可能残留的背景视频。
    applyOnlineBackground(song, true);

    // 按用户音质偏好 + 歌曲可用档位，逐档尝试播放（命中偏好→无则最低→失败降级）
    await playOnlineWithQualityLadder(song);
  }

  // 当前歌曲彻底无法播放（所有音质/音源都失败）：若处于顺序播放队列则自动跳下一首
  function autoSkipFailedSong() {
    // 仅当仍在在线播放态（连播场景）才尝试跳下一首，避免单首点播被强制连播
    if (!State.onlinePlaying) return;
    var skipped = playOnlineNext();
    if (!skipped) {
      // 不在任何顺序队列中：停止在线播放态，保留错误提示
      State.onlinePlaying = false;
    }
  }

  // 按音质阶梯播放：从用户偏好档位开始，播放失败（该音质所有音源都失败）则降一档重试，直到可播
  async function playOnlineWithQualityLadder(song) {
    var quality = getUserQualityLevel();
    var ladder = resolveQualityLadder(song, quality);
    if (!ladder.length) ladder = ['128k'];

    // 本地缓存优先：命中则跳过 API 解析直链，直接用本地音频播放（同源 blob 可出频谱）
    if (getUserOnlineCacheEnabled() && oacHasIdentity(song)) {
      var cached = await oac_get(song, quality);
      if (cached && cached.data && cached.data.byteLength) {
        try {
          var blobUrl = URL.createObjectURL(new Blob([cached.data], { type: cached.mime || 'audio/mpeg' }));
          var cachedOk = await tryPlayWithFallback(song, blobUrl, 0, quality);
          if (cachedOk) {
            toast('检测到本地缓存（' + qualityLabel(quality) + '），播放本地缓存歌曲');
            return; // 成功：tryPlayWithFallback 内已处理 addToTempPlaylist / 歌词 / 上报
          }
          // 缓存损坏：清理并回退在线拉取
          try { URL.revokeObjectURL(blobUrl); } catch (e) {}
          oac_delete(song, quality);
        } catch (e) {}
      }
    }

    // 预取的下一首链接优先直出（切歌前已解析好，过渡更顺滑）；一次性使用，URL 可能过期
    if (song._prefetchedUrl) {
      var prefetched = song._prefetchedUrl;
      song._prefetchedUrl = null;
      var prefetchedOk = await tryPlayWithFallback(song, prefetched, 0, quality);
      if (prefetchedOk) return;
      // 预取链接失效：清空并回退常规换源流程
    }

    triedSources = {}; // 每次重开：跨音质也要清空已试音源
    for (var qi = 0; qi < ladder.length; qi++) {
      var q = ladder[qi];
      var loadingRow = showLoadingRow('正在获取播放链接 (' + qualityLabel(q) + ')...');

      // 优先用记住的解析源（含 _types 透传），失败内部回退完整换源流程
      var url = await getSongUrlPreferred(song, function (msg) {
        updateLoadingRow(loadingRow, msg);
      }, q);

      removeLoadingRow(loadingRow);

      if (!url) {
        if (qi < ladder.length - 1) {
          toast('音质 ' + qualityLabel(q) + ' 无可用链接，尝试更低音质...');
          continue;
        }
        showErrorRow('歌曲无法被播放');
        autoSkipFailedSong();
        return;
      }

      var ok = await tryPlayWithFallback(song, url, 0, q);
      if (ok) return;

      if (qi < ladder.length - 1) {
        toast('音质 ' + qualityLabel(q) + ' 播放失败，尝试更低音质...');
        continue;
      }
      showErrorRow('歌曲无法被播放');
    }
  }

  // 递归尝试：代理 -> 换源，直到当前音质的所有音源全部试完；返回是否成功