'use strict';
// 续：app-core.js 拆分（全局脚本，loader 在 app-core.js 之后加载，函数跨文件可见）
function ensureRawAudioForOnline() {
  ensureAudio();
  if (State.audio && State.audio._mpSourceCreated) {
    const old = State.audio;
    try { old.pause(); old.removeAttribute('src'); old.load(); } catch (e) {}
    const na = new Audio();
    na.preload = 'auto';
    let sv = 100;
    try { sv = parseInt(localStorage.getItem('mp_volume'), 10); if (isNaN(sv) || sv < 0 || sv > 100) sv = 100; } catch (e) {}
    na.volume = sv / 100;
    attachAudioListeners(na);
    State.audio = na;
  }
  return State.audio;
}

function ensureAudio() {
  if (State.audio) return;
  const a = new Audio();
  a.preload = 'auto';
  State.audio = a;
  // 初始化音量：从 localStorage 恢复上一次设置
  const volEl = $('#vol');
  if (volEl) {
    var savedVol = 100;
    try { savedVol = parseInt(localStorage.getItem('mp_volume'), 10); if (isNaN(savedVol) || savedVol < 0 || savedVol > 100) savedVol = 100; } catch (ex) {}
    volEl.value = savedVol;
    a.volume = savedVol / 100;
    volEl.style.setProperty('--vol-pct', savedVol + '%');
  }
  attachAudioListeners(a);

  // 后台标签切回前台时，浏览器会暂停 timeupdate 事件，导致进度条/歌词不更新。
  // 监听 visibilitychange，页面重新可见时立即强制同步一次完整 UI。
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      const a = curAudio();
      if (a && !a.paused) {
        onTimeUpdate();
        if (State.lyrics.length && a.currentTime >= 0) {
          updateLyric(a.currentTime);
        }
        if (State.player && State.player.onTime) State.player.onTime();
      }
      // 切回前台：若满足渲染条件，立刻拉起频谱渲染（后台播放不渲染，回到页面才渲染）
      if (State.spectrumEnabled && !isMobileDevice() && typeof spectrumKick === 'function') {
        spectrumKick();
      }
    }
  });

  // 后台播放时 timeupdate 会被浏览器降频甚至暂停，用 250ms 定时器兜底
  // 确保进度条和歌词在后台标签也能持续更新
  setInterval(function () {
    if (document.hidden) {
      const a = curAudio();
      if (a && !a.paused) {
        onTimeUpdate();
      }
    }
  }, 250);
  // 高潮段视频元数据就绪：立即对齐挂起的同步位置，但仅在 video.src 仍是目标 URL 时生效，
  // 避免前一段的元数据在后一段加载完成后错误地把播放位置拉回（多段多视频核心冲突修复）
  $('#bg-video').addEventListener('loadedmetadata', function () {
    if (this._pendingOffset != null && this._pendingSrc && this.src === this._pendingSrc) {
      try { this.currentTime = this._pendingOffset; } catch (e) {}
      this._pendingOffset = null;
      this._pendingSrc = null;
    }
  });
  // 高潮段视频自然播完（ended）：
  //   · 无论当前"段区间"是否已过（视频短于段 或 长于段续播 都一样）——都由 onChorusVideoEnded 统一收尾：
  //     清 video 透明度、恢复歌曲默认图片+循环背景（有 dissolve，不跳），避免下次高潮段结束叠加残留。
  $('#bg-video').addEventListener('ended', onChorusVideoEnded);
  // 视频播放出错（网络失败、格式不支持等）：回退到段内图片或默认背景，
  // 避免卡在黑屏或最后一帧不动，用户体验极差。
  $('#bg-video').addEventListener('error', function () {
    if (State.chorusVideoActive && !State.chorusVideoDone) {
      State.chorusVideoActive = false;
      fallbackChorusToImage();
    }
  });
}

// 计算"下一首"在本列表中的下标（随机模式按 shuffleOrder，其余按顺序循环）
// 抽成独立函数：预加载（下载密文）与预解码（解密+解码进内存）两条路径共用同一套判定，
// 避免两处逻辑漂移导致"预加载的是 A、预解码的是 B"。
function getNextLocalIndex() {
  if (!State.songs || State.songs.length <= 1) return -1;
  const current = State.index;
  let next = current;
  if (State.playMode === 'shuffle') {
    if (State.shuffleOrder && State.shuffleOrder.length > 0) {
      const curPos = State.shuffleIdx !== undefined ? State.shuffleIdx : 0;
      next = State.shuffleOrder[(curPos + 1) % State.shuffleOrder.length];
    } else {
      next = Math.floor(Math.random() * State.songs.length);
      if (next === current) next = (current + 1) % State.songs.length;
    }
  } else {
    next = (current + 1) % State.songs.length;
  }
  return (next >= 0 && next < State.songs.length) ? next : -1;
}

// 预加载下一首歌曲（下载加密数据存入 IndexedDB，播放时才解密）
function preloadNextSong() {
  if (!State.songs || State.songs.length <= 1) return;
  if (!window.AudioCache) return; // 需要加密缓存模块
  const next = getNextLocalIndex();
  if (next < 0) return;
  const nextSong = State.songs[next];
  if (!nextSong || !nextSong.id) return;
  const songId = nextSong.id;

  // 已缓存则跳过（内存 blob 缓存或 IndexedDB 加密缓存）
  if (State.blobCache && State.blobCache.has && State.blobCache.has(songId)) return;
  AudioCache.get(songId).then(function(cached) {
    if (cached) {
      // 密文已在 IndexedDB 里：顺带把它解密解码进内存，切到这首时直接秒开
      schedulePreDecodeNext(songId);
      return;
    }

    // 1. 取 token
    return API.post('api/stream_token.php', { id: songId, share_uuid: (State.sharePlaylistUuid || '') }).then(function(tk) {
      if (!tk || !tk.ok || !tk.token) return;
      const token = tk.token;
      const duration = tk.duration || nextSong.duration || 0;

      // 2. 下载加密数据（stream_get.php 返回 AES-CTR 加密流）
      return fetch('api/stream_get.php?tk=' + encodeURIComponent(token), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      }).then(function(r) {
        if (!r.ok) throw new Error('http_' + r.status);
        return r.arrayBuffer();
      }).then(function(encBuffer) {
        // 3. 加密数据 + token 存入 IndexedDB（播放时才解密）
        return AudioCache.set(songId, encBuffer, token, duration);
      });
    });
  }).catch(function() {});
}

// 预解码：把下一首的密文解密 + 解码成 AudioBuffer 放进内存 LRU，
// 使"下一首"的起播从「解密+整曲解码」降为「直接播放」。
// 三条硬约束：
//   ① 必须等当前歌已经播起来（onTimeUpdate 80% 处触发），不在起播阶段抢 CPU；
//   ② 只用 requestIdleCallback 在浏览器空闲时做，主线程忙就往后推；
//   ③ 只处理「密文已在 IndexedDB」的歌，绝不在这里发起网络下载（否则与预加载抢带宽）。
var _preDecodeBusy = false;
function schedulePreDecodeNext(songId) {
  if (!songId) return;
  if (State.preDecodeNext === false) return;         // 用户在设置里关掉了
  if (!window.AudioCache || !AudioCache.setDecoded) return;
  if (_preDecodeBusy) return;
  // 已有解码结果就无需再算
  if (AudioCache.getDecoded && AudioCache.getDecoded(songId)) return;
  var run = function () { doPreDecodeNext(songId); };
  if (window.requestIdleCallback) {
    window.requestIdleCallback(function (deadline) {
      // 空闲时间太少（<8ms）就放弃，避免卡住当前播放的 UI
      if (deadline && deadline.timeRemaining && deadline.timeRemaining() < 8) return;
      run();
    }, { timeout: 4000 });
  } else {
    setTimeout(run, 1200);
  }
}

async function doPreDecodeNext(songId) {
  if (_preDecodeBusy) return;
  _preDecodeBusy = true;
  try {
    var audioCtx = window._mpAudioCtx;
    if (!audioCtx) return;
    // 只读 IndexedDB，不触发任何网络请求
    var cached = await AudioCache.get(songId);
    if (!cached || !cached.data) return;
    // 期间可能已经切歌：这首歌变成当前播放曲目时由正常路径负责，别在这里抢
    if (State.songs[State.index] && State.songs[State.index].id === songId) return;
    var plain = (AudioCache.decryptParallel)
      ? await AudioCache.decryptParallel(cached.data, cached.token, 4)
      : await AudioCache.decrypt(cached.data, cached.token);
    // 解码前再查一次：已经切走或已经有人解好了就停
    if (AudioCache.getDecoded && AudioCache.getDecoded(songId)) return;
    var buf = await AudioCache.decode(plain, audioCtx);
    if (buf && AudioCache.setDecoded) AudioCache.setDecoded(songId, buf);
  } catch (e) {
    // 预解码失败完全静默：它只是优化，绝不能让失败影响正常播放
  } finally {
    _preDecodeBusy = false;
  }
}

async function playIndex(i) {
  if (i < 0 || i >= State.songs.length) return;
    // 切到本地歌曲时，退出在线播放模式
    State.onlinePlaying = false;
  // 在线临时歌单"仅使用在线歌曲时显示"，切回本地立即隐藏
  if (window.OnlineTempPlaylist) window.OnlineTempPlaylist.hide();
  // 播放限流检查（歌 + lrc 合并算一次；返回剩余额度用于居中提示）
  const pr = await API.post('api/play.php', { id: State.songs[i].id });
  if (pr.limited) {
    toast(pr.message || '今日额度已用尽');
    return;
  }
  if (pr.rate) {
    State.rate = pr.rate;
    showRateTipOnce(pr.rate);
  }
  // Service Worker 支持检测：现代浏览器均支持 SW，不支持则不播放
  if (!('serviceWorker' in navigator)) {
    showSWUnsupportedNotice();
    return;
  }

  ensureAudio();
  // 趁用户手势还在，提前恢复/创建 AudioContext，避免后续异步加载完成后
  // AudioContext 仍处于 suspended 导致首次自动播放无声。
  if (typeof ensureAudioGraph === 'function') {
    try { ensureAudioGraph(); } catch (e) {}
  }

  // ★ 关键：已经在播放这首歌且音频已就绪 → 完全不重置视频/音频/chorus，原样继续
  //   适用场景：
  //     - 列表里点同一首
  //     - UUID 自动跳转识别到当前正在听的歌
  //     - 自动循环回到同一首
  //   此时 src、currentTime、paused、chorusMarker、chorusVideo 等都已就位，
  //   重置会导致背景视频被擦除、播放位置归零、视觉跳变。
  if (i === State.index && State.player && State.player._ready) {
    // 列表 UI 高亮（active 状态）可能需要刷新
    renderPlaylist();
    const a = curAudio();
    if (a) {
      // 特殊情况：单曲循环（single_loop）模式下，音频 ended 后会调 playIndex(State.index)
      // 重置整条流水线会破坏背景视频/合唱的连续性，所以走「快进到 0 + 重新播放」
      if (a.ended || (isFinite(a.duration) && a.currentTime >= a.duration - 0.05)) {
        // 关键：只 seek + 重播，不重置视频/音频/chorus
        //   · 音频从头开始
        //   · 背景视频被 seeked 事件 → syncBgVideoTime 拉回 0 同步
        //   · chorusMarker 在 onTimeUpdate 重新判定（在 0..end 之外会重置）
        try {
          a.currentTime = 0;
          a.play().catch(() => {});
        } catch (e) {}
        if (typeof syncBgVideoPlay === 'function') syncBgVideoPlay();
        onTimeUpdate();
        return;
      }
      // 防御性：让背景视频跟随当前音频状态（避免上一拍被暂停/暂停时视频仍在播）
      if (!a.paused && typeof syncBgVideoPlay === 'function') {
        syncBgVideoPlay();
      }
      // 强制刷新一次进度条/歌词 UI（应对后台标签 timeupdate 被降频导致的滞后）
      if (isFinite(a.duration) && a.duration > 0) {
        onTimeUpdate();
      }
    }
    return;
  }

  State.index = i;
  const song = State.songs[i];
  if (typeof ListenTime !== "undefined") ListenTime.setCurrentSong(song.id);
  // 重置本地预加载守卫（每首新歌重新判定）；单曲循环不预加载下一首（会从头重播当前）
  State._preloadLocalIdx = -1;
  if (State.playMode !== 'single_loop') {
    // 播放初期先预加载一次（长歌曲可在播到一半前完成）；接近结束的兜底由 onTimeUpdate 触发
    setTimeout(function () {
      if (State._preloadLocalIdx !== State.index) { State._preloadLocalIdx = State.index; preloadNextSong(); }
    }, 500);
  }
  // 切歌时清除拖动标志位，避免上一首的拖动状态影响新歌的滑块同步
  State.seeking = false;
  State.chorusMarker = null;
  // 切歌：布局回到全局设置（清除上一首高潮段的位置覆盖）
  applyFsLayout();
  // 重置进度条（滑块值 + 已播放/缓冲渐变 + F11 迷你进度条），避免残留上一首进度
  resetSeekUI();
  renderPlaylist();
  // 信息
  $('#cover').src = imgSrc(song.cover_url || State.settings.default_cover || '');
  $('#np-title').textContent = song.title;
  $('#np-artist').textContent = song.artist || '未知艺人';
  // Media Session：切歌时推送歌曲元数据到系统
  updateMediaSessionMetadata();
  // 下载按钮：管理员/系统用户/歌曲上传者始终可下载；普通用户：allow_download=0 显示禁用
  const btnDl = $('#btn-download');
  if (btnDl) {
    if (State.onlinePlaying) {
      // 在线歌曲禁止下载：直接隐藏下载按钮
      btnDl.style.display = 'none';
    } else {
      btnDl.style.display = '';
      const isAdmin = !!(State.user && (State.user.is_admin || State.user.is_system));
      const isUploader = !!(State.user && song.is_uploader);
      const canDownload = isAdmin || isUploader || song.allow_download !== 0;
      btnDl.classList.toggle('dl-disabled', !canDownload);
      btnDl.title = canDownload ? '下载' : '该歌曲不允许下载';
      btnDl.innerHTML = SVG[canDownload ? 'download' : 'download_off'];
    }
  }
  // 背景：视频 / 图片互斥（音频播放前需确定布局）
  //   - 有任何视频（歌曲 bg_video_url 或管理员 default_bg_video）→ 不显示任何图片背景
  //   - 有歌曲 bg_url → 显示图片，不显示管理员默认图片
  //   - 都没有 → 显示管理员默认图片作为兜底
  const effectiveVideo = song.bg_video_url || State.settings.default_bg_video || '';
  const hasSongVideo = !!effectiveVideo;
  const hasSongImg = !!song.bg_url;
  // 有视频时 noFallback：图片层清空（视频独占画面），不抓必应壁纸
  const imgBgForThisSong = hasSongVideo ? '' : (hasSongImg ? song.bg_url : (State.settings.default_bg || ''));
  // 清理上一首的背景图 probe 缓存，必须在 setBg 之前清，否则 setBg 创建的新 probe 会被清掉
  if (State._bgProbeCache) State._bgProbeCache.clear();
  // 重置随机背景图probe和缓存键，允许新歌重新加载一张随机背景
  State._randomBgProbe = null;
  State._bgCacheKey = '__UNSET__';
  setBg(imgBgForThisSong, hasSongVideo ? { noFallback: true } : undefined);
  // 重置上一首可能残留的高潮段视频背景
  State.chorusVideoActive = false;
  State.chorusVideoMarker = null;
  State.chorusVideoDone = null;
  const bgVideo = $('#bg-video');
  if (bgVideo) { bgVideo.pause(); bgVideo.removeAttribute('src'); bgVideo.load(); bgVideo.style.opacity = '0'; bgVideo._pendingOffset = null; bgVideo._pendingSrc = null; }
  // 清理上一首的离屏预加载：释放每个 video 元素的 src 与缓冲，避免跨歌曲内存冲突
  Object.keys(State.preloadedVideos).forEach((u) => {
    const v = State.preloadedVideos[u];
    if (!v) return;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
  });
  State.preloadedVideos = {};
  // 释放所有已 blob 化的视频资源（防 IDM）
  releaseAllVideoBlobs();
  // 切歌：主动拆离上一首可能还在加载的循环背景视频进度监听（避免旧监听接管新视频）
  const bgVideoMain = $('#bg-video-main');
  if (bgVideoMain) detachVideoLoadProgress(bgVideoMain);
  // 歌曲背景视频（歌曲未设置时回退全局默认；无则清除上一首残留）
  setBgVideo(song.bg_video_url || State.settings.default_bg_video || '');
  // 歌词 + 合唱点
  loadLyrics(song.id);
  loadMarkers(song.id);
  // 流式播放
  startStream(song);
}

// 本地 blob 缓存（LRU，最多 8 首）：已解密音频存内存，同一首歌再次播放直接复用，
// 不重新请求/解密，节省带宽；超出上限淘汰最旧的并释放对应 blob URL
function cacheBlob(id, url) {
  if (State.blobCache.has(id)) {
    try { URL.revokeObjectURL(State.blobCache.get(id)); } catch (e) {}
    State.blobCache.delete(id);
  }
  State.blobCache.set(id, url);
  while (State.blobCache.size > 8) {
    const [oldId, oldUrl] = State.blobCache.entries().next().value;
    State.blobCache.delete(oldId);
    try { URL.revokeObjectURL(oldUrl); } catch (e) {}
  }
  return true; // 告知 StreamPlayer 该 blob 已被缓存，destroy 时不要释放
}

// 切歌 / 加载新歌：把进度条相关 UI 全部归零。
// 关键：已播放填充是写在 CSS 变量 --pct 上的渐变，只重置 input.value 不会清掉填充色，
// 会残留上一首的进度（加载期间 onTimeUpdate 因时长未知提前 return，也不会去覆盖它）。
function resetSeekUI() {
  const sk = $('#seek');
  if (sk) {
    sk.value = 0;
    sk.style.setProperty('--pct', '0%');
    sk.style.setProperty('--buf', '0%');
  }
  const cur = $('#cur'); if (cur) cur.textContent = '0:00';
  const dur = $('#dur'); if (dur) dur.textContent = '...';
  // F11 迷你进度条（填充 / 倒三角 / 时间）
  const fill = $('#fs-fill'); if (fill) fill.style.width = '0%';
  const arrow = $('#fs-arrow'); if (arrow) arrow.style.left = '0%';
  const ftime = $('#fs-time'); if (ftime) ftime.textContent = '0:00 / 0:00';
  document.documentElement.style.removeProperty('--fs-seek-color');
}

// ============ Media Session API：向系统推送歌曲信息 ============
// 支持系统：Windows（系统媒体控制器）、macOS（Now Playing）、iOS（控制中心）、
//   Linux（桌面环境媒体控制）、Android（通知栏媒体控制）、鸿蒙NEXT（控制中心媒体）
// 浏览器不支持时静默跳过，不影响播放
function updateMediaSessionMetadata() {
  if (!('mediaSession' in navigator)) return;
  if (State.index < 0 || !State.songs[State.index]) return;
  const song = State.songs[State.index];
  const artwork = [];
  const cover = imgSrc(song.cover_url || State.settings.default_cover || '');
  if (cover) {
    const abs = cover.startsWith('http') ? cover : new URL(cover, location.href).href;
    artwork.push({ src: abs, sizes: '512x512', type: 'image/jpeg' });
  }
  const metadata = new MediaMetadata({
    title: song.title || '',
    artist: song.artist || '未知艺人',
    album: song.album || '',
    artwork: artwork,
  });
  navigator.mediaSession.metadata = metadata;
}

function updateMediaSessionPlaybackState() {
  if (!('mediaSession' in navigator)) return;
  const a = curAudio();
  if (!a) return;
  navigator.mediaSession.playbackState = a.paused ? 'paused' : 'playing';
}

function updateMediaSessionPositionState() {
  if (!('mediaSession' in navigator)) return;
  if (typeof navigator.mediaSession.setPositionState !== 'function') return;
  const a = curAudio();
  if (!a) return;
  const songDur = (State.songs.length > State.index && State.songs[State.index])
    ? (parseFloat(State.songs[State.index].duration) || 0) : 0;
  const dur = (a.duration && isFinite(a.duration) && a.duration > 0)
    ? a.duration : (songDur > 0 ? songDur : 0);
  if (!dur || !isFinite(a.currentTime) || a.currentTime < 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: dur,
      position: Math.min(a.currentTime, dur),
      playbackRate: a.playbackRate || 1,
    });
  } catch (e) {}
}

function updateMediaSessionLyric() {
  if (!('mediaSession' in navigator)) return;
  if (!navigator.mediaSession.metadata) return;
  const a = curAudio();
  if (!a) return;
  let curText = '';
  if (State.lyrics && State.lyrics.length) {
    let idx = -1;
    for (let i = 0; i < State.lyrics.length; i++) {
      if (State.lyrics[i].t <= a.currentTime + 0.2) idx = i; else break;
    }
    if (idx >= 0) curText = State.lyrics[idx].text || '';
  }
  // 将当前歌词写入 title 后缀（部分系统会在通知/控制中心显示）
  // album 保留专辑名（没有则为空），artist 保留歌手
  const song = State.songs[State.index];
  if (!song) return;
  const baseTitle = song.title || '';
  const displayTitle = curText ? baseTitle + ' - ' + curText : baseTitle;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: displayTitle,
      artist: song.artist || '未知艺人',
      album: song.album || '',
      artwork: navigator.mediaSession.metadata.artwork || [],
    });
  } catch (e) {}
}

function setupMediaSessionActionHandlers() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler('play', () => {
      const a = curAudio(); if (a) a.play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler('pause', () => {
      const a = curAudio(); if (a) a.pause();
    });
    navigator.mediaSession.setActionHandler('previoustrack', () => {
      const prev = getPrevIndex(); if (prev >= 0) playIndex(prev);
    });
    navigator.mediaSession.setActionHandler('nexttrack', () => {
      const next = getNextIndex(); if (next >= 0) playIndex(next);
    });
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      const a = curAudio(); if (a && details.seekTime != null) {
        State.seeking = true;
        a.currentTime = details.seekTime;
      }
    });
  } catch (e) {}
}

function startStream(song) {
  const a = State.audio;
  // 销毁旧 player 并彻底重置 audio 元素，避免上一首的加载事件/错误状态干扰新歌
  if (State.player && State.player.destroy) State.player.destroy();
  State.player = null;
  // 暂停并清除旧 src，重置 audio 到干净状态
  try { a.pause(); } catch (e) {}
  try { a.removeAttribute('src'); } catch (e) {}
  try { a.load(); } catch (e) {}
  // 恢复保存的音量设置（确保每首歌都使用用户设定的音量）
  try {
    var sv = parseInt(localStorage.getItem('mp_volume'), 10);
    if (!isNaN(sv) && sv >= 0 && sv <= 100) a.volume = sv / 100;
  } catch (e) {}
  // 新歌开始：重置「已播过」标志，让 syncBgVideoPlay 知道这歌还没真正播过，
  // 避免上一首 _hasPlayed=true 导致这歌加载完视频就出现在画面上
  a._hasPlayed = false;
  // 重新计算缓冲模式（设置可能已变更）
  applyBufferMode();
  const isWeak = (State.bufferMode === 'weak');
  // 加载状态：进度条全部归零（含 --pct 填充渐变，否则会残留上一首进度）
  resetSeekUI();
  // 清掉上一首可能残留的"正在加载本地数据"提示
  setLoadingHint(false);
  const opts = {
    url: 'api/stream.php',           // POST 请求体携带 id+token，URL 上无参数
    id: song.id,
    uuid: song.uuid || '',
    shareUuid: State.sharePlaylistUuid || '',
    duration: song.duration || 0,
    cacheEnabled: State.settings ? (State.settings._cache_local !== false) : true,
    // 弱网分片模式：按 bufferChunk 切片流式下载（auto = 先测速自动选）
    segmented: isWeak,
    chunkSize: isWeak ? State.bufferChunk : 'auto',
    // 10s 看门狗：普通模式小文件仍未就绪 → 当首歌临时切分片，不改变用户设置
    onweak: (chunk) => {
      State.weakAssets = true;
      State.weakVideoAllowed = false;
      State._songWeakFallback = true;
      // 弱网默认仅图片背景：清掉可能已在播放的歌曲循环背景视频
      if (typeof setBgVideo === 'function') setBgVideo('');
      toast('当前网络较慢，已为这首歌临时切换到分片模式（分片：' + chunkLabel(chunk) + '）');
    },
    onprobe: (chunk) => { State.usedChunk = chunk; toast('弱网分片模式已启用（分片：' + chunkLabel(chunk) + '）'); },
    // 从 IndexedDB 本地缓存取回 + 解密 + 解码期间：进度条下方提示"正在加载本地数据"
    oncache: (active, text) => setLoadingHint(active, text),
    onerror: (e) => { setLoadingHint(false); var msg = (e && e.message) ? e.message : (e && e.code) ? e.code : '未知错误'; toast('音频加载失败：' + msg); },
    onready: () => {
      setLoadingHint(false);
      // 仅清除本地数据提示，不清除可能仍在进行的视频加载提示，避免"正在加载视频"反复横跳
      ['#load-hint', '#fs-load-hint'].forEach(function (sel) {
        const el = document.querySelector(sel);
        if (!el) return;
        if (el.textContent.indexOf('正在加载视频') !== 0) {
          el.classList.remove('show');
        }
      });
      const seek = $('#seek');
      // 不再把 --buf 重置为 0%，避免把已经加载完成的缓冲进度（100%）瞬间抹掉。
      // onready 时 StreamPlayer 可能已替换 audio 为 BufferSourcePlayer
      // 使用 curAudio() 获取实际播放对象
      const pAudio = curAudio();
      // 对实际播放对象恢复保存的音量（覆盖 BufferSourcePlayer 场景）
      try {
        var sv = parseInt(localStorage.getItem('mp_volume'), 10);
        if (!isNaN(sv) && sv >= 0 && sv <= 100 && typeof pAudio.volume !== 'undefined') {
          pAudio.volume = sv / 100;
        }
      } catch (e) {}
      const tryPlay = () => {
        const p = pAudio.play();
        if (p && p.catch) {
          p.then(() => {
            $('#btn-play').innerHTML = SVG.pause;
          }).catch(() => {
            $('#btn-play').innerHTML = SVG.play;
            if (State.deepAutoplay) toast('已为你定位到该歌曲，点击播放按钮开始');
          });
        }
      };
      // 启用了视频背景：必须等视频加载完成才能播放，视频就绪前不可播放（不降级为图片）。
      // 未启用视频背景（无视频 URL 或用户关闭视频）：直接播放，无需等待视频。
      const waitForBgVideoThenPlay = () => {
        const v = $('#bg-video-main');
        const videoUrl = State.currentBgVideo;
        // 没有启用视频背景：直接播放
        if (!videoUrl || !v) {
          tryPlay();
          return;
        }
        // 视频已就绪（HAVE_CURRENT_DATA 及以上）：音画同步启动
        if (v.readyState >= 2) {
          tryPlay();
          return;
        }
        // 启用了视频背景但还没就绪：必须等待，不降级、不超时跳过
        // 由于 blob URL 加载极快，loadeddata/canplay 事件可能在监听器挂上之前就发过了，
        // 因此用 100ms 轮询兜底，确保只要 readyState>=2 就能立刻推进。
        let resolved = false;
        let pollTimer = null;
        let timeout = null;
        const cleanup = () => {
          v.removeEventListener('loadeddata', onReady);
          v.removeEventListener('canplay', onReady);
          v.removeEventListener('error', onErr);
          if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
          if (timeout) { clearTimeout(timeout); timeout = null; }
        };
        const onReady = () => {
          if (resolved) return;
          resolved = true;
          cleanup();
          tryPlay();
        };
        const onErr = () => {
          if (resolved) return;
          resolved = true;
          cleanup();
          // 启用视频背景：视频加载失败也不降级为图片、不播放音频，明确提示用户
          toast('视频背景加载失败，无法播放');
        };
        v.addEventListener('loadeddata', onReady);
        v.addEventListener('canplay', onReady);
        v.addEventListener('error', onErr);
        pollTimer = setInterval(() => {
          if (resolved) return;
          if (v.readyState >= 2) onReady();
        }, 100);
        // 8 秒超时兜底：网络下载 100% 后若 video 仍无法解码到可播放状态，
        // 不再无限卡死，明确提示失败并停止播放音频。
        timeout = setTimeout(() => {
          if (resolved) return;
          if (v.readyState >= 2) {
            onReady();
            return;
          }
          onErr();
        }, 8000);
      };
      const waitLoaded = () => {
        // 只要有数据（readyState >= 2）就立即起播，不等 canplaythrough / 整首缓冲完
        if (pAudio.readyState >= 2) {
          waitForBgVideoThenPlay();
          return;
        }
        let tm = null;
        const handler = () => {
          pAudio.removeEventListener('loadeddata', handler);
          pAudio.removeEventListener('canplay', handler);
          if (tm) clearTimeout(tm);
          waitForBgVideoThenPlay();
        };
        // 兜底：3 秒后无论如何尝试播放（在线音频可能迟迟不派发 loadeddata）
        tm = setTimeout(handler, 3000);
        pAudio.addEventListener('loadeddata', handler);
        pAudio.addEventListener('canplay', handler);
      };
      if (pAudio.readyState >= 2) { waitForBgVideoThenPlay(); } else { waitLoaded(); }
    },
    onrate: () => toast('今日获取次数已用尽，请登录或明日再试'),
    onprogress: (p) => {
      // 流式播放/缓存加载：更新进度条缓冲部分（全屏和非全屏都显示）
      const seek = $('#seek');
      if (seek) seek.style.setProperty('--buf', Math.min(100, p * 100) + '%');
      // 缓存加载阶段（p < 1 且未就绪）在进度条下方显示百分比
      if (p > 0 && p < 1) {
        // 视频背景加载中的提示优先级更高：音频自己的"加载进度"不抢占它，
        // 否则两条进度文案会来回覆盖，用户看到的是闪来闪去的乱码。
        if (typeof activeVideoLoadCount === 'function' && activeVideoLoadCount() > 0) return;
        ['#load-hint', '#fs-load-hint'].forEach(function (sel) {
          const el = document.querySelector(sel);
          if (!el) return;
          const tip = '加载进度：' + Math.floor(p * 100) + '%';
          if (el.textContent !== tip) el.textContent = tip;
          el.classList.add('show');
        });
      } else if (p >= 1) {
        // 音频加载完成，但「视频背景可能仍在加载」。
        // 关键：这里绝不能无条件 remove('show')——那会把正在显示的视频加载进度一起抹掉，
        // 造成"视频还没好、提示先消失、画面静止不动"的假死观感。
        if (typeof activeVideoLoadCount === 'function' && activeVideoLoadCount() > 0) return;
        ['#load-hint', '#fs-load-hint'].forEach(function (sel) {
          const el = document.querySelector(sel);
          if (!el) return;
          // 只清理音频自己的提示；视频提示（正在加载视频：xx%）由 attachVideoLoadProgress 负责关
          if (el.textContent.indexOf('正在加载视频') === 0) return;
          el.classList.remove('show');
        });
      }
    },
  };
  const cached = State.blobCache.get(song.id);
  if (cached) {
    // 命中本地缓存：复用已解密音频，零网络请求（切回/重播同一首歌不再重新获取）
    State.blobCache.delete(song.id);
    State.blobCache.set(song.id, cached); // 刷新 LRU 顺序
    opts.preloadedUrl = cached;
  } else {
    opts.onblob = cacheBlob; // 取流完成后存入本地缓存
  }
  State.player = new StreamPlayer(a, opts);
  State.player.start();
}

function onTimeUpdate() {
  const a = curAudio();
  // 流式模式下 duration 可能暂时为 Infinity 或 0
  // 使用歌曲数据中的 duration 作为后备，确保进度条和歌词仍能正常显示
  const songDur = (State.songs.length > State.index && State.songs[State.index])
    ? (parseFloat(State.songs[State.index].duration) || 0) : 0;
  const effDur = (a.duration && isFinite(a.duration) && a.duration > 0)
    ? a.duration : (songDur > 0 ? songDur : 0);

  if (!effDur) {
    // duration 完全未知，仅更新歌词和高潮段
    if (a.currentTime >= 0) {
      updateChorus(a.currentTime);
      updateLyric(a.currentTime);
      applyFsLayout();   // 高潮段切换时套用该段的歌词/进度条位置覆盖
      $('#cur').textContent = fmtTime(a.currentTime);
    }
    return;
  }
  // 兜底：播放器未及时触发 durationchange/loadedmetadata 时，用歌曲数据把 #dur 填上
  const durEl = $('#dur');
  if (durEl && songDur > 0 && (!durEl.textContent || durEl.textContent === '...' || durEl.textContent === '0:00')) {
    durEl.textContent = fmtTime(songDur);
  }

  // 用户正在拖动进度条时，不要把滑块拉回当前播放位置，避免与拖动"打架"
  if (!State.seeking) {
    const pct = (a.currentTime / effDur) * 100;
    const seek = $('#seek');
    seek.value = pct;
    seek.style.setProperty('--pct', pct + '%');
    if (!document.body.classList.contains('fs-clean')) {
      // 计算所有已缓冲区间的总时长，避免 MSE 回收旧 buffer 时末尾点回跳导致缓冲条「反复横跳」。
      let bufTotal = 0;
      try {
        if (a.buffered && a.buffered.length > 0) {
          for (let bi = 0; bi < a.buffered.length; bi++) {
            bufTotal += Math.max(0, a.buffered.end(bi) - a.buffered.start(bi));
          }
        }
      } catch (e) {}
      if (bufTotal > 0) {
        const bufPct = Math.min(100, (bufTotal / effDur) * 100);
        seek.style.setProperty('--buf', bufPct + '%');
      }
    }
    $('#cur').textContent = fmtTime(a.currentTime);
    if (document.body.classList.contains('fs-clean')) {
      $('#fs-fill').style.width = pct + '%';
      $('#fs-arrow').style.left = pct + '%';
      $('#fs-time').textContent = fmtTime(a.currentTime) + ' / ' + fmtTime(effDur);
      const c = currentSeekColor(a.currentTime);
      document.documentElement.style.setProperty('--fs-seek-color', c);
    }
  }
  $('#dur').textContent = fmtTime(effDur);
  updateLyric(a.currentTime);
  updateChorus(a.currentTime);
  applyFsLayout();   // 高潮段切换时套用该段的歌词/进度条位置覆盖
  updateUiBoxes(a.currentTime);
  if (State.player) State.player.onTime();
  // 软同步背景视频 currentTime（避免 v 与 a 因 buffer/loop 漂移）
  syncBgVideoTime();
  // Media Session：推送进度状态和当前歌词
  updateMediaSessionPositionState();

  // 播放接近结束（>=80%）：提前预加载下一首，让随机/列表模式切换更顺滑；单曲循环不预加载
  try {
    const _ratio = a.currentTime / effDur;
    if (_ratio >= 0.8 && State.playMode !== 'single_loop') {
      if (State.onlinePlaying) {
        const otp = window.OnlineTempPlaylist;
        if (otp && typeof otp.preloadNext === 'function') otp.preloadNext();
      } else if (State._preloadLocalIdx !== State.index) {
        State._preloadLocalIdx = State.index;
        preloadNextSong();
        // 密文已就位的下一首顺带预解码（解密+解码进内存），切歌时直接秒开
        const _nIdx = getNextLocalIndex();
        const _nSong = _nIdx >= 0 ? State.songs[_nIdx] : null;
        if (_nSong && _nSong.id && window.AudioCache && AudioCache.getDecoded) {
          if (!AudioCache.getDecoded(_nSong.id)) schedulePreDecodeNext(_nSong.id);
        }
      }
    }
  } catch (e) {}
  updateMediaSessionLyric();
}
function onEnded() {
  // 在线播放结束：优先走在线逻辑（自动续播下一首；无下一首才停在结束状态）
  // 注意：在线临时歌单（搜索/点播模式）原实现直接 a.pause() 不续播，导致自然结束后停住；
  // 这里统一调用 playNext()（内部已同时处理榜单顺序续播与临时歌单续播），与下一首按钮保持一致。
  if (State.onlinePlaying) {
    // 单曲循环：从头重播当前在线歌曲（不重新获取歌词）
    if (State.playMode === 'single_loop') {
      const otp = window.OnlineTempPlaylist;
      if (otp && typeof otp.replayCurrent === 'function') otp.replayCurrent();
      return;
    }
    const otp = window.OnlineTempPlaylist;
    let continued = false;
    if (otp && typeof otp.playNext === 'function') {
      continued = otp.playNext();
    }
    if (!continued) {
      // 没有可续播的下一首（单曲 / 临时歌单已到末尾）：保持暂停在结束状态
      const a = curAudio();
      if (a) a.pause();
    }
    return;
  }
  if (State.playMode === "list_play" && State.index >= State.songs.length - 1) {
    const a = curAudio();
    if (a) a.pause(); return;
  }
  const next = getNextIndex();
  if (next >= 0) playIndex(next);
}

// ============ 歌词 ============
function parseLrc(text) {
  const lines = [];
  const re = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
  text.split('\n').forEach((line) => {
    const tags = [];
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(line))) {
      const t = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
      tags.push(t);
    }
    const content = line.replace(/\[\d+:\d+(?:\.\d+)?\]/g, '').trim();
    tags.forEach((t) => lines.push({ t, text: content }));
  });
  lines.sort((a, b) => a.t - b.t);
  return lines;
}

// ============ 逐字歌词（实验性功能） ============
// 数据来源优先级：
//   方式二（优先）：歌词接口返回的 lxlyric 字段（lx 逐字格式）；
//     为空时网易云源向 vkeys API 补拉 yrc、QQ 源补拉 QRC（浏览器直连，服务器不经手）。
//   方式一（兜底）：按前后两句歌词的时间差平均切分给每个字/词。
// 歌词行数据结构扩展：State.lyrics[i].words = [{ w, t0, t1 }]（绝对秒），translated 为翻译文本。

// LX 逐字格式解析：[mm:ss.xx]<0,260>你<260,320>应...（词内时间为毫秒、相对行首）
// 兼容真实换行与字面 "\n" 转义
// 空格处理：LX 的空格一般跟在词尾（"word "）或作为独立 token（" "），都原样保留；
//           若第三方返回的 token 完全不带空格，则由渲染层的 restoreWordSpaces 兜底补齐。
function parseLxLyric(text) {
  if (!text) return [];
  const out = [];
  const lines = String(text).replace(/\\n/g, '\n').split('\n');
  const lineRe = /\[(\d+):(\d+(?:\.\d+)?)\]/;
  const wordRe = /<(\d+),(\d+)>([^<]*)/g;
  for (const raw of lines) {
    const lm = raw.match(lineRe);
    if (!lm) continue;
    const t = parseInt(lm[1], 10) * 60 + parseFloat(lm[2]);
    const words = [];
    let m;
    wordRe.lastIndex = 0;
    while ((m = wordRe.exec(raw))) {
      // 不换行空格统一成普通空格；空白 token（含纯空格）必须保留，否则丢空格
      const w = String(m[3] || '').replace(/\u00a0/g, ' ');
      if (!w) continue;
      const t0 = t + parseInt(m[1], 10) / 1000;
      const t1 = t0 + parseInt(m[2], 10) / 1000;
      // 空白 token 没有可感知时长，直接并入前一个词的尾部（保持"词+空格"一起高亮）
      if (/^\s+$/.test(w) && words.length) {
        words[words.length - 1].w += ' ';
        words[words.length - 1].t1 = t1;
        continue;
      }
      words.push({ w, t0, t1 });
    }
    if (words.length) out.push({ t, words });
  }
  return out;
}

// YRC/QRC 逐字格式解析（双格式兼容，字段均在 vkeys 返回的 data.yrc 下）：
//   网易云：[start,dur](start,dur,0)字(start,dur,0)字...（时间在前、文本在后，毫秒绝对值，词内常带空格）
//   QQ 音乐：[start,dur]字(start,dur)字(start,dur)...（文本在前、时间在后，两段式；空白单独成 token）
function parseYrcLyric(text) {
  if (!text) return [];
  const out = [];
  const lines = String(text).replace(/\\n/g, '\n').split('\n');
  const headRe = /^\[(\d+),(\d+)\]/;
  for (const raw of lines) {
    const hm = raw.match(headRe);
    if (!hm) continue;
    const t = parseInt(hm[1], 10) / 1000;
    const dur = parseInt(hm[2], 10) / 1000;
    const body = raw.replace(headRe, '');
    const words = [];
    if (/\(\d+,\d+,\d+\)/.test(body)) {
      // 网易云格式：(start,dur,0)字 —— 文本跟在时间后面
      const wordRe = /\((\d+),(\d+),\d+\)([^(]*)/g;
      let m;
      while ((m = wordRe.exec(body))) {
        const w = m[3];
        if (!w) continue;
        const t0 = parseInt(m[1], 10) / 1000;
        words.push({ w, t0, t1: t0 + parseInt(m[2], 10) / 1000 });
      }
    } else {
      // QQ 格式：字(start,dur) —— 文本在时间前面；相邻时间之间的文本即该 token 的词
      const tmRe = /\((\d+),(\d+)\)/g;
      let m, lastEnd = 0;
      while ((m = tmRe.exec(body))) {
        const w = body.slice(lastEnd, m.index);
        lastEnd = tmRe.lastIndex;
        if (!w) {
          // 空 token = 词间空格（部分接口不给空格字符）：并入前一个词尾，绝不丢弃
          if (words.length) words[words.length - 1].w += ' ';
          continue;
        }
        const t0 = parseInt(m[1], 10) / 1000;
        words.push({ w, t0, t1: t0 + parseInt(m[2], 10) / 1000 });
      }
      // 末尾没带时间的残余文本并入最后一个词
      const tail = body.slice(lastEnd);
      if (tail && words.length) words[words.length - 1].w += tail;
    }
    // 元数据行（如"作词: ..."）无逐字 token：整行按头部时长作为一个词
    if (!words.length) {
      const content = body.trim();
      if (content) words.push({ w: content, t0: t, t1: t + dur });
    }
    if (words.length) out.push({ t, words });
  }
  return out;
}

// 句内切词：按字切分，连续空白合并为一个空格 token（英文单词保持逐字，简单可靠）
function tokenizeLine(text) {
  const chars = Array.from(String(text || ''));
  const tokens = [];
  let spaceBuf = '';
  for (const ch of chars) {
    if (/\s/.test(ch)) { spaceBuf += ch; continue; }
    if (spaceBuf) { tokens.push(spaceBuf); spaceBuf = ''; }
    tokens.push(ch);
  }
  if (spaceBuf) tokens.push(spaceBuf);
  return tokens;
}

// 方式一（兜底）：无逐字数据的歌词行，按前后两句时间差平均切分给每个字/词
function applyAvgWordSplitAll(lyrics) {
  if (!lyrics || !lyrics.length) return 0;
  let count = 0;
  for (let i = 0; i < lyrics.length; i++) {
    const line = lyrics[i];
    if (line.words && line.words.length) continue;
    const tokens = tokenizeLine(line.text);
    if (!tokens.length) continue;
    let dur;
    if (i + 1 < lyrics.length) {
      dur = Math.max(0.5, lyrics[i + 1].t - line.t);
    } else {
      // 最后一句：按文本长度估算（每字约 0.28s），限制在 2-6s
      dur = Math.max(2, Math.min(6, tokens.length * 0.28));
    }
    const per = dur / tokens.length;
    line.words = tokens.map((w, k) => ({ w, t0: line.t + k * per, t1: line.t + (k + 1) * per }));
    count++;
  }
  return count;
}

// 逐字词 token 缺失空格时（部分接口的词 token 不带空白，或只有部分词带），按原文 text 对齐恢复：
// 1) 去空白后与原文一致（或仅撇号/全半角标点差异）→ 按原文逐字符对齐恢复空格。
//    注意：比对与消耗都按「非空白字符」计——即使部分 token 已带空格也能安全重排，不会错位；
// 2) 无法对齐且整行以拉丁字母为主 → 按词边界启发式补空格（中文行绝不动）。
function restoreWordSpaces(words, text) {
  if (!words || !words.length || !text) return words;
  const src = String(text);
  if (!/\s/.test(src)) return words;                      // 原文本无空格（纯中文等）
  const stripAll = (s) => String(s).replace(/\s+/g, '');
  const norm = (s) => stripAll(s)
    .replace(/['\u2019\u2018\u02DB`]/g, "'")
    .replace(/[！？，：；（）]/g, (c) => ({ '！': '!', '？': '?', '，': ',', '：': ':', '；': ';', '（': '(', '）': ')' }[c]));
  const joined = words.map((w) => w.w).join('');
  const canAlign = norm(joined) === norm(src);            // norm 内部先去全部空白，天然兼容「部分词带空格」
  if (canAlign) {
    // 按原文逐字符消耗：每个词吃掉自己应有的非空白字符数，原文中的空白归还到词尾
    const out = [];
    let p = 0;
    for (let i = 0; i < words.length; i++) {
      const need = stripAll(words[i].w).length;
      if (need === 0) {
        // 纯空白 token：并入前一个词尾（行首的空白丢弃）
        if (out.length) out[out.length - 1].w += ' ';
        continue;
      }
      let w = '';
      while (p < src.length && w.length < need) {
        const ch = src[p++];
        if (!/\s/.test(ch)) w += ch;
      }
      let tail = '';
      while (p < src.length && /\s/.test(src[p])) tail += src[p++];
      if (i < words.length - 1 && tail) w += tail;
      out.push({ w, t0: words[i].t0, t1: words[i].t1 });
    }
    return out;
  }
  // 兜底：仅拉丁字母为主的行按边界启发式补空格（中日文行一律不处理）
  const all = joined;
  const latinN = (all.match(/[A-Za-z0-9]/g) || []).length;
  const cjkN = (all.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  if (latinN <= cjkN) return words;
  const CLOSE = ',.;:!?…、，。！？：；）)》》”’%】';
  const OPEN = '([{（《“‘【';
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const cur = { w: words[i].w, t0: words[i].t0, t1: words[i].t1 };
    if (i > 0) {
      const prevW = out[out.length - 1].w;
      const p = prevW.slice(-1), n = cur.w.slice(0, 1);
      if (!/\s$/.test(prevW) && !/^\s/.test(cur.w)
        && CLOSE.indexOf(n) === -1 && OPEN.indexOf(p) === -1
        && (/[A-Za-z0-9]/.test(p) || /[A-Za-z0-9]/.test(n))) {
        out[out.length - 1] = { w: prevW + ' ', t0: out[out.length - 1].t0, t1: out[out.length - 1].t1 };
      }
    }
    out.push(cur);
  }
  return out;
}

// 英文等「以词为单位」的逐字数据二次切片：把单词切成字母，时间在词内按字母数均分。
// 适用范围：词核全为拉丁字符（含撇号/连字符）且长度 >= 2；中文/单字/纯空白 token 一律不动。
// 词首/词尾空白保留（尾空白挂在最后一个字母后面），保证空格显示与词一起点亮。
function explodeLatinWords(words) {
  if (!words || !words.length) return words;
  const LATIN = /^[A-Za-z0-9'\u2019\-]+$/;
  const out = [];
  for (const wd of words) {
    const m = String(wd.w).match(/^(\s*)(\S*)(\s*)$/);
    if (!m) { out.push(wd); continue; }
    const lead = m[1], core = m[2], trail = m[3];
    const chars = Array.from(core);
    if (!core || !LATIN.test(core) || chars.length < 2) { out.push(wd); continue; }
    const span = Math.max(0, wd.t1 - wd.t0);
    const per = span / chars.length;
    for (let k = 0; k < chars.length; k++) {
      out.push({
        w: (k === 0 ? lead : '') + chars[k] + (k === chars.length - 1 ? trail : ''),
        t0: wd.t0 + k * per,
        t1: wd.t0 + (k + 1) * per
      });
    }
  }
  return out;
}

// 合并独立空白 token：.lyric-line 是 flex 布局，每个 span 是独立 flex item，
// <span> </span> 内的空格在自身行盒里既是行首又是行尾，会被空白折叠完全移除（零宽），
// 导致 DOM 里有空格 span 却渲染不出来。因此空格必须挂在词上，绝不允许独立空格 span。
function mergeSpaceTokens(words) {
  if (!words || !words.length) return words;
  const out = [];
  let leadBuf = '';   // 行首空白（并入第一个词头）
  for (const wd of words) {
    if (/^\s+$/.test(String(wd.w))) {
      if (out.length) {
        if (!/\s$/.test(out[out.length - 1].w)) {
          out[out.length - 1] = { w: out[out.length - 1].w + ' ', t0: out[out.length - 1].t0, t1: out[out.length - 1].t1 };
        }
        // 前词尾已是空白则不再重复加
      } else {
        leadBuf = ' ';   // 行首空白：挂到下一个词头
      }
      continue;
    }
    const cur = { w: leadBuf + wd.w, t0: wd.t0, t1: wd.t1 };
    leadBuf = '';
    out.push(cur);
  }
  return out;
}

// 逐字渲染统一预处理：补空格 → 合并独立空格 token → 英文词内切字母（中文按字数据不受影响）
function prepareWordTokens(line) {
  if (!line) return [];
  let words = restoreWordSpaces(line.words || [], line.text || '');
  words = mergeSpaceTokens(words);
  words = explodeLatinWords(words);
  // 切字母后再兜底合并一次（理论上不会产生独立空格，防御性处理）
  words = mergeSpaceTokens(words);
  return words;
}

// 把解析出的逐字行按时间（0.4s 容差）合并进 State.lyrics；返回是否至少合并了一行
function mergeWordLyrics(parsed) {
  if (!parsed || !parsed.length || !State.lyrics.length) return false;
  let matched = 0;
  for (const pl of parsed) {
    if (!pl.words || !pl.words.length) continue;
    let best = -1, bestDiff = 0.4;
    for (let i = 0; i < State.lyrics.length; i++) {
      const d = Math.abs(State.lyrics[i].t - pl.t);
      if (d < bestDiff) { bestDiff = d; best = i; }
    }
    if (best >= 0) {
      // 词 token 缺空格时按原文恢复（英文歌词逐字高亮需要）
      State.lyrics[best].words = restoreWordSpaces(pl.words, State.lyrics[best].text);
      matched++;
    }
  }
  return matched > 0;
}

// 浏览器直连 vkeys API 补拉逐字歌词。
// QQ 源优先用 qrc 专用接口（data.qrc，三段式 (start,dur,0)词，词间自带空格，实测最完整），
// 为空再回退 lyric 接口（data.yrc，两段式 词(start,dur)）；网易云用 lyric 接口的 data.yrc。
// 服务器无外网不经手；失败（CORS/超时/无数据）返回空串，由调用方回退方式一。
async function fetchVkeysWordLyric(songmid, source) {
  var urls;
  if (source === 'tx') {
    urls = [
      'https://api.vkeys.cn/v2/music/tencent/qrc?mid=' + encodeURIComponent(songmid),
      'https://api.vkeys.cn/v2/music/tencent/lyric?mid=' + encodeURIComponent(songmid),
    ];
  } else {
    urls = ['https://api.vkeys.cn/v2/music/netease/lyric?id=' + encodeURIComponent(songmid)];
  }
  for (var i = 0; i < urls.length; i++) {
    var text = await fetchVkeysWordLyricOnce(urls[i]);
    if (text) return text;
  }
  return '';
}

async function fetchVkeysWordLyricOnce(url) {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return '';
    const j = await r.json();
    // 宽容提取：data.qrc / data.yrc / data.krc / data.lyric.* 等常见字段
    const d = j && (j.data || j);
    if (!d) return '';
    if (typeof d.qrc === 'string' && d.qrc) return d.qrc;
    if (typeof d.yrc === 'string' && d.yrc) return d.yrc;
    if (typeof d.krc === 'string' && d.krc) return d.krc;
    if (d.lyric && typeof d.lyric === 'object') {
      if (typeof d.lyric.qrc === 'string' && d.lyric.qrc) return d.lyric.qrc;
      if (typeof d.lyric.yrc === 'string' && d.lyric.yrc) return d.lyric.yrc;
      if (typeof d.lyric.krc === 'string' && d.lyric.krc) return d.lyric.krc;
    }
    return '';
  } catch (e) {
    return '';
  }
}

// ---- 逐字高亮渲染（rAF 逐帧驱动；支持多个元素同时高亮：普通模式当前行 + 全屏磁带行/单行） ----
const _wlRafs = new Map(); // el -> rafId
function stopWordHighlight(el) {
  // 不传参：停止全部（切歌/关闭逐字时用）
  if (!el) { _wlRafs.forEach((r) => cancelAnimationFrame(r)); _wlRafs.clear(); return; }
  const r = _wlRafs.get(el);
  if (r) { cancelAnimationFrame(r); _wlRafs.delete(el); }
}
function startWordHighlight(el) {
  stopWordHighlight(el);
  const spans = el.querySelectorAll('.ly-word');
  if (!spans.length) return;
  const fsMode = document.body.classList.contains('fs-clean');
  // 全屏扫描填充：只在全屏模式下逐字推进 --wp，普通模式保持原来的整字淡入
  const useScan = fsMode && State.wlFillMode !== 'opacity';
  // 逐字浮现的提前量（秒）：字在自己的开始时间「之前」这么多秒就现身，
  // 让观众的眼睛有时间跟上演唱，而不是等到开口那一刻字才突然出现。
  const lead = Math.max(0, Math.min(3, Number(State.wlAnimDelay) || 0));
  // 首帧判定：若一上来就已经唱到行中间（seek / 从内存恢复），说明不是"逐字浮现"的场景，
  // 此时给已过去的字补入场动画会看到一片字同时炸开。这种情况直接标记为已入场（不播动画）。
  let firstTick = true;
  const tick = () => {
    // 元素已离开 DOM，或逐字 span 被还原成纯文本（切行/关闭开关）时自动结束循环
    if (!el.isConnected || !el.querySelector('.ly-word')) { stopWordHighlight(el); return; }
    const a = curAudio();
    const t = a ? a.currentTime : 0;
    // 首帧：只让「此刻正在唱」的那个字播入场动画，之前的一律视为已入场
    let seedDone = !firstTick;
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      const s = parseFloat(sp.dataset.s);
      const e = parseFloat(sp.dataset.e);
      const isOn = t >= s && t < e;
      const isPast = t >= e;
      // 现身时刻 = 该字开始时间 - 提前量（不早于 0）
      const showAt = Math.max(0, s - lead);
      // 入场动画：该字「第一次开始唱」时加 wl-enter 并永久保留。
      // 为什么不能挂在 .on 上：.on 只在该字演唱时段成立，短字（0.2s）会把 460ms 的
      // 入场动画硬生生掐断、字瞬间弹回原位 —— 这就是"抖一下就没"的根因。
      // 加上持久类后配合 animation-fill-mode:both，动画播完停在末态，才与剪映一致。
      if (!sp._wlEntered && t >= showAt) {
        sp._wlEntered = true;
        if (fsMode) {
          // 先让字现身（移除 opacity:0），再挂入场动画，两者同帧发生才能看到"浮现"过程。
          sp.classList.add('wl-shown');
          const playAnim = seedDone || isOn || (t >= showAt);
          if (playAnim) {
            // 剪映的关键做法：入场动画时长不超过这个字自己的演唱时长。
            // 否则快节奏歌词里动画还没收尾就切到下一个字，看起来就是"乱抖"。
            const dur = Math.max(90, Math.min(900, (e - s) * 1000));
            sp.style.setProperty('--wl-word-dur', dur + 'ms');
            sp.classList.add('wl-enter');
            // 动画播完就摘掉这个类：既让 CSS 不再为该字保留 animation 合成层，
            // 也避免「已唱完很久的字」在逐帧循环里一直被 style recalculation 扫到。
            // 注意 fill-mode:both 保证摘除前后视觉完全一致（末态 = 无变换）。
            setTimeout(function () {
              if (sp && sp.classList) sp.classList.remove('wl-enter');
            }, dur + 40);
          }
        }
      }
      if (isOn) seedDone = true;
      // classList.toggle 每次调用都可能触发样式重算，先比对再改
      if (sp._wlOn !== isOn) { sp.classList.toggle('on', isOn); sp._wlOn = isOn; }
      if (sp._wlPast !== isPast) { sp.classList.toggle('past', isPast); sp._wlPast = isPast; }
      if (useScan) {
        // 已唱完 = 满格；正在唱 = 按时间比例；未唱 = 0
        let wp = isPast ? 1 : (isOn ? ((t - s) / ((e - s) || 1)) : 0);
        if (wp < 0) wp = 0; else if (wp > 1) wp = 1;
        // --wp 写在 .ly-word 上，.wl-in 通过继承拿到（CSS 变量天然继承）
        const q = Math.round(wp * 100) / 100;
        if (sp._wlWp !== q) { sp.style.setProperty('--wp', String(q)); sp._wlWp = q; }
      }
    }
    firstTick = false;
    _wlRafs.set(el, requestAnimationFrame(tick));
  };
  _wlRafs.set(el, requestAnimationFrame(tick));
}

// 逐字 span 的 HTML 片段：外层 .ly-word 载入场动画，内层 .wl-in 载扫描填充与循环动画
function wordSpanHtml(wd) {
  return '<span class="ly-word" data-s="' + wd.t0.toFixed(3) + '" data-e="' + wd.t1.toFixed(3) + '">' +
    '<span class="wl-in">' + esc(wd.w) + '</span></span>';
}

// 当前歌词行渲染：逐字高亮（主歌词）+ 下方小字翻译
// 空格兜底：渲染前统一走 restoreWordSpaces，覆盖 lxlyric / 网易云 yrc / QQ yrc / 平均切分 全部来源
// 与全屏同理：#lyric-cur 也是 flex 容器，逐字 span 必须包在 .wl-line 里才不会被拆成纵向堆叠；
// 翻译 .ly-trans 保持为并排的第二 flex 项（flex-basis:100% 换行到下一行），布局与原来一致。
function renderWordLine(cc, line, color) {
  if (!cc) return;
  const words = prepareWordTokens(line);
  let html = '<span class="wl-line">';
  for (const wd of words) html += wordSpanHtml(wd);
  html += '</span>';
  if (line.translated) html += '<div class="ly-trans">' + esc(line.translated) + '</div>';
  cc.innerHTML = html;
  cc.style.color = color;
  startWordHighlight(cc);
}

// 全屏（磁带行 / 单行 #lyric-solo）逐字渲染：只做逐字 span，不放翻译
// ——磁带每行固定 60px、单行模式只有一行，塞翻译会撑破布局；全屏以逐字卡拉OK效果为主
// 注意：.lyric-fs 是 flex-direction:column 容器，逐字 span 若直接作为它的子元素，
//       inline-block 会被 blockify 成 flex 项 → 每个字各占一行竖着堆叠（歌词彻底散架）。
//       所以统一套一层 .wl-line 作为唯一 flex 项，字在它内部按普通文本行流式排列。
function renderFsWordLine(el, line) {
  if (!el || !line || !line.words || !line.words.length) return;
  const words = prepareWordTokens(line);
  let html = '<span class="wl-line">';
  for (const wd of words) html += wordSpanHtml(wd);
  html += '</span>';
  el.innerHTML = html;
  startWordHighlight(el);
}

// 逐字歌词开关应用：关闭时停止高亮循环并清理当前行内嵌 DOM
function setWordLyricEnabled(on) {
  State.wordLyricEnabled = !!on;
  // 开关切换后强制当前行按新状态重建（清除行号判重标记）
  const ccNow = $('#lyric-cur');
  if (ccNow) delete ccNow.dataset.lineIdx;
  if (!on) {
    stopWordHighlight();
    const cc = $('#lyric-cur');
    // 当前若显示为逐字/翻译结构，还原为纯文本（下一句 timeupdate 会自然重渲染）
    if (cc && cc.querySelector('.ly-word, .ly-trans')) {
      const idx = State.lastLyricIdx;
      const line = (idx != null && idx >= 0 && State.lyrics[idx]) ? State.lyrics[idx] : null;
      cc.textContent = line ? line.text : '';
    }
    // 全屏单行歌词同样还原为纯文本（磁带行由下一次 updateLyric 自然重写）
    const solo = document.getElementById('lyric-solo');
    if (solo && solo.querySelector('.ly-word')) {
      const idx = State.lastLyricIdx;
      const line = (idx != null && idx >= 0 && State.lyrics[idx]) ? State.lyrics[idx] : null;
      solo.textContent = line ? line.text : '';
      solo._wlLine = -2;
    }
    // 全屏磁带：把仍带逐字结构的行就地还原成纯文本，避免关闭开关后 / 退出全屏时
    // 残留 .wl-line / .ly-word 结构（那会让 CSS animation 继续作用在纯文本行上）
    document.querySelectorAll('#lyrics-tape [data-idx]').forEach(function (el) {
      if (!el.querySelector('.ly-word')) return;
      stopWordHighlight(el);
      el._wlLine = null;
      var d = parseInt(el.dataset.idx, 10);
      var centerIdx = (State.lastLyricIdx == null || State.lastLyricIdx < 0) ? -1 : State.lastLyricIdx;
      var lyricIdx = (isNaN(d) || centerIdx < 0) ? -1 : centerIdx + (d - 3);
      var ln = (lyricIdx >= 0 && State.lyrics[lyricIdx]) ? State.lyrics[lyricIdx] : null;
      el.textContent = ln ? ln.text : '';
    });
  } else if (State.lyrics.length) {
    // 开启时给还没有逐字数据的行兜底补平均切分
    applyAvgWordSplitAll(State.lyrics);
  }
  // 开关切换后同步 body 上的动画预设（关闭时自动清空，避免纯文本行被加动画）
  applyWordLyricAnim();
}

// ============ F11 全屏逐字歌词动画预设 ============
// 设计：动画全部由 CSS keyframes 承担，JS 只负责把选中的预设写到 body 的 data 属性上，
//       CSS 再按 data-wl-in / data-wl-loop 选择对应的 animation。
//       好处：切预设不改任何歌词 DOM，零重排、不影响已渲染的字，也便于以后加新预设。
// 取值清单必须与 style.css 里的 [data-wl-in="..."] / [data-wl-loop="..."] 一一对应。
var WL_IN_PRESETS = ['none', 'pop', 'bounce', 'up', 'down', 'left', 'right', 'blur',
  'flip', 'spin', 'zoom', 'drop', 'type', 'wipe', 'glide'];
var WL_LOOP_PRESETS = ['none', 'breathe', 'pulse', 'heartbeat', 'float', 'shake', 'swing', 'blink', 'glow'];

// 动画强度：整体缩放各动画时长与幅度（1 = 标准）
function normalizeWlAnimIn(v) {
  return WL_IN_PRESETS.indexOf(String(v)) >= 0 ? String(v) : 'none';
}
function normalizeWlLoop(v) {
  return WL_LOOP_PRESETS.indexOf(String(v)) >= 0 ? String(v) : 'none';
}

// ============ 三级优先级落地：管理员锁定 > 用户个人 > 游客本地 > 管理员默认 ============
// 服务端 api/settings.php 用 includes/wl_anim.php 的 wl_anim_resolve() 算好权威结果，
// 前端不重复判断优先级，只负责：
//   ① 把生效值写进 State（后续 applyWordLyricAnim 用）；
//   ② 记录「当前值来自哪一层」和「是否被锁定」，供设置面板置灰与文案提示；
//   ③ 游客（未登录）没有 users 表可存，退回 localStorage 的个人偏好——
//      但前提同样是「管理员未锁定」，否则一律以管理员值为准。
function applyWlAnimFromServer(localSet) {
  var s = State.settings || {};
  // ★ 以服务端算好的「当前登录者是否受限」为准，而不是看全局 lock。
  //   原因：管理员即使开了锁定也不受限（要能自己预览），所以不能用同一个字段判断。
  var lockedForMe = (s.wl_anim_locked_for_me === true || s.wl_anim_locked_for_me === 1 || s.wl_anim_locked_for_me === '1');
  var allow = !(s.wl_anim_allow === false || s.wl_anim_allow === 0 || s.wl_anim_allow === '0');
  var adminIn = normalizeWlAnimIn(s.wl_anim_admin_in);
  var adminLoop = normalizeWlLoop(s.wl_anim_admin_loop);
  var adminFill = (s.wl_anim_admin_fill === 'opacity') ? 'opacity' : 'scan';

  State.wlAnimLocked = lockedForMe;
  State.wlAnimAllow = allow;

  if (!State.wlAnimLocked) {
    // 未受限：登录用户用服务端解析结果；游客用本地偏好（缺项回退管理员值）
    if (State.user) {
      var r = s.wl_anim || {};
      State.wlAnimIn = normalizeWlAnimIn(r.in);
      State.wlAnimLoop = normalizeWlLoop(r.loop);
      State.wlFillMode = (r.fill === 'opacity') ? 'opacity' : 'scan';
      State.wlAnimSource = (r.source === 'user') ? 'user' : 'admin';
    } else {
      var ls = localSet || {};
      State.wlAnimIn = (ls.wl_anim_in != null && ls.wl_anim_in !== '')
        ? normalizeWlAnimIn(ls.wl_anim_in) : adminIn;
      State.wlAnimLoop = (ls.wl_anim_loop != null && ls.wl_anim_loop !== '')
        ? normalizeWlLoop(ls.wl_anim_loop) : adminLoop;
      State.wlFillMode = (ls.wl_fill === 'scan' || ls.wl_fill === 'opacity') ? ls.wl_fill : adminFill;
      State.wlAnimSource = (ls.wl_anim_in != null && ls.wl_anim_in !== '') ? 'user' : 'admin';
    }
  } else {
    // 受限：无条件使用管理员值，忽略任何用户/本地设置
    State.wlAnimIn = adminIn;
    State.wlAnimLoop = adminLoop;
    State.wlFillMode = adminFill;
    State.wlAnimSource = 'admin';
  }
  // 填一份"管理员值"快照，供设置面板「跟随管理员」选项显示
  State.wlAnimAdmin = { in: adminIn, loop: adminLoop, fill: adminFill };
}

// 把当前设置应用到 <body>；全屏进入/退出、切歌、改设置时都调它
function applyWordLyricAnim() {
  var b = document.body;
  if (!b) return;
  var animIn = normalizeWlAnimIn(State.wlAnimIn);
  var loop = normalizeWlLoop(State.wlAnimLoop);
  // 关闭逐字歌词时不挂任何动画（避免纯文本行也被加上动画）
  if (!State.wordLyricEnabled) { animIn = 'none'; loop = 'none'; }
  b.setAttribute('data-wl-in', animIn);
  b.setAttribute('data-wl-loop', loop);
  // 填充方式：scan(逐字扫描渐变) / opacity(整字淡入)
  var fill = (State.wlFillMode === 'opacity') ? 'opacity' : 'scan';
  b.setAttribute('data-wl-fill', fill);
  // 自动降级：浏览器不支持 background-clip:text 时强制退回 opacity 填充，
  // 否则渐变写不进去，字会保持完全透明 → 歌词"消失"
  if (fill === 'scan' && !supportsTextClip()) {
    b.setAttribute('data-wl-fill', 'opacity');
  }
  // 未唱到的字是否隐藏：只在「启用逐字歌词 且 选了入场动画」时生效。
  // 为什么必须要求有入场动画：没有动画时字若直接隐藏，就变成"凭空出现"，
  // 既没有浮现过程也难以阅读（看不到下一句长什么样子）。这是用户的原话语义。
  var hideUnsung = !!State.wordLyricEnabled && animIn !== 'none';
  b.setAttribute('data-wl-hide', hideUnsung ? '1' : '0');
}
var _wlClipSupport = null;
function supportsTextClip() {
  if (_wlClipSupport !== null) return _wlClipSupport;
  try {
    var probe = document.createElement('span');
    probe.style.cssText = '-webkit-background-clip:text;background-clip:text;';
    var css = window.getComputedStyle ? window.getComputedStyle(probe) : null;
    var ok = !!(css && (css.webkitBackgroundClip === 'text' || css.backgroundClip === 'text'));
    // 再确认 color-mix 可用（渐变里用了它）
    ok = ok && (window.CSS && window.CSS.supports && window.CSS.supports('color', 'color-mix(in srgb, red 50%, transparent)'));
    _wlClipSupport = !!ok;
  } catch (e) {
    _wlClipSupport = false;
  }
  return _wlClipSupport;
}

// 切换预设后，当前正在显示的那一行需要重建逐字 DOM 才能让新动画立即生效
// （已在播的字 class 不变，仅 CSS animation 变化其实也会自动生效；
//   但已播完的字带 .past 不会再触发入场动画，重建可让用户立刻看到效果）
function reapplyWordLyricAnim() {
  applyWordLyricAnim();
  if (!State.wordLyricEnabled) return;
  var fs = document.body.classList.contains('fs-clean');
  if (!fs) {
    var ccLine = $('#lyric-cur');
    if (ccLine) delete ccLine.dataset.lineIdx;
    return;
  }
  // 全屏：清掉中心行与单行的行号判重标记，下一次 timeupdate 会按新预设重建
  document.querySelectorAll('#lyrics-tape [data-idx]').forEach(function (el) { el._wlLine = null; });
  var solo = document.getElementById('lyric-solo');
  if (solo) solo._wlLine = -2;
  var idx = State.lastLyricIdx;
  if (idx == null || idx < 0 || !State.lyrics[idx]) return;
  var fsRow = document.querySelector('#lyrics-tape [data-idx="3"]');
  if (fsRow && State.lyrics[idx].words) renderFsWordLine(fsRow, State.lyrics[idx]);
  if (solo && State.lyrics[idx].words) renderFsWordLine(solo, State.lyrics[idx]);
}

async function loadLyrics(id) {
  State.lyrics = [];
  stopWordHighlight();
  $('#lyric-prev').textContent = '';
  const cc0 = $('#lyric-cur');
  cc0.textContent = '';
  delete cc0.dataset.lineIdx;   // 行号判重标记随歌词重载一并清除
  $('#lyric-next').textContent = '';
  try {
    let mergedWord = false;

    // 用户选择：开启逐字歌词时优先只获取 yrc/lxlyric，不重复拉取 LRC
    if (State.wordLyricEnabled) {
      try {
        const yres = await fetch('api/yrc.php?id=' + id, { credentials: 'same-origin' });
        if (yres.ok && yres.status !== 429) {
          const ytext = await yres.text();
          if (ytext && ytext.trim()) {
            let parsed = parseYrcLyric(ytext);
            if (!parsed || !parsed.length) parsed = parseLxLyric(ytext);
            if (parsed && parsed.length) {
              State.lyrics = parsed.map(p => ({
                t: p.t,
                text: p.words.map(w => w.w).join(''),
                words: p.words
              }));
              mergedWord = true;
            }
          }
        }
      } catch (e2) {}
    }

    // 关闭逐字歌词，或逐字文件不存在/解析失败：按用户选择只获取 LRC
    if (!State.lyrics.length) {
      const res = await fetch('api/lrc.php?id=' + id, { credentials: 'same-origin' });
      if (res.status === 429) { toast('今日获取次数已用尽，请登录或明日再试'); return; }
      const text = await res.text();
      State.lyrics = parseLrc(text);
      // 实验性逐字歌词：本地 LRC 无逐字数据，开启时按句平均切分兜底（已有真实逐字数据则跳过）
      if (State.wordLyricEnabled && !mergedWord) applyAvgWordSplitAll(State.lyrics);
    }

    if (!State.lyrics.length) {
      $('#lyric-cur').textContent = '纯音乐，请欣赏';
    }
  } catch (e) {}
}

// 计算当前应使用的歌词颜色（优先级：高潮(每首歌自身段色) > 用户设置 > 默认）
// 规则适用对象：配置了高潮段的音乐。三层含义：
//   1) 高潮：该歌曲自身高潮段的 lyric_color 最高优先；
//   2) 用户设置：未单独设段色时，回落到当前用户自定义歌词色（State.settings.lyric_color 本身已=用户覆盖>管理员默认）；
//   3) 默认：用户也未自定义时，回落管理员默认高潮色/默认色。
function currentLyricColor(t) {
  if (State.markers && State.markers.length) {
    for (const m of State.markers) {
      if (t >= m.start_time && t <= m.end_time) {
        if (m.lyric_color) return m.lyric_color; // 高潮：该段自身歌词色最高优先
        // 高潮段未单独设色 → 先回落用户自定义色（用户设置），再回落管理员默认（默认）
        return State.settings.lyric_color || State.settings.chorus_lyric_color || '#eef1f6';
      }
    }
  }
  // 非高潮段：用户自定义色（用户设置）优先于管理员默认
  return State.settings.lyric_color || '#eef1f6';
}

// 当前倒三角/轨道填充绑定的颜色：复用 currentLyricColor，遵循「高潮 > 用户设置 > 默认」三级优先级
function currentSeekColor(t) { return currentLyricColor(t); }

