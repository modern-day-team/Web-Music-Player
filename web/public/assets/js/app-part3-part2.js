'use strict';
// 续：app-part3.js 拆分（含 init 调用，loader 在 app-part3.js 之后加载）
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// ============ 桌面端全屏按钮 ============
// 点击进入 / 退出全屏，图标随状态切换；可在设置里启用 / 关闭（默认开启）
function applyFullscreenBtnSetting() {
  const btn = document.getElementById('icon-fullscreen');
  if (!btn) return;
  let on = '1';
  try { const ls = loadLocalSettings(); if (ls && ls.fullscreen_btn != null) on = String(ls.fullscreen_btn); } catch (e) {}
  btn.style.display = (on === '0') ? 'none' : '';
}
function updateFullscreenIcon() {
  const btn = document.getElementById('icon-fullscreen');
  if (!btn) return;
  const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
  btn.querySelector('svg').innerHTML = active
    ? '<path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/>'  // 退出全屏
    : '<path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/>';   // 进入全屏
  btn.title = active ? '退出全屏' : '全屏';
  document.body.classList.toggle('is-fullscreen', active);
}
function toggleFullscreen() {
  const el = document.documentElement;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (!fsEl) {
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (req) { try { req.call(el); } catch (e) {} }
  } else {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) { try { exit.call(document); } catch (e) {} }
  }
}
(function () {
  const btn = document.getElementById('icon-fullscreen');
  if (btn) {
    btn.onclick = toggleFullscreen;
    applyFullscreenBtnSetting();
  }
  document.addEventListener('fullscreenchange', updateFullscreenIcon);
  document.addEventListener('webkitfullscreenchange', updateFullscreenIcon);
})();

// ============ 全屏暂停态一键清除频谱（按 C） ============
// 仅当处于「全屏 + 暂停」状态时，按 C 切换「清除频谱」：
//   - 清除后，暂停态画面不再绘制静态频谱（露出背景/封面），保持空白；
//   - 再按一次 C 恢复显示；
//   - 恢复播放会自动复位（见 drawSpectrum 的 frame() liveOk 分支）。
(function () {
  document.addEventListener('keydown', function (e) {
    // 忽略组合键与输入框内的按键，只允许单纯的 C 键
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;
    if (e.key !== 'c' && e.key !== 'C') return;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fsEl) return;                       // 仅全屏模式
    const a = (typeof curAudio === 'function') ? curAudio() : null;
    if (!a || !a.paused) return;             // 仅暂停模式
    State.spectrumCleared = !State.spectrumCleared;
    if (typeof toast === 'function') {
      toast(State.spectrumCleared ? '已清除频谱（按 C 恢复）' : '已恢复频谱');
    }
    // 立即触发一次重绘：暂停态 frame 仍在循环，下一帧自会处理；
    // 额外 kick 一次以防循环恰被挂起（例如刚切回页面），安全幂等。
    if (typeof spectrumKick === 'function') { try { spectrumKick(); } catch (e2) {} }
  });
})();

// ============ 歌单 & 播放模式 ============
const PLAY_MODES = [
  { key: 'list_loop',   label: '列表循环', icon: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>' },
  { key: 'single_loop', label: '单曲循环', icon: '<path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8zm-1.1 11H10v-3.3L9 13v-.7l1.8-.6h.1V16z"/>' },
  { key: 'list_play',   label: '列表播放', icon: '<path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4zm12 0v4l5-3-5-3z"/>' },
  { key: 'shuffle',     label: '随机播放', icon: '<path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/>' },
];

// ============ 离线重试机制 ============
// 列表加载连续失败 5 次后显示离线提示 + 重试按钮
// 点击重试按钮重置次数，重新尝试 5 次；仍失败则继续显示重试按钮
var OfflineRetry = {
  _failCount: 0,
  _maxFails: 5,
  _banner: null,

  // 创建/获取离线提示横幅
  _getBanner: function () {
    if (this._banner) return this._banner;
    var existing = document.getElementById('offline-banner');
    if (existing) { this._banner = existing; return existing; }
    var banner = document.createElement('div');
    banner.id = 'offline-banner';
    banner.innerHTML =
      '<span class="offline-text">页面已离线</span>' +
      '<button class="offline-retry-btn" title="重试">' + SVG.retry + '</button>';
    document.body.appendChild(banner);
    this._banner = banner;
    var self = this;
    banner.querySelector('.offline-retry-btn').onclick = function () {
      self.hide();
      self._failCount = 0;
      loadPlaylists();
    };
    return banner;
  },

  show: function () {
    var b = this._getBanner();
    b.classList.add('show');
  },

  hide: function () {
    var b = this._getBanner();
    b.classList.remove('show');
  },

  // 每次列表加载失败时调用
  fail: function () {
    this._failCount++;
    if (this._failCount >= this._maxFails) {
      this.show();
      return true; // 已达到上限，停止重试
    }
    return false;
  },

  // 成功时重置
  success: function () {
    this._failCount = 0;
    this.hide();
  }
};

async function loadPlaylists() {
  // 内部单次尝试
  async function _tryOnce() {
    const r = await API.get('api/playlist.php?action=list');
    if (r && r.ok) {
      State.playlists = r.playlists || [];
      const def = State.playlists.find((p) => p.is_default) || State.playlists[0];
      State.currentPlaylistId = def ? def.id : 0;
      renderPlaylistSelect();
      // 有深链参数时跳过默认歌单歌曲加载，由后续深链逻辑接管，避免状态竞争
      if (!State._deepLinkPending && State.currentPlaylistId > 0) await loadPlaylistSongs(State.currentPlaylistId);
      return true;
    }
    return false;
  }

  try {
    if (await _tryOnce()) {
      OfflineRetry.success();
      return;
    }
  } catch (e) {}

  // 首次失败 → 逐次重试（最多 5 次）
  if (!loadPlaylists._retrying) {
    loadPlaylists._retrying = true;
    var delay = 1200;
    async function _retryLoop() {
      for (var i = 0; i < OfflineRetry._maxFails; i++) {
        await new Promise(function (r) { setTimeout(r, delay); });
        if (i > 0) delay = Math.min(delay * 1.5, 5000); // 逐次增加延迟，上限 5s
        try {
          if (await _tryOnce()) {
            OfflineRetry.success();
            loadPlaylists._retrying = false;
            return;
          }
        } catch (e) {}
        // 每次失败计数
        if (OfflineRetry.fail()) {
          // 已达 5 次上限，显示重试按钮，停止自动重试
          loadPlaylists._retrying = false;
          return;
        }
      }
      // 兜底：5 次都没成功
      OfflineRetry.show();
      loadPlaylists._retrying = false;
    }
    _retryLoop();
  }
}

function renderPlaylistSelect() {
  const sel = $('#playlist-select');
  if (!sel) return;
  // 在线歌单选项（在线临时歌单 + 已保存到本地的多个在线歌单），追加在本地歌单之后
  const otp = window.OnlineTempPlaylist;
  let extraOpts = '';
  if (otp) {
    const tc = otp.getTempCount();
    if (State.onlinePlaying || tc > 0) {
      extraOpts += '<option value="__online_temp__">在线临时歌单 (' + tc + '首)</option>';
    }
    (otp.getSavedPlaylists() || []).forEach((pl) => {
      const n = pl.songs ? pl.songs.length : 0;
      extraOpts += '<option value="__online_saved_' + esc(pl.key) + '__">在线·' + esc(pl.name) + ' (' + n + '首)</option>';
    });
    (otp.getBoardPlaylists() || []).forEach((pl) => {
      const n = pl.songs ? pl.songs.length : 0;
      extraOpts += '<option value="__online_board_' + esc(pl.key) + '__">榜单·' + esc(pl.name) + ' (' + n + '首)</option>';
    });
  }
  sel.innerHTML = extraOpts + State.playlists.map(p => {
    const privTag = p.is_private ? ' [私]' : '';
    const defTag = p.is_default ? ' [默认]' : '';
    return '<option value="' + p.id + '" ' + (p.id === State.currentPlaylistId ? 'selected' : '') + '>' + esc(p.name) + defTag + privTag + ' (' + p.song_count + '首)</option>';
  }).join('');
  // 渲染后再同步一次显式值：保证下拉框显示与"当前歌单"严格一致
  // （防止某些浏览器对动态重写 innerHTML 后 selected 属性的还原行为导致显示与内容错位）
  const onlineKey = (otp && otp.isActive()) ? otp.currentViewKey() : null;
  const curVal = onlineKey ? String(onlineKey) : String(State.currentPlaylistId);
  if (Array.prototype.some.call(sel.options, function (o) { return o.value === curVal; })) {
    sel.value = curVal;
  }
  sel.onchange = function() {
    const v = sel.value;
    // 在线歌单视图：临时歌单 / 已保存在线歌单
    if (v.indexOf('__online_') === 0) {
      if (otp) otp.openView(v);
      return;
    }
    // 从在线视图切回本地歌单：先退出在线视图，再加载本地列表
    if (otp && otp.isActive()) otp.closeView(false);
    const pid = parseInt(v, 10);
    if (pid > 0 && pid !== State.currentPlaylistId) {
      loadPlaylistSongs(pid);
      // 仅记录本次选择（页面打开时固定从默认歌单开始，不回读此项）
      saveLocalSettings({ current_playlist_id: pid });
    } else if (otp) {
      // 选回的正是当前本地歌单：也需要把列表从在线视图恢复成 local 渲染
      otp.closeView(true);
    }
  };
}

async function loadPlaylistSongs(playlistId) {
  try {
    const r = await API.get('api/playlist.php?action=detail&playlist_id=' + playlistId);
    if (r && r.ok) {
      State.currentPlaylistId = playlistId;
      State.songs = r.songs;
      State.index = -1;
      const realCount = (r.songs || []).length;
      // 同步当前歌单数量到 State.playlists，避免下拉/信息区显示旧数字
      if (State.playlists && Array.isArray(State.playlists)) {
        const cur = State.playlists.find((p) => p.id === playlistId);
        if (cur) cur.song_count = realCount;
      }
      const info = $('#playlist-info');
      if (info && r.playlist) {
        const p = r.playlist;
        const ownerTag = p.is_default ? '' : ' · ' + esc(p.owner_name) + ' 创建';
        info.textContent = realCount + ' 首歌曲' + ownerTag;
      }
      renderPlaylistSelect();
      if (State.playMode === 'shuffle') generateShuffleOrder();
      renderPlaylist();
      OfflineRetry.success();
    }
  } catch (e) {}
}

// ============ 歌单歌曲列表自动刷新（每 60s）============
// 目的：别人往歌单里加/删歌后，正在播放页面的列表能自动跟上。
// 原则：静默刷新，绝不打断当前播放与进度；页面隐藏时暂停轮询。
const PLAYLIST_REFRESH_MS = 60000;
function refreshPlaylistSongs() {
  const pid = State.currentPlaylistId;
  if (!pid || pid <= 0) return;
  // 在线视图激活时不刷新本地歌单，避免列表被刷回默认歌单
  const otp = window.OnlineTempPlaylist;
  if (otp && otp.isActive && otp.isActive()) return;
  if (document.hidden) return;       // 后台标签页不刷新
  if (State.seeking) return;         // 正在拖进度条时不刷新，避免与交互打架
  if (refreshPlaylistSongs._busy) return;
  refreshPlaylistSongs._busy = true;
  API.get('api/playlist.php?action=detail&playlist_id=' + pid + '&_t=' + Date.now()).then((r) => {
    refreshPlaylistSongs._busy = false;
    if (!r || !r.ok) return;
    // 期间用户已切换歌单 → 丢弃过期响应
    if (State.currentPlaylistId !== pid) return;
    const next = r.songs || [];
    const prevLen = State.songs.length;
    // 记录当前播放歌曲，刷新后保持它的下标（列表可能增删/换序）
    const curId = (State.index >= 0 && State.songs[State.index]) ? State.songs[State.index].id : null;
    State.songs = next;
    if (curId != null) {
      State.index = next.findIndex((s) => s.id === curId); // 找不到 = -1（该歌已被移出歌单，音频继续放完）
    } else if (State.index >= 0) {
      State.index = -1;
    }
    // 同步数量到下拉与信息区
    if (State.playlists && Array.isArray(State.playlists)) {
      const cur = State.playlists.find((p) => p.id === pid);
      if (cur) cur.song_count = next.length;
    }
    const info = $('#playlist-info');
    if (info && r.playlist) {
      const p = r.playlist;
      const ownerTag = p.is_default ? '' : ' · ' + esc(p.owner_name) + ' 创建';
      info.textContent = next.length + ' 首歌曲' + ownerTag;
    }
    renderPlaylistSelect();
    // 随机播放：列表长度变化时重建随机序列，避免索引越界
    if (State.playMode === 'shuffle' && next.length !== prevLen) generateShuffleOrder();
    renderPlaylist();
  }).catch(() => { refreshPlaylistSongs._busy = false; });
}
function startPlaylistAutoRefresh() {
  if (startPlaylistAutoRefresh._started) return;
  startPlaylistAutoRefresh._started = true;
  setInterval(() => { if (!document.hidden) refreshPlaylistSongs(); }, PLAYLIST_REFRESH_MS);
  // 切回页面立刻刷新一次
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPlaylistSongs(); });
}

function cyclePlayMode() {
  const modes = PLAY_MODES.map(function(m) { return m.key; });
  const curIdx = modes.indexOf(State.playMode);
  const nextIdx = (curIdx + 1) % modes.length;
  State.playMode = modes[nextIdx];
  updateModeButton();
  if (State.playMode === 'shuffle') generateShuffleOrder();
  saveLocalSettings({ play_mode: State.playMode });
  toast(PLAY_MODES[nextIdx].label);
}

