  async function tryPlayWithFallback(song, url, round, quality) {
    var name = song.name || song.songName || song.title || '在线歌曲';

    var loadingRow = showLoadingRow(round === 0 ? '正在播放...' : '正在换源重试(' + (round + 1) + ')...');

    // 直连播放：浏览器可直连外网音频；服务器代理在内网环境不可用（服务器无外网，curl 必失败）
    updateLoadingRow(loadingRow, '直连加载中...');
    var ok = await playUrlDirect(url, song);
    if (ok) {
      removeLoadingRow(loadingRow);
      // 播放成功：加入在线临时歌单（去重，含本次成功的解析方法）
      addToTempPlaylist(song);
      toast('正在播放: ' + name + ' (' + qualityLabel(quality || '128k') + ')');
      loadOnlineLyric(song);
      // 上报本次在线播放（写入服务器，供管理员按用户统计）
      recordOnlinePlay(song);
      // 播放成功且音源带 CORS（stage1 成功 → onlineSpectrumDisabled=false）：后台抓取字节写入本地缓存
      if (getUserOnlineCacheEnabled() && !State.onlineSpectrumDisabled) {
        cacheOnlineSongBytes(song, quality, url);
      }
      return true;
    }

    // 注意：这里不能先移除 loading 行，否则换源过程中的进度提示无处显示
    updateLoadingRow(loadingRow, '当前音源播放失败，准备换源...');

    // 换源重新获取链接（跳过已试过的音源，沿用同一音质）
    var newUrl = await getSongUrlNext(song, function(msg) {
      updateLoadingRow(loadingRow, msg);
    }, quality);

    removeLoadingRow(loadingRow);

    if (!newUrl) {
      // 当前音质所有音源全部试完仍无法播放：返回 false，由上层降音质重试
      return false;
    }

    // 递归，用新链接继续尝试（同一音质）
    return tryPlayWithFallback(song, newUrl, round + 1, quality);
  }

  // 清理事件监听
  function cleanupAudioListeners(a, listeners) {
    for (var ev in listeners) {
      a.removeEventListener(ev, listeners[ev]);
    }
  }

  // 通用播放函数，返回是否成功
  // 在线音频直接由浏览器 <audio> 元素直连播放（绝不经服务器代理转发音频）：
  //   · 内网环境服务器无外网，curl 拉取第三方音频必然失败，因此只能前端浏览器直连。
  //   · 关键约束：不设置 crossOrigin。
  //     多数第三方音源（酷狗/酷我/QQ/网易/咪咕）不返回 CORS 头，
  //     一旦设置 crossOrigin='anonymous'，浏览器会因缺失 Access-Control-Allow-Origin 直接拦截请求。
  //   · 在线频谱已按需求删除，无需读取 PCM，因此完全不需要 crossOrigin，无 crossOrigin 直连即可正常播放。
  //   · HTTPS 页面加载 HTTP 音源时，浏览器会自动将请求升级为 HTTPS；因不设 crossOrigin，
  //     即便第三方不返回 CORS 头也能播放，避免混合内容 / CORS 报错。
  function tryPlayAudio(srcUrl, song, timeoutMs) {
    return new Promise(function(resolve) {
      // 在线音频必须用"未被 WebAudio 接管"的元素：
      // 播过本地歌后 State.audio 已被 createMediaElementSource 永久接管，
      // 复用它会让跨域在线音频被 CORS taint 静音（有进度无声音）。
      var a = ensureRawAudioForOnline();
      if (!a) { resolve(false); return; }

      var settled = false;
      var listeners = {};
      var timer = null;

      // 移除本轮绑定的全部监听（切换阶段前必须调用，避免旧请求中断误判失败）
      function removeListeners() {
        cleanupAudioListeners(a, listeners);
        listeners = {};
      }

      function settle(ok) {
        if (settled) return;
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        removeListeners();
        if (ok) {
          var playRetried = false;
          function doPlay() {
            a.play().then(function() {
              updateNowPlaying(song);
              resolve(true);
            }).catch(function(err) {
              // 首次 play 失败（如用户手势未完全解锁、浏览器临时拒绝）则 200ms 后重试一次
              if (!playRetried) {
                playRetried = true;
                setTimeout(doPlay, 200);
              } else {
                console.warn('[online] audio.play() rejected:', err && err.name);
                resolve(false);
              }
            });
          }
          doPlay();
        } else {
          resolve(false);
        }
      }

      function bindAll() {
        for (var ev in listeners) { a.addEventListener(ev, listeners[ev]); }
      }

      // 无条件清除 crossOrigin（新元素默认无，但置换 src 前保险），避免 CORS 拦截
      removeListeners();
      a.removeAttribute('crossOrigin');
      a.removeAttribute('src');
      a.load();

      listeners.canplay = function() { settle(true); };
      listeners.loadeddata = function() { settle(true); };
      listeners.error = function() { settle(false); };
      listeners.abort = function() { settle(false); };
      bindAll();

      if (timer) { clearTimeout(timer); timer = null; }
      // 直连播放超时放宽到 30s：第三方音源首字节普遍很慢，太短会导致"首次失败、重试才行"
      timer = setTimeout(function() { settle(false); }, timeoutMs || PLAY_PLAIN_TIMEOUT);
      a.src = srcUrl;
      a.load();
    });
  }

  // 直连播放，返回是否成功
  // 浏览器直连外网音频；不走服务器代理，因为内网服务器无外网，代理必然失败。
  function playUrlDirect(url, song) {
    return tryPlayAudio(url, song, PLAY_PLAIN_TIMEOUT);
  }

  // 在线歌曲背景图：
  //   · 以前在线播放只更新封面/标题，从不调用 setBg，所以背景图一直是空的（或残留上一首本地歌的图）。
  //   · 在线歌曲没有 bg_url / bg_video_url，用歌曲封面作为背景图；没有封面则用管理员默认背景。
  //   · clearVideo=true 时清空背景视频：在线歌曲没有视频背景，而上一首本地歌残留的
  //     State.currentBgVideo 非空会影响背景显示与播放就绪判定。
  //   · setBg 内部有同 URL 缓存与 probe 去重，重复调用无副作用（不会重复淡入淡出）。
  function applyOnlineBackground(song, clearVideo) {
    if (clearVideo) {
      try { if (typeof setBgVideo === 'function') setBgVideo(''); } catch (e) {}
    }
    try {
      if (typeof setBg !== 'function') return;
      var img = extractCover(song) || (State.settings && State.settings.default_bg) || '';
      setBg(img);
    } catch (e) {}
  }

  // 更新 now-playing 区域
  function updateNowPlaying(song) {
    var name = song.name || song.songName || song.title || '在线歌曲';
    var singer = song.singer || song.artist || '';
    if (Array.isArray(singer)) singer = singer.map(function (x) { return x.name || x; }).join(' / ');

    var img = extractCover(song);
    var titleEl = getEl('np-title');
    var artistEl = getEl('np-artist');
    var coverEl = getEl('cover');
    if (titleEl) titleEl.textContent = name;
    if (artistEl) artistEl.textContent = singer || '未知歌手';
    if (coverEl) {
      if (img) {
        coverEl.src = img;
        coverEl.style.display = '';
        coverEl.style.visibility = '';
        coverEl.onerror = function () { this.style.visibility = 'hidden'; };
      } else {
        coverEl.style.visibility = 'hidden';
      }
    }

    var playBtn = getEl('btn-play');
    if (playBtn) {
      playBtn.classList.remove('paused');
      var svg = playBtn.querySelector('svg');
      if (svg) svg.innerHTML = '<path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z"/>';
    }

    // 兜底：确保在线歌曲有背景图（URL 相同时 setBg 直接命中缓存返回，不会重复 dissolve）
    applyOnlineBackground(song, false);
  }

  // 错误行（红色醒目提示）
  function showErrorRow(msg) {
    var resultsEl = getEl('om-results');
    if (!resultsEl) { toast(msg); return; }
    clearErrorRow();
    var row = document.createElement('div');
    row.className = 'om-error-row';
    row.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>' +
      '<span>' + escHtml(msg) + '</span>';
    resultsEl.insertBefore(row, resultsEl.firstChild);
  }

  function clearErrorRow() {
    var resultsEl = getEl('om-results');
    if (!resultsEl) return;
    var existing = resultsEl.querySelector('.om-error-row');
    if (existing) existing.parentNode.removeChild(existing);
  }

  // 在结果列表顶部显示加载进度行
  function showLoadingRow(label) {
    var resultsEl = getEl('om-results');
    if (!resultsEl) return null;
    var row = document.createElement('div');
    row.className = 'om-loading-row';
    row.innerHTML = '<div class="om-loading-label">' + escHtml(label) + '</div>' +
      '<div class="om-loading-bar"></div>';
    resultsEl.insertBefore(row, resultsEl.firstChild);
    return row;
  }

  function updateLoadingRow(row, label) {
    if (!row) return;
    var labelEl = row.querySelector('.om-loading-label');
    if (labelEl) labelEl.textContent = label;
  }

  function removeLoadingRow(row) {
    if (row && row.parentNode) row.parentNode.removeChild(row);
  }

  function stopCurrentPlayback() {
    try {
      if (State.player && typeof State.player.stop === 'function') {
        State.player.stop();
      }
      if (State.player && typeof State.player.destroy === 'function') {
        State.player.destroy();
      }
      State.player = null;

      var a = curAudio();
      if (a) {
        a.pause();
        a.removeAttribute('src');
        a.load();
      }
    } catch (e) {}
  }

  // ============ 获取播放直链（串行换源 + 超时中止 + 链接校验） ============
  // 策略：第三方 API 响应普遍较慢，必须等上一个请求真正返回（或超时被 abort）后，
  //      再判断结果是否有效/可用；只有确认无效才发下一个音源的请求，避免频繁换源与请求堆积。
  // 超时宽限：第三方接口响应普遍较慢（有的要几十秒），给足时间避免误判失败、频繁换源
  var SONG_URL_TIMEOUT = 90000;      // 单个音源解析等待上限
  var SEARCH_TIMEOUT = 90000;        // 搜索接口等待上限（与解析同宽限）
  // 直连播放超时：第三方音源首字节普遍很慢，过短会导致"首次失败、重试才行"
  var PLAY_PLAIN_TIMEOUT = 30000;    // 无 crossOrigin 直连播放等待上限（在线频谱已删除，无需争取 CORS）
  var URL_VALIDATE_TIMEOUT = 8000;   // 链接探测超时（当前不做网络探测，仅保留常量）
  var SOURCE_GAP_MS = 300;        // 换源之间的喘息间隔，避免瞬间连打多个接口

  // 每页展示数量：搜索与排行榜统一 30 条。
  // 排行榜一次可能返回几百首，只渲染当前页（默认前 30 首）的信息与封面，避免页面卡死；
  // 翻页时再渲染下一批。搜索侧同步为每页 30 条。
  var PAGE_SIZE = 30;

  function sleepMs(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  // 串行锁：同一时刻只允许一个「解析直链」任务在跑，后来的排队等待（防止连点并发打爆接口）
  var _urlChain = Promise.resolve();
  function runSerialized(task) {
    var run = _urlChain.then(task, task);
    _urlChain = run.then(function () {}, function () {});
    return run;
  }

  // 链接可用性判断：只做本地合法性校验，不发起网络探测。
  // 原因（重要）：第三方直链多为一次性签名链接，且探测会与随后的播放请求并发争抢
  //   带宽/连接，慢音源会出现"首次播放超时失败、重试一次才成功"。
  //   真实可用性交给播放阶段判定（playUrlDirect 自带阶段回退 + tryPlayWithFallback 换源）。
  function validateAudioUrl(url) {
    if (!url) return 'bad';
    if (!/^https?:/i.test(url)) return 'bad';
    return 'ok';
  }

  // 搜索同样给足超时：到点才中止并提示，绝不提前放弃导致"搜索不到"
  function getWithTimeout(url, timeoutMs) {
    timeoutMs = timeoutMs || SEARCH_TIMEOUT;
    return new Promise(function (resolve) {
      var settled = false;
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        resolve({ error: 'timeout', message: '请求超时' });
      }, timeoutMs);
      var opts = ctrl ? { signal: ctrl.signal } : undefined;
      API.get(url, opts).then(function (r) {
        if (settled) return;
        settled = true; clearTimeout(timer); resolve(r);
      }).catch(function (e) {
        if (settled) return;
        settled = true; clearTimeout(timer); resolve({ error: 'fetch_error', message: '请求失败' });
      });
    });
  }

  function fetchWithTimeout(body, timeoutMs) {
    timeoutMs = timeoutMs || SONG_URL_TIMEOUT;
    return new Promise(function(resolve) {
      var settled = false;
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function() {
        if (settled) return;
        settled = true;
        // 超时即中止上一个请求：它已不可能被采用，继续在飞只会堆积连接、拖慢后面换源
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        resolve({error: 'timeout'});
      }, timeoutMs);

      var opts = ctrl ? { signal: ctrl.signal } : undefined;
      API.post('api/online_music.php?action=song_url', body, opts).then(function(r) {
        if (settled) return;
        settled = true; clearTimeout(timer); resolve(r);
      }).catch(function(e) {
        if (settled) return;
        settled = true; clearTimeout(timer); resolve({error: 'fetch_error'});
      });
    });
  }

  // ============ 在线音质：解析 _types + 用户偏好 + 降级重试 ============
  // 用户偏好档位：128k / 320k / flac / highest（最高音质）。存于 localStorage（设备级）。
  function getUserQualityLevel() {
    var saved = '';
    try { if (typeof loadLocalSettings === 'function') { var ls = loadLocalSettings(); if (ls && ls.online_quality) saved = ls.online_quality; } } catch (e) {}
    if (window.State && State.settings && State.settings.online_quality) saved = State.settings.online_quality;
    if (saved !== '128k' && saved !== '320k' && saved !== 'flac' && saved !== 'highest') saved = '320k';
    return saved;
  }

  function qualityLabel(q) {
    if (q === '128k') return '128K';
    if (q === '320k') return '320K';
    if (q === 'flac') return 'FLAC';
    if (q === 'hires') return 'Hi-Res';
    return (String(q || '').toUpperCase()) || '默认';
  }

  // 把 _types 任意 key 归一化到标准档位名，便于排序/比较
  function normalizeQualityKey(k) {
    k = String(k == null ? '' : k).toLowerCase();
    if (/flac|lossless|ape|wav/.test(k)) return 'flac';
    if (/hires|hi-res|master|super/.test(k)) return 'hires';
    if (/320/.test(k)) return '320k';
    if (/192/.test(k)) return '192k';
    if (/128/.test(k)) return '128k';
    if (k === 'hq') return 'hq';
    if (k === 'sq') return 'sq';
    return k;
  }

  function qualityRank(q) {
    var map = { '128k': 1, '192k': 2, '320k': 3, 'hq': 2, 'sq': 3, 'flac': 4, 'hires': 5 };
    if (map[q] != null) return map[q];
    if (/flac|lossless|ape|wav/.test(q)) return 4;
    if (/hires|hi-res|master|super/.test(q)) return 5;
    if (/320/.test(q)) return 3;
    if (/192/.test(q)) return 2;
    if (/128/.test(q)) return 1;
    return 3;
  }

  // 解析歌曲可用音质档位，返回按质量从高到低排序的 [{orig, norm, rank}]
  function parseQualityKeys(song) {
    var types = song && song._types && typeof song._types === 'object' ? song._types : null;
    if (!types) return [];
    var arr = [];
    Object.keys(types).forEach(function (k) {
      var norm = normalizeQualityKey(k);
      arr.push({ orig: k, norm: norm, rank: qualityRank(norm) });
    });
    arr.sort(function (a, b) { return b.rank - a.rank; }); // 高 -> 低
    return arr;
  }

  // 根据用户偏好 + 歌曲可用档位，算出"从高到低"的尝试顺序（数组为 _types 原始 key 或通用 key）
  function resolveQualityLadder(song, userLevel) {
    var keys = parseQualityKeys(song);
    if (keys.length) {
      if (userLevel === 'highest') {
        return keys.map(function (k) { return k.orig; }); // 已是高->低
      }
      var idx = -1;
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].norm === userLevel) { idx = i; break; }
      }
      if (idx !== -1) {
        // 命中偏好：从该档位往下尝试
        return keys.slice(idx).map(function (k) { return k.orig; });
      }
      // 没有对应音质：自动选择最后一个（最低，兼容性最好）
      return [keys[keys.length - 1].orig];
    }
    // 没有 _types：走通用降级阶梯
    var all = ['flac', '320k', '128k']; // 高 -> 低
    if (userLevel === 'highest') return all;
    var j = all.indexOf(userLevel);
    if (j === -1) return all;
    return all.slice(j);
  }

  async function getSongUrl(song, onProgress, quality) {
    var songInfo = {};
    for (var key in song) {
      if (song.hasOwnProperty(key)) songInfo[key] = song[key];
    }

    var body = {
      enableAutoSwitchApiSource: true,
      excludeApiSources: [''],
      quality: quality || '128k',
      songInfo: songInfo,
    };

    // 所有音源列表（自动切换排在第一位）：音源来自 custom-source API 配置（含平台禁用）
    var cfgSources = getOnlineSourcesConfig();
    var allSources = [{ name: '自动切换', auto: true }].concat(
      cfgSources.map(function(s) { return { name: s.name, auto: false, disabledPlatforms: s.disabledPlatforms || [] }; })
    );

    for (var i = 0; i < allSources.length; i++) {
      var src = allSources[i];
      if (onProgress) onProgress('正在解析: ' + src.name + ' (' + (i + 1) + '/' + allSources.length + ')');

      body.enableAutoSwitchApiSource = src.auto;
      if (!src.auto) {
        body.apiSource = src.name;
        // 该音源被管理员禁用部分平台：请求时排除对应平台
        if (src.disabledPlatforms && src.disabledPlatforms.length) body.excludePlatforms = src.disabledPlatforms;
        else delete body.excludePlatforms;
      } else {
        delete body.excludePlatforms;
      }

      // 等这个音源的请求真正返回（或超时被中止）后才决定下一步
      var r = await fetchWithTimeout(body, SONG_URL_TIMEOUT);

      triedSources[src.name] = true;

      if (r && r.error === 'timeout') {
        if (onProgress) onProgress(src.name + ' 响应超时，切换下一个音源...');
        await sleepMs(SOURCE_GAP_MS);
        continue;
      }

      var url = extractUrl(r);
      if (!url) {
        if (onProgress) onProgress(src.name + ' 无可用链接，切换下一个音源...');
        await sleepMs(SOURCE_GAP_MS);
        continue;
      }

      // 拿到链接先验证是否真正可用：只有明确不可用才继续换源
      if (onProgress) onProgress('正在验证链接: ' + src.name);
      var v = await validateAudioUrl(url);
      if (v === 'bad') {
        if (onProgress) onProgress(src.name + ' 链接不可用，切换下一个音源...');
        await sleepMs(SOURCE_GAP_MS);
        continue;
      }

      // 记住成功的解析方法（音源名）：保存/重播时直接用它，避免重跑整套换源逻辑
      song._resolvedApi = src.name;
      return url;
    }

    return '';
  }

  // 换源获取新链接：跳过已尝试的音源，逐个尝试剩余音源
  async function getSongUrlNext(song, onProgress, quality) {
    var songInfo = {};
    for (var key in song) {
      if (song.hasOwnProperty(key)) songInfo[key] = song[key];
    }

    var body = {
      enableAutoSwitchApiSource: false,
      excludeApiSources: [''],
      quality: quality || '128k',
      songInfo: songInfo,
    };

    var sources = getOnlineSourcesConfig();
    for (var i = 0; i < sources.length; i++) {
      var srcObj = sources[i];
      var srcName = srcObj.name;
      if (triedSources[srcName]) continue;

      triedSources[srcName] = true;

      if (onProgress) onProgress('换源: ' + srcName + ' (' + (i + 1) + '/' + sources.length + ')');

      body.apiSource = srcName;
      // 该音源被管理员禁用部分平台：请求时排除对应平台
      if (srcObj.disabledPlatforms && srcObj.disabledPlatforms.length) body.excludePlatforms = srcObj.disabledPlatforms;
      else delete body.excludePlatforms;

      var r = await fetchWithTimeout(body, SONG_URL_TIMEOUT);

      if (r && r.error === 'timeout') {
        if (onProgress) onProgress(srcName + ' 响应超时');
        await sleepMs(SOURCE_GAP_MS);
        continue;
      }

      var url = extractUrl(r);
      if (!url) {
        if (onProgress) onProgress(srcName + ' 无可用链接');
        await sleepMs(SOURCE_GAP_MS);
        continue;
      }

      // 返回后先验证链接，明确不可用才继续换下一个
      if (onProgress) onProgress('正在验证链接: ' + srcName);
      var v = await validateAudioUrl(url);
      if (v === 'bad') {
        if (onProgress) onProgress(srcName + ' 链接不可用');
        await sleepMs(SOURCE_GAP_MS);
        continue;
      }

      // 记住成功的解析方法（音源名）
      song._resolvedApi = srcName;
      return url;
    }

    return '';
  }

  // HTTPS 页面加载 http:// 音频会被浏览器直接拦掉（Mixed Content /
  // ERR_BLOCKED_BY_CLIENT），表现为"有进度条没声音"或播放失败。
  // 已实测 kuwo/qq/163/migu 的资源域名都支持 https，所以统一升级。
  // 放在 extractUrl 出口而不是各个调用点：无论后端走直连还是回退 9527，都必须经过这里。
  function toHttps(u) {
    return (typeof u === 'string' && u.indexOf('http://') === 0)
      ? 'https://' + u.slice(7) : u;
  }

  function extractUrl(r) {
    if (!r) return '';
    var u = extractUrlRaw(r);
    return toHttps(u);
  }

  function extractUrlRaw(r) {

    // 直接 url 字段
    if (r.url && typeof r.url === 'string' && r.url !== '') return r.url;

    // data.url
    if (r.data && r.data.url && typeof r.data.url === 'string') return r.data.url;

    // 数组格式：遍历每个音源
    if (Array.isArray(r)) {
      for (var i = 0; i < r.length; i++) {
        var item = r[i];
        if (item && item.url && typeof item.url === 'string' && item.url !== '') return item.url;
        if (item && item.data && item.data.url) return item.data.url;
      }
    }

    // data 是数组
    if (r.data && Array.isArray(r.data)) {
      for (var j = 0; j < r.data.length; j++) {
        var dItem = r.data[j];
        if (dItem && dItem.url && typeof dItem.url === 'string' && dItem.url !== '') return dItem.url;
      }
    }

    // list 格式
    if (r.list && Array.isArray(r.list)) {
      for (var k = 0; k < r.list.length; k++) {
        var lItem = r.list[k];
        if (lItem && lItem.url && typeof lItem.url === 'string' && lItem.url !== '') return lItem.url;
      }
    }

    return '';
  }

  // ============ 获取在线歌词 ============
  async function loadOnlineLyric(song) {
    // 单曲循环重播同一首：复用已加载歌词，不重新获取（歌词已在首次播放该歌时加载过）
    var _key = songKey(song);
    if (omState._skipLyricFor && omState._skipLyricFor === _key) {
      omState._skipLyricFor = '';
      return;
    }
    var source = song.source || omState.source;
    var songmid = song.songmid || song.songId || song.mid || song.id || '';
    var name = song.name || song.songName || song.title || '';
    var singer = song.singer || song.artist || '';
    if (Array.isArray(singer)) singer = singer.map(function (a) { return a.name || a; }).join(' / ');

    if (!source || !songmid) {
      State.lyrics = [];
      return;
    }

    var params = 'source=' + encodeURIComponent(source) +
      '&songmid=' + encodeURIComponent(songmid) +
      '&name=' + encodeURIComponent(name) +
      '&singer=' + encodeURIComponent(singer);

    // 可选字段
    if (song.hash) params += '&hash=' + encodeURIComponent(song.hash);
    if (song.interval) params += '&interval=' + encodeURIComponent(song.interval);
    if (song.copyrightId) params += '&copyrightId=' + encodeURIComponent(song.copyrightId);
    if (song.albumId) params += '&albumId=' + encodeURIComponent(song.albumId);
    if (song.lrcUrl) params += '&lrcUrl=' + encodeURIComponent(song.lrcUrl);
    if (song.mrcUrl) params += '&mrcUrl=' + encodeURIComponent(song.mrcUrl);
    if (song.trcUrl) params += '&trcUrl=' + encodeURIComponent(song.trcUrl);

    try {
      var r = await API.get('api/online_music.php?action=lyric&' + params);

      var lrcText = '';
      if (r) {
        // 尝试从响应中提取歌词文本
        lrcText = r.lyric || r.lrc || '';
        if (r.data) {
          lrcText = lrcText || r.data.lyric || r.data.lrc || '';
        }
      }

      if (lrcText) {
        // 解析歌词并设置到 State
        State.lyrics = parseLrc(lrcText);

        // 如果有翻译歌词，附加到每行
        var tlyric = r.tlyric || (r.data ? r.data.tlyric : '') || '';
        if (tlyric) {
          var tLines = parseLrc(tlyric);
          // 将翻译合并到原歌词
          if (tLines.length) {
            var tMap = {};
            tLines.forEach(function (t) { tMap[Math.round(t.t * 100)] = t.text; });
            State.lyrics.forEach(function (l) {
              var key = Math.round(l.t * 100);
              if (tMap[key]) l.translated = tMap[key];
            });
          }
        }

        // 实验性逐字歌词：方式二（lxlyric / vkeys yrc/qrc）优先，方式一（句内平均切分）兜底
        if (State.wordLyricEnabled) {
          stopWordHighlight();
          var lx = r.lxlyric || (r.data && r.data.lxlyric) || '';
          var wordMerged = false;
          if (lx) wordMerged = mergeWordLyrics(parseLxLyric(lx));
          // 网易云源：向 vkeys API 补拉 yrc（浏览器直连，不经服务器）
          if (!wordMerged && source === 'wy') {
            var yrcText = await fetchVkeysWordLyric(songmid, 'wy');
            if (yrcText) wordMerged = mergeWordLyrics(parseYrcLyric(yrcText));
          }
          // QQ 音乐源：向 vkeys API 补拉 QRC（浏览器直连，不经服务器）
          if (!wordMerged && source === 'tx') {
            var qrcText = await fetchVkeysWordLyric(songmid, 'tx');
            if (qrcText) wordMerged = mergeWordLyrics(parseYrcLyric(qrcText));
          }
          // 都拿不到 → 方式一兜底：按前后句时间差平均切分
          if (!wordMerged) applyAvgWordSplitAll(State.lyrics);
        }
      } else {
        State.lyrics = [];
        var lyricCur = getEl('lyric-cur');
        if (lyricCur) lyricCur.textContent = '暂无歌词';
      }

      // 清空歌词显示
      var prev = getEl('lyric-prev');
      var cur = getEl('lyric-cur');
      var next = getEl('lyric-next');
      if (prev) prev.textContent = '';
      if (cur) cur.textContent = State.lyrics.length ? '' : '暂无歌词';
      if (next) next.textContent = '';
    } catch (e) {
      State.lyrics = [];
    }
  }

  // ============ 在线临时歌单 ============
  // 规则：
  //   · 播放成功的在线歌曲自动加入（去重）
  //   · 仅在使用在线歌曲时显示（State.onlinePlaying），切回本地歌单自动隐藏
  //   · 内存态，刷新页面即清空
  //   · 用户可"保存到本地"：写入 localStorage（不上传服务器），并记住每首歌成功的
  //     解析音源（_resolvedApi），重播时直接用该音源，避免重跑整套换源逻辑

  // 歌曲唯一 key：平台 + 歌曲 id
  function songKey(song) {
    var source = song.source || omState.source;
    var mid = song.songmid || song.songId || song.mid || song.id || '';
    return source + '|' + mid;
  }

  function addToTempPlaylist(song) {
    var key = songKey(song);
    for (var i = 0; i < omState.tempList.length; i++) {
      if (songKey(omState.tempList[i]) === key) {
        refreshOnlineView();
        return;
      }
    }
    omState.tempList.push(song);
    refreshOnlineView();
  }

  // 上报一次在线播放：写入服务器 online_play_history（按用户统计）
  // 仅做尽力上报，失败不影响播放
  function recordOnlinePlay(song) {
    if (!song) return;
    var name = song.name || song.songName || song.title || '';
    var singer = song.singer || song.artist || '';
    if (Array.isArray(singer)) singer = singer.map(function (a) { return a.name || a; }).join(' / ');
    var source = song.source || omState.source;
    var songmid = song.songmid || song.songId || song.mid || song.id || '';
    var album = song.albumName || song.album || '';
    API.post('api/online_music.php?action=record', {
      name: name,
      artist: singer,
      album: album,
      source: source,
      songmid: songmid,
    }).catch(function () {});
  }

  // 每 10 分钟校验一次在线 token 有效期；失效时服务端自动重新登录刷新
  function verifyOnlineToken() {
    API.get('api/online_music.php?action=verify').then(function (r) {
      if (!r || r.ok === undefined) return;
      if (r.valid && r.token) {
        // 服务端刷新了 token，写回本地（与 app.js 的 online_token 缓存保持一致）
        try { localStorage.setItem('online_token', r.token); } catch (e) {}
        State.onlineToken = r.token;
      } else if (r.valid === false) {
        toast('在线音乐授权已失效，正在尝试重新登录…', true);
      }
    }).catch(function () {});
  }

  // （旧版底部临时歌单容器 ensureTempContainer 已废弃：在线歌单改为整合进主歌单区）

  // ============ 在线歌单视图（整合进主歌单区，不再单独显示在底部） ============
  // 视图由 #playlist-select 下拉控制：
  //   '__online_temp__'          → 在线临时歌单（本次会话播放过的在线歌曲）
  //   '__online_saved_<key>__'   → 已保存到本地的在线歌单（可保存多个，自动出现在下拉里）
  // 选中后主列表 #playlist 直接显示对应在线歌曲，点击行即可播放。

  function onlineViewActive() { return !!omState.viewKey; }
  function currentViewKey() { return omState.viewKey; }

  function getTempCount() { return omState.tempList.length; }

  function getSavedPlaylists() { return omState.savedPlaylists || []; }

  function findSavedByKey(key) {
    for (var i = 0; i < omState.savedPlaylists.length; i++) {
      if (omState.savedPlaylists[i].key === key) return omState.savedPlaylists[i];
    }
    return null;
  }

  function refreshPlaylistSelect() {
    if (typeof window.renderPlaylistSelect === 'function') window.renderPlaylistSelect();
  }

  // 自动载入：把已保存到本地的在线歌单合并进临时歌单（去重），刷新页面后依然可直接点播
  function mergeSavedIntoTemp() {
    var seen = {};
    omState.tempList.forEach(function (s) { seen[songKey(s)] = true; });
    var added = 0;
    omState.savedPlaylists.forEach(function (pl) {
      (pl.songs || []).forEach(function (s) {
        var k = songKey(s);
        if (seen[k]) return;
        seen[k] = true;
        omState.tempList.push(s);
        added++;
      });
    });
    return added;
  }

  // 播放在线歌曲时自动切换到「在线临时歌单」视图，播放过的歌自动进列表
  function autoOpenTempView() {
    if (omState.viewKey === '__online_temp__') {
      refreshOnlineView();
      return;
    }
    omState.viewKey = '__online_temp__';
    renderOnlineView();
    refreshPlaylistSelect();
  }

  // 打开某个在线视图（下拉选择时调用）
  function openView(viewKey) {
    omState.viewKey = viewKey;
    renderOnlineView();
    refreshPlaylistSelect();
  }

  // 关闭在线视图（切回本地歌单时调用）。restore=true 时立即恢复本地列表渲染
  function closeView(restore) {
    if (!omState.viewKey) return;
    omState.viewKey = null;
    refreshPlaylistSelect();
    if (restore) {
      if (typeof window.renderPlaylist === 'function') window.renderPlaylist();
      var info = getEl('playlist-info');
      if (info) {
        // 恢复本地歌单信息行（去掉在线视图的按钮）
        var cnt = (typeof State !== 'undefined' && State.songs) ? State.songs.length : 0;
        info.textContent = cnt + ' 首歌曲';
      }
    }
  }

  // 在线视图变化后刷新：视图活跃就重渲染主列表 + 下拉
  function refreshOnlineView() {
    if (onlineViewActive()) renderOnlineView();
    refreshPlaylistSelect();
  }

  // 渲染在线歌曲行到 #playlist（复用主歌单 .track 结构，样式天然一致）
  // opts 可选：{ boardKey } —— 来自已保存的榜单歌单，点歌时带上该榜单上下文以便顺序续播
  function renderOnlineTrackList(container, songs, emptyText, opts) {
    opts = opts || {};
    if (!songs.length) {
      container.innerHTML = '<div class="limited-note">' + escHtml(emptyText || '暂无歌曲') + '</div>';
      return;
    }
    container.innerHTML = songs.map(function (song, i) {
      var name = song.name || song.songName || song.title || '未知歌曲';
      var singer = song.singer || song.artist || '';
      if (Array.isArray(singer)) singer = singer.map(function (a) { return a.name || a; }).join(' / ');
      var img = extractCover(song);
      var dur = '';
      if (song.interval && /^\d+$/.test(String(song.interval))) {
        dur = (typeof fmtTime === 'function') ? fmtTime(parseInt(song.interval, 10)) : song.interval;
      } else if (song.interval) {
        dur = String(song.interval);
      }
      var isPlaying = omState.currentSong && songKey(omState.currentSong) === songKey(song);
      return '<div class="track' + (isPlaying ? ' active' : '') + '" data-i="' + i + '"' +
        (opts.boardKey ? ' data-board="' + escHtml(opts.boardKey) + '"' : '') + '>' +
        '<div class="t-idx">' + (i + 1) + '</div>' +
        (img
          ? '<img class="t-cover" src="' + escHtml(img) + '" loading="lazy" onerror="this.style.visibility=\'hidden\'">'
          : '<div class="t-cover"></div>') +
        '<div class="t-main">' +
          '<div class="t-title">' + escHtml(name) + '</div>' +
          '<div class="t-sub">' + escHtml(singer || '未知歌手') +
            (song._resolvedApi ? ' · 解析源: ' + escHtml(song._resolvedApi) : '') +
          '</div>' +
        '</div>' +
        '<div class="t-dur">' + escHtml(dur) + '</div>' +
      '</div>';
    }).join('');
    var tracks = container.querySelectorAll('.track');
    tracks.forEach(function (t) {
      t.addEventListener('click', function () {
        var bk = this.getAttribute('data-board');
        if (bk) {
          playOnlineSongObj(songs[parseInt(this.dataset.i, 10)], { boardKey: bk, index: parseInt(this.dataset.i, 10) });
        } else {
          playOnlineSongObj(songs[parseInt(this.dataset.i, 10)]);
        }
      });
    });
  }

  // 渲染当前在线视图到主歌单区
  function renderOnlineView() {
    var list = getEl('playlist');
    var info = getEl('playlist-info');
    if (!list) return;

    var isTemp = omState.viewKey === '__online_temp__';
    var saved = null;
    if (!isTemp && omState.viewKey && omState.viewKey.indexOf('__online_saved_') === 0) {
      saved = findSavedByKey(omState.viewKey.replace('__online_saved_', '').replace('__', ''));
    }
    var board = null;
    if (!isTemp && !saved && omState.viewKey && omState.viewKey.indexOf('__online_board_') === 0) {
      board = findBoardByKey(omState.viewKey.replace('__online_board_', '').replace('__', ''));
    }

    if (isTemp) {
      renderOnlineTrackList(list, omState.tempList, '播放过的在线歌曲会自动加入这里');
      if (info) {
        info.innerHTML = escHtml(omState.tempList.length + ' 首在线歌曲 · 刷新页面后清空') +
          ' <button type="button" class="otp-btn" id="online-save-btn"' + (omState.tempList.length ? '' : ' disabled') + '>保存到本地</button>';
        var saveBtn = document.getElementById('online-save-btn');
        if (saveBtn) saveBtn.addEventListener('click', function (e) { e.stopPropagation(); saveTempPlaylist(); });
      }
    } else if (saved) {
      renderOnlineTrackList(list, saved.songs || [], '该歌单为空');
      if (info) info.textContent = (saved.songs ? saved.songs.length : 0) + ' 首歌曲 · ' + saved.name + '（本地保存）';
    } else if (board) {
      renderOnlineTrackList(list, board.songs || [], '该歌单为空', { boardKey: board.key });
      if (info) info.textContent = (board.songs ? board.songs.length : 0) + ' 首歌曲 · ' + board.name + '（在线歌单）';
    } else {
      // 视图失效（如已保存歌单被清）：退回本地
      omState.viewKey = null;
      if (typeof window.renderPlaylist === 'function') window.renderPlaylist();
      refreshPlaylistSelect();
    }
  }

  // 供 app.js renderPlaylist 分流调用
  function renderInto() { renderOnlineView(); }

  // 保存临时歌单到本地：自动合并进唯一的「在线歌单」条目并按歌曲去重。
  // 同一首歌（手动保存的 / 页面播放过的）只算一首，绝不会产生重复的保存条目。
  function saveTempPlaylist() {
    if (!omState.tempList.length) { toast('临时歌单为空，先播放几首在线歌曲'); return; }
    var songs = omState.tempList.map(function (s) {
      var c = {};
      for (var k in s) {
        if (s.hasOwnProperty(k) && k.charAt(0) !== '_') c[k] = s[k];
      }
      // 解析方法单独保留（运行时字段以 _ 开头，上面被过滤，这里显式恢复）
      c._resolvedApi = s._resolvedApi || '';
      return c;
    });
    var entry;
    if (omState.savedPlaylists.length) {
      // 唯一条目：合并新歌（去重），旧的保留在前
      entry = omState.savedPlaylists[0];
      var seen = {};
      entry.songs.forEach(function (s) { seen[songKey(s)] = true; });
      var added = 0;
      songs.forEach(function (s) {
        var k = songKey(s);
        if (seen[k]) return;
        seen[k] = true;
        entry.songs.push(s);
        added++;
      });
      entry.time = Date.now();
      try {
        localStorage.setItem(SAVED_PLAYLISTS_LS_KEY, JSON.stringify(omState.savedPlaylists));
        toast(added > 0
          ? '已保存（新增 ' + added + ' 首，共 ' + entry.songs.length + ' 首，重复的自动去重）'
          : '没有新增歌曲（' + entry.songs.length + ' 首均已在歌单中）');
        refreshPlaylistSelect();
      } catch (e) {
        toast('保存失败：浏览器本地存储不可用');
      }
      return;
    }
    entry = {
      key: Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
      name: '在线歌单',
      time: Date.now(),
      songs: songs,
    };
    omState.savedPlaylists = [entry];
    try {
      localStorage.setItem(SAVED_PLAYLISTS_LS_KEY, JSON.stringify(omState.savedPlaylists));
      toast('已保存「在线歌单」（' + songs.length + '首，含解析方法）');
      refreshPlaylistSelect();
    } catch (e) {
      toast('保存失败：浏览器本地存储不可用');
    }
  }

  // 把任意条目数组合并去重为唯一的「在线歌单」条目（清理历史重复保存）
  function mergeEntriesToOne(arr) {
    var songs = [], seen = {}, latest = 0, key = null;
    arr.forEach(function (pl) {
      if (pl.time > latest) latest = pl.time;
      if (!key) key = pl.key;
      (pl.songs || []).forEach(function (s) {
        var k = songKey(s);
        if (seen[k]) return;
        seen[k] = true;
        songs.push(s);
      });
    });
    if (!songs.length) return [];
    return [{ key: key || 'merged', name: '在线歌单', time: latest || Date.now(), songs: songs }];
  }

  // 读取已保存歌单（页面加载时调用）：历史多个重复条目自动合并清理为唯一一个
  function loadSavedPlaylistFromLS() {
    var arr = [];
    try {
      var raw = localStorage.getItem(SAVED_PLAYLISTS_LS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) arr = parsed.filter(function (p) { return p && Array.isArray(p.songs); });
      }
    } catch (e) {
      arr = [];
    }
    // 旧版单份保存迁移（兼容 mp_online_temp_playlist_v1）
    if (!arr.length) {
      try {
        var oldRaw = localStorage.getItem(TEMP_PLAYLIST_LS_KEY);
        if (oldRaw) {
          var old = JSON.parse(oldRaw);
          if (old && old.songs && old.songs.length) {
            arr = [{ key: 'legacy', name: '在线歌单（旧）', time: old.saved_at || Date.now(), songs: old.songs }];
          }
          // 迁移完成后删除旧键，避免日后在「已保存在线歌单」被清空后，旧键再次把歌曲复活
          try { localStorage.removeItem(TEMP_PLAYLIST_LS_KEY); } catch (e2) {}
        }
      } catch (e) {}
    }
    // 去重合并：无论历史存了多少个重复条目，只保留一个「在线歌单」
    omState.savedPlaylists = mergeEntriesToOne(arr);
    if (omState.savedPlaylists.length) {
      try { localStorage.setItem(SAVED_PLAYLISTS_LS_KEY, JSON.stringify(omState.savedPlaylists)); } catch (e) {}
    }
  }

  // 切回本地歌曲时调用：退出在线视图并恢复下拉（本地列表由调用方自行渲染）
  function hideTempPlaylist() {
    if (!omState.viewKey) return;
    omState.viewKey = null;
    refreshPlaylistSelect();
  }

  // ============ 已保存在线歌单管理（删除单曲 / 清空全部）============
  function getSavedEntry() {
    return (omState.savedPlaylists && omState.savedPlaylists.length) ? omState.savedPlaylists[0] : null;
  }
  // 按歌曲 key 删除一首；更新 localStorage 与下拉，并刷新管理列表
  function removeSavedSong(key) {
    if (!omState.savedPlaylists.length) return;
    omState.savedPlaylists.forEach(function (pl) {
      pl.songs = (pl.songs || []).filter(function (s) { return songKey(s) !== key; });
    });
    // 清理空条目
    omState.savedPlaylists = omState.savedPlaylists.filter(function (pl) { return (pl.songs || []).length; });
    try { localStorage.setItem(SAVED_PLAYLISTS_LS_KEY, JSON.stringify(omState.savedPlaylists)); } catch (e) {}
    refreshPlaylistSelect();
    renderManageList();
  }
  // 一键清空全部已保存的在线歌曲
  function clearSavedPlaylist() {
    omState.savedPlaylists = [];
    try { localStorage.setItem(SAVED_PLAYLISTS_LS_KEY, JSON.stringify(omState.savedPlaylists)); } catch (e) {}
    refreshPlaylistSelect();
    renderManageList();
  }
  // 清空图片缓存（仅在线歌单封面）
  function clearImageCache() {
    if (!window.MpImageCache || !window.MpImageCache.clear) { toast('当前环境不支持图片缓存'); return; }
    window.MpImageCache.clear().then(function (n) { toast('已清空图片缓存（' + (n || 0) + ' 张）'); });
  }
  function openManageSaved() {
    renderManageList();
    var mask = getEl('om-manage-mask');
    if (mask) mask.style.display = 'flex';
  }
  function closeManageSaved() {
    var mask = getEl('om-manage-mask');
    if (mask) mask.style.display = 'none';
  }
  // 渲染管理列表（单首歌 + 删除按钮）
  function renderManageList() {
    var listEl = getEl('om-manage-list');
    if (!listEl) return;
    var entry = getSavedEntry();
    var cnt = getEl('om-manage-count');
    if (!entry || !entry.songs.length) {
      if (cnt) cnt.textContent = '暂无已保存歌曲';
      listEl.innerHTML = '<div class="om-manage-empty">还没有保存任何在线歌曲。在搜索 / 排行榜播放后点「保存到本地」即可在此管理。</div>';
      return;
    }
    if (cnt) cnt.textContent = '共 ' + entry.songs.length + ' 首';
    listEl.innerHTML = entry.songs.map(function (s) {
      var k = songKey(s);
      var img = extractCover(s);
      var title = s.name || s.songName || s.title || '未知';
      var artist = s.singer || s.artist || s.artists || '未知艺人';
      if (Array.isArray(artist)) artist = artist.map(function (a) { return a.name || a; }).join(' / ');
      var cover = img
        ? '<img class="om-manage-cover" src="' + escHtml(img) + '" onerror="this.style.visibility=\'hidden\'">'
        : '<div class="om-manage-cover"></div>';
      return '<div class="om-manage-item" data-key="' + escHtml(k) + '">' + cover +
        '<div class="om-manage-info"><div class="om-manage-title">' + escHtml(title) + '</div>' +
        '<div class="om-manage-meta">' + escHtml(artist) + '</div></div>' +
        '<button type="button" class="om-manage-del" data-key="' + escHtml(k) + '" title="删除">删除</button></div>';
    }).join('');
    var dels = listEl.querySelectorAll('.om-manage-del');
    Array.prototype.forEach.call(dels, function (b) {
      b.addEventListener('click', function () { removeSavedSong(this.getAttribute('data-key')); });
    });
  }

  // 暴露给 app.js 的接口
  // 深链：按关键词 + 指定音源搜索并直接播放第 choose 个结果（choose 从 1 开始）；
  // 在线歌曲沿用原有解析逻辑（playOnlineSongObj 内部已处理换源 / 音质阶梯 / 歌词 lxlyric>yrc>lrc）。
  async function searchAndPlay(q, source, choose, page) {
    try {
      var valid = ['kw', 'kg', 'tx', 'wy', 'mg', 'qs'];
      var src = valid.indexOf(source) >= 0 ? source : 'kw';
      omState.source = src;
      var keyword = (q || '').trim();
      if (!keyword) { toast('缺少搜索关键词'); return; }
      omState.keyword = keyword;
      var pg = Math.max(1, parseInt(page, 10) || 1);
      omState.page = pg;
      var url = 'api/online_music.php?action=search' +
        '&name=' + encodeURIComponent(keyword) +
        '&source=' + encodeURIComponent(src) +
        '&page=' + pg +
        '&pages=' + PAGE_SIZE;
      var r = await getWithTimeout(url, SEARCH_TIMEOUT);
      if (!r || r.error) {
        toast((r && r.message) || (r && r.error === 'timeout' ? '搜索超时，请重试' : '在线搜索失败'));
        return;
      }
      var list = extractSongList(r);
      if (!list.length) { toast('没有找到相关歌曲'); return; }
      var idx = Math.max(0, Math.min(list.length - 1, (parseInt(choose, 10) || 1) - 1));
      playOnlineSongObj(list[idx]);
    } catch (e) {
      toast('在线搜索失败');
    }
  }

  window.OnlineTempPlaylist = {
    searchAndPlay: searchAndPlay,
    hide: hideTempPlaylist,
    isActive: onlineViewActive,
    currentViewKey: currentViewKey,
    openView: openView,
    openBoardPlaylist: openBoardPlaylist,
    closeView: closeView,
    getTempCount: getTempCount,
    getSavedPlaylists: getSavedPlaylists,
    getBoardPlaylists: function () { return omState.boardPlaylists || []; },
    isBoardPlaying: isBoardPlaying,
    advanceBoardPlayback: advanceBoardPlayback,
    playPrev: playOnlinePrev,
    playNext: playOnlineNext,
    preloadNext: preloadNextOnlineSong,
    replayCurrent: replayCurrentOnline,
    renderInto: renderInto,
    // 分享入口：返回当前在线搜索上下文；非搜索模式返回 null
    getSearchContext: function () {
      if (omState.mode !== 'search' || !omState.keyword) return null;
      return { keyword: omState.keyword, source: omState.source, page: omState.page || 1 };
    },
  };

  // 播放一首在线歌曲对象（临时歌单 / 已保存歌单通用）：优先用记住的解析音源，失败再走完整换源
  // ctx 可选：{ boardKey, index } —— 来自已保存的榜单歌单，则点歌时把该榜单设为顺序播放队列
  async function playOnlineSongObj(song, ctx) {
    unlockAudioGesture();
    if (!song) return;

    if (ctx && ctx.boardKey) {
      var bp = findBoardByKey(ctx.boardKey);
      if (bp) {
        omState.boardPlaylist = bp;
        omState.boardPlayIndex = (typeof ctx.index === 'number') ? ctx.index : -1;
        // 该下标歌曲可能尚未加载（歌单详情仅当前页 / 后台全量未拉完）：按需拉取对应页再播放
        if (typeof ctx.index === 'number' && !bp.songs[ctx.index]) {
          var readySong = await ensureOnlineSongAt(bp, ctx.index);
          if (readySong) song = readySong;
        }
      }
    } else if (!ctx || !ctx.replay) {
      // 非榜单视图点歌：退出榜单顺序播放队列（避免留着旧的队列误续播）
      // replay（单曲循环重播）时不清空队列，保留榜单/临时歌单上下文
      omState.boardPlaylist = null;
      omState.boardPlayIndex = -1;
    }

    omState.currentSong = song;
    omState.isPlaying = true;

    stopCurrentPlayback();
    clearErrorRow();
    triedSources = {};
    State.onlinePlaying = true;
    applyOnlineBackground(song, true);
    // 来自已保存的榜单歌单：主歌单区保持在该榜单视图（高亮当前播放），而非临时歌单
    if (ctx && ctx.boardKey) {
      omState.viewKey = '__online_board_' + ctx.boardKey + '__';
      renderOnlineView();
      refreshPlaylistSelect();
    } else {
      // 普通在线歌曲：始终切到「在线临时歌单」视图
      autoOpenTempView();
    }

    // 按用户音质偏好 + 歌曲可用档位，逐档尝试播放（命中偏好→无则最低→失败降级）
    await playOnlineWithQualityLadder(song);
    // 随机/列表模式：播放开始后预加载下一首（单曲循环不预加载，会从头重播当前）
    if (State.onlinePlaying && omState.currentSong === song && State.playMode !== 'single_loop') {
      preloadNextOnlineSong();
    }
  }

  // 带记忆的解析：有 _resolvedApi 就先直取该音源，失败回退完整换源流程
  async function getSongUrlPreferred(song, onProgress, quality) {
    var preferred = song._resolvedApi;
    // 「自动切换」不是具体音源名，用它当 apiSource 请求必然无效，直接走完整换源
    if (preferred && (preferred === '自动切换' || preferred === 'auto' || preferred === 'Auto')) preferred = '';
    if (preferred) {
      var songInfo = {};
      for (var key in song) {
        if (song.hasOwnProperty(key) && key.charAt(0) !== '_') songInfo[key] = song[key];
      }
      // 透传 _types，供内部接口按 quality 选对应档位
      if (song._types && typeof song._types === 'object') songInfo._types = song._types;
      var body = {
        enableAutoSwitchApiSource: false,
        excludeApiSources: [''],
        quality: quality || '128k',
        songInfo: songInfo,
        apiSource: preferred,
      };
      // 该音源被管理员禁用部分平台：请求时排除对应平台
      var prefCfg = getOnlineSourcesConfig().filter(function (s) { return s.name === preferred; })[0];
      if (prefCfg && prefCfg.disabledPlatforms && prefCfg.disabledPlatforms.length) body.excludePlatforms = prefCfg.disabledPlatforms;
      if (onProgress) onProgress('使用已记住的解析源: ' + preferred);
      triedSources[preferred] = true;
      // 同样等该请求返回后再判断，超时会被中止，不并发打下一个源
      var r = await fetchWithTimeout(body, SONG_URL_TIMEOUT);
      var url = extractUrl(r);
      if (url) {
        var v = await validateAudioUrl(url);
        if (v !== 'bad') return url;
        if (onProgress) onProgress(preferred + ' 链接已失效');
      }
      if (onProgress) onProgress(preferred + ' 已失效，切换完整换源...');
      await sleepMs(SOURCE_GAP_MS);
    }
    return getSongUrl(song, onProgress, quality);
  }

  // 串行化对外入口：连点/并发点歌时排队执行，避免多个解析请求同时打到第三方接口
  var _coreGetSongUrl = getSongUrl;
  var _coreGetSongUrlNext = getSongUrlNext;
  getSongUrl = function (song, onProgress, quality) {
    return runSerialized(function () { return _coreGetSongUrl(song, onProgress, quality); });
  };
  getSongUrlNext = function (song, onProgress, quality) {
    return runSerialized(function () { return _coreGetSongUrlNext(song, onProgress, quality); });
  };

  // （旧版单份保存的 saveTempPlaylist / loadSavedPlaylistFromLS / loadSavedTempPlaylist /
  //   hideTempPlaylist / window.OnlineTempPlaylist 已由上方「在线歌单视图」模块取代）

  // ============ 工具函数 ============
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function escapeAttr(s) {
    return String(s == null ? '' : s).replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function extractCover(song) {
    var img = song.img || song.pic || song.cover || song.albumImg ||
      song.picUrl || song.coverUrl || song.imgurl || song.imgUrl ||
      song.albumPicUrl || song.songImg || '';
    if (img && typeof img === 'object' && !Array.isArray(img)) {
      img = img.url || img.pic || img.cover || '';
    }
    if (Array.isArray(img)) {
      img = (img[0] && typeof img[0] === 'string') ? img[0] : (img[0] && img[0].url) || '';
    }
    // 交给 imgSrc：http -> https，酷我/酷狗再走本站图片代理（它们的 https 不稳定）
    return (typeof imgSrc === 'function') ? imgSrc(img) : (img || '');
  }

  // ============ 搜索提示词 ============
  var tipTimer = null;
  var tipActiveIdx = -1;
  var tipList = [];

  // 下拉定位：position:fixed 相对视口，按输入框的实时位置对齐（宽度和输入框一致，上下留 6px 间距）
  function positionTipDropdown() {
    var dd = getEl('om-tip-dropdown');
    var input = getEl('om-search-input');
    if (!dd || !input) return;
    var rect = input.getBoundingClientRect();
    dd.style.left = rect.left + 'px';
    dd.style.width = rect.width + 'px';
    dd.style.top = (rect.bottom + 6) + 'px';
  }

  function showTipDropdown() {
    var dd = getEl('om-tip-dropdown');
    if (dd) {
      positionTipDropdown();
      dd.classList.add('show');
    }
  }

  function hideTipDropdown() {
    var dd = getEl('om-tip-dropdown');
    if (dd) dd.classList.remove('show');
    tipActiveIdx = -1;
  }

  function renderTips(list) {
    var dd = getEl('om-tip-dropdown');
    if (!dd) return;
    tipList = list;

    if (!list || list.length === 0) {
      hideTipDropdown();
      return;
    }

    dd.innerHTML = list.map(function(text, i) {
      return '<div class="om-tip-item" data-idx="' + i + '">' +
        '<svg class="om-tip-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>' +
        escHtml(text) +
      '</div>';
    }).join('');

    var items = dd.querySelectorAll('.om-tip-item');
    items.forEach(function(item) {
      item.addEventListener('click', function() {
        var idx = parseInt(this.dataset.idx, 10);
        selectTip(idx);
      });
    });

    showTipDropdown();
  }

  function selectTip(idx) {
    if (idx < 0 || idx >= tipList.length) return;
    var input = getEl('om-search-input');
    if (input) input.value = tipList[idx];
    hideTipDropdown();
    doSearch();
  }

  function updateTipHighlight() {
    var dd = getEl('om-tip-dropdown');
    if (!dd) return;
    var items = dd.querySelectorAll('.om-tip-item');
    items.forEach(function(item, i) {
      if (i === tipActiveIdx) {
        item.style.background = 'color-mix(in srgb, var(--accent) 15%, transparent)';
        item.style.color = 'var(--text)';
      } else {
        item.style.background = '';
        item.style.color = '';
      }
    });
  }

  async function fetchTips(keyword) {
    if (!keyword || keyword.length < 1) {
      hideTipDropdown();
      return;
    }

    try {
      var r = await API.get('api/online_music.php?action=tip_search' +
        '&name=' + encodeURIComponent(keyword) +
        '&source=' + encodeURIComponent(omState.source));

      var list = [];
      if (Array.isArray(r)) {
        list = r;
      } else if (Array.isArray(r.data)) {
        list = r.data;
      } else if (Array.isArray(r.list)) {
        list = r.list;
      } else if (r.data && Array.isArray(r.data.list)) {
        list = r.data.list;
      } else if (r.data && typeof r.data === 'object') {
        // 有些平台返回对象格式
        for (var k in r.data) {
          if (Array.isArray(r.data[k])) { list = r.data[k]; break; }
        }
      }

      // 确保是字符串数组
      list = list.map(function(item) {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') return item.name || item.text || item.title || item.keyword || '';
        return String(item || '');
      }).filter(function(s) { return s !== ''; });

      renderTips(list);
    } catch (e) {
      hideTipDropdown();
    }
  }

  function onTipInput() {
    var input = getEl('om-search-input');
    if (!input) return;
    var val = input.value.trim();

    if (val === '') {
      hideTipDropdown();
      return;
    }

    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(function() {
      fetchTips(val);
    }, 300);
  }

  function onTipKeydown(e) {
    var dd = getEl('om-tip-dropdown');
    if (!dd || !dd.classList.contains('show')) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      tipActiveIdx = Math.min(tipActiveIdx + 1, tipList.length - 1);
      updateTipHighlight();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      tipActiveIdx = Math.max(tipActiveIdx - 1, 0);
      updateTipHighlight();
    } else if (e.key === 'Enter' && tipActiveIdx >= 0) {
      e.preventDefault();
      selectTip(tipActiveIdx);
    } else if (e.key === 'Escape') {
      hideTipDropdown();
    }
  }

  // ============ 事件绑定 ============
  function omInit() {
    // 读取用户本地保存的在线歌单（含解析方法）
    loadSavedPlaylistFromLS();
    // 榜单命名歌单仅当前会话有效，不做本地持久化，刷新页面即清空

    // 每 10 分钟校验一次在线音乐 token 有效期（失效自动重新登录刷新）
    if (!omState._verifyTimer) {
      omState._verifyTimer = setInterval(verifyOnlineToken, 10 * 60 * 1000);
      // 进入页面后先校验一次（若已有 token 则顺带保活）
      setTimeout(verifyOnlineToken, 3000);
    }
    // 已保存的在线歌单自动载入到临时歌单（去重），刷新后也能直接点播（带解析音源免换源）
    mergeSavedIntoTemp();
    refreshPlaylistSelect();

    var btnOpen = getEl('icon-online-music');
    var btnClose = getEl('online-music-close');
    var btnSearch = getEl('om-search-btn');
    var input = getEl('om-search-input');
    var prevBtn = getEl('om-prev');
    var nextBtn = getEl('om-next');

    if (btnOpen) btnOpen.addEventListener('click', openModal);
    if (btnClose) btnClose.addEventListener('click', closeModal);

    if (btnSearch) btnSearch.addEventListener('click', doSearch);
    if (input) {
      input.addEventListener('input', onTipInput);
      input.addEventListener('keydown', function (e) {
        // 如果提示词下拉可见，先处理导航
        var dd = getEl('om-tip-dropdown');
        if (dd && dd.classList.contains('show')) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Escape') {
            onTipKeydown(e);
            return;
          }
          if (e.key === 'Enter' && tipActiveIdx >= 0) {
            onTipKeydown(e);
            return;
          }
        }
        if (e.key === 'Enter') doSearch();
      });
      input.addEventListener('focus', function() {
        if (tipList.length > 0) showTipDropdown();
      });
    }

    if (prevBtn) prevBtn.addEventListener('click', prevPage);
    if (nextBtn) nextBtn.addEventListener('click', nextPage);

    var slBack = getEl('om-songlist-back');
    if (slBack) slBack.addEventListener('click', backToSongLists);

    // 平台切换
    var tabs = document.querySelectorAll('.om-tab');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        tabs.forEach(function (t) { t.classList.remove('active'); });
        this.classList.add('active');
        omState.source = this.dataset.source || 'kw';
        omState.page = 1;
        omState.boardPage = 1;
        omState.songListPage = 1;
        omState.currentSongList = null;
        omState.currentSubTag = null;
        var backEl = getEl('om-songlist-back');
        if (backEl) backEl.classList.remove('show');
        if (omState.mode === 'board') {
          // 切换平台：清空当前榜单与歌曲，重新拉取该平台的榜单列表
          omState.currentBoard = null;
          omState.boardAll = [];
          var resultsEl = getEl('om-results');
          if (resultsEl) resultsEl.innerHTML = '';
          var emptyEl = getEl('om-empty');
          if (emptyEl) emptyEl.classList.remove('show');
          var paginationEl = getEl('om-pagination');
          if (paginationEl) paginationEl.classList.remove('show');
          fetchBoards();
        } else if (omState.mode === 'songlist') {
          // 切换平台：清空歌单列表与详情，重新拉取该平台歌单
          var resultsEl2 = getEl('om-results');
          if (resultsEl2) resultsEl2.innerHTML = '';
          var emptyEl2 = getEl('om-empty');
          if (emptyEl2) emptyEl2.classList.remove('show');
          var paginationEl2 = getEl('om-pagination');
          if (paginationEl2) paginationEl2.classList.remove('show');
          // 重新拉分类（分类可能随平台变化）并重新拉当前分类歌单
          fetchTags();
          var tagId = omState.currentSubTag != null ? omState.currentSubTag : (omState.currentTag ? omState.currentTag.id : '');
          fetchSongLists(1, tagId);
        } else {
          if (omState.keyword) fetchResults();
        }
      });
    });

    // 模式切换：搜索 / 排行榜
    var modeTabs = document.querySelectorAll('.om-mode-tab');
    modeTabs.forEach(function (mt) {
      mt.addEventListener('click', function () {
        modeTabs.forEach(function (t) { t.classList.remove('active'); });
        this.classList.add('active');
        omState.mode = this.dataset.mode || 'search';
        var searchBar = getEl('om-search-bar');
        var boardsEl = getEl('om-boards');
        var resultsEl = getEl('om-results');
        var emptyEl = getEl('om-empty');
        var paginationEl = getEl('om-pagination');
        if (omState.mode === 'board') {
          if (searchBar) searchBar.style.display = 'none';
          if (boardsEl) { boardsEl.classList.add('show'); fetchBoards(); }
          // 进入排行榜：清空搜索结果区（点选榜单后再拉歌）
          if (resultsEl) resultsEl.innerHTML = '';
          if (emptyEl) emptyEl.classList.remove('show');
          if (paginationEl) paginationEl.classList.remove('show');
          var backEl0 = getEl('om-songlist-back');
          if (backEl0) backEl0.classList.remove('show');
        } else if (omState.mode === 'songlist') {
          if (searchBar) searchBar.style.display = 'none';
          if (boardsEl) { boardsEl.classList.add('show'); fetchTags(); }
          // 进入歌单：清空结果与详情，默认展示「官方最热」
          omState.currentSongList = null;
          omState.songLists = [];
          omState.songListDetail = [];
          omState.currentTag = null;
          omState.currentSubTag = null;
          omState.tagsView = 'root';
          if (resultsEl) resultsEl.innerHTML = '';
          if (emptyEl) { emptyEl.querySelector('.om-empty-text').textContent = '请选择分类'; emptyEl.classList.remove('show'); }
          if (paginationEl) paginationEl.classList.remove('show');
          var backEl1 = getEl('om-songlist-back');
          if (backEl1) backEl1.classList.remove('show');
          fetchSongLists(1, '');
        } else {
          if (searchBar) searchBar.style.display = '';
          if (boardsEl) boardsEl.classList.remove('show');
          // 回到搜索：清空榜单选中与歌曲
          omState.currentBoard = null;
          omState.boardAll = [];
          omState.boardPage = 1;
          var backEl2 = getEl('om-songlist-back');
          if (backEl2) backEl2.classList.remove('show');
        }
      });
    });

    // 已保存在线歌单管理
    var mgrBtn = getEl('om-manage-saved');
    if (mgrBtn) mgrBtn.addEventListener('click', openManageSaved);
    var mgrClose = getEl('om-manage-close');
    if (mgrClose) mgrClose.addEventListener('click', closeManageSaved);
    var mgrClear = getEl('om-manage-clear');
    if (mgrClear) mgrClear.addEventListener('click', function () {
      var e = getSavedEntry();
      if (e && e.songs.length) {
        if (confirm('确定要清空全部已保存的在线歌曲吗？此操作不可撤销。')) clearSavedPlaylist();
      } else { toast('没有可清空的歌曲'); }
    });
    var clrImg = getEl('om-clear-imgcache');
    if (clrImg) clrImg.addEventListener('click', clearImageCache);
    var mgrMask = getEl('om-manage-mask');
    if (mgrMask) mgrMask.addEventListener('click', function (e) { if (e.target === mgrMask) closeManageSaved(); });

    // 点击遮罩关闭
    var modal = getEl('online-music-modal');
    if (modal) {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) { closeModal(); hideTipDropdown(); }
      });
    }

    // 点击搜索栏外部关闭提示词
    document.addEventListener('click', function(e) {
      var dd = getEl('om-tip-dropdown');
      var wrap = getEl('om-search-input');
      if (dd && dd.classList.contains('show')) {
        if (!dd.contains(e.target) && e.target !== wrap) {
          hideTipDropdown();
        }
      }
    });

    // 窗口缩放 / 弹窗内容滚动时重新定位下拉（fixed 定位不随滚动容器移动，需手动跟随）
    window.addEventListener('resize', function () {
      var dd = getEl('om-tip-dropdown');
      if (dd && dd.classList.contains('show')) positionTipDropdown();
    });
    var modalBody = document.querySelector('#online-music-modal .modal-body');
    if (modalBody) {
      modalBody.addEventListener('scroll', function () {
        var dd = getEl('om-tip-dropdown');
        if (dd && dd.classList.contains('show')) positionTipDropdown();
      });
    }

    // ESC 关闭
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var m = getEl('online-music-modal');
        if (m && m.classList.contains('show')) closeModal();
      }
    });
  }

  // 页面加载完成后初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', omInit);
  } else {
omInit();
  }

  // 暴露平台中文名（供管理面板在线播放统计使用）
  window.OnlineSourceNames = SOURCE_NAMES;
