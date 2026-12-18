'use strict';

// ============ 基础工具 ============
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

// CSRF token 双载体兼容（后端 csrf_check 取 Header > POST 字段顺序）：
//   - JSON/普通 POST：发 X-CSRF-Token 请求头；
//   - multipart FormData：额外追加 csrf 字段；
//   - CSRF 来自全局 window.__MP_CSRF__（由 index.php / 登录后 me 接口写回）。
function _csrfHeader() {
  const tk = (typeof window !== 'undefined' && window.__MP_CSRF__) || '';
  return tk ? { 'X-CSRF-Token': tk } : {};
}
function _csrfInject(d) {
  const tk = (window.__MP_CSRF__ || '');
  if (tk === '' || !d || typeof d !== 'object') return d;
  if (d.csrf === undefined) d.csrf = tk;
  return d;
}

const API = {
  _parse: (r) => r.text().then((t) => {
    if (!t) return { error: 'empty_response', message: '服务器返回空响应' };
    try { return JSON.parse(t); }
    catch (e) { return { error: 'invalid_json', message: '服务器返回了无效的JSON' }; }
  }),
  // 第二个参数 opts 支持 { signal }（AbortController）：超时时真正中止搜索等慢请求
  get: (url, opts) => {
    const init = { credentials: 'same-origin', cache: 'no-store' };
    if (opts && opts.signal) init.signal = opts.signal;
    return fetch(url, init).then((r) => API._parse(r));
  },
  // 第三个参数 opts 支持 { signal }（AbortController）：换源时需要真正中止上一个慢请求
  post: (url, data, opts) => postWithCsrfRetry(url, data, opts, false),
  postForm: (url, form) => postWithCsrfRetry(url, form, null, true),
};

// ============ CSRF 令牌过期自动刷新 + 重试 ============
// 当写接口返回 403 且 error=csrf_missing / csrf_invalid 时，说明页面令牌已过期或不匹配，
// 拉取最新令牌（api/csrf_token.php，一次会话一令牌）后自动重试一次，避免用户手动刷新。
let _csrfRefreshing = null;
function refreshCsrf() {
  if (_csrfRefreshing) return _csrfRefreshing;
  _csrfRefreshing = fetch('api/csrf_token.php', { credentials: 'same-origin', cache: 'no-store' })
    .then((r) => r.json().catch(() => ({})))
    .then((d) => {
      if (d && typeof d.csrf_token === 'string' && d.csrf_token.length >= 16) {
        window.__MP_CSRF__ = d.csrf_token;
      }
      return window.__MP_CSRF__;
    })
    .catch(() => null)
    .then((v) => { _csrfRefreshing = null; return v; });
  return _csrfRefreshing;
}

// 执行一次真实 POST 请求；isForm=true 时 body 为 FormData（额外追加 csrf 字段）
function _doCsrfPost(url, data, opts, isForm) {
  let body, headers;
  if (isForm) {
    if (data instanceof FormData) {
      const tk = (window.__MP_CSRF__ || '');
      if (tk !== '' && !data.has('csrf')) data.append('csrf', tk);
    }
    body = data;
    headers = _csrfHeader();
  } else {
    const payload = _csrfInject(data || {});
    body = JSON.stringify(payload);
    headers = Object.assign({ 'Content-Type': 'application/json' }, _csrfHeader());
  }
  const init = { method: 'POST', credentials: 'same-origin', headers: headers, body: body };
  if (opts && opts.signal) init.signal = opts.signal;
  return fetch(url, init).then((r) => API._parse(r));
}

function postWithCsrfRetry(url, data, opts, isForm, _retried) {
  _retried = _retried || false;
  return _doCsrfPost(url, data, opts, isForm).then((res) => {
    // 仅当令牌缺失/失效且尚未重试过时，刷新令牌并重试一次
    if (!_retried && res && (res.error === 'csrf_missing' || res.error === 'csrf_invalid')) {
      return refreshCsrf().then((tk) => {
        if (!tk) return res; // 刷新失败则原样返回（前端按 csrf 错误提示）
        return postWithCsrfRetry(url, data, opts, isForm, true);
      });
    }
    return res;
  });
}

/**
 * 通用提示
 * @param {string} msg 内容
 * @param {boolean|number} duration true=黄色警告样式；数字=显示毫秒
 * @param {{label:string,onClick:Function}|null} action 附加操作按钮（如「由本网页记录时长」）
 */
function toast(msg, duration, action) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = '';
  const span = document.createElement('span');
  span.className = 'toast-msg';
  span.textContent = msg; // 始终用 textContent，避免 XSS
  t.appendChild(span);
  if (action && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.title = action.label || '';
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6zm-1 14a2 2 0 110-4 2 2 0 010 4z"/></svg>';
    const label = document.createElement('span');
    label.textContent = action.label || '操作';
    btn.appendChild(label);
    btn.onclick = (e) => {
      e.stopPropagation();
      try { action.onClick(); } catch (err) {}
      t.classList.remove('show');
    };
    t.appendChild(btn);
  }
  // 第二参为 true 时使用黄色警告样式（听歌时长互斥等）
  t.classList.toggle('warn', duration === true);
  t.classList.add('show');
  clearTimeout(toast._t);
  const ms = typeof duration === 'number' ? duration : (action ? 15000 : 2600);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

// Service Worker 不支持时的提示弹窗
function showSWUnsupportedNotice() {
  var overlay = document.createElement('div');
  overlay.id = 'sw-unsupported-notice';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:99999;display:flex;align-items:center;justify-content:center;';
  var box = document.createElement('div');
  box.style.cssText = 'background:var(--panel,#1a1a2e);color:var(--text,#eee);border-radius:12px;padding:32px;max-width:460px;width:90%;text-align:center;line-height:1.8;box-shadow:0 8px 32px rgba(0,0,0,0.5);';
  var links = [
    { name: 'Microsoft Edge', url: 'https://explore.microsoft.com/zh-cn/edge/download' },
    { name: 'Firefox', url: 'https://www.firefox.com/zh-CN/download/all/' },
    { name: 'Chrome', url: 'https://www.google.com.hk/intl/en_uk/chrome/' }
  ];
  var linksHtml = links.map(function (l) {
    return '<a href="' + l.url + '" target="_blank" rel="noopener" style="color:var(--accent,#6c5ce7);text-decoration:underline;margin:0 4px;">' + l.name + '</a>';
  }).join(' 或 ');
  box.innerHTML =
    '<div style="font-size:18px;font-weight:600;margin-bottom:12px;">浏览器不支持 Service Worker</div>' +
    '<div style="font-size:14px;margin-bottom:16px;">' +
    '请启用或更换支持 Service Worker 的浏览器（如：' + linksHtml + '）后再使用。<br>' +
    '本页面为了安全不再兼容老旧浏览器！' +
    '</div>';
  var btn = document.createElement('button');
  btn.textContent = '我知道了';
  btn.style.cssText = 'background:var(--accent,#6c5ce7);color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;';
  btn.onclick = function () { overlay.remove(); };
  box.appendChild(btn);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

// 播放按钮/空格键被"媒体未就绪"拦截时的提示文案。
// 必须区分「音频没好后」和「视频没准备好」两种原因：
// 用户看到"未缓冲完毕"却明明进度条已满，会以为播放器坏了；
// 明确告知在等视频，才符合"有视频就必须等视频"的预期。
function mediaNotReadyTip() {
  const v = (typeof pendingBgVideo === 'function') ? pendingBgVideo() : null;
  if (v) {
    const dur = (v.duration && isFinite(v.duration) && v.duration > 0) ? v.duration : 0;
    if (dur > 0 && v.buffered && v.buffered.length > 0) {
      const pct = Math.floor((v.buffered.end(v.buffered.length - 1) / dur) * 100);
      return '正在加载背景视频 ' + Math.max(0, Math.min(100, pct)) + '%，加载完成后自动播放';
    }
    return '正在加载背景视频，加载完成后自动播放';
  }
  return '音频还在缓冲，请稍等';
}

// 判断音频是否已就绪可播放：用于"播放按钮点击"前置拦截，
// 避免未缓冲完毕时点播放什么都不发生；onready 时 onTime 也会自动 tryPlay()，无须手动再点。
// ★ 硬性要求（用户明确）：只要启用了视频背景，就必须等视频加载到「有画面」(readyState>=2)
//   才允许开始播放；视频没就绪时不许出声、也不许降级成图片蒙混过去，而是显示视频加载进度。
//   注意这里查的是「所有可能承载背景的视频元素」，不能只查 bg-video-main：
//   高潮段视频用的是 #bg-video，只查一个会漏。
function isMediaReady() {
  const a = curAudio();
  if (!a) return false;
  // 音频：只要有数据（HAVE_CURRENT_DATA，readyState >= 2）就允许播放，不等整首缓冲完。
  // 旧逻辑要求 readyState >= 3（HAVE_FUTURE_DATA）：在线音频与长音频流式加载时
  // readyState 常停在 2，导致"看着已经加载完，点播放却没反应"。
  if (!(State.player && State.player._ready) && a.readyState < 2) return false;
  // 启用了视频背景：视频未就绪（HAVE_CURRENT_DATA 及以上）前不可播放
  if (State.currentBgVideo) {
    const v = $('#bg-video-main');
    if (v && v.readyState < 2) return false;
  }
  return true;
}

// 当前是否有「已启用但尚未就绪」的背景视频。
// 供播放按钮/空格键拦截时给出准确提示，也供 waitForBgVideoThenPlay 判定是否需要等待。
function pendingBgVideo() {
  if (!State.currentBgVideo) return null;
  const v = $('#bg-video-main');
  if (!v) return null;
  return v.readyState >= 2 ? null : v;
}

// 进度条下方的状态提示（普通模式 + F11 迷你进度条同时生效）
// 用于"正在加载本地数据"这类纯本地耗时操作，避免用户误以为卡死。
// 与视频加载提示共用 DOM：视频提示优先级更高，本地数据提示不抢占、也不误关视频提示。
function setLoadingHint(show, text) {
  const tip = text || '正在加载本地数据';
  ['#load-hint', '#fs-load-hint'].forEach(function (sel) {
    const el = document.querySelector(sel);
    if (!el) return;
    if (show) {
      // 若当前正在展示视频加载提示，本地数据提示不抢占，避免"反复横跳"
      if (el.textContent.indexOf('正在加载视频') === 0) return;
      if (el.textContent !== tip) el.textContent = tip;
      el.classList.add('show');
    } else {
      // 仅当当前文案就是本次要关闭的本地提示时才隐藏，避免误关视频提示
      if (el.textContent === tip || el.textContent.indexOf('正在加载视频') !== 0) {
        el.classList.remove('show');
      }
    }
  });
}

// 当前正在显示视频加载提示的活跃计数：attachVideoLoadProgress / fetchVideoMultiThread
// 都会显示视频进度，任意一方还在活动时不应被另一方误关。
function activeVideoLoadCount() {
  let n = 0;
  ['#bg-video', '#bg-video-main'].forEach(function (sel) {
    const v = document.querySelector(sel);
    if (v && v._mpVidHint && v._mpVidHint.active) n++;
  });
  return n;
}

// 进度条下方的视频加载提示（"正在加载视频：35%"）
// 与 setLoadingHint 共用 DOM 但只接管视频相关文案：清除时仅当当前显示的就是视频提示且没有活跃视频元素在加载时才隐藏，
// 避免在"正在加载本地数据"展示期间被误清，也避免 fetch 完成与 attach 进度监听互相闪烁。
function setVideoLoadHint(active, percent) {
  ['#load-hint', '#fs-load-hint'].forEach(function (sel) {
    const el = document.querySelector(sel);
    if (!el) return;
    if (active) {
      const pct = Math.max(0, Math.min(100, Math.floor(percent || 0)));
      const tip = '正在加载视频：' + pct + '%';
      if (el.textContent !== tip) el.textContent = tip;
      el.classList.add('show');
    } else {
      // 仅当当前文案就是视频提示，且没有 attach 中的视频元素时才清除
      if (el.textContent.indexOf('正在加载视频') === 0 && activeVideoLoadCount() === 0) {
        el.classList.remove('show');
      }
    }
  });
}

// 给背景视频元素挂上加载进度监听，直到 canplay/loadeddata 触发就清除提示
function attachVideoLoadProgress(v) {
  if (!v) return;
  // 防重复：先清掉旧的监听（切歌时上一首的加载监听可能还没自然结束），
  // 否则新歌的视频进度会被旧监听接管，永远到不了 100%。
  if (v._mpVidHint) detachVideoLoadProgress(v);
  const state = { active: true, timer: null, onUpdate: null, onFinish: null, timeout: null };
  v._mpVidHint = state;
  const update = function () {
    if (!v._mpVidHint) return;
    try {
      // 视频已能播放：直接关闭提示，不再依赖 buffered/duration 计算
      if (v.readyState >= 2) {
        detachVideoLoadProgress(v);
        return;
      }
      const dur = (v.duration && isFinite(v.duration) && v.duration > 0) ? v.duration : 0;
      if (dur > 0 && v.buffered && v.buffered.length > 0) {
        const end = v.buffered.end(v.buffered.length - 1);
        setVideoLoadHint(true, (end / dur) * 100);
        if (end / dur >= 0.999) detachVideoLoadProgress(v);
      }
    } catch (e) {}
  };
  const finish = function () {
    detachVideoLoadProgress(v);
  };
  const onFail = function () {
    if (!v._mpVidHint) return;
    detachVideoLoadProgress(v);
    // 视频解码/加载失败：按用户强约束，背景视频失败则无法播放，明确提示
    toast('视频背景加载失败，无法播放');
  };
  state.onUpdate = update;
  state.onFinish = finish;
  state.onFail = onFail;
  v.addEventListener('progress', state.onUpdate);
  v.addEventListener('loadeddata', state.onFinish);
  v.addEventListener('canplay', state.onFinish);
  v.addEventListener('error', state.onFail);
  state.timer = setInterval(update, 200);
  // 8 秒超时兜底：网络下载 100% 后若 video 元素仍无法解码到可播放状态，
  // 不再无限卡死，直接 detach 并提示失败。
  state.timeout = setTimeout(() => {
    if (!v._mpVidHint) return;
    if (v.readyState >= 2) {
      detachVideoLoadProgress(v);
      return;
    }
    onFail();
  }, 8000);
  // 立刻算一次（缓存命中或 blob 已就绪时 readyState 可能已经有值）
  update();
}

// 拆离背景视频加载进度监听；切歌/清空背景时主动调用，避免旧监听残留
function detachVideoLoadProgress(v) {
  if (!v || !v._mpVidHint) return;
  const state = v._mpVidHint;
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
  if (state.onUpdate) { v.removeEventListener('progress', state.onUpdate); state.onUpdate = null; }
  if (state.onFinish) {
    v.removeEventListener('loadeddata', state.onFinish);
    v.removeEventListener('canplay', state.onFinish);
    v.removeEventListener('error', state.onFinish);
    state.onFinish = null;
  }
  // 先清状态再关提示，保证 activeVideoLoadCount() 统计准确
  v._mpVidHint = null;
  setVideoLoadHint(false);
}
const SVG = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 3v10.6l3.3-3.3 1.4 1.4L12 17.4 7.3 12.7l1.4-1.4L12 13.6V3zM5 19h14v2H5z"/></svg>',
  download_off: '<svg viewBox="0 0 24 24"><path d="M12 3v4.6M12 15.4v1.6M5 19h14v2H5z" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/><line x1="4" y1="4" x2="20" y2="20" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><path d="M12 8a4 4 0 100 8 4 4 0 000-8zm9 4l-2-.4a7 7 0 00-.6-1.4l1.2-1.7-1.4-1.4-1.7 1.2a7 7 0 00-1.4-.6L14 5h-2l-.4 2a7 7 0 00-1.4.6L8.5 6.4 7.1 7.8l1.2 1.7a7 7 0 00-.6 1.4L5 13v2l2 .4a7 7 0 00.6 1.4L6.4 18.5l1.4 1.4 1.7-1.2a7 7 0 001.4.6L11 21h2l.4-2a7 7 0 001.4-.6l1.7 1.2 1.4-1.4-1.2-1.7a7 7 0 00.6-1.4L21 13z"/></svg>',
  admin: '<svg viewBox="0 0 24 24"><path d="M12 2l8 4v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M12 5V2L7 7l5 5V8a4 4 0 11-4 4H6a6 6 0 106-7z"/></svg>',
};

// ============ 全局状态 ============
const SETTINGS_LS_KEY = 'mp_user_settings';
function loadLocalSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_LS_KEY);
    if (raw) return JSON.parse(raw) || {};
  } catch (e) {}
  return {};
}
function saveLocalSettings(patch) {
  try {
    const cur = loadLocalSettings();
    localStorage.setItem(SETTINGS_LS_KEY, JSON.stringify(Object.assign(cur, patch)));
  } catch (e) {}
}
const State = {
  user: null,
  _captchaRequired: false,
  settings: { theme_color: '#6c5ce7', spectrum_segments: 64, spectrum_style: 'bar', disable_image_switch: 0, default_cover: '', default_bg: '', default_bg_video: '', fullscreen_hide_ui: '0', fs_lyric_pos: 'center', fs_lyric_dist: '15', fs_progress_pos: 'bottom', lyric_box_show: '1', lyric_box_hide_chorus: '0', lyric_box_hide_ranges: '', info_box_show: '1', info_box_hide_chorus: '0', info_box_hide_ranges: '' },
  songs: [],
  index: -1,
  player: null,
  audio: null,
  audioCtx: null,
  analyser: null,
  freqData: null,
  lastFreqData: null,   // 暂停时保留最后一帧频谱，用于暂停/缓冲/未就绪时静态显示
  spectrumCleared: false, // 暂停时由用户按 C 临时清除频谱（全屏模式下触发），恢复播放自动复位
  // 频谱渲染开关：手机端强制关闭；桌面端用户可在设置里自由开关（持久化到 localStorage）
  spectrumEnabled: true,
  // 实验性功能：逐字歌词（卡拉OK式逐字高亮）。优先 lxlyric/yrc 逐字数据，兜底按句平均切分
  wordLyricEnabled: false,
  // 是否在空闲时预解码下一首（解密+解码进内存，切歌秒开）；默认开启，设置里可关
  preDecodeNext: true,
  // F11 全屏逐字歌词动画预设（CSS keyframes 驱动，见 style.css 的 [data-wl-in]/[data-wl-loop]）
  wlAnimIn: 'none',      // 入场动画：none/pop/bounce/up/down/left/right/blur/flip/spin/zoom/drop/type/wipe/glide
  wlAnimLoop: 'none',    // 循环动画：none/breathe/pulse/heartbeat/float/shake/swing/blink/glow
  wlFillMode: 'scan',    // 填充方式：scan=逐字扫描渐变（卡拉OK），opacity=整字淡入（旧版表现）
  // 启用动画时：未唱到的字（词/字母）完全隐藏，逐字浮现。
  // wlAnimDelay = 提前量（秒，0~3）：字在自己的开始时间「之前」这么多秒就现身，
  // 留出眼睛跟上的时间；0 表示开口那一刻才浮现。
  wlAnimDelay: 0.3,
  // 三级优先级的落地状态（由 applyWlAnimFromServer 依据服务端解析结果计算）
  wlAnimLocked: false,     // true = 管理员锁定，用户不可改（管理员优先级最高）
  wlAnimAllow: true,       // 管理员是否允许用户自定义
  wlAnimSource: 'admin',   // 当前生效值来源：admin / user
  wlAnimAdmin: { in: 'none', loop: 'none', fill: 'scan' }, // 管理员值快照（供设置面板展示/跟随）
  lyrics: [],
  markers: [],
  currentBg: '',
  currentBgVideo: '',   // 当前歌曲背景视频地址（高潮段视频临时接管时隐藏）
  chorusMarker: null,   // 当前生效的高潮段（任意类型），用于段内小步对齐 & 段切换判定
  chorusVideoActive: false, // 高潮段视频显示中（含音频越过区间后的自然续播阶段）
  chorusVideoMarker: null,  // 当前视频对应的高潮段
  chorusVideoDone: null,    // 已自然播完的高潮段（同段内不再重新触发视频）
  preloadedVideos: {},      // 当前歌曲高潮段视频预加载缓存（URL -> video 元素）
  blobCache: new Map(),     // 已取流歌曲的本地 blob 缓存（songId -> blobUrl，LRU），重复播放零请求
  seeking: false,   // 用户正在拖动进度条时为 true，阻止 onTimeUpdate 把滑块拉回
  // 缓冲模式：normal(普通) / weak(弱网分片)；weakChunk 为选中分片字节数
  bufferMode: 'normal',
  bufferChunk: 'auto',
  weakAssets: false,   // 弱网默认：仅图片背景，高潮段不切背景图/视频
  weakVideoAllowed: true, // 弱网下用户是否手动允许加载视频
  adminNoMedia: false, // 后台模式：不加载视频图片
  // 歌单系统
  playlists: [],
  currentPlaylistId: 1, // 默认歌单
  // 播放模式：list_loop(列表循环) / single_loop(单曲循环) / list_play(列表播放) / shuffle(随机播放)
  playMode: 'list_loop',
  shuffleOrder: [], // 随机播放的索引顺序
  shuffleIdx: 0,    // 当前在 shuffleOrder 中的位置
  viaUuid: false,   // 当前是否通过 UUID 链接访问（用于 chorus 请求自动选择 id/uuid）
  onlinePlaying: false, // 当前是否在播放在线歌曲（用于暂停按钮判断）
};

// ============ 增强颜色选择器 ============
// 获取当前播放音频对象：优先 State.player.audio（可能是 BufferSourcePlayer），否则回退到 State.audio
function curAudio() {
  return (State.player && State.player.audio) ? State.player.audio : State.audio;
}

// 是否为手机端（性能较弱，禁用频谱渲染）。用于移动端检测与提示
function isMobileDevice() {
  return /Android|webOS|iPhone|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(navigator.userAgent)
    || ('ontouchstart' in window && window.matchMedia('(max-width: 820px)').matches);
}

// 将 <input type="color"> 替换为带色板 + HEX 输入 + 取色器的增强组件
// options.allowEmpty：允许"空值"状态（用于「留空=跟随管理员默认」的字段，如已播放歌词颜色）
function enhanceColorPicker(inputEl, options = {}) {
  if (!inputEl || inputEl.dataset.enhanced === '1') return inputEl;
  // 防止已在 color-picker 内的 color input 被重复处理（例如嵌套查询）
  if (inputEl.closest('.color-picker')) return inputEl;
  const allowEmpty = !!options.allowEmpty;
  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || 'ontouchstart' in window && window.matchMedia('(max-width: 768px)').matches;
  const supportsEyeDropper = !isMobile && 'EyeDropper' in window;

  // 保存原始父节点（appendChild 会改变 inputEl.parentNode）
  const originalParent = inputEl.parentNode;
  const nextSibling = inputEl.nextSibling;
  if (!originalParent) return inputEl;

  const wrapper = document.createElement('div');
  wrapper.className = 'color-picker';

  // 色板（内含原生 color input）
  const swatch = document.createElement('div');
  swatch.className = 'color-picker-swatch';
  swatch.appendChild(inputEl);
  wrapper.appendChild(swatch);

  // HEX 输入
  const hexWrap = document.createElement('div');
  hexWrap.className = 'color-picker-hex';
  const hash = document.createElement('span');
  hash.className = 'hash';
  hash.textContent = '#';
  const hexInput = document.createElement('input');
  hexInput.type = 'text';
  hexInput.maxLength = 7;
  hexInput.placeholder = 'RRGGBB';
  hexInput.spellcheck = false;
  hexInput.autocomplete = 'off';
  hexWrap.appendChild(hash);
  hexWrap.appendChild(hexInput);
  wrapper.appendChild(hexWrap);

  // 取色器按钮
  const dropperBtn = document.createElement('button');
  dropperBtn.type = 'button';
  dropperBtn.className = 'color-picker-dropper';
  dropperBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19.6 2.7c-.9-.9-2.3-.9-3.2 0l-4 4-1.3-.3c-.7-.2-1.4 0-1.9.5L4 12.1c-.6.6-.9 1.4-.9 2.2v3.5c0 .8.3 1.6.9 2.2l1.1 1.1c.6.6 1.4.9 2.2.9h3.5c.8 0 1.6-.3 2.2-.9l5.2-5.2c.5-.5.7-1.2.5-1.9l-.3-1.3 4-4c.9-.9.9-2.3 0-3.2l-2.8-2.8zM6.5 19.1c-.2 0-.4-.1-.5-.2l-1.1-1.1c-.1-.1-.2-.3-.2-.5v-2.6l3.8-3.8 3.8 3.8-3.8 3.8H6.5c0 .1-.1 0-.1 0h0zm9.2-9.2l-4 4-3.8-3.8 4-4c.2-.2.5-.2.7 0l3.1 3.1c.2.2.2.5 0 .7z" fill="currentColor"/></svg>';
  if (!supportsEyeDropper) {
    dropperBtn.disabled = true;
    dropperBtn.title = isMobile ? '移动端不支持取色功能' : '你的浏览器不支持取色功能';
  }
  wrapper.appendChild(dropperBtn);

  // 同步状态
  function setColor(hex, fromInput) {
    const raw = String(hex == null ? '' : hex).replace(/^#/, '').trim();
    // 空值：仅 allowEmpty 字段允许（表示"跟随管理员默认"）→ 清空 hex、色块置灰
    if (raw === '') {
      if (!allowEmpty) return;
      inputEl._cpEmpty = true;
      if (!fromInput) hexInput.value = '';
      swatch.style.background = '';
      swatch.classList.add('is-empty');
      return;
    }
    if (!/^[0-9A-Fa-f]{6}$/.test(raw)) return;
    const full = '#' + raw.toUpperCase();
    inputEl._cpEmpty = false;
    swatch.classList.remove('is-empty');
    if (inputEl.value.toLowerCase() !== full.toLowerCase()) {
      inputEl.value = full;
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (!fromInput) hexInput.value = raw.toUpperCase();
    swatch.style.background = full;
  }

  // 初始化：allowEmpty 且原本为空 → 保持"空"语义（不要强制成 #6c5ce7）
  const initVal = inputEl.value || '';
  if (initVal === '' && allowEmpty) {
    inputEl._cpEmpty = true;
    hexInput.value = '';
    swatch.classList.add('is-empty');
  } else {
    setColor(initVal || '#6c5ce7');
  }

  // 原生 color input 变化（用户点色板选色 → 一定回到"有值"状态）
  inputEl.addEventListener('input', () => {
    inputEl._cpEmpty = false;
    swatch.classList.remove('is-empty');
    hexInput.value = inputEl.value.replace('#', '').toUpperCase();
    swatch.style.background = inputEl.value;
  });
  inputEl.addEventListener('change', () => {
    inputEl._cpEmpty = false;
    swatch.classList.remove('is-empty');
    hexInput.value = inputEl.value.replace('#', '').toUpperCase();
    swatch.style.background = inputEl.value;
  });

  // HEX 输入
  hexInput.addEventListener('input', () => {
    const val = hexInput.value.replace(/[^0-9A-Fa-f]/g, '').slice(0, 6);
    hexInput.value = val.toUpperCase();
    if (val.length === 6) {
      setColor(val, true);
    } else if (val.length === 0 && allowEmpty) {
      setColor('', true); // 清空 = 跟随管理员默认
    }
  });
  hexInput.addEventListener('blur', () => {
    const val = hexInput.value.replace(/[^0-9A-Fa-f]/g, '').slice(0, 6);
    if (val.length === 6) {
      setColor(val, true);
    } else if (val.length === 0 && allowEmpty) {
      setColor('', true);
    } else {
      hexInput.value = inputEl.value.replace('#', '').toUpperCase();
    }
  });
  hexInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') hexInput.blur();
  });

  // 取色器
  dropperBtn.addEventListener('click', async () => {
    if (!supportsEyeDropper) {
      toast(isMobile ? '移动端不支持取色功能' : '你的浏览器不支持取色功能', true);
      return;
    }
    try {
      const ed = new EyeDropper();
      dropperBtn.classList.add('active');
      const result = await ed.open();
      if (result && result.sRGBHex) {
        setColor(result.sRGBHex);
      }
    } catch (err) {
      // 用户取消
    } finally {
      dropperBtn.classList.remove('active');
    }
  });

  // 替换到 DOM
  originalParent.insertBefore(wrapper, nextSibling);
  inputEl.dataset.enhanced = '1';

  const api = { wrapper, input: inputEl, hexInput, setColor, isEmpty: () => inputEl._cpEmpty === true };
  // 挂到元素上：供 openSettings 等"程序化赋值"同步可见控件
  // 关键：只改原生 input.value 不会刷新色块与 HEX 框，这正是"设置没加载出来"的根因
  inputEl._colorPicker = api;
  return api;
}

// 供 JS 主动设置颜色：同步"可见 hex 框 + 色块"（直接改 .value 不会刷新增强控件）
function applyPickerColor(id, hex) {
  const el = document.getElementById(id);
  if (!el) return;
  const api = el._colorPicker;
  if (api && typeof api.setColor === 'function') api.setColor(hex);
  else el.value = hex || '';
}

// ============ 主题 ============
function applyTheme(color) {
  if (!color) return;
  document.documentElement.style.setProperty('--accent', color);
  // 由主色推导柔和色
  document.documentElement.style.setProperty('--accent-soft', hexToRgba(color, 0.18));
}
function hexToRgba(hex, a) {
  hex = hex.replace('#', '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  const r = parseInt(hex.substr(0, 2), 16);
  const g = parseInt(hex.substr(2, 2), 16);
  const b = parseInt(hex.substr(4, 2), 16);
  return `rgba(${r},${g},${b},${a})`;
}

// ============ 登录态 UI ============
function renderAuth() {
  const panel = $('#auth-panel');
  // 清除可能残留的管理入口，避免重复
  const oldAdm = document.querySelector('#tools .icon-btn[title="管理面板"]');
  if (oldAdm) oldAdm.remove();
  const u = State.user;
  if (!u) {
    panel.innerHTML = `
      <button class="auth-btn" id="btn-login">登录</button>
      <button class="auth-btn" id="btn-sso">统一账号登录</button>
      <button class="auth-btn primary" id="btn-register">注册</button>`;
    $('#btn-login').onclick = () => openAuth('login');
    $('#btn-register').onclick = () => openAuth('register');
    $('#btn-sso').onclick = () => startSSOLogin();
    return;
  }
  const ava = u.avatar ? `<img class="ava" id="avatar" src="${u.avatar}" alt="" title="点击设置头像">` : `<div class="ava" id="avatar" title="点击设置头像"></div>`;
  const admin = u.is_admin ? '<span class="badge-admin">管理员</span>' : '';
  panel.innerHTML = `
    ${ava}
    <div class="meta">
      <div class="name">${esc(u.username)}${admin}</div>
      <div class="sub">${esc(u.email)}</div>
    </div>
    <button class="auth-btn" id="btn-logout">退出</button>`;
  $('#btn-logout').onclick = async () => {
    // 退出前释放听歌时长记录权，避免其它端一直以为网页端占用
    try {
      if (typeof ListenSession !== 'undefined') ListenSession.release();
    } catch (e) {}
    await API.post('api/auth.php?action=logout', {});
    State.user = null;
    renderAuth();
    refreshRate();
    toast('已退出登录');
  };
  const avatarEl = $('#avatar');
  if (avatarEl) {
    avatarEl.style.cursor = 'pointer';
    avatarEl.onclick = openAvatarSetting;
  }
  // 用户中心入口（所有登录用户）
  if (!u.is_admin && !u.is_system) {
    const ub = document.createElement('button');
    ub.className = 'icon-btn';
    ub.title = '用户中心';
    ub.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>';
    ub.onclick = () => (location.href = 'user/index.php');
    $('#tools').prepend(ub);
  }
  if (u.is_admin) {
    const ab = document.createElement('button');
    ab.className = 'icon-btn';
    ab.title = '管理面板';
    ab.innerHTML = SVG.admin;
    // 管理员面板已迁到独立站点 admin.modern-chat.top（统一账号 + 独立会话）
    ab.onclick = () => window.open('https://admin.modern-chat.top/', '_blank', 'noopener');
    $('#tools').prepend(ab);
  }
}

// ============ 聚合登录（SSO） ============
// 统一账号入口：把用户送到聚合登录中心（login.modern-chat.top），
// 授权后由 /api/sso.php 回调建立本站会话。
function startSSOLogin() {
  location.href = 'api/sso.php?next=' + encodeURIComponent('/');
}

// 回调失败时（?sso_error=...）在首页给一次提示
function checkSSOError() {
  try {
    const p = new URLSearchParams(location.search);
    const msg = p.get('sso_error');
    if (msg) {
      toast('统一账号登录失败：' + msg, 5000);
      history.replaceState({}, '', location.pathname + location.hash);
    }
  } catch (e) {}
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/**
 * 把要交给浏览器的资源地址统一升级为 HTTPS。
 *
 * 站点跑在 HTTPS 下，浏览器会硬性拦截 http:// 资源（Mixed Content）：
 * 音频表现为「有进度没声音」或直接播放失败，图片直接裂图。
 *
 * 注意只处理 http:// 开头；data: / blob: / 相对路径原样返回。
 */
function toHttpsUrl(u) {
  return (typeof u === 'string' && u.indexOf('http://') === 0)
    ? 'https://' + u.slice(7) : u;
}

/**
 * 图片地址 -> 可安全加载的地址。
 *
 * 实测（2026-11-07）：
 *   · 网易 p4.music.126.net 的 https 稳定（6/6）
 *   · 酷我 img1/img4 的 https 极不稳定（0~3/6，404 或超时）
 * 所以不能一律直连 https，必须给易失败的域名走本站图片代理
 * （api/img_proxy.php 由服务端抓取后同源输出，实测 3/3 稳定，且带本地缓存）。
 *
 * 策略：酷我 / 酷狗 走代理；其余（网易/QQ/咪咕）直连 https，省一层开销。
 */
var _IMG_PROXY_HOSTS = ['kuwo.cn', 'kugou.com', 'kgimg.com'];
function imgSrc(u) {
  if (typeof u !== 'string' || u === '') return '';
  // data: / blob: / 本站相对路径：直接用
  if (u.indexOf('data:') === 0 || u.indexOf('blob:') === 0) return u;
  var https = (u.indexOf('http://') === 0) ? 'https://' + u.slice(7) : u;
  if (https.indexOf('https://') !== 0) return https;   // 相对路径
  var host = '';
  try { host = (new URL(https)).hostname.toLowerCase(); } catch (e) { return https; }

  // 本站自己的图（/pic/、/assets/、/uploads/ 等）绝不能走代理：
  // 一是没必要，二是代理白名单本来就只放第三方，绕进来会被 403。
  try { if (host === (new URL(location.href)).hostname) return https; } catch (e) {}

  var useProxy = false;
  for (var i = 0; i < _IMG_PROXY_HOSTS.length; i++) {
    var sfx = '.' + _IMG_PROXY_HOSTS[i];
    if (host === _IMG_PROXY_HOSTS[i] || host.slice(-sfx.length) === sfx) { useProxy = true; break; }
  }
  if (!useProxy) return https;
  try {
    var b64 = btoa(unescape(encodeURIComponent(https)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return 'api/img_proxy.php?u=' + b64;
  } catch (e) {
    return https;
  }
}

// ============ 极验 GeeTest v4 验证码 ============
var _geetestCaptcha = null;
var _geetestResult = null;
function loadGeetestSDK(cb) {
  if (window.initGeetest4) { cb(); return; }
  var s = document.createElement('script');
  s.src = 'https://static.geetest.com/v4/gt4.js';
  s.onload = cb;
  s.onerror = function() { toast('验证码组件加载失败，请检查网络'); };
  document.head.appendChild(s);
}
function initGeetestCaptcha(onSuccess) {
  var gid = window.__MP_GEETEST_ID__ || '';
  if (!gid) { onSuccess(); return; }
  _geetestResult = null;
  loadGeetestSDK(function() {
    if (!window.initGeetest4) { onSuccess(); return; }
    initGeetest4({
      captchaId: gid,
      product: 'float',
      language: 'zho',
    }, function(captchaObj) {
      _geetestCaptcha = captchaObj;
      captchaObj.appendTo('#geetest-box');
      captchaObj.onSuccess(function() {
        var r = captchaObj.getValidate();
        if (r) {
          _geetestResult = r;
          var btn = document.getElementById('auth-submit');
          if (btn) btn.disabled = false;
        }
      });
      captchaObj.onError(function() {
        _geetestResult = null;
      });
      captchaObj.onClose(function() {
        _geetestResult = null;
      });
    });
  });
}

// ============ 认证模态框 ============
function openAuth(mode) {
  _geetestResult = null;
  _geetestCaptcha = null;
  var m = $('#auth-modal');
  m.querySelector('#auth-title').textContent = mode === 'login' ? '登录' : '注册';
  var emailField = mode === 'register'
    ? '<div class="field"><label>邮箱</label><input id="f-email" type="email" placeholder="用于找回与接收通知"></div>'
    : '';
  var antiBot = mode === 'register'
    ? '<div class="field" style="position:absolute;left:-9999px;top:-9999px;opacity:0;pointer-events:none" aria-hidden="true"><label>公司名称（勿填）</label><input id="f-company" type="text" tabindex="-1" autocomplete="off"></div><input type="hidden" id="f-ts" value="' + Math.floor(Date.now()/1000) + '">'
    : '';
  var captchaBox = mode === 'register'
    ? '<div id="geetest-box" class="field" style="min-height:44px"></div>'
    : '';
  m.querySelector('#auth-fields').innerHTML = ''
    + '<div class="field"><label>' + (mode === 'login' ? '用户名 / 邮箱' : '用户名') + '</label><input id="f-id" placeholder=""></div>'
    + emailField
    + antiBot
    + captchaBox
    + '<div class="field"><label>密码</label><input id="f-pass" type="password" placeholder="6-18位，含大写+小写+数字+特殊符号"></div>';
  m.querySelector('#auth-submit').textContent = mode === 'login' ? '登录' : '注册';
  m.querySelector('#auth-submit').disabled = false;
  m.classList.add('show');
  m.querySelector('#auth-submit').onclick = function() { submitAuth(mode); };
  m.querySelector('.switch-link').innerHTML = mode === 'login'
    ? '还没有账号？<a id="sw">去注册</a>'
    : '已有账号？<a id="sw">去登录</a>';
  m.querySelector('#sw').onclick = function() { openAuth(mode === 'login' ? 'register' : 'login'); };
  // 注册模式下检查是否需要验证码
  if (mode === 'register' && State._captchaRequired) {
    initGeetestCaptcha(function() {});
  }
}
async function submitAuth(mode) {
  var id = $('#f-id').value.trim();
  var pass = $('#f-pass').value;
  if (mode === 'login') {
    var loginToken = (typeof window !== 'undefined' && window.__MP_LOGIN_TOKEN__) || '';
    var r = await API.post('api/auth.php?action=login', { identifier: id, password: pass, login_token: loginToken });
    if (r.error) {
      // 失败后服务端返回新 token，更新前端以便下次使用
      if (r.login_token) window.__MP_LOGIN_TOKEN__ = r.login_token;
      return toast(r.message || '登录失败');
    }
    State.user = r.user;
    if (r.online_token) { try { localStorage.setItem('online_token', r.online_token); } catch(e) {} }
    // 通知其它模块（听歌时长会话等）完成登录
    try { window.dispatchEvent(new CustomEvent('user-login')); } catch(e) {}
  } else {
    var email = $('#f-email').value.trim();
    // 检查是否需要验证码
    if (State._captchaRequired) {
      if (!_geetestResult) {
        toast('请先完成验证码验证');
        return;
      }
    }
    var payload = {
      username: id, email: email, password: pass,
      company_name: $('#f-company') ? $('#f-company').value : '',
      _form_ts: $('#f-ts') ? parseInt($('#f-ts').value, 10) : 0
    };
    // 附加极验验证参数
    if (_geetestResult) {
      payload.lot_number = _geetestResult.lot_number;
      payload.captcha_output = _geetestResult.captcha_output;
      payload.pass_token = _geetestResult.pass_token;
      payload.gen_time = _geetestResult.gen_time;
    }
    var r2 = await API.post('api/auth.php?action=register', payload);
    // 后端要求验证码但前端未展示（注册频率突然变高）
    if (r2.error === 'captcha_required') {
      State._captchaRequired = true;
      var geetestBox = document.getElementById('geetest-box');
      if (geetestBox && !geetestBox.hasChildNodes()) {
        initGeetestCaptcha(function() {});
      }
      toast(r2.message || '请完成验证码验证后再注册');
      return;
    }
    if (r2.error) return toast(r2.message || '注册失败');
    State.user = r2.user;
    if (r2.online_token) { try { localStorage.setItem('online_token', r2.online_token); } catch(e) {} }
    try { window.dispatchEvent(new CustomEvent('user-login')); } catch(e) {}
    if (r2.is_first_admin) toast('您是首位注册用户，已成为管理员');
  }
  $('#auth-modal').classList.remove('show');
  applyTheme(State.settings.theme_color);
  location.reload();
}
function closeAuth() { $('#auth-modal').classList.remove('show'); }

// ============ 限流提示（播放开始时居中显示；管理员不显示；用户/管理员可在设置中关闭） ============
function refreshRate() {
  // 旧控制条下方提示已隐藏
  const box = $('#rate-info');
  if (box) box.textContent = '';
}
// 显示一次居中额度提示：剩余/总次数（传入 rate_remaining 结果）
function showRateTipOnce(rate) {
  const tip = $('#rate-tip');
  if (!tip) return;
  // 管理员不显示（is_admin=true，cap=-1）；设置中关了也不显示
  if (!rate || rate.is_admin) return;
  if (State.settings && State.settings._hide_rate_tip) return;
  const cap = Math.max(0, (rate.cap ?? 500));
  const rem = Math.max(0, (rate.remaining ?? cap));
  $('#rate-tip-used').textContent = String(rem);
  $('#rate-tip-cap').textContent = String(cap);
  tip.classList.add('show');
  clearTimeout(showRateTipOnce._t);
  showRateTipOnce._t = setTimeout(() => {
    tip.classList.remove('show');
  }, 2200);
}

// ============ 歌单 ============
async function loadSongs() {
  const r = await API.get('api/song.php');
  if (r.ok) {
    State.songs = r.songs;
    renderPlaylist();
  }
}
function renderPlaylist() {
  // 在线歌单视图（在线临时/已保存在线歌单）激活时，交给在线模块渲染主列表
  if (window.OnlineTempPlaylist && window.OnlineTempPlaylist.isActive()) {
    window.OnlineTempPlaylist.renderInto();
    return;
  }
  const list = $('#playlist');
  if (!State.songs.length) {
    list.innerHTML = '<div class="limited-note">暂无歌曲，请联系管理员上传</div>';
    return;
  }
  list.innerHTML = State.songs
    .map((s, i) => {
      const cover = s.cover_url ? `<img class="t-cover" src="${esc(s.cover_url)}" onerror="this.style.visibility='hidden'">` : '<div class="t-cover"></div>';
      const dur = s.duration ? fmtTime(s.duration) : '--:--';
      const hiddenBadge = (s.hidden && State.user && State.user.is_admin)
        ? '<span class="hidden-badge">隐藏</span>'
        : '';
      return `<div class="track ${i === State.index ? 'active' : ''}" data-i="${i}">
        <div class="t-idx">${i + 1}</div>
        ${cover}
        <div class="t-main">
          <div class="t-title">${esc(s.title)}${hiddenBadge}</div>
          <div class="t-sub">${esc(s.artist || '未知艺人')}${s.album ? ' · ' + esc(s.album) : ''}</div>
        </div>
        <div class="t-dur">${dur}</div>
      </div>`;
    })
    .join('');
  $$('#playlist .track').forEach((el) => {
    el.onclick = () => playIndex(parseInt(el.dataset.i, 10));
  });
}
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ============ 主页面深链（新模式）：music=local|online ============
// ?music=local&search=关键词&choose=N(可选)        → 搜索整库本地歌曲并播放第 N 首
// ?music=local&list_id=歌单ID&choose=N(可选)       → 按 ID 加载未隐藏歌单并播放第 N 首
// ?music=local&list=歌单名&choose=N(可选)          → 按名称加载未隐藏歌单并播放第 N 首
// ?music=local&music_list_uuid=UUID&choose=N(可选) → 按 UUID 加载歌单（支持隐藏）并播放第 N 首
// ?music=online&search=关键词&choose=N&source=wy&page=P → 指定音源搜索在线歌曲并播放第 N 首（source 必填，page 可选）
// ?search=关键词（兼容旧 ?music=关键词）              → 未传 music 时默认按本地歌曲搜索
// 歌词优先级（local）：lxlyric > yrc > lrc（本地无 lxlyric，实际为 yrc > lrc，loadLyrics 已实现）
// 在线歌曲沿用原有解析逻辑（playOnlineSongObj 内部已处理换源 / 音质阶梯 / lxlyric>yrc>lrc）
// 登录门禁：未登录先弹登录框；登录成功刷新页面后 URL 仍带参数会自动重放。
function handleMusicModeDeepLink(mode, usp) {
  // 登录门禁：未登录先弹登录框，不加载音频
  if (!State.user) {
    openAuth('login');
    return;
  }
  if (mode === 'local') {
    const uuid = (usp.get('music_list_uuid') || '').trim();
    const listId = parseInt(usp.get('list_id') || '', 10) || 0;
    const listName = (usp.get('list') || '').trim();
    const search = (usp.get('search') || '').trim();
    const choose = parseInt(usp.get('choose') || '1', 10) || 1;
    if (uuid) {
      loadPlaylistByUuid(uuid, choose);
      return;
    }
    if (listId > 0) {
      loadPlaylistById(listId, choose);
      return;
    }
    if (listName) {
      loadPlaylistByName(listName, choose);
      return;
    }
    if (search) {
      playLocalBySearch(search, choose);
      return;
    }
    toast('缺少 search / list / list_id / music_list_uuid 参数');
    return;
  }
  // online：source 必填
  const search = (usp.get('search') || '').trim();
  const choose = parseInt(usp.get('choose') || '1', 10) || 1;
  const page = parseInt(usp.get('page') || '1', 10) || 1;
  const source = usp.get('source');
  const valid = ['kw', 'kg', 'tx', 'wy', 'mg', 'qs'];
  if (!source || valid.indexOf(source) < 0) {
    toast('music=online 时 source 必填，且仅支持 kw/kg/tx/wy/mg/qs');
    return;
  }
  if (!search) { toast('缺少 search 参数'); return; }
  // 切到在线视图前清空本地歌单关联，避免后续自动刷新把列表刷回默认歌单
  State.currentPlaylistId = 0;
  State.sharePlaylistUuid = null;
  const otp = window.OnlineTempPlaylist;
  if (otp && typeof otp.searchAndPlay === 'function') {
    otp.searchAndPlay(search, source, choose, page);
  } else {
    // 在线模块尚未就绪：最多等待 3s 再试
    let waited = 0;
    const t = setInterval(function () {
      waited += 100;
      const o = window.OnlineTempPlaylist;
      if (o && typeof o.searchAndPlay === 'function') {
        clearInterval(t);
        o.searchAndPlay(search, source, choose, page);
      } else if (waited >= 3000) {
        clearInterval(t);
        toast('在线音乐模块未就绪，请刷新页面重试');
      }
    }, 100);
  }
}

// 本地深链：按关键词搜索整个曲库，加载结果到播放列表并播放第 choose 首（1 基）
async function playLocalBySearch(q, choose) {
  try {
    const r = await API.get('api/song.php?q=' + encodeURIComponent(q || ''));
    if (!r || !r.ok || !Array.isArray(r.songs) || !r.songs.length) {
      toast('没有找到相关本地歌曲');
      return;
    }
    State.songs = r.songs;
    State.index = -1;
    State.currentPlaylistId = 0;
    State.sharePlaylistUuid = null;
    renderPlaylist();
    const idx = Math.max(0, Math.min(State.songs.length - 1, (parseInt(choose, 10) || 1) - 1));
    playIndex(idx);
  } catch (e) {
    toast('本地搜索失败');
  }
}

// 深链：按 UUID 加载分享歌单（支持隐藏歌单）
async function loadPlaylistByUuid(uuid, choose) {
  try {
    const r = await API.get('api/playlist.php?action=share_view&uuid=' + encodeURIComponent(uuid));
    if (!r || !r.ok || !r.playlist) {
      toast('歌单不存在或无权访问');
      return;
    }
    State.songs = r.songs || [];
    State.index = -1;
    State.currentPlaylistId = 0;
    State.sharePlaylistUuid = uuid;
    State.sharePlaylistName = r.playlist.name;
    const sel = $('#playlist-select');
    if (sel) {
      sel.innerHTML = '<option value="0" selected>' + esc(r.playlist.name) + ' (分享歌单)</option>';
    }
    const info = $('#playlist-info');
    if (info) info.textContent = (r.songs || []).length + ' 首歌曲 · ' + esc(r.playlist.owner_name || '未知') + ' 创建';
    if (State.playMode === 'shuffle') generateShuffleOrder();
    renderPlaylist();
    if (State.songs.length > 0) {
      const idx = Math.max(0, Math.min(State.songs.length - 1, (parseInt(choose, 10) || 1) - 1));
      playIndex(idx);
    }
  } catch (e) {
    toast('加载歌单失败');
  }
}

// 深链：按名称加载可见歌单（仅未隐藏，list 参数）
async function loadPlaylistByName(name, choose) {
  try {
    const q = String(name).trim().toLowerCase();
    if (!q) { toast('缺少 list 参数'); return; }
    // 若歌单列表未加载，先拉取
    if (!State.playlists || !State.playlists.length) {
      const lr = await API.get('api/playlist.php?action=list');
      if (!lr || !lr.ok) { toast('加载歌单列表失败'); return; }
      State.playlists = lr.playlists || [];
      renderPlaylistSelect();
    }
    const pl = State.playlists.find((p) => String(p.name).trim().toLowerCase() === q);
    if (!pl) { toast('未找到名为「' + esc(name) + '」的歌单'); return; }
    if (typeof loadPlaylistSongs === 'function') {
      await loadPlaylistSongs(pl.id);
    } else {
      const dr = await API.get('api/playlist.php?action=detail&playlist_id=' + pl.id);
      if (!dr || !dr.ok) { toast('加载歌单失败'); return; }
      State.songs = dr.songs || [];
      State.currentPlaylistId = pl.id;
      State.index = -1;
      State.sharePlaylistUuid = null;
      renderPlaylistSelect();
      if (State.playMode === 'shuffle') generateShuffleOrder();
      renderPlaylist();
    }
    if (State.songs.length > 0) {
      const idx = Math.max(0, Math.min(State.songs.length - 1, (parseInt(choose, 10) || 1) - 1));
      playIndex(idx);
    }
  } catch (e) {
    toast('加载歌单失败');
  }
}

// 深链：按歌单 ID 加载（仅未隐藏/启用歌单：detail 接口已做私有校验，无权返回 404）
async function loadPlaylistById(playlistId, choose) {
  try {
    const pid = parseInt(playlistId, 10);
    if (!(pid > 0)) { toast('缺少 list_id 参数'); return; }
    const dr = await API.get('api/playlist.php?action=detail&playlist_id=' + pid);
    if (!dr || !dr.ok || !dr.playlist) {
      toast('歌单不存在或无权访问');
      return;
    }
    State.songs = dr.songs || [];
    State.currentPlaylistId = pid;
    State.index = -1;
    State.sharePlaylistUuid = null;
    State.sharePlaylistName = dr.playlist.name || '歌单';
    // 确保下拉框能显示该歌单（列表里没有则补一个最小条目，避免 select 显示错位）
    if (State.playlists && Array.isArray(State.playlists)) {
      if (!State.playlists.some((p) => p.id === pid)) {
        State.playlists.push({
          id: pid,
          name: dr.playlist.name || ('歌单#' + pid),
          is_private: 0,
          is_default: !!dr.playlist.is_default,
          song_count: State.songs.length
        });
      }
    }
    if (State.playMode === 'shuffle') generateShuffleOrder();
    renderPlaylistSelect();
    renderPlaylist();
    if (State.songs.length > 0) {
      const idx = Math.max(0, Math.min(State.songs.length - 1, (parseInt(choose, 10) || 1) - 1));
      playIndex(idx);
    } else {
      toast('该歌单暂无歌曲');
    }
  } catch (e) {
    toast('加载歌单失败');
  }
}

// 构建分享 URL：参数按优先级 music → music_list_uuid → list → list_id → search → source → page → choose 排序
function buildDeepLinkUrl(params) {
  const order = ['music', 'music_list_uuid', 'list', 'list_id', 'search', 'source', 'page', 'choose'];
  const usp = new URLSearchParams();
  order.forEach(function (k) {
    const v = params[k];
    if (v != null && String(v) !== '') usp.set(k, v);
  });
  const qs = usp.toString();
  return location.origin + location.pathname + (qs ? '?' + qs : '');
}

// 分享当前可分享的歌曲/歌单：在线搜索 / 分享歌单 / 可见歌单 / 审核通过的隐藏歌单
async function shareCurrentMusic() {
  const otp = window.OnlineTempPlaylist;
  // 1) 在线临时搜索视图
  if (otp && otp.isActive && otp.isActive()) {
    const ctx = otp.getSearchContext ? otp.getSearchContext() : null;
    if (ctx && ctx.keyword) {
      const url = buildDeepLinkUrl({
        music: 'online',
        search: ctx.keyword,
        source: ctx.source || 'kw',
        page: ctx.page || 1,
        choose: 1
      });
      await copyShareUrl(url, '在线歌曲链接已复制');
      return;
    }
  }

  // 2) 分享歌单（通过 UUID 深链访问）
  if (State.sharePlaylistUuid) {
    const url = buildDeepLinkUrl({
      music: 'local',
      music_list_uuid: State.sharePlaylistUuid,
      choose: Math.max(1, (State.index >= 0 ? State.index + 1 : 1))
    });
    await copyShareUrl(url, '歌单分享链接已复制');
    return;
  }

  // 3) 当前本地歌单
  if (State.currentPlaylistId > 0 && State.playlists) {
    const pl = State.playlists.find((p) => p.id === State.currentPlaylistId);
    if (pl) {
      if (!pl.is_private) {
        const url = buildDeepLinkUrl({
          music: 'local',
          list: pl.name,
          choose: Math.max(1, (State.index >= 0 ? State.index + 1 : 1))
        });
        await copyShareUrl(url, '歌单链接已复制');
        return;
      }
      // 隐藏歌单：必须有已审核通过的 share_uuid 才能分享
      if (pl.share_uuid && pl.share_status === 'approved') {
        const url = buildDeepLinkUrl({
          music: 'local',
          music_list_uuid: pl.share_uuid,
          choose: Math.max(1, (State.index >= 0 ? State.index + 1 : 1))
        });
        await copyShareUrl(url, '私密歌单分享链接已复制');
        return;
      }
      toast('当前为私密歌单且未通过分享审核，无法分享', true);
      return;
    }
  }

  toast('没有可分享的在线歌曲或歌单', true);
}

async function copyShareUrl(url, msg) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      toast(msg);
      return;
    }
  } catch (e) {}
  // 降级：使用临时 textarea
  const ta = document.createElement('textarea');
  ta.value = url;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    toast(msg);
  } catch (e) {
    toast('复制失败，请手动复制地址栏', true);
  }
  document.body.removeChild(ta);
}

// UUID 过期提示弹窗
function showUuidExpiredModal(msg) {
  const mask = document.createElement('div');
  mask.className = 'modal-mask show';
  mask.innerHTML = `
    <div class="modal modern-modal">
      <div class="modal-icon-wrap">
        <svg viewBox="0 0 24 24" class="modal-icon"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 15h2v-2h-2v2zm0-4h2V7h-2v6z"/></svg>
      </div>
      <h2 class="modal-title">无法播放</h2>
      <p class="modal-desc">${esc(msg || 'UUID已过期，无法播放歌曲')}</p>
      <div class="modal-actions">
        <button class="btn modal-btn-secondary" data-close>知道了</button>
        <button class="btn primary modal-btn-primary" data-home>返回首页</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  mask.querySelector('[data-home]').addEventListener('click', () => { location.href = '/'; });
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
}

// 头像设置弹窗
function openAvatarSetting() {
  if (!State.user) {
    const loginBtn = document.querySelector('.auth-area .btn-login');
    if (loginBtn) loginBtn.click();
    return;
  }
  const current = State.user.avatar || '';
  let selected = current;

  // 预设头像（DiceBear API，免费头像生成服务）
  const presets = [
    { name: 'Lorelei 1', url: 'https://api.dicebear.com/7.x/lorelei/svg?seed=Luna&backgroundColor=b6e3f4' },
    { name: 'Lorelei 2', url: 'https://api.dicebear.com/7.x/lorelei/svg?seed=Max&backgroundColor=ffd5dc' },
    { name: 'Lorelei 3', url: 'https://api.dicebear.com/7.x/lorelei/svg?seed=Zoe&backgroundColor=c0aede' },
    { name: 'Lorelei 4', url: 'https://api.dicebear.com/7.x/lorelei/svg?seed=Leo&backgroundColor=d1d4f9' },
    { name: 'Avataar 1', url: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Felix&backgroundColor=b6e3f4' },
    { name: 'Avataar 2', url: 'https://api.dicebear.com/7.x/avataaars/svg?seed=Aneka&backgroundColor=ffd5dc' },
    { name: 'Bot 1', url: 'https://api.dicebear.com/7.x/bottts/svg?seed=Buddy&backgroundColor=c0aede' },
    { name: 'Bot 2', url: 'https://api.dicebear.com/7.x/bottts/svg?seed=Gizmo&backgroundColor=d1d4f9' },
    { name: '像素 1', url: 'https://api.dicebear.com/7.x/pixel-art/svg?seed=Pixel&backgroundColor=ffdfbf' },
    { name: '像素 2', url: 'https://api.dicebear.com/7.x/pixel-art/svg?seed=Mario&backgroundColor=c0aede' },
    { name: '动物 1', url: 'https://api.dicebear.com/7.x/fun-emoji/svg?seed=Whiskers&backgroundColor=ffd5dc' },
    { name: '动物 2', url: 'https://api.dicebear.com/7.x/fun-emoji/svg?seed=Paws&backgroundColor=b6e3f4' },
  ];

  const mask = document.createElement('div');
  mask.className = 'modal-mask show';
  mask.innerHTML = `
    <div class="modal modern-modal modern-modal-form avatar-modal">
      <div class="modal-head">
        <h2 class="modal-title-left">设置头像</h2>
        <button class="modal-close" data-close>
          <svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="avatar-preview-row">
          <div class="avatar-preview-circle" id="avatar-preview">
            <img src="${esc(current) || presets[0].url}" alt="头像预览">
          </div>
          <div class="avatar-preview-info">
            <div class="avatar-preview-title">当前头像</div>
            <div class="avatar-preview-desc">点击下方预设头像选择，或输入自定义URL</div>
          </div>
        </div>

        <div class="avatar-section-label">预设头像</div>
        <div class="avatar-grid">
          ${presets.map((p, i) => `
            <div class="avatar-item ${current === p.url ? 'selected' : ''}" data-url="${esc(p.url)}" title="${esc(p.name)}">
              <img src="${esc(p.url)}" alt="${esc(p.name)}" loading="lazy">
              <div class="avatar-check">
                <svg viewBox="0 0 24 24"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" fill="currentColor"/></svg>
              </div>
            </div>
          `).join('')}
        </div>

        <div class="avatar-section-label">自定义 URL</div>
        <div class="avatar-url-row">
          <input id="avatar-url" type="url" value="${esc(current)}" placeholder="https://example.com/avatar.jpg">
        </div>

        <div class="avatar-section-label">上传头像</div>
        <div class="avatar-upload-row">
          <button class="btn avatar-upload-btn" id="avatar-upload-btn">
            <input id="avatar-file" type="file" accept="image/jpeg,image/png,image/gif,image/webp">
            <span>
              <svg viewBox="0 0 24 24"><path d="M9 16h6v-5h4l-7-7-7 7h4v5zm-4 2h14v2H5v-2z" fill="currentColor"/></svg>
              选择图片上传
            </span>
          </button>
          <span class="avatar-upload-hint">支持 JPG/PNG/GIF/WEBP，最大 3MB</span>
        </div>

        <div class="avatar-actions-row">
          <button class="btn avatar-reset-btn" id="avatar-reset">
            <svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h19V4z" fill="currentColor"/></svg>
            使用默认头像
          </button>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn modal-btn-secondary" data-close>取消</button>
        <button class="btn primary modal-btn-primary" data-save>保存</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  mask.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });

  // 更新预览
  function updatePreview(url) {
    const preview = document.getElementById('avatar-preview');
    if (preview) {
      const img = preview.querySelector('img');
      if (img) img.src = url || presets[0].url;
    }
  }

  // 选中预设头像
  mask.querySelectorAll('.avatar-item').forEach((item) => {
    item.addEventListener('click', () => {
      mask.querySelectorAll('.avatar-item').forEach((x) => x.classList.remove('selected'));
      item.classList.add('selected');
      selected = item.dataset.url;
      document.getElementById('avatar-url').value = selected;
      updatePreview(selected);
    });
  });

  // 自定义 URL 输入
  document.getElementById('avatar-url').addEventListener('input', (e) => {
    selected = e.target.value.trim();
    updatePreview(selected);
    mask.querySelectorAll('.avatar-item').forEach((x) => {
      x.classList.toggle('selected', x.dataset.url === selected);
    });
  });

  // 重置为默认头像
  document.getElementById('avatar-reset').addEventListener('click', () => {
    selected = '';
    document.getElementById('avatar-url').value = '';
    mask.querySelectorAll('.avatar-item').forEach((x) => x.classList.remove('selected'));
    updatePreview(State.settings.default_cover || presets[0].url);
    toast('已选择默认头像');
  });

  // 上传头像文件
  const fileInput = document.getElementById('avatar-file');
  const uploadBtn = document.getElementById('avatar-upload-btn');
  if (uploadBtn && fileInput) {
    // 文件 input 已用 CSS 覆盖整个按钮，直接点击 input 即可唤起选择框；
    // 不再通过 JS 间接 click()，避免部分浏览器对隐藏/非可见 file input 的拦截。
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (!f) return;
      if (f.size > 3 * 1024 * 1024) { toast('文件超过 3MB', true); fileInput.value = ''; return; }
      const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
      if (!allowed.includes(f.type)) { toast('仅支持 JPG/PNG/GIF/WEBP', true); fileInput.value = ''; return; }

      const fd = new FormData();
      fd.append('avatar', f);
      uploadBtn.disabled = true;
      uploadBtn.textContent = '上传中...';
      API.postForm('api/avatar.php', fd).then((r) => {
        uploadBtn.disabled = false;
        uploadBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 16h6v-5h4l-7-7-7 7h4v5zm-4 2h14v2H5v-2z" fill="currentColor"/></svg>选择图片上传';
        if (r.error) { toast('上传失败：' + (r.message || r.error), true); return; }
        if (r.ok && r.avatar) {
          selected = r.avatar;
          document.getElementById('avatar-url').value = r.avatar;
          updatePreview(r.avatar);
          mask.querySelectorAll('.avatar-item').forEach((x) => x.classList.remove('selected'));
          State.user.avatar = r.avatar;
          if (r.user) Object.assign(State.user, r.user);
          const av = $('#avatar');
          if (av) av.src = r.avatar;
          toast('头像上传成功');
        }
      }).catch(() => {
        uploadBtn.disabled = false;
        uploadBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 16h6v-5h4l-7-7-7 7h4v5zm-4 2h14v2H5v-2z" fill="currentColor"/></svg>选择图片上传';
        toast('上传失败，请稍后重试', true);
      });
      fileInput.value = '';
    });
  }

  // 保存
  mask.querySelector('[data-save]').addEventListener('click', () => {
    const url = (selected || '').trim();
    API.post('api/profile.php', { avatar: url }).then((r) => {
      if (r.error) { toast('失败：' + (r.message || r.error), true); return; }
      State.user.avatar = url;
      const av = $('#avatar');
      if (av) {
        av.src = url || State.settings.default_cover || '';
      }
      toast('头像已更新');
      close();
    });
  });
}

// ============ 播放控制 ============
// 给音频元素绑定"逐元素"事件监听（timeupdate / play / pause / ended 等）。
// 这些监听与具体 audio 元素绑定，换元素时必须重新绑定，故抽成独立函数复用。
// 注意：#bg-video 的监听与 State.audio 无关，仍留在 ensureAudio 里只绑定一次。
function attachAudioListeners(a) {
  a.addEventListener('timeupdate', onTimeUpdate);
  a.addEventListener('ended', onEnded);
  a.addEventListener('durationchange', () => {
    // 流式模式下 duration 从 Infinity 变为真实值时触发
    if (isFinite(a.duration) && a.duration > 0) {
      $('#dur').textContent = fmtTime(a.duration);
      onTimeUpdate();
    }
  });
  a.addEventListener('loadedmetadata', () => {
    if (isFinite(a.duration)) $('#dur').textContent = fmtTime(a.duration);
  });
  a.addEventListener('canplay', () => {
    $('#dur').textContent = fmtTime(a.duration);
    // 再次尝试播放（兼容 autoplay policy 在用户手势链外的自动播放）
    if (a.paused) a.play().catch(() => {});
  });
  // 一旦真实播放过一次就标记为 true（即使之后被暂停/重播，也保持原状态——视频继续可见）
  // 用来判断「音频从未播过 vs 已播过被暂停」两种 paused 状态，避免首次加载完视频就擅自出现在画面上
  a._hasPlayed = false;
  a.addEventListener('play', () => {
    a._hasPlayed = true;
    $('#btn-play').innerHTML = SVG.pause;
    syncFsToggle(true);
    ensureAudioGraph();
    syncBgVideoPlay();
    // 高潮段视频（#bg-video）也需要跟随音频 play：updateChorus 只在 timeupdate 调用，
    // 暂停恢复时 timeupdate 还没触发，必须在此主动同步一次
    if (typeof syncChorusVideoPlay === 'function') syncChorusVideoPlay();
    // Media Session：推送播放状态到系统
    updateMediaSessionPlaybackState();
  });
  a.addEventListener('pause', () => {
    $('#btn-play').innerHTML = SVG.play;
    syncFsToggle(false);
    syncBgVideoPlay();
    // 高潮段视频（#bg-video）也需要跟随音频 pause：syncBgVideoPlay 只管 #bg-video-main，
    // 不处理高潮段视频，暂停时必须主动暂停 #bg-video，否则视频会继续播放
    if (typeof syncChorusVideoPlay === 'function') syncChorusVideoPlay();
    // Media Session：推送暂停状态到系统
    updateMediaSessionPlaybackState();
  });
  // seek 完成后立即清除拖动标志位，让 onTimeUpdate 重新接管滑块同步
  a.addEventListener('seeked', () => { State.seeking = false; syncBgVideoTime(); });
  // 拖动进度条 / 跳转到指定时间时：把背景视频同步跳到对应时间，画面同步跟随
  a.addEventListener('seeking', syncBgVideoTime);
  // 注意：不再在 seeking 事件里调用 State.player.seek ——
  // StreamPlayer.seek 内部又会设置 audio.currentTime，递归触发 seeking 事件，
  // 加上 onTimeUpdate 把滑块拉回当前位置，三者叠加会导致拖动时卡死。
  a.addEventListener('error', () => toast('音频加载失败'));
}

// 为在线播放准备一个"未被 WebAudio 接管"的音频元素。
// 本地歌曲播放时 ensureAudioGraph 会对 State.audio 调用 createMediaElementSource（用于频谱），
// 而该调用一旦发生就不可撤销：该元素会被永久接管进 WebAudio 图，之后无论换什么 src，
// 音频都会流经这张图。所以若复用同一元素播放跨域在线音频、且第三方未返回 CORS 头，
// 就会被 CORS taint 静音（表现为"进度条在走但没声音"）。
// 因此在线播放前，若当前 State.audio 已被接管，就换一个全新元素并重新绑定监听：
//   · 第三方支持 CORS → online-music.js 阶段一成功，对新元素重新建图 → 有声音也有频谱；
//   · 第三方不支持 CORS → 阶段二置 onlineSpectrumDisabled=true，跳过建图 → 保证有声音。
