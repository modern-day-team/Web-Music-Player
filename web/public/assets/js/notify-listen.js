// ============ 通知系统 ============
const Notify = {
  unread: 0,
  pollTimer: null,

  init() {
    this.loadUnread();
    this.startPolling();
    this.renderIcon();
    this.bindIcon();
  },

  renderIcon() {
    const tools = document.getElementById('tools');
    if (!tools) return;
    if (document.getElementById('notify-btn')) return;

    const btn = document.createElement('button');
    btn.className = 'icon-btn';
    btn.id = 'notify-btn';
    btn.title = '通知';
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>';
    btn.addEventListener('click', () => Notify.openPanel());

    const badge = document.createElement('span');
    badge.className = 'notify-badge';
    badge.id = 'notify-badge';
    badge.style.display = 'none';
    btn.appendChild(badge);

    tools.insertBefore(btn, tools.firstChild);
  },

  updateBadge(count) {
    this.unread = count;
    const badge = document.getElementById('notify-badge');
    if (!badge) return;
    if (count > 0) {
      badge.style.display = 'flex';
      badge.textContent = count > 99 ? '99+' : count;
    } else {
      badge.style.display = 'none';
    }
  },

  async loadUnread() {
    try {
      const r = await API.get('api/notification.php?action=unread_count');
      if (r.ok) this.updateBadge(r.unread_count || 0);
    } catch (e) {}
  },

  startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this.loadUnread(), 60000); // 每分钟轮询
  },

  bindIcon() {
    // icon is rendered in renderIcon()
  },

  async openPanel() {
    // 未登录：弹出登录框
    if (typeof State === 'undefined' || !State.user || !State.user.id) {
      const loginBtn = document.querySelector('.auth-area .btn-login');
      if (loginBtn) { loginBtn.click(); return; }
      // 找不到登录按钮时降级提示
      toast('请先登录', true);
      return;
    }
    try {
      const r = await API.get('api/notification.php?action=list&limit=30');
      if (!r.ok) { toast('加载失败', true); return; }
      this.showModal(r.notifications || []);
    } catch (e) { toast('加载失败', true); }
  },

  showModal(list) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask show';
    const items = list.length === 0
      ? '<div class="notify-empty">暂无通知</div>'
      : list.map(n => {
          const time = (n.created_at || '').substring(0, 19).replace('T', ' ');
          const typeTag = n.type === 'broadcast' ? '<span class="notify-tag broadcast">全体</span>'
            : n.type === 'admin' ? '<span class="notify-tag admin">管理员</span>'
            : n.type === 'system' ? '<span class="notify-tag system">系统</span>' : '';
          return `<div class="notify-item ${n.is_read ? 'read' : 'unread'}" data-id="${n.id}">
            <div class="notify-head">
              <span class="notify-title">${esc(n.title)}</span>
              ${typeTag}
            </div>
            <div class="notify-content">${esc(n.content)}</div>
            <div class="notify-time">${time}</div>
          </div>`;
        }).join('');

    mask.innerHTML = `
      <div class="modal modern-modal notify-modal">
        <div class="modal-head">
          <h2 class="modal-title-left">通知中心</h2>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="btn-ghost" id="notify-read-all" style="font-size:12px;padding:5px 12px;border-radius:8px;border:1px solid var(--line-strong);background:transparent;color:var(--text);cursor:pointer;transition:0.15s">全部已读</button>
            <button class="modal-close" data-close>
              <svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
            </button>
          </div>
        </div>
        <div class="modal-body notify-list">${items}</div>
      </div>`;

    document.body.appendChild(mask);
    mask.querySelector('[data-close]').onclick = () => mask.remove();
    mask.addEventListener('click', e => { if (e.target === mask) mask.remove(); });

    // 全部已读
    mask.querySelector('#notify-read-all').onclick = async () => {
      await API.post('api/notification.php?action=read', { all: true });
      list.forEach(n => n.is_read = 1);
      mask.querySelectorAll('.notify-item').forEach(el => { el.classList.remove('unread'); el.classList.add('read'); });
      this.updateBadge(0);
    };

    // 点击单条标记已读并展开详情
    mask.querySelectorAll('.notify-item').forEach(el => {
      el.onclick = async () => {
        const id = parseInt(el.dataset.id, 10);
        if (!el.classList.contains('read')) {
          await API.post('api/notification.php?action=read', { id });
          el.classList.remove('unread');
          el.classList.add('read');
          this.updateBadge(Math.max(0, this.unread - 1));
        }
      };
    });
  },
};

// ============ 听歌时长统计（按实际播放秒数累计，本地持久化 + 服务端核对） ============
const ListenTime = {
  db: null,
  dbName: 'MusicListenTime',
  storeName: 'sessions',
  startTime: 0,          // 当前歌曲开始播放的本地时间戳（毫秒）
  accumulatedSec: 0,     // 当前会话已累积但未上传的秒数
  pendingSec: 0,         // 本地未同步到服务器的秒数（跨页面/刷新保留）
  uploadTimer: null,
  currentSongId: 0,
  pendingKey: 'mp_pending_listen_seconds',
  reconciling: false,
  // 60 秒上传节流：两次实际 POST 之间至少间隔 60s，防止"暂停后再暂停"
  // 触发多次上传、同一段秒数被重复计为分钟导致刷时间。
  lastUploadAt: 0,       // 上一次真正发起 POST 的本地时间戳（毫秒）
  uploadInFlight: false, // 当前是否有正在 in-flight 的上传请求
  UPLOAD_INTERVAL_MS: 60 * 1000,

  init() {
    if (this._inited) return;
    this._inited = true;
    this.initDB();
    this.loadPending();
    this.bindEvents();
    // 30 分钟自动同步一次
    this.uploadTimer = setInterval(() => this.upload(), 30 * 60 * 1000);
    // 切到后台时立即同步
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.upload();
    });
    // 页面关闭/隐藏前尽最大努力发送一次
    window.addEventListener('beforeunload', () => this.sendBeacon());
    window.addEventListener('pagehide', () => this.sendBeacon());
    // 进入页面后先与服务器核对：本地如有未同步记录则上传，上传后再核对一次
    this.reconcile();
  },

  initDB() {
    try {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = e => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = e => { this.db = e.target.result; };
      req.onerror = () => { this.db = null; };
    } catch (e) { this.db = null; }
  },

  // 从 localStorage 读取上次未同步的秒数（页面关闭/异常退出时保留）
  loadPending() {
    try {
      const raw = localStorage.getItem(this.pendingKey);
      this.pendingSec = raw ? Math.max(0, parseFloat(raw) || 0) : 0;
    } catch (e) { this.pendingSec = 0; }
  },

  savePending() {
    try {
      localStorage.setItem(this.pendingKey, String(Math.max(0, this.pendingSec)));
    } catch (e) {}
  },

  bindEvents() {
    // 使用 curAudio() 统一监听播放/暂停/结束（兼容原生 audio 与 BufferSourcePlayer）
    const attach = () => {
      const audio = (typeof curAudio === 'function') ? curAudio() : (document.getElementById('audio-player') || (State && State.audio));
      if (!audio) { setTimeout(attach, 1000); return; }
      // 避免重复绑定
      if (audio._listenTimeBound) return;
      audio._listenTimeBound = true;
      audio.addEventListener('play', () => this.startTracking());
      audio.addEventListener('pause', () => this.stopTracking());
      audio.addEventListener('ended', () => this.stopTracking());
    };
    attach();
  },

  startTracking() {
    if (typeof ListenSession !== 'undefined' && ListenSession.disabled) return;
    if (this.disabled) return;
    if (this.startTime > 0) return;
    this.startTime = Date.now();
  },

  stopTracking() {
    if (this.startTime === 0) return;
    const elapsed = (Date.now() - this.startTime) / 1000;
    this.addElapsed(elapsed);
    this.startTime = 0;
    // 暂停时立即尝试同步（>=1 分钟就发，避免用户频繁暂停切歌丢失时间）
    if (this.pendingSec >= 60) this.upload();
  },

  // 把实际播放秒数加入本地累积与待同步池
  addElapsed(sec) {
    if (typeof ListenSession !== 'undefined' && ListenSession.disabled) return;
    if (this.disabled) return;
    if (sec <= 0) return;
    this.accumulatedSec += sec;
    this.pendingSec += sec;
    this.savePending();
  },

  setCurrentSong(id) {
    // 换歌时结算上一首实际播放时间，立即开始为下一首计时
    if (this.currentSongId > 0 && this.currentSongId !== id && this.startTime > 0) {
      const elapsed = (Date.now() - this.startTime) / 1000;
      this.addElapsed(elapsed);
      this.startTime = Date.now();
    }
    this.currentSongId = id || 0;
  },

  // 与服务器核对：先取服务端时长，上传本地未同步记录，再取一次确认一致
  async reconcile() {
    const user = State && State.user;
    if (!user || this.reconciling) return;
    this.reconciling = true;

    let attempts = 0;
    const maxAttempts = 3;
    while (attempts < maxAttempts) {
      attempts++;
      try {
        // 1) 获取服务器当前时长
        const before = await API.get('api/listen_time.php?action=mine');
        if (!before.ok) break;
        const beforeTotal = before.user_total || 0;

        // 2) 把当前播放中的时间也算进 pending
        this.checkpoint();

        // 3) 上传本地未同步的分钟数（受 60s 节流保护）
        const minutes = Math.floor(this.pendingSec / 60);
        if (minutes <= 0) break; // 没有待同步数据，核对完成

        if (!this._canUploadNow()) break; // 60s 节流：跳过此次核对，等下次触发再补

        const r = await this._postListenTime(minutes);
        if (r.ok) {
          // 4) 再次核对：服务器总时长应至少增加 uploadedMinutes
          const after = await API.get('api/listen_time.php?action=mine');
          if (after.ok && (after.user_total - beforeTotal) >= minutes) {
            break; // 核对一致
          }
          // 不一致则继续循环重试（最多 maxAttempts 次）
        } else {
          // 服务端明确拒绝，不再盲目重试
          break;
        }
      } catch (e) { break; }
    }

    this.reconciling = false;
  },

  // 60 秒节流判定：true 表示现在允许发起一次新的 POST
  _canUploadNow() {
    if (this.uploadInFlight) return false;
    if (this.lastUploadAt > 0 && (Date.now() - this.lastUploadAt) < this.UPLOAD_INTERVAL_MS) return false;
    return true;
  },

  // 内部统一的 POST 提交：打上节流戳 + 维护 in-flight 标记，简化多入口逻辑
  async _postListenTime(minutes) {
    if (this.uploadInFlight) return { ok: false, error: 'busy' };
    this.uploadInFlight = true;
    try {
      const r = await API.post('api/listen_time.php?action=submit', {
        minutes: minutes,
        song_id: this.currentSongId,
        csrf: window.__MP_CSRF__ || '',
        page_token: window.__MP_PAGE_TOKEN__ || '',
        page_key: window.__MP_PAGE_KEY__ || '',
      });
      // 成功后才计入「上次上传时间」与「扣减本地 pending」——失败则不动，等下次再试
      if (r && r.ok) {
        this.lastUploadAt = Date.now();
        this.pendingSec -= minutes * 60;
        this.accumulatedSec = Math.max(0, this.accumulatedSec - minutes * 60);
        this.savePending();
      }
      return r;
    } catch (e) {
      return { ok: false, error: 'network' };
    } finally {
      this.uploadInFlight = false;
    }
  },

  // 把当前播放中的时间合并到累积池（不重置 startTime，保证连续性）
  checkpoint() {
    if (this.startTime > 0) {
      const elapsed = (Date.now() - this.startTime) / 1000;
      this.addElapsed(elapsed);
      this.startTime = Date.now();
    }
  },

  async upload() {
    const user = State && State.user;
    if (!user) return;
    this.checkpoint();
    const minutes = Math.floor(this.pendingSec / 60);
    if (minutes <= 0) return;
    // 60s 节流：距上次成功上传不到 60s 直接跳过，pending 保留到下个触发点再发
    if (!this._canUploadNow()) return;

    try {
      const r = await this._postListenTime(minutes);
      if (!r || !r.ok) {
        // 服务端拒绝或网络失败，保留 pending 等下次核对
        this.saveToDB(minutes);
      }
    } catch (e) {
      // 网络失败，保留 pending 下次自动上传
      this.saveToDB(minutes);
    }
  },

  sendBeacon() {
    const user = State && State.user;
    if (!user) return;
    this.checkpoint();
    const minutes = Math.floor(this.pendingSec / 60);
    if (minutes <= 0) return;
    // sendBeacon 用于页面关闭前最后补救，必须真实发出，不走 60s 节流；
    // 但仍要避免与已 in-flight 的常规 upload 重复扣减 pending。
    if (this.uploadInFlight) {
      // in-flight 的常规 upload 已经在路上并会扣减 pending，这里直接信任它
      return;
    }

    try {
      const data = new Blob([JSON.stringify({
        minutes: minutes,
        song_id: this.currentSongId,
        csrf: window.__MP_CSRF__ || '',
        page_token: window.__MP_PAGE_TOKEN__ || '',
        page_key: window.__MP_PAGE_KEY__ || '',
      })], { type: 'application/json' });
      const ok = navigator.sendBeacon('api/listen_time.php?action=submit', data);
      if (ok) {
        // sendBeacon 真正发出去了才扣减（防止与 in-flight 常规 upload 重复扣减）
        this.lastUploadAt = Date.now();
        this.pendingSec -= minutes * 60;
        this.accumulatedSec = Math.max(0, this.accumulatedSec - minutes * 60);
        this.savePending();
      } else {
        this.saveToDB(minutes);
      }
    } catch (e) {
      this.saveToDB(minutes);
    }
  },

  saveToDB(minutes) {
    if (!this.db) return;
    try {
      const tx = this.db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).add({
        minutes: minutes,
        song_id: this.currentSongId,
        timestamp: Date.now(),
      });
    } catch (e) {}
  },
};

// ============ 听歌时长会话仲裁（与 PC 客户端互斥） ============
const ListenSession = {
  deviceId: '',
  disabled: false,
  timer: null,

  // 登录态判定：普通用户的 id 在服务端被隐藏，但前端仍会有 user_uuid / username
  loggedIn() {
    if (typeof State === 'undefined' || !State.user) return false;
    const u = State.user;
    return !!(u.id || u.user_uuid || u.username);
  },

  // 初始化（幂等）：只会真正执行一次，避免重复创建定时器/重复注册
  init() {
    if (!this.loggedIn()) {
      // 自动登录尚未完成：等待登录事件，不轮询重试（避免无限 register）
      return;
    }
    if (this._inited) {
      // 已初始化：只确保登记一次（若当前不是本端，交给 poll/用户按钮处理）
      return;
    }
    this._inited = true;
    try {
      this.deviceId = localStorage.getItem('mp_listen_device_id') || '';
      if (!this.deviceId) {
        this.deviceId = (window.crypto && crypto.randomUUID)
          ? crypto.randomUUID()
          : 'web-' + Date.now() + '-' + Math.random().toString(16).slice(2);
        localStorage.setItem('mp_listen_device_id', this.deviceId);
      }
    } catch (e) {}
    // 只注册一次
    this.register(false);
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.poll(), 20000);
    // 首次状态检查延后，避免与 register 同时打两次
    setTimeout(() => this.poll(), 1500);
  },

  // 重置（退出登录时调用，允许下次登录重新初始化）
  reset() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this._inited = false;
    this.disabled = false;
  },

  // steal=true：登录后抢占；false：页面加载时仅认领空位
  async register(steal) {
    // 防抖：1.5 秒内同一模式不重复请求，避免页面多处调用造成刷接口
    const now = Date.now();
    const key = steal ? 'steal' : 'auto';
    if (this._regBusy) {
      console.log('[ListenSession] register 跳过：已有请求进行中');
      return;
    }
    if (this._lastRegAt && this._lastRegKey === key && now - this._lastRegAt < 1500) {
      console.log('[ListenSession] register 跳过：1.5s 内重复调用');
      return;
    }
    this._regBusy = true;
    this._lastRegAt = now;
    this._lastRegKey = key;
    try {
      const r = await API.post('api/listen_session.php?action=register', {
        client: 'web',
        device_id: this.deviceId,
        device_name: (navigator.platform || '网页端'),
        steal: steal ? 1 : 0
      });
      console.log('[ListenSession] register steal=', !!steal, '->', r);
      if (!r || !r.ok) return;

      if (r.skipped) {
        // 已被客户端（含手动抢占保护期）占用：本页不抢，停止计时并提示
        if (!this.disabled) {
          this.disabled = true;
          const msg = '客户端播放器已登录该账号，当前网页端听歌时长不再记录时长，已有时长已上报';
          try {
            toast(msg, true, {
              label: '由本网页记录时长',
              onClick: () => this.takeOver()
            });
          } catch (e) {}
          this.notify('网页端听歌时长已停止记录', msg);
        }
        return;
      }

      // 登记成功：本页恢复记录
      this.disabled = false;
      if (steal) {
        console.log('[ListenSession] 手动抢占成功');
      }
    } catch (e) {
      console.warn('[ListenSession] register 失败', e);
    } finally {
      this._regBusy = false;
    }
  },

  async poll() {
    if (!this.loggedIn()) return;
    try {
      const r = await API.get('api/listen_session.php?action=status');
      if (!r || !r.ok) {
        console.log('[ListenSession] status 非 ok ->', r);
        return;
      }
      const active = r.active_client || '';
      console.log('[ListenSession] status active =', active, 'self disabled =', this.disabled);
      if (active && active !== 'web') {
        // 本页被客户端抢占：先上报已有时间并清零，再停止记录 + 提示 + 系统通知
        if (!this.disabled) {
          this.disabled = true;
          try { ListenTime.checkpoint(); } catch (e) {}
          try { await ListenTime.upload(); } catch (e) {}
          try {
            ListenTime.pendingSec = 0;
            ListenTime.accumulatedSec = 0;
            ListenTime.savePending();
          } catch (e) {}
          const msg = '客户端播放器已登录该账号，当前网页端听歌时长不再记录时长，已有时长已上报';
          try {
            toast(msg, true, {
              label: '由本网页记录时长',
              onClick: () => this.takeOver()
            });
          } catch (e) {}
          this.notify('网页端听歌时长已停止记录', msg);
        }
      } else if (active === 'web') {
        // 本页仍是记录方：心跳续期
        if (this.disabled) {
          this.disabled = false;
          try { toast('网页端已恢复记录听歌时长', false); } catch (e) {}
        }
        this.heartbeat();
      }
    } catch (e) {}
  },

  // 抢回记录权（用户点击「由本网页记录时长」）
  async takeOver() {
    try {
      // steal 同时放 query，确保服务端一定能读到
      const r = await API.post('api/listen_session.php?action=register&steal=1', {
        client: 'web',
        device_id: this.deviceId,
        device_name: (navigator.platform || '网页端'),
        steal: 1
      });
      if (r && r.ok && !r.skipped) {
        // 写后校验：服务端返回 write_ok 表示已读回确认
        if (r.write_ok === false) {
          const err = (r.debug && r.debug.last_error) || '服务端写入未生效';
          try { toast('切换失败：' + err, false); } catch (e) {}
          return;
        }
        let active = r.active_client || 'web';
        try {
          const s = await API.get('api/listen_session.php?action=status');
          if (s && s.ok) active = s.active_client || active;
        } catch (e) {}
        if (active === 'web') {
          this.disabled = false;
          try { toast('已切换为：由本网页记录听歌时长', false); } catch (e) {}
          if (typeof ListenTime !== 'undefined') ListenTime.init();
        } else {
          try { toast('切换失败：服务器仍记录为 ' + active, false); } catch (e) {}
        }
      } else {
        try { toast('切换失败，请稍后重试', false); } catch (e) {}
      }
    } catch (e) {
      try { toast('切换失败，请稍后重试', false); } catch (err) {}
    }
  },

  // 心跳续期（服务器 90 秒无心跳视为离线并释放记录权）
  heartbeat() {
    if (this.disabled) return;
    try {
      API.post('api/listen_session.php?action=heartbeat', { client: 'web' }).catch(() => {});
    } catch (e) {}
  },

  // 主动释放记录权（退出登录 / 关闭页面）
  release() {
    try {
      const data = JSON.stringify({ client: 'web' });
      if (navigator.sendBeacon) {
        navigator.sendBeacon(
          'api/listen_session.php?action=release',
          new Blob([data], { type: 'application/json' })
        );
      } else {
        API.post('api/listen_session.php?action=release', { client: 'web' }).catch(() => {});
      }
    } catch (e) {}
  },

  notify(title, body) {
    // 1) 页面内黄条提示（保证一定可见，即使系统通知被浏览器拦截）
    try {
      toast(body, true, {
        label: '由本网页记录时长',
        onClick: () => this.takeOver()
      });
    } catch (e) {}

    // 2) 系统通知（权限不足时降级为控制台警告，不影响页面内提示）
    try {
      if (!('Notification' in window)) {
        console.warn('[ListenSession] 浏览器不支持系统 Notification');
        return;
      }
      const show = () => {
        try {
          const n = new Notification(title, { body: body, tag: 'listen-session', renotify: true });
          n.onclick = () => {
            try {
              window.focus();
            } catch (e) {}
            n.close();
          };
        } catch (e) {
          console.warn('[ListenSession] Notification 创建失败', e);
        }
      };
      if (Notification.permission === 'granted') show();
      else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then((p) => {
          if (p === 'granted') show();
          else console.warn('[ListenSession] 用户未授权系统通知');
        });
      } else {
        console.warn('[ListenSession] 系统通知权限被拒绝（页面内黄条提示仍然可见）');
      }
    } catch (e) {}
  },
};

// 尽早申请通知权限（需在用户交互前，浏览器允许无交互请求的会直接授权）
(function () {
  try {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  } catch (e) {}
})();

// 页面关闭/隐藏时释放记录权，避免客户端一直以为被网页端占用
(function () {
  window.addEventListener('pagehide', function () {
    if (typeof ListenSession !== 'undefined') ListenSession.release();
  });
  window.addEventListener('beforeunload', function () {
    if (typeof ListenSession !== 'undefined') ListenSession.release();
  });
})();

// ============ 自动初始化 ============
(function () {
  function loggedIn() {
    if (typeof State === 'undefined' || !State.user) return false;
    const u = State.user;
    return !!(u.id || u.user_uuid || u.username);
  }
  function boot() {
    // 始终渲染通知图标（未登录点击时弹出登录框）
    if (typeof Notify !== 'undefined') {
      Notify.renderIcon();
      Notify.bindIcon();
    }
    // 听歌时长会话：无论是否已登录都尝试初始化（内部会自动等待登录完成）
    if (typeof ListenSession !== 'undefined') ListenSession.init();
    // 登录用户才轮询通知和记录时长
    if (loggedIn()) {
      Notify.loadUnread();
      Notify.startPolling();
      if (typeof ListenTime !== 'undefined') ListenTime.init();
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  // 登录完成（含自动登录）：初始化一次即可，内部幂等
  window.addEventListener('user-login', function () {
    if (typeof Notify !== 'undefined') {
      Notify.loadUnread();
      Notify.startPolling();
    }
    if (typeof ListenTime !== 'undefined') ListenTime.init();
    if (typeof ListenSession !== 'undefined') {
      // init 内部已做幂等与防抖，不会重复注册/重复建定时器
      ListenSession.init();
    }
  });
})();
