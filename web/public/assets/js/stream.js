'use strict';

/**
 * 流式播放器 + IndexedDB 本地缓存
 *
 * 播放优先级：
 * 1. IndexedDB 缓存命中 → 解密 → AudioContext.decodeAudioData → AudioBufferSourceNode（路线A，无Blob URL）
 * 2. MediaSource 加密流式 → fetch 加密数据 + 前端 AES-CTR 解密 → SourceBuffer → audio 播放（路线B，网络只看到加密数据，无 Blob URL）
 * 3. Fallback：整文件加密下载 → 解密 → decodeAudioData → AudioBufferSourceNode（路线C，无 Blob URL）
 *
 * 缓存策略：
 * - 流式播放完成后，把加密数据写入 IndexedDB
 * - 下次播放同一首歌时从 IndexedDB 读取，无需重新下载
 * - 缓存的是加密数据，IndexedDB 被打开也拿到的是密文
 * - 路线A 播放不生成 Blob URL，硬盘上不会出现可双击的 mp3 文件
 */

// ============================================================
// BufferSourcePlayer：模拟 <audio> 元素接口的 AudioBufferSourceNode 播放器
// 路线A：不生成 Blob URL，音频数据只在内存中
// ============================================================
class BufferSourcePlayer {
  constructor(audioCtx, analyser) {
    this._audioCtx = audioCtx;
    this._analyser = analyser;
    this._buffer = null;
    this._source = null;
    this._gainNode = audioCtx.createGain();
    this._gainNode.connect(analyser);
    this._startTime = 0;
    this._offset = 0;
    this._paused = true;
    this._duration = 0;
    this._volume = 1;
    this._listeners = {};
    this._tickId = null;
    this._error = null;
    this.readyState = 0;
    this.preload = '';
    this.style = {};
    this.src = '';
  }

  get currentTime() {
    if (this._paused || !this._source) return this._offset;
    return Math.min(this._duration, this._offset + (this._audioCtx.currentTime - this._startTime));
  }

  set currentTime(t) {
    var wasPlaying = !this._paused;
    this._stopSource();
    this._offset = Math.max(0, Math.min(t, this._duration));
    if (wasPlaying) this._play();
    this._emit('timeupdate');
    this._emit('seeked');
  }

  get duration() { return this._duration; }
  get paused() { return this._paused; }
  get volume() { return this._volume; }
  set volume(v) { this._volume = v; this._gainNode.gain.value = v; }

  get buffered() {
    var d = this._duration;
    return { length: 1, start: function () { return 0; }, end: function () { return d; } };
  }

  get error() { return this._error; }

  set buffer(b) {
    this._buffer = b;
    this._duration = b ? b.duration : 0;
    this._offset = 0;
    this.readyState = 4;
    this._emit('loadedmetadata');
    this._emit('durationchange');
  }

  async play() {
    if (!this._buffer) return Promise.reject(new Error('no_buffer'));
    // 先尝试恢复 AudioContext，避免 suspended 状态下 start 后无输出。
    // 若用户手势仍在，resume 成功；若已被浏览器策略阻止，也继续 start，
    // 后续用户点击/按键会通过 pointerdown 钩子再次 resume。
    if (this._audioCtx.state === 'suspended') {
      try { await this._audioCtx.resume(); } catch (e) {}
    }
    this._play();
    return Promise.resolve();
  }

  _play() {
    this._stopSource();
    this._source = this._audioCtx.createBufferSource();
    this._source.buffer = this._buffer;
    this._source.connect(this._gainNode);
    this._startTime = this._audioCtx.currentTime;
    this._paused = false;
    try { this._source.start(0, Math.max(0, this._offset)); } catch (e) {
      this._error = { message: e.message };
      this._emit('error');
      return;
    }
    this._emit('play');
    this._emit('canplay');
    if (this._tickId) clearInterval(this._tickId);
    this._tickId = setInterval(() => { this._emit('timeupdate'); }, 200);
    this._source.onended = () => {
      if (!this._paused) {
        this._offset = 0;
        this._paused = true;
        clearInterval(this._tickId);
        this._tickId = null;
        this._emit('timeupdate');
        this._emit('ended');
      }
    };
  }

  pause() {
    if (this._paused) return;
    this._offset = this.currentTime;
    this._stopSource();
    this._paused = true;
    clearInterval(this._tickId);
    this._tickId = null;
    this._emit('pause');
    this._emit('timeupdate');
  }

  _stopSource() {
    if (this._source) {
      try { this._source.onended = null; } catch (e) {}
      try { this._source.stop(); } catch (e) {}
      try { this._source.disconnect(); } catch (e) {}
      this._source = null;
    }
  }

  load() {}
  removeAttribute() {}

  addEventListener(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }

  removeEventListener(type, fn) {
    if (!this._listeners[type]) return;
    this._listeners[type] = this._listeners[type].filter(function (f) { return f !== fn; });
  }

  _emit(type, data) {
    if (!this._listeners[type]) return;
    this._listeners[type].forEach(function (fn) { fn(Object.assign({ type: type }, data || {})); });
  }

  destroy() {
    this._stopSource();
    clearInterval(this._tickId);
    this._tickId = null;
    try { this._gainNode.disconnect(); } catch (e) {}
    this._listeners = {};
    this._buffer = null;
  }
}

// ============================================================
// StreamPlayer：流式播放器主类
// ============================================================

/**
 * 弱网测速：从大到小尝试 1MB / 512KB / 256KB / 128KB 的分片，
 * 取「能在 5s 内下载完」的最大分片；都不行则兜底 128KB。
 * token 在 stream_get.php 中可重复使用（不消费），所以测速不会占用播放 token。
 * 直接走 stream_get.php 的 Range 拉取加密数据计时（网络吞吐即瓶颈，解密开销可忽略）。
 *
 * 第二个参数 shouldAbort：可选的同步函数，返回 true 时立刻跳出测速循环。
 * 场景：10s 看门狗触发后，测速需要数秒，期间歌曲其实已经 ready
 * （瞬时抖动/慢启动），此时测速本身就是浪费，应立即放弃。
 */
async function measureChunkSize(token, shouldAbort) {
  const sizes = [1048576, 524288, 262144, 131072];
  for (let i = 0; i < sizes.length; i++) {
    // 进入下一档分片前先检查：若歌曲已就绪或播放器已销毁，停止测速
    if (shouldAbort && shouldAbort()) break;
    const sz = sizes[i];
    const ctrl = new AbortController();
    const to = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 5000);
    const t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    try {
      const r = await fetch('api/stream_get.php?tk=' + encodeURIComponent(token), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Range: 'bytes=0-' + (sz - 1) },
        signal: ctrl.signal,
      });
      if (!r.ok && r.status !== 206) { clearTimeout(to); continue; }
      await r.arrayBuffer();
      clearTimeout(to);
      const dt = ((typeof performance !== 'undefined') ? performance.now() : Date.now()) - t0;
      if (dt <= 5000) return sz; // 最大能在 5s 内缓冲完的分片
    } catch (e) {
      clearTimeout(to);
      // 超时 / 失败 → 试更小分片
    }
  }
  return 131072; // 兜底最小分片
}

class StreamPlayer {
  constructor(audio, opts) {
    this.audio = audio;
    this.url = opts.url;
    this.id = opts.id || 0;
    this.uuid = opts.uuid || '';
    this.shareUuid = opts.shareUuid || '';
    this.preloadedUrl = opts.preloadedUrl || null;
    this.songDuration = parseFloat(opts.duration) || 0; // 歌曲已知时长，用于 buffered 计算后备
    this.ownsBlob = true;
    this.onerror = opts.onerror || function () {};
    this.onready = opts.onready || function () {};
    this.onrate = opts.onrate || function () {};
    this.onprogress = opts.onprogress || function () {};
    this.onblob = opts.onblob || null;
    // 弱网分片模式：segmented=true 时按 chunkSize 切片流式下载
    this.segmented = !!opts.segmented;
    this.chunkSize = opts.chunkSize || 'auto'; // 'auto' 或具体字节数
    this.onweak = opts.onweak || function () {}; // 10s 超时自动切弱网时回调（传入选中的分片大小）
    this.onprobe = opts.onprobe || function () {}; // 测速完成回调（传入选中的分片大小）
    // 本地缓存（IndexedDB）取回/解密/解码开始与结束回调：oncache(true, 文案) / oncache(false)
    this.oncache = opts.oncache || null;
    this.destroyed = false;
    this.blobUrl = null;
    this.isLarge = false;
    this._totalBytes = 0;
    this._swProgressHandler = null;
    this._currentToken = null;
    this._tokenRetries = 0;
    this._maxTokenRetries = 5;
    this._swMessageHandler = null;
    this._audioErrorHandler = null;
    this._ready = false;
    this._weakTimer = null;
    this._switchedWeak = false;
    this.usedChunk = 0;
    this._bufferPlayer = null;
    this._cacheEnabled = opts.cacheEnabled !== false;
  }

  async start() {
    if (this.destroyed) return;
    if (this.preloadedUrl) {
      this.blobUrl = this.preloadedUrl;
      this.ownsBlob = false;
      this.audio.src = this.blobUrl;
      this.audio.load();
      this.onprogress(1);
      this.onready();
      return;
    }

    // 优先检查 IndexedDB 缓存（路线A：不生成 Blob URL）
    if (this._cacheEnabled && window.AudioCache && this.id > 0) {
      try {
        var cached = await AudioCache.get(this.id);
        if (cached && !this.destroyed) {
          await this._playFromCache(cached);
          return;
        }
      } catch (e) {
        // 缓存读取失败，继续走流式
      }
    }

    try {
      await this._fetchAndPlay(false);
    } catch (e) {
      if (this.destroyed) return;
      if (e && (e.code === 'bad_token' || e.code === 'no_token')) {
        try { await this._fetchAndPlay(true); return; }
        catch (e2) { if (!this.destroyed && e2 && e2.code !== 'rate_limited') this.onerror(e2); return; }
      }
      if (e && e.code !== 'rate_limited') this.onerror(e);
    }
  }

  async _fetchAndPlay(retry) {
    this.onprogress(0);
    const csrf = (typeof window !== 'undefined' && window.__MP_CSRF__) || '';
    const csrfHeader = csrf ? { 'X-CSRF-Token': csrf } : {};
    const tkPayload = csrf ? { id: this.id, csrf } : { id: this.id };
    if (this.uuid) tkPayload.uuid = this.uuid;
    if (this.shareUuid) tkPayload.share_uuid = this.shareUuid;
    const tkBody = JSON.stringify(tkPayload);
    const tkRes = await fetch('api/stream_token.php', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: Object.assign({ 'Content-Type': 'application/json' }, csrfHeader),
      body: tkBody,
    });
    if (tkRes.status === 429) { this.onrate(); throw { code: 'rate_limited' }; }
    if (tkRes.status === 403) {
      const j = await tkRes.json().catch(() => ({}));
      throw { code: j.error || 'csrf_fail' };
    }
    const tkJson = await tkRes.json();
    if (!tkJson.ok || !tkJson.token) throw { code: 'no_token' };
    const token = tkJson.token;
    this._currentToken = token;
    this.isLarge = !!tkJson.is_large;
    this._totalBytes = tkJson.file_size || 0;

    // 长音频（> 5 分钟）：强制走分片流式，每次只拉取一小段，边播边下。
    // 否则普通模式下 chunk 传 0，会一次性请求整首：内存占用大、首播等待久。
    const LONG_AUDIO_SEC = 300;
    if (this.songDuration && this.songDuration > LONG_AUDIO_SEC) {
      this.segmented = true;
    }

    // 弱网分片模式：先用小文件 Range 测速，选出 5s 内能缓冲完的最大分片
    let chunk = 0;
    if (this.segmented) {
      chunk = (this.chunkSize === 'auto' || !this.chunkSize)
        ? await measureChunkSize(token)
        : parseInt(this.chunkSize, 10);
      if (!chunk || chunk < 16384) chunk = 131072;
      this.usedChunk = chunk;
      this.onprobe(chunk);
    } else {
      // 普通模式：仅对"小文件"挂 10s 看门狗，超时未就绪则临时切换弱网分片
      const SMALL = 10 * 1024 * 1024;
      if (this._totalBytes > 0 && this._totalBytes <= SMALL) {
        const self = this;
        this._weakTimer = setTimeout(() => {
          if (self.destroyed || self._ready || self._switchedWeak) return;
          self._switchToWeak();
        }, 10000);
      }
    }

    // 全部走流式播放（MediaSource 加密流式）
    await this._streamLarge(token, chunk);
  }

  // ============================================================
  // 路线A：从 IndexedDB 缓存播放（不生成 Blob URL）
  // ============================================================
  async _playFromCache(cached) {
    // 从 IndexedDB 取回 + 解密 + 解码是纯本地 CPU 操作
    if (this.oncache) { try { this.oncache(true, '正在加载本地缓存'); } catch (e) {} }
    if (this.onprogress) { try { this.onprogress(0.05); } catch (e) {} }

    var audioCtx = window._mpAudioCtx;
    var analyser = window._mpAnalyser;
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      window._mpAudioCtx = audioCtx;
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(function(){});
    }

    if (!analyser) {
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.8;
      analyser.connect(audioCtx.destination);
      window._mpAnalyser = analyser;
    }

    // ★ 最快的路径：这首歌已经解码过，AudioBuffer 还在内存 LRU 里 → 直接播放，零解密零解码
    var memo = (window.AudioCache && AudioCache.getDecoded) ? AudioCache.getDecoded(this.id) : null;
    if (memo) {
      if (this.onprogress) { try { this.onprogress(0.95); } catch (e) {} }
      this._attachBufferPlayer(memo, audioCtx, analyser);
      if (this.oncache) { try { this.oncache(false); } catch (e) {} }
      if (this.onprogress) { try { this.onprogress(1); } catch (e) {} }
      this.onready();
      this._bufferPlayer.play().catch(function () {});
      return;
    }

    // 未命中内存缓存：并行解密 + 分段解码进度上报
    var dataSize = cached.data ? cached.data.byteLength : 0;
    var doDecrypt = (window.AudioCache && AudioCache.decryptParallel)
      ? AudioCache.decryptParallel(cached.data, cached.token, 4)
      : AudioCache.decrypt(cached.data, cached.token);
    var plainData = await doDecrypt;
    if (this.destroyed) return;
    if (this.onprogress) { try { this.onprogress(0.35); } catch (e) {} }

    // 解码进度：解码是剩余时间里最重的一段，按数据量估算推进速度
    var decodeStartTime = Date.now();
    var decodeEstimate = dataSize > 0 ? Math.max(1200, dataSize / 60000) : 2500;
    var self_ref = this;
    var decodeProgTimer = null;
    if (this.onprogress) {
      decodeProgTimer = setInterval(function () {
        if (self_ref.destroyed) { clearInterval(decodeProgTimer); return; }
        var elapsed = Date.now() - decodeStartTime;
        var est = 0.35 + Math.min(0.55, (elapsed / decodeEstimate) * 0.55);
        try { self_ref.onprogress(est); } catch (e) {}
      }, 220);
    }

    var audioBuffer = await AudioCache.decode(plainData, audioCtx);
    if (decodeProgTimer) clearInterval(decodeProgTimer);
    if (this.destroyed) return;

    // 解码结果存入内存 LRU：重播同一首批歌时直接秒开
    if (window.AudioCache && AudioCache.setDecoded) {
      try { AudioCache.setDecoded(this.id, audioBuffer); } catch (e) {}
    }

    if (this.onprogress) { try { this.onprogress(0.92); } catch (e) {} }
    this._attachBufferPlayer(audioBuffer, audioCtx, analyser);

    if (this.oncache) { try { this.oncache(false); } catch (e) {} }
    if (this.onprogress) { try { this.onprogress(1); } catch (e) {} }
    this.onready();

    // 自动播放
    this._bufferPlayer.play().catch(function () {});
  }

  // 把已解码的 AudioBuffer 挂成当前播放器，并完成事件转发（缓存路径与回退路径共用）
  _attachBufferPlayer(audioBuffer, audioCtx, analyser) {
    this._bufferPlayer = new BufferSourcePlayer(audioCtx, analyser);
    this._bufferPlayer.buffer = audioBuffer;
    // 从原始 audio 元素继承音量；|| 1 会导致 volume=0（静音）被错误设为 1
    this._bufferPlayer.volume = (this.audio && typeof this.audio.volume === 'number') ? this.audio.volume : 1;

    this._originalAudio = this.audio;
    this.audio = this._bufferPlayer;

    if (this._originalAudio) {
      var orig = this._originalAudio;
      var bp = this._bufferPlayer;
      try { orig.pause(); orig.removeAttribute('src'); orig.load(); } catch (e) {}

      var forwardEvents = ['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'durationchange', 'canplay', 'error'];
      this._forwardHandlers = {};
      forwardEvents.forEach(function (evt) {
        var handler = function () {
          try { orig.dispatchEvent(new Event(evt)); } catch (e) {
            try { var e2 = document.createEvent('Event'); e2.initEvent(evt, false, false); orig.dispatchEvent(e2); } catch (e2) {}
          }
        };
        bp.addEventListener(evt, handler);
        this._forwardHandlers[evt] = handler;
      }, this);
    }
  }

  // ============================================================
  //  大文件：MediaSource 加密流式播放（网络只看到加密数据，前端解密）
  // ============================================================
  async _streamLarge(token, chunk) {
    // 优先 MediaSource 流式（网络面板只有加密 stream_get.php，解密完全在前端）
    if ('MediaSource' in window || 'WebKitMediaSource' in window) {
      try {
        await this._streamLargeMSE(token, chunk);
        return;
      } catch (e) {
        if (this.destroyed) throw e;
        // MSE 失败，走 fallback
      }
    }
    // Fallback：整文件加密下载 → 解密 → AudioBuffer 播放（无 Blob URL）
    await this._streamLargeFallback(token);
  }

  // ============================================================
  // MediaSource 流式解密播放（主路线）
  // 网络：只有加密的 stream_get.php（application/octet-stream）
  // 前端：AES-CTR 解密 → SourceBuffer → audio 播放
  // 不生成 Blob URL，网络面板看不到原始音频数据
  // 兼容 Chrome / Firefox / Safari：
  //   - 先调用 MediaSource.isTypeSupported() 探测
  //   - SourceBuffer 显式设为 sequence 模式（流式 MP3 推荐模式，Firefox 必需）
  //   - 首次追加前累积至少 128KB 数据，确保 MP3 头帧完整，避免 Firefox 无法识别格式
  // ============================================================
  async _streamLargeMSE(token, chunk) {
    const a = this.audio;
    this._currentToken = token;
    this._tokenRetries = 0;
    this.isLarge = true;
    const self = this;
    const encText = new TextEncoder();

    // 清理旧监听
    if (this._audioErrorHandler) { a.removeEventListener('error', this._audioErrorHandler); this._audioErrorHandler = null; }
    if (this._swProgressHandler) { a.removeEventListener('progress', this._swProgressHandler); this._swProgressHandler = null; }
    if (this._swMessageHandler && 'serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', this._swMessageHandler);
      this._swMessageHandler = null;
    }

    // ---- AES-CTR 流式解密状态 ----
    let streamKey = null;
    let streamNonce = null;
    let streamCounter = 0;
    let encryptedParts = [];
    let encryptedLen = 0;

    async function initStreamCrypto() {
      if (streamKey) return;
      const keyBuf = await crypto.subtle.digest('SHA-256', encText.encode(token + '|stream'));
      streamKey = await crypto.subtle.importKey('raw', keyBuf, 'AES-CTR', false, ['decrypt']);
      const ivHash = await crypto.subtle.digest('SHA-256', encText.encode(token + '|iv'));
      streamNonce = new Uint8Array(ivHash, 0, 12);
      streamCounter = 0;
    }

    // 解密一段（按 16 字节块对齐计数，支持任意长度）
    async function decryptChunk(encData) {
      await initStreamCrypto();
      if (!encData || encData.length === 0) return new Uint8Array(0);
      const counterBlock = new Uint8Array(16);
      counterBlock.set(streamNonce, 0);
      new DataView(counterBlock.buffer).setUint32(12, streamCounter, false);
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-CTR', counter: counterBlock, length: 32 },
        streamKey,
        encData
      );
      streamCounter += Math.ceil(encData.length / 16);
      return new Uint8Array(plainBuf);
    }

    // ---- MediaSource 初始化 ----
    const MSE = window.MediaSource || window.WebKitMediaSource;

    // 前置检查：浏览器是否支持 MSE + MP3，不支持直接抛错走 fallback
    const mimeCandidates = [
      'audio/mpeg',
      'audio/mp3',
      'audio/mpeg; codecs="mp3"',
      'audio/mpeg3',
    ];
    let supportedMime = null;
    if (MSE.isTypeSupported) {
      for (let i = 0; i < mimeCandidates.length; i++) {
        if (MSE.isTypeSupported(mimeCandidates[i])) {
          supportedMime = mimeCandidates[i];
          break;
        }
      }
      if (!supportedMime) throw new Error('mse_mp3_not_supported');
    }

    const mediaSource = new MSE();
    let sourceBuffer = null;
    let mseSourceOpen = false;
    let mseEnded = false;
    let pendingBuffers = []; // SourceBuffer 忙时暂存
    let isAppending = false;
    let totalBytes = 0;
    let downloadComplete = false;
    let mseBlobUrl = null;
    // 初始缓冲：首次 append 前累积足够数据，确保 MP3 头帧完整
    // （Firefox 对 MP3 开头数据敏感，头不完整可能导致整个流无法解码）
    let initialBuffer = null;
    let initialBufLen = 0;
    const INITIAL_THRESHOLD = 128 * 1024; // 128KB
    let initialFlushed = false;

    // 先绑定事件，再设置 src（避免 sourceopen 在绑定前就触发）
    await new Promise((resolve, reject) => {
      const onSourceOpen = () => {
        mediaSource.removeEventListener('sourceopen', onSourceOpen);
        mseSourceOpen = true;
        resolve();
      };
      const onSourceEnded = () => {
        // sourceended 也算正常打开
        if (!mseSourceOpen) {
          mseSourceOpen = true;
          resolve();
        }
      };
      const onError = () => {
        mediaSource.removeEventListener('sourceopen', onSourceOpen);
        reject(new Error('mse_sourceopen_failed'));
      };
      mediaSource.addEventListener('sourceopen', onSourceOpen);
      mediaSource.addEventListener('sourceended', onSourceEnded);
      mediaSource.addEventListener('error', onError);

      // 用 URL.createObjectURL 连接（标准方式，兼容性最好）
      mseBlobUrl = URL.createObjectURL(mediaSource);
      self._mseBlobUrl = mseBlobUrl;
      a.src = mseBlobUrl;
      // 不调用 a.load()，设置 src 后浏览器自动触发 sourceopen

      setTimeout(() => { if (!mseSourceOpen) { onError(); } }, 10000);
    });

    if (this.destroyed) {
      try { URL.revokeObjectURL(mseBlobUrl); } catch (e) {}
      throw new Error('destroyed');
    }

    // 添加 SourceBuffer（用探测到的 MIME 类型；若 isTypeSupported 不可用则逐个尝试）
    let mimeOk = false;
    if (supportedMime) {
      try {
        sourceBuffer = mediaSource.addSourceBuffer(supportedMime);
        mimeOk = true;
      } catch (e) {
        // 探测成功但添加失败 → 继续 fallback 尝试其他类型
        supportedMime = null;
      }
    }
    if (!mimeOk) {
      for (let i = 0; i < mimeCandidates.length; i++) {
        try {
          if (MSE.isTypeSupported && !MSE.isTypeSupported(mimeCandidates[i])) continue;
          sourceBuffer = mediaSource.addSourceBuffer(mimeCandidates[i]);
          mimeOk = true;
          break;
        } catch (e) {
          continue;
        }
      }
    }
    if (!mimeOk || !sourceBuffer) {
      try { URL.revokeObjectURL(mseBlobUrl); } catch (e) {}
      throw new Error('mse_codec_not_supported');
    }

    // 显式设置 sequence 模式：浏览器按追加顺序拼接，自动处理 MP3 帧边界
    // 这是流式 MP3 + MSE 的推荐模式，Firefox 下默认为 segments 可能导致解析失败
    try { sourceBuffer.mode = 'sequence'; } catch (e) {}

    // ---- SourceBuffer 追加队列 ----
    function appendNext() {
      if (isAppending || pendingBuffers.length === 0) return;
      if (self.destroyed) return;
      isAppending = true;
      const buf = pendingBuffers.shift();
      try {
        sourceBuffer.appendBuffer(buf);
      } catch (e) {
        isAppending = false;
        // QuotaExceeded 等错误 → 等 updateend 再试
        setTimeout(appendNext, 100);
      }
    }

    sourceBuffer.addEventListener('updateend', () => {
      isAppending = false;
      if (pendingBuffers.length > 0) {
        appendNext();
      } else if (downloadComplete && !mseEnded) {
        mseEnded = true;
        try { mediaSource.endOfStream(); } catch (e) {}
      }
    });

    sourceBuffer.addEventListener('error', () => {
      isAppending = false;
      // 跳过错误的 buffer，继续下一个
      if (pendingBuffers.length > 0) {
        pendingBuffers.shift();
        appendNext();
      }
    });

    function feedDecrypted(plainData) {
      // 初始缓冲：累积到阈值再一次性追加，确保 MP3 头帧完整
      if (!initialFlushed) {
        if (!initialBuffer) {
          // 预分配 256KB 缓冲（大于阈值，减少重新分配）
          initialBuffer = new Uint8Array(Math.max(INITIAL_THRESHOLD * 2, plainData.length));
          initialBufLen = 0;
        }
        if (initialBufLen + plainData.length > initialBuffer.length) {
          // 扩容
          const newBuf = new Uint8Array(initialBufLen + plainData.length + INITIAL_THRESHOLD);
          newBuf.set(initialBuffer.subarray(0, initialBufLen), 0);
          initialBuffer = newBuf;
        }
        initialBuffer.set(plainData, initialBufLen);
        initialBufLen += plainData.length;

        if (initialBufLen >= INITIAL_THRESHOLD || downloadComplete) {
          // 达到阈值或下载完成 → 一次性推入队列
          initialFlushed = true;
          const slice = initialBuffer.buffer.slice(0, initialBufLen);
          pendingBuffers.push(slice);
          initialBuffer = null;
          appendNext();
        }
        return;
      }
      // 正常流式追加
      pendingBuffers.push(plainData.buffer.slice(plainData.byteOffset, plainData.byteOffset + plainData.byteLength));
      appendNext();
    }

    // ---- 就绪检测：等 canplay / loadeddata 事件，有数据就 ready ----
    let readySignaled = false;

    function signalReady() {
      if (readySignaled || self.destroyed) return;
      // 双重校验：确保真的有可播放数据
      try {
        if (a.readyState < 3 && (a.buffered.length === 0 || a.buffered.end(0) < 1.0)) return;
      } catch (e) {}
      readySignaled = true;
      self._ready = true;
      if (self._weakTimer) { clearTimeout(self._weakTimer); self._weakTimer = null; }
      self.onready();
    }

    // canplay = 浏览器认为有足够数据可以开始播放了
    a.addEventListener('canplay', signalReady);
    // loadeddata = 首帧数据已加载（MP3 有时先触发 loadeddata 再触发 canplay）
    a.addEventListener('loadeddata', () => {
      // 有 loadeddata 说明数据确实到了且可解码，直接 ready
      signalReady();
    });
    // timeupdate = 播放进度在走（兜底：万一 canplay 没触发但实际在播）
    a.addEventListener('timeupdate', () => {
      if (a.currentTime > 0) signalReady();
    });
    // loadedmetadata = 元数据已加载（duration 可用），另一个可靠信号
    a.addEventListener('loadedmetadata', signalReady);
    // canplaythrough = 数据足够可以流畅播放
    a.addEventListener('canplaythrough', signalReady);

    // 兜底：5 秒后如果已有缓冲数据，强制 ready（避免某些浏览器 canplay 迟迟不触发）
    setTimeout(() => {
      if (!readySignaled && !self.destroyed) {
        try {
          if (a.buffered.length > 0 && a.buffered.end(0) > 1.0) {
            signalReady();
          }
        } catch (e) {}
      }
    }, 5000);

    // 数据已开始 append 后 3 秒还没 ready，也尝试 signal（某些情况下 canplay 延迟）
    // 注意：这里检查 buffered 而不是只看时间，避免在数据真正到位前误触发
    let firstDataAppended = false;
    const origAppendNext = appendNext;
    appendNext = function () {
      if (!firstDataAppended && pendingBuffers.length > 0) {
        firstDataAppended = true;
        setTimeout(() => {
          if (!readySignaled && !self.destroyed) {
            try {
              if (a.buffered.length > 0 && a.buffered.end(0) > 0.5) signalReady();
            } catch (e) {}
          }
        }, 3000);
      }
      origAppendNext();
    };

    // ---- 错误处理 ----
    this._audioErrorHandler = () => {
      if (self.destroyed) return;
      // token 过期（403）时尝试刷新
      if (self._tokenRetries < self._maxTokenRetries) {
        self._handleTokenExpired();
      }
    };
    a.addEventListener('error', this._audioErrorHandler);

    // ---- 进度上报 ----
    var progressTimer = setInterval(() => {
      if (self.destroyed) { clearInterval(progressTimer); return; }
      if (totalBytes > 0) {
        self.onprogress(Math.min(1, encryptedLen / totalBytes));
      } else if (self.songDuration > 0) {
        // 无 Content-Length 时，用已下载量估算（MP3 128k 约 16KB/s）
        var estTotal = self.songDuration * 16000;
        self.onprogress(Math.min(0.95, encryptedLen / estTotal));
      }
    }, 300);

    // ---- 主流程：拉加密流 → 解密 → 喂给 SourceBuffer ----
    try {
      const fetchUrl = 'api/stream_get.php?tk=' + encodeURIComponent(token);
      const resp = await fetch(fetchUrl, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });

      if (resp.status === 403) {
        clearInterval(progressTimer);
        throw { code: 'bad_token' };
      }
      if (!resp.ok) {
        clearInterval(progressTimer);
        throw new Error('http_' + resp.status);
      }

      totalBytes = parseInt(resp.headers.get('Content-Length') || '0', 10);
      const reader = resp.body.getReader();

      while (true) {
        if (this.destroyed) {
          clearInterval(progressTimer);
          try { reader.cancel(); } catch (e) {}
          return;
        }
        const { value: chunk, done } = await reader.read();
        if (done) break;
        if (!chunk || chunk.length === 0) continue;

        // 保存加密数据（用于 IndexedDB 缓存）
        encryptedParts.push(new Uint8Array(chunk));
        encryptedLen += chunk.length;

        // 解密
        const plain = await decryptChunk(new Uint8Array(chunk));
        if (plain && plain.length > 0) {
          feedDecrypted(plain);
        }
      }

      // 下载完成
      downloadComplete = true;

      // 初始缓冲还没刷出去（小文件整体小于阈值）→ 现在刷出去
      if (!initialFlushed && initialBuffer && initialBufLen > 0) {
        initialFlushed = true;
        const slice = initialBuffer.buffer.slice(0, initialBufLen);
        pendingBuffers.push(slice);
        initialBuffer = null;
        appendNext();
      }

      // 等待 SourceBuffer 排空
      await new Promise((resolve) => {
        const checkDone = () => {
          if (self.destroyed) { resolve(); return; }
          if (pendingBuffers.length === 0 && !isAppending) {
            resolve();
          } else {
            setTimeout(checkDone, 100);
          }
        };
        checkDone();
      });

      if (this.destroyed) { clearInterval(progressTimer); return; }

      // 标记 MSE 流结束
      if (!mseEnded) {
        mseEnded = true;
        try { mediaSource.endOfStream(); } catch (e) {}
      }

      // 兜底：如果还没信号 ready，现在数据全了
      if (!readySignaled) {
        readySignaled = true;
        this._ready = true;
        if (this._weakTimer) { clearTimeout(this._weakTimer); this._weakTimer = null; }
        this.onready();
      }

      clearInterval(progressTimer);
      this.onprogress(1);

      // 存入 IndexedDB 加密缓存
      if (this._cacheEnabled && this.id > 0 && window.AudioCache && AudioCache.set) {
        try {
          const encFull = new Uint8Array(encryptedLen);
          let eo = 0;
          for (let i = 0; i < encryptedParts.length; i++) {
            encFull.set(encryptedParts[i], eo);
            eo += encryptedParts[i].length;
          }
          AudioCache.set(this.id, encFull.buffer, token, this.songDuration).catch(() => {});
        } catch (e) {}
      }

    } catch (e) {
      clearInterval(progressTimer);
      if (this.destroyed) return;
      throw e;
    }
  }

  // Fallback：MSE 不可用时的兜底方案（全程无 Blob URL）
  // 流程：整文件加密下载 → 解密 → AudioContext.decodeAudioData → BufferSourcePlayer 播放
  // 注意：此路线需等下载+解码完成才起播，仅作为 MSE 不可用时的最后兜底
  async _streamLargeFallback(token) {
    const a = this.audio;
    this._currentToken = token;
    this._tokenRetries = 0;
    this.isLarge = true;
    const self = this;
    const encText = new TextEncoder();

    // 清理旧监听
    if (this._audioErrorHandler) { a.removeEventListener('error', this._audioErrorHandler); this._audioErrorHandler = null; }
    if (this._swProgressHandler) { a.removeEventListener('progress', this._swProgressHandler); this._swProgressHandler = null; }
    if (this._swMessageHandler && 'serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', this._swMessageHandler);
      this._swMessageHandler = null;
    }

    // 准备 AudioContext
    var audioCtx = window._mpAudioCtx;
    var analyser = window._mpAnalyser;
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      window._mpAudioCtx = audioCtx;
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(function(){});
    }
    if (!analyser) {
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.8;
      analyser.connect(audioCtx.destination);
      window._mpAnalyser = analyser;
    }

    let encryptedParts = [];
    let encryptedLen = 0;
    let totalBytes = 0;

    // ---- 进度上报 ----
    var progressTimer = setInterval(function () {
      if (self.destroyed) { clearInterval(progressTimer); return; }
      if (totalBytes > 0) {
        self.onprogress(Math.min(0.85, encryptedLen / totalBytes));
      }
    }, 300);

    try {
      // 下载全部加密数据
      const resp = await fetch('api/stream_get.php?tk=' + encodeURIComponent(token), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (resp.status === 403) {
        clearInterval(progressTimer);
        throw { code: 'bad_token' };
      }
      if (!resp.ok) {
        clearInterval(progressTimer);
        throw new Error('http_' + resp.status);
      }

      totalBytes = parseInt(resp.headers.get('Content-Length') || '0', 10);
      const reader = resp.body.getReader();

      while (true) {
        if (this.destroyed) { clearInterval(progressTimer); return; }
        const { value: chunk, done } = await reader.read();
        if (done) break;
        if (!chunk || chunk.length === 0) continue;
        encryptedParts.push(new Uint8Array(chunk));
        encryptedLen += chunk.length;
      }

      if (this.destroyed) { clearInterval(progressTimer); return; }
      this.onprogress(0.9);

      // 合并加密数据
      const encFull = new Uint8Array(encryptedLen);
      let eo = 0;
      for (let i = 0; i < encryptedParts.length; i++) {
        encFull.set(encryptedParts[i], eo);
        eo += encryptedParts[i].length;
      }

      // 一次性解密（并行分块，吃多核）
      const plainBuf = (window.AudioCache && AudioCache.decryptParallel)
        ? await AudioCache.decryptParallel(encFull.buffer, token, 4)
        : await (async () => {
            const keyBuf = await crypto.subtle.digest('SHA-256', encText.encode(token + '|stream'));
            const key = await crypto.subtle.importKey('raw', keyBuf, 'AES-CTR', false, ['decrypt']);
            const ivHash = await crypto.subtle.digest('SHA-256', encText.encode(token + '|iv'));
            const nonce = new Uint8Array(ivHash, 0, 12);
            const counterBlock = new Uint8Array(16);
            counterBlock.set(nonce, 0);
            return await crypto.subtle.decrypt(
              { name: 'AES-CTR', counter: counterBlock, length: 32 },
              key,
              encFull.buffer
            );
          })();
      if (this.destroyed) { clearInterval(progressTimer); return; }

      this.onprogress(0.95);

      // 解码为 AudioBuffer
      const audioBuffer = await new Promise(function (resolve, reject) {
        audioCtx.decodeAudioData(
          plainBuf.slice(0),
          resolve,
          function (err) { reject(err || new Error('decode_failed')); }
        );
      });
      if (this.destroyed) { clearInterval(progressTimer); return; }

      // 解码结果进内存 LRU，下次播放同一首直接秒开
      if (window.AudioCache && AudioCache.setDecoded) {
        try { AudioCache.setDecoded(this.id, audioBuffer); } catch (e) {}
      }

      clearInterval(progressTimer);
      this.onprogress(1);

      // 使用 BufferSourcePlayer 播放（无 Blob URL）；事件转发与缓存路径共用同一段实现
      this._attachBufferPlayer(audioBuffer, audioCtx, analyser);

      this._ready = true;
      if (this._weakTimer) { clearTimeout(this._weakTimer); this._weakTimer = null; }
      this.onready();

      // 存入 IndexedDB 加密缓存
      if (this._cacheEnabled && this.id > 0 && window.AudioCache && AudioCache.set) {
        try {
          AudioCache.set(this.id, encFull.buffer, token, this.songDuration).catch(function () {});
        } catch (e) {}
      }

    } catch (e) {
      clearInterval(progressTimer);
      if (this.destroyed) return;
      this.onerror(e);
    }
  }
  // 10s 看门狗触发：临时切弱网分片模式并自动测速选择分片
  // 注意：测速 + 重新建立 MSE 流需要数秒，期间歌曲可能已自然 ready（瞬时抖动/慢启动）。
  // 若此时仍走切换，会重置 audio 把即将就绪的播放打断，并误报"网络慢"。
  // 所以每个 await 后都再查一次 _ready / destroyed，已就绪立即放弃切换。
  async _switchToWeak() {
    if (this._switchedWeak || this.destroyed) return;
    // 启动时立即拍一次快照：若已经 ready，直接放弃（避免后续测速浪费 + 误弹 toast）
    if (this._ready) return;
    this._switchedWeak = true;
    if (!this._currentToken) return;
    // 测速期间持续监测：歌曲就绪或播放器销毁 → 立即跳出测速循环
    let chunk = await measureChunkSize(this._currentToken, () => this.destroyed || this._ready);
    // 测速完成后再次确认：最后一次 fetch 可能正好赶上 ready，必须再查一次
    if (this.destroyed || this._ready) return;
    if (!chunk || chunk < 16384) chunk = 131072;
    this.segmented = true;
    this.chunkSize = chunk;
    this.usedChunk = chunk;
    this.onweak(chunk); // 通知上层弹 toast（仅在确定要切换时弹）
    try {
      await this._streamLarge(this._currentToken, chunk);
    } catch (e) {
      if (!this.destroyed) this.onerror(e);
    }
  }


  // token 过期：保存当前位置 → 获取新 token → 重新加载
  async _handleTokenExpired() {
    if (this.destroyed) return;
    if (this._refreshingToken) return; // 防止并发重复刷新
    if (this._tokenRetries >= this._maxTokenRetries) {
      this.onerror(new Error('token_refresh_limit'));
      return;
    }
    this._refreshingToken = true;
    this._tokenRetries++;

    const a = this.audio;
    const savedTime = (a.currentTime && isFinite(a.currentTime)) ? a.currentTime : 0;
    const wasPaused = a.paused;

    try {
      const newToken = await this._refreshToken();
      if (!newToken || this.destroyed) { this._refreshingToken = false; return; }

      this._currentToken = newToken;
      this._tokenExpiredSignaled = false; // 新 token 已就位，重置过期信号

      // 用新 token 重新启动 MSE 流式播放
      this._ready = false;
      await this._streamLargeMSE(newToken, this.segmented ? this.usedChunk : 0);

      if (this.destroyed) { this._refreshingToken = false; return; }

      // seek 回原位置
      if (savedTime > 0) {
        try { a.currentTime = savedTime; } catch (e) {}
      }
      if (!wasPaused) {
        try { a.play(); } catch (e) {}
      }

      this._refreshingToken = false;

    } catch (e) {
      this._refreshingToken = false;
      if (!this.destroyed) this.onerror(e);
    }
  }

  // 获取新 token
  async _refreshToken() {
    const csrf = (typeof window !== 'undefined' && window.__MP_CSRF__) || '';
    const csrfHeader = csrf ? { 'X-CSRF-Token': csrf } : {};
    const tkPayload = csrf ? { id: this.id, csrf } : { id: this.id };
    if (this.uuid) tkPayload.uuid = this.uuid;
    if (this.shareUuid) tkPayload.share_uuid = this.shareUuid;
    const tkBody = JSON.stringify(tkPayload);

    const tkRes = await fetch('api/stream_token.php', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: Object.assign({ 'Content-Type': 'application/json' }, csrfHeader),
      body: tkBody,
    });
    if (tkRes.status === 429) { this.onrate(); throw { code: 'rate_limited' }; }
    if (tkRes.status === 403) throw { code: 'csrf_fail' };
    const tkJson = await tkRes.json();
    if (!tkJson.ok || !tkJson.token) throw { code: 'no_token' };
    this._totalBytes = tkJson.file_size || 0;
    return tkJson.token;
  }

  seek(t) {
    if (!this.audio) return;
    try { this.audio.currentTime = t; } catch (e) {}
  }

  // 每帧调用：旧逻辑曾用 buffered.end/duration 更新 onprogress，导致下载 100% 后
  // 播放/缓冲回收把进度条又拉低，出现「反复横跳」。加载进度只由 onprogress 回调负责，
  // 这里不再重复上报；缓冲可视化由 app-core 的 onTimeUpdate 处理。
  onTime() {
    // no-op
  }

  destroy() {
    this.destroyed = true;

    if (this._weakTimer) { clearTimeout(this._weakTimer); this._weakTimer = null; }

    // 清理 BufferSourcePlayer（路线A）
    if (this._bufferPlayer) {
      this._bufferPlayer.destroy();
      this._bufferPlayer = null;
    }

    // 清理进度监听
    if (this._progressHandler && this.audio && this.audio.removeEventListener) {
      this.audio.removeEventListener('progress', this._progressHandler);
      this._progressHandler = null;
    }
    // 清理 SW 消息监听（兼容旧代码）
    if (this._swMessageHandler) {
      try { navigator.serviceWorker.removeEventListener('message', this._swMessageHandler); } catch (e) {}
      this._swMessageHandler = null;
    }
    // 清理 audio 错误监听
    if (this._audioErrorHandler && this.audio && this.audio.removeEventListener) {
      this.audio.removeEventListener('error', this._audioErrorHandler);
      this._audioErrorHandler = null;
    }

    if (this.blobUrl && this.ownsBlob) {
      try { URL.revokeObjectURL(this.blobUrl); } catch (e) {}
      this.blobUrl = null;
    }
    // 清理 MSE blob URL（MediaSource 用的 blob URL）
    if (this._mseBlobUrl) {
      try { URL.revokeObjectURL(this._mseBlobUrl); } catch (e) {}
      this._mseBlobUrl = null;
    }

    if (this.audio && this.audio.pause) {
      try {
        this.audio.pause();
        // MSE 模式：清理 srcObject
        if (this.audio.srcObject) {
          try { this.audio.srcObject = null; } catch (e) {}
        }
        if (this.audio.removeAttribute) this.audio.removeAttribute('src');
        this.audio.load();
      } catch (e) {}
    }
  }
}
