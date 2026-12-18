'use strict';
function updateLyric(t) {
  if (!State.lyrics.length) return;
  let idx = -1;
  for (let i = 0; i < State.lyrics.length; i++) {
    if (State.lyrics[i].t <= t + 0.2) idx = i; else break;
  }
  const prev = idx > 0 ? State.lyrics[idx - 1].text : '';
  const cur = idx >= 0 ? State.lyrics[idx].text : '';
  const next = (idx >= 0 && idx + 1 < State.lyrics.length) ? State.lyrics[idx + 1].text : '';
  const pc = $('#lyric-prev'), cc = $('#lyric-cur'), nc = $('#lyric-next');
  const color = currentLyricColor(t);

  // 普通模式 3 行歌词：始终同步更新（即使当前在全屏，切回窗口时内容也是最新的）
  const pcChanged = pc.textContent !== prev;
  // 当前行用行号判重（不能用 textContent：逐字渲染后 textContent 是词 token 拼接，
  // 与原文（含空格）不一致，会导致每次 timeupdate 都重建 DOM + 重播入场动画 → 歌词高频闪烁）
  const ccChanged = cc.dataset.lineIdx !== String(idx);
  const ncChanged = nc.textContent !== next;
  if (pcChanged) { pc.textContent = prev; pulseLyricEnter(pc); }
  if (ccChanged) {
    cc.dataset.lineIdx = String(idx);
    cc.textContent = cur; pulseLyricEnter(cc);
    // 逐字歌词 / 翻译增强：只在换行时重建 DOM（rAF 高亮循环随后接管当前行）
    const curLine = idx >= 0 ? State.lyrics[idx] : null;
    if (curLine && State.wordLyricEnabled && curLine.words && curLine.words.length) {
      renderWordLine(cc, curLine, color);
    } else {
      stopWordHighlight();
      if (curLine && curLine.translated) {
        cc.innerHTML = esc(cur) + '<div class="ly-trans">' + esc(curLine.translated) + '</div>';
      }
    }
  }
  if (ncChanged) { nc.textContent = next; pulseLyricEnter(nc); }
  pc.style.color = color;
  cc.style.color = color;
  // F11 单行歌词 + 出处水印（非全屏/居中模式时内部自动跳过）
  updateLyricSolo(idx, cur, color);

  // ============== 沉浸模式 9 行磁带 + 密码锁式滚动 ==============
  // DOM 结构：data-idx ∈ {-1, 0..6, 7} 共 9 行（前置 1 缓冲 + 可视 7 + 后置 1 缓冲），
  // 每行 46px；tape 默认 translateY(-46)，让可视窗口正好显示 data-idx=0..6（上上上…当前…下下下）。
  // 切句动画（前进 dir=+1 / 后退 dir=-1）：
  //   1) 先按"新目标中心 idx ± 4"一次性填齐 9 行 DOM（包括两端缓冲行），tape 先留在基准偏移；
  //   2) 平滑 320ms 让 tape 额外位移 ± 46：
  //        dir=+1 → translateY(-46) → (-92)：整卷向上一格，上缓冲滑出顶边、后置缓冲从底边滑入；
  //        dir=-1 → translateY(-46) → (0)   ：整卷向下一格，下缓冲滑出底边、前置缓冲从顶边滑入；
  //   3) transitionend 后瞬间：把 tape 偏移（无过渡）归回基准 -46，
  //      此时 DOM 已填齐新窗口，用户视觉完全连续。
  // 视觉效果：密码锁"每拨一格"，所有行一起平滑滑过、绝对不会先跳再落。
  const fs = document.body.classList.contains('fs-clean');
  const rows = document.querySelectorAll('#lyrics-tape [data-idx]');
  const TAPE_ROW_PX = 60;         // 每行 60px（与 CSS body.fs-clean .lyric-fs min-height 一致）
  const TAPE_BASE_OFFSET = 0;     // 基准偏移：9 行磁带 flex 居中于 7 行容器，自然溢出上下各 1 行（-1 / 7），
                                  // 可视 0..6 正好居中，row 3 在正中央，无需额外偏移。
  if (fs && rows.length === 9) {
    const tape = $('#lyrics-tape');
    const oldIdx = State.lastLyricIdx === undefined ? idx : State.lastLyricIdx;
    const dir = (idx > oldIdx) ? +1 : (idx < oldIdx ? -1 : 0);
    const domMap = new Map();
    rows.forEach((el) => domMap.set(parseInt(el.dataset.idx, 10), el));

    // 填齐 9 行 DOM：默认只高亮 d=3（基准态物理中心），highlightD 传值时只高亮那格。
    // 重点 1：动画首尾都只高亮 d=3，不要在一开始把 d=4（下一句位置）也上色，
    //         否则用户会看到"还没开滚动，下一句就先亮了"的错误效果。
    // 重点 2：非高亮行强制把内联 style.color 清空回空串 → 回到 CSS 默认的 text/text-dim，
    //         避免沉浸模式残留的"蓝色当前色"被普通模式继续继承（造成下一句/下下句被错误填色）。
    function writeAllCells(centerIdx, c, highlightD) {
      const dTarget = (highlightD == null) ? 3 : highlightD;
      for (let d = -1; d <= 7; d++) {
        const lyricIdx = centerIdx + (d - 3);
        const line = (lyricIdx >= 0 && lyricIdx < State.lyrics.length) ? State.lyrics[lyricIdx] : null;
        const text = line ? line.text : '';
        const el = domMap.get(d);
        if (!el) continue;
        // 逐字歌词：高亮行（当前句）渲染逐字 span；其余行保持纯文本
        if (d === dTarget && State.wordLyricEnabled && line && line.words && line.words.length) {
          // 行号判重：无位移期间 timeupdate 每秒多次走到这里，不判重会反复重建
          // 逐字 DOM + 重启 rAF 高亮循环 → 当前行持续闪烁
          if (el._wlLine !== lyricIdx) {
            el._wlLine = lyricIdx;
            renderFsWordLine(el, line);
          }
          el.style.color = c;
        } else {
          // 该行曾是逐字行：先停掉它的 rAF 高亮循环再还原纯文本
          if (el._wlLine != null) { stopWordHighlight(el); el._wlLine = null; }
          if (el.textContent !== text) el.textContent = text;
          if (d === dTarget) el.style.color = c;
          else el.style.color = '';
        }
      }
    }
    // 仅改指定 data-idx 的文字（不触发其他 8 行的 textContent setter，避免浏览器整段重排）
    function setCellText(d, centerIdx) {
      const el = domMap.get(d);
      if (!el) return;
      const lyricIdx = centerIdx + (d - 3);
      const text = (lyricIdx >= 0 && lyricIdx < State.lyrics.length) ? State.lyrics[lyricIdx].text : '';
      if (el.textContent !== text) el.textContent = text;
    }

    if (dir !== 0 && tape) {
      // 上一格动画还在跑：先落最终态（DOM + 基准偏移），再启新动画，避免连切乱翻
      if (tape._animating) {
        const prevTarget = tape._pendingIdx;
        if (prevTarget != null) {
          const prevColor = currentLyricColor(State.lyrics[Math.max(0, Math.min(prevTarget, State.lyrics.length - 1))].t);
          writeAllCells(prevTarget, prevColor);
        }
        tape.style.transition = 'none';
        tape.style.transform = `translateY(${TAPE_BASE_OFFSET}px)`;
        // 注意：不在这里做额外的 offsetHeight 读取——单次 reflow 足够，避免闪现帧
        tape._animating = false;
        tape._pendingIdx = null;
        if (tape._tmSwapHL) { clearTimeout(tape._tmSwapHL); tape._tmSwapHL = null; }
        if (tape._teardownFn) {
          tape.removeEventListener('transitionend', tape._teardownFn);
          tape._teardownFn = null;
        }
      }

      // ① 动画开始：只高亮 d=3（旧中心），下一句/上一句先保持暗，不会出现"下一句提前变色"
      writeAllCells(oldIdx, color);
      tape._animating = true;
      tape._pendingIdx = idx;

      // 起点：无过渡把 tape 回到基准 -46，防止上一次残余位置叠加
      tape.style.transition = 'none';
      tape.style.transform = `translateY(${TAPE_BASE_OFFSET}px)`;
      void tape.offsetHeight;
      // 在下一帧开 transition 并设置目标位移：确保"先回到起点 → 再开过渡"在浏览器里分成
      // 两个 style commit，不会出现"起点没写进去就开始过渡"的闪白。
      requestAnimationFrame(() => {
        if (!tape || !tape._animating) return;
        tape.style.transition = 'transform 320ms cubic-bezier(.22,.96,.28,1)';
        const extra = -dir * TAPE_ROW_PX;
        tape.style.transform = `translateY(${TAPE_BASE_OFFSET + extra}px)`;
      });

      // ② 动画进行到约一半（~160ms 正好整卷 46px 拨了过半，物理中心过线）：
      //    把高亮从 d=3（旧中心）平滑切到 d=3+dir（新中心，此刻正好滑到物理窗口正中）。
      //    这样用户看到的就是"中心高亮随滚动走"，而不是"下一句一开始就亮着"。
      clearTimeout(tape._tmSwapHL);
      tape._tmSwapHL = setTimeout(() => {
        if (!tape || !tape._animating) return;
        const oldHL = domMap.get(3);
        const newHL = domMap.get(3 + dir);
        if (oldHL) oldHL.style.color = '';       // 恢复 CSS 默认（按 data-idx 分档的 dim）
        if (newHL) newHL.style.color = color;    // 新中心亮
        // 逐字歌词：当前句换到新中心行，把逐字 span 渲染过去；旧中心行还原纯文本
        if (State.wordLyricEnabled && newHL) {
          const line = State.lyrics[idx];
          if (line && line.words && line.words.length) {
            if (oldHL) {
              stopWordHighlight(oldHL);   // 停掉旧中心行的 rAF 高亮循环
              oldHL._wlLine = null;
              const oldLine = State.lyrics[oldIdx];
              const oldText = (oldIdx >= 0 && oldLine) ? oldLine.text : '';
              if (oldHL.textContent !== oldText) oldHL.textContent = oldText;
            }
            newHL._wlLine = idx;          // 标记新中心行，teardown 后 writeAllCells 判重不重建
            renderFsWordLine(newHL, line);
          }
        }
      }, 160);

      const teardown = (ev) => {
        if (ev && ev.propertyName && ev.propertyName !== 'transform') return;
        clearTimeout(tape._tmSwapHL);
        tape._tmSwapHL = null;
        if (tape._teardownFn) {
          tape.removeEventListener('transitionend', tape._teardownFn);
          tape._teardownFn = null;
        }
        // ③ 动画到位：此刻新中心行 d=3+dir 已在窗口正中且亮着，需要瞬间落到基准态
        //    · 先把新中心的文字从 (d=3+dir, oldIdx) 切换成 (d=3, idx)——
        //      这两行此刻的内容完全相同（lyricIdx = oldIdx + (3+dir-3) = oldIdx+dir = idx），
        //      所以替换文字 + 偏移归位 + 统一高亮 d=3 都是同位同字，眼睛看不出切换。
        writeAllCells(idx, color);
        tape.style.transition = 'none';
        tape.style.transform = `translateY(${TAPE_BASE_OFFSET}px)`;
        // 此处不触发额外 reflow，也不重新设置 transition='' 回 CSS——防止浏览器错把 -92→-46 当反向过渡造成回弹闪现。
        tape._animating = false;
        tape._pendingIdx = null;
      };
      tape._teardownFn = teardown;
      tape.addEventListener('transitionend', teardown);
      clearTimeout(updateLyric._tmAnim);
      updateLyric._tmAnim = setTimeout(() => {
        if (!tape || !tape._animating) return;
        teardown({ propertyName: 'transform' });
      }, 370);

      State.lastLyricIdx = idx;
      return;
    }

    // 无位移：seek 跳到很远 / 刚开始第一句 / 只刷新当前句颜色 → 直接重绘 + 轻淡入
    let anyTextChanged = false;
    for (let d = -1; d <= 7; d++) {
      const el = domMap.get(d);
      if (!el) continue;
      // 逐字行的 textContent 是词 token 拼接，永远 != line.text（含空格），
      // 若参与比较会导致每帧都判定"有变化"→ tape 反复 opacity 0→1 淡入淡出 → 闪烁。
      // 逐字行是否需要重建已由 el._wlLine 行号判重负责，这里跳过。
      if (d === 3 && State.wordLyricEnabled && el._wlLine != null) continue;
      const lyricIdx = idx + (d - 3);
      const text = (lyricIdx >= 0 && lyricIdx < State.lyrics.length) ? State.lyrics[lyricIdx].text : '';
      if (el.textContent !== text) anyTextChanged = true;
    }
    if (tape) {
      tape.style.transition = 'none';
      tape.style.transform = `translateY(${TAPE_BASE_OFFSET}px)`;
    }
    if (anyTextChanged && tape) {
      writeAllCells(idx, color);
      tape.style.opacity = '0';
      setTimeout(() => { if (tape) { tape.style.transition = 'opacity 260ms ease'; tape.style.opacity = '1'; } }, 6);
    } else {
      writeAllCells(idx, color);
    }
  }
  State.lastLyricIdx = idx;
}

// 重置 .lyric-enter 触发 CSS keyframes 入场动画（先移除、强制 reflow、再添加）
function pulseLyricEnter(el) {
  if (!el) return;
  el.classList.remove('lyric-enter');
  // 触发强制 reflow，确保动画重置
  void el.offsetWidth;
  el.classList.add('lyric-enter');
}

// 视频防嗅探：优先走"POST video_token + POST video.php 拉二进制 → blob: URL"，
// 这样浏览器面板没有 GET *.mp4 media 请求，IDM 不会嗅探到。
// 但代理失败（建表、curl 不可用、远程 5xx 等）必须降级为直链，否则整站视频全部黑屏。
State.videoBlobCache = new Map(); // { cacheKey: { blobUrl, revoke:fn } for proxy mode only
State.videoFallbackSet = new Set(); // 代理失败降级直链
// 判断是否同源 URL（同域名下不走代理，直接用直链，让 CDN 缓存生效）
function isSameOriginUrl(url) {
  if (!url) return false;
  // 相对路径（uploads/xxx.mp4）肯定同源
  if (/^[^/][^:]*\//.test(url) || url.startsWith('./') || url.startsWith('../') || url.startsWith('/')) {
    return true;
  }
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin;
  } catch (e) {
    return false;
  }
}

// 带超时和重试的 fetch：超时后主动 abort 当前请求，实现“卡死杀进程重新请求”。
// 重试前增加指数退避 + 抖动，避免超时后立即重试又撞上同一拥堵窗口。
async function fetchWithTimeout(url, opts, timeoutMs, retries) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    if (i > 0) {
      const delay = Math.min(2000, 500 * Math.pow(2, i - 1)) + Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, delay));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort('fetch_timeout'); } catch (e) {}
    }, timeoutMs);
    try {
      const r = await fetch(url, Object.assign({}, opts, { signal: controller.signal }));
      clearTimeout(timer);
      return r;
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
      if (i < retries) continue;
      throw lastErr;
    }
  }
  throw lastErr;
}

// 把 ReadableStream reader 的内容流式转成一个 Blob，同时汇报进度。
// 不累积 Uint8Array 数组，而是通过 Response 在底层流式构建 Blob，降低 JS 堆内存峰值。
async function readableStreamToBlob(reader, contentType, onProgress) {
  let closed = false;
  const stream = new ReadableStream({
    start(controller) {
      const pump = () => {
        reader.read().then(({ done, value }) => {
          if (closed) return;
          if (done) { closed = true; try { controller.close(); } catch (e) {} return; }
          if (onProgress) onProgress(value.length);
          controller.enqueue(value);
          pump();
        }).catch((err) => {
          if (!closed) { closed = true; try { controller.error(err); } catch (e) {} }
        });
      };
      pump();
    }
  });
  const response = new Response(stream, { headers: { 'Content-Type': contentType || 'video/mp4' } });
  return response.blob();
}

async function fetchVideoBlob(url) {
  if (!url) return null;
  const cacheKey = url;
  // 同源 URL：也走 IndexedDB 7 天缓存，避免每次播放都从服务器重新请求
  const cached = State.videoBlobCache.get(cacheKey);
  if (cached) return cached;
  if (State.videoFallbackSet.has(cacheKey)) {
    return { blobUrl: absUrl(url), revoke: () => State.videoFallbackSet.delete(cacheKey) };
  }

  // —— 本地 IndexedDB 7 天缓存：命中则直接封装为 blob URL 返回，零网络请求 ——
  const videoCacheEnabled = !State.settings || State.settings._cache_local !== false;
  if (videoCacheEnabled) {
    try {
      if (window.VideoCache && window.VideoCache.get) {
        const local = await window.VideoCache.get(cacheKey);
        if (local && local.data) {
          const cacheBlob = new Blob([local.data], { type: local.mime || 'video/mp4' });
          const blobUrl = URL.createObjectURL(cacheBlob);
          const entry = {
            blobUrl,
            revoke: () => {
              if (State.videoBlobCache.get(cacheKey) === entry) State.videoBlobCache.delete(cacheKey);
              try { URL.revokeObjectURL(blobUrl); } catch (e) {}
            },
          };
          State.videoBlobCache.set(cacheKey, entry);
          return entry;
        }
      }
    } catch (e) {}
  }

  try {
    let blob, mime;
    if (isSameOriginUrl(url)) {
      // 同源视频：多线程 Range 请求并发下载，带进度跟踪
      const result = await fetchVideoMultiThread(absUrl(url), { credentials: 'same-origin' });
      blob = result.blob;
      mime = result.mime;
    } else {
      // 异源视频：申请一次性 token，POST 代理拉取，用 ReadableStream 跟踪进度
      const tk = await API.post('api/video_token.php', { url });
      if (!tk.ok || !tk.token) throw new Error('video_token_fail');
      const r = await fetchWithTimeout('api/video.php', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: Object.assign({ 'Content-Type': 'application/json' }, _csrfHeader()),
        body: JSON.stringify(Object.assign({ tk: tk.token }, _csrfInject({}))),
      }, 30000, 2);
      if (!r.ok) throw new Error('video_fetch_' + r.status);
      const contentType = (r.headers.get('Content-Type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        let j = {};
        try { j = await r.json(); } catch (e) {}
        throw new Error('proxy_' + (j.error || 'bad'));
      }
      // ReadableStream 流式构建 Blob，不累积 Uint8Array 数组，降低内存峰值
      const total = parseInt(r.headers.get('Content-Length') || '0', 10);
      let received = 0;
      blob = await readableStreamToBlob(r.body.getReader(), contentType, (n) => {
        received += n;
        if (total > 0) setVideoLoadHint(true, (received / total) * 100);
      });
      mime = (contentType && !contentType.includes('octet-stream')) ? contentType : (blob.type || 'video/mp4');
      // 代理下载完成也不关提示，由调用方 attachVideoLoadProgress 接管
    }
    const blobUrl = URL.createObjectURL(blob);
    const entry = {
      blobUrl,
      revoke: () => {
        if (State.videoBlobCache.get(cacheKey) === entry) State.videoBlobCache.delete(cacheKey);
        try { URL.revokeObjectURL(blobUrl); } catch (e) {}
      },
    };
    State.videoBlobCache.set(cacheKey, entry);
    if (videoCacheEnabled) {
      try {
        if (window.VideoCache && window.VideoCache.set && blob.size <= 100 * 1024 * 1024) {
          // 播放前不要同时保留 Blob + ArrayBuffer 两份完整内存：延迟到视频开始播放后再写入 IndexedDB
          const doCache = () => {
            blob.arrayBuffer().then((buf) => {
              window.VideoCache.set(cacheKey, buf, mime).catch(() => {});
            }).catch(() => {});
          };
          if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(doCache, { timeout: 10000 });
          } else {
            setTimeout(doCache, 5000);
          }
        }
      } catch (e) {}
    }
    // blob 已就绪：提示不关，交给调用方通过 attachVideoLoadProgress 跟踪 video 元素实际缓冲进度
    return entry;
  } catch (e) {
    // 下载彻底失败：关闭视频提示，降级为直链
    setVideoLoadHint(false);
    State.videoFallbackSet.add(cacheKey);
    return {
      blobUrl: absUrl(url),
      revoke: () => State.videoFallbackSet.delete(cacheKey),
    };
  }
}

// 多线程并发视频下载（同源 Range 请求）
// 策略：HEAD 探测 → 支持 Range 则真正 16 线程并发分片下载，实时汇总综合进度；
//       每段带 15 秒超时与 2 次重试；卡死后主动 abort 并重新拉取该分片。
//       不累积 Uint8Array 数组，通过 readableStreamToBlob 流式构建 Blob，降低 JS 堆内存。
//       不支持 Range 或拿不到总大小 → 单线程带进度
async function fetchVideoMultiThread(absUrlStr, fetchOpts) {
  const THREADS = 16;          // 真正 16 个 Range 分片并发下载
  const CONCURRENCY = 16;    // 与用户要求保持一致：同时启动 16 个请求
  const CHUNK_TIMEOUT = 15000; // 单个分片 15 秒无数据视为卡死
  const CHUNK_RETRIES = 3;     // 每个分片最多重试 3 次

  // HEAD 探测 Content-Length 和 Accept-Ranges
  let total = 0;
  let acceptRanges = '';
  let contentType = '';
  try {
    const head = await fetchWithTimeout(absUrlStr, Object.assign({}, fetchOpts, { method: 'HEAD', cache: 'no-store' }), 15000, 1);
    if (!head.ok) throw new Error('head_' + head.status);
    total = parseInt(head.headers.get('Content-Length') || '0', 10);
    acceptRanges = (head.headers.get('Accept-Ranges') || '').toLowerCase();
    contentType = (head.headers.get('Content-Type') || '').toLowerCase();
  } catch (e) {
    // HEAD 失败，直接走单线程
    return await fetchVideoSingleThread(absUrlStr, fetchOpts);
  }

  // 不支持 Range 或拿不到总大小 → 单线程带进度
  if (!acceptRanges.includes('bytes') || total <= 0) {
    return await fetchVideoSingleThread(absUrlStr, fetchOpts);
  }

  // 多线程 Range 下载
  const chunkSize = Math.ceil(total / THREADS);
  const chunks = new Array(THREADS);
  let received = 0;

  // 16 个线程同时汇报进度：用 requestAnimationFrame 节流，避免每收到一块数据都刷 DOM。
  // pendingPercent 保存 16 个线程的当前综合进度百分比，每帧最多更新一次提示文案。
  let pendingPercent = 0;
  let scheduled = false;
  const updateCombinedProgress = (percent) => {
    pendingPercent = Math.max(0, Math.min(100, percent));
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      setVideoLoadHint(true, pendingPercent);
    });
  };

  // 下载单个分片：带超时、取消、重试；卡死后 abort 当前请求并重新拉取这一分片。
  // 重试前增加指数退避 + 抖动，避免被 cancel 后立刻重试又撞上同一拥堵窗口。
  const downloadChunk = async (threadIndex, attempt) => {
    attempt = attempt || 0;
    const start = threadIndex * chunkSize;
    const end = Math.min(start + chunkSize - 1, total - 1);
    if (start > end) return null;

    // 重试延迟：500ms -> 1000ms -> 2000ms + 0-200ms 抖动
    if (attempt > 0) {
      const delay = Math.min(2000, 500 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, delay));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort('chunk_timeout'); } catch (e) {}
    }, CHUNK_TIMEOUT);

    try {
      const r = await fetch(absUrlStr, {
        ...fetchOpts,
        cache: 'no-store',
        signal: controller.signal,
        headers: { ...((fetchOpts.headers) || {}), 'Range': 'bytes=' + start + '-' + end },
      });
      clearTimeout(timer);
      if (!r.ok && r.status !== 206) throw new Error('range_' + r.status);
      // 流式构建该分片的 Blob，不累积 Uint8Array 数组
      let chunkReceived = 0;
      const blob = await readableStreamToBlob(r.body.getReader(), contentType, (n) => {
        chunkReceived += n;
        // 实时汇总 16 个线程的综合进度：已完成的 received + 当前分片已收到的 chunkReceived
        updateCombinedProgress(((received + chunkReceived) / total) * 100);
      });
      received += chunkReceived;
      return blob;
    } catch (e) {
      clearTimeout(timer);
      // 只有超时/取消/网络错误才自动重试；HTTP 4xx/5xx 等明确服务端错误不重试
      const isAbort = (e && e.name === 'AbortError') || (e && e.message === 'chunk_timeout');
      const isNetworkError = (e && e.message && /fetch|network|failed to fetch|aborted|timeout/i.test(e.message));
      if ((isAbort || isNetworkError) && attempt < CHUNK_RETRIES) {
        return downloadChunk(threadIndex, attempt + 1);
      }
      throw e;
    }
  };

  // 并发控制：最多 CONCURRENCY 个请求同时跑，一个完成立即补下一个
  let nextIndex = 0;
  let running = 0;
  let finished = 0;
  await new Promise((resolve) => {
    const startNext = () => {
      while (running < CONCURRENCY && nextIndex < THREADS) {
        const idx = nextIndex++;
        running++;
        downloadChunk(idx, 0).then((blob) => {
          chunks[idx] = blob;
        }).catch(() => {
          chunks[idx] = null;
        }).finally(() => {
          running--;
          finished++;
          if (finished >= THREADS) {
            resolve();
          } else {
            startNext();
          }
        });
      }
    };
    startNext();
  });

  // 如果所有线程都失败了，走单线程兜底
  const validChunks = chunks.filter(c => c);
  if (validChunks.length === 0) {
    return await fetchVideoSingleThread(absUrlStr, fetchOpts);
  }

  // 部分失败：用单线程补齐失败的段（同样带超时重试）
  for (let i = 0; i < THREADS; i++) {
    if (!chunks[i]) {
      const start = i * chunkSize;
      const end = Math.min(start + chunkSize - 1, total - 1);
      if (start > end) continue;
      try {
        const r = await fetchWithTimeout(absUrlStr, {
          ...fetchOpts, cache: 'no-store',
          headers: { ...((fetchOpts.headers) || {}), 'Range': 'bytes=' + start + '-' + end },
        }, CHUNK_TIMEOUT, CHUNK_RETRIES);
        if (r.ok || r.status === 206) {
          chunks[i] = await r.blob();
        }
      } catch (e) {}
    }
  }

  const finalChunks = chunks.filter(c => c);
  const blob = new Blob(finalChunks, { type: contentType && !contentType.includes('octet-stream') ? contentType : 'video/mp4' });
  // 下载完成后不立即关闭提示：调用方会把 blob 挂到 video 元素并 attachVideoLoadProgress，
  // 由 attach 在视频真正 canplay 后再关闭，避免 fetch 完成与 video 缓冲之间提示闪烁。
  return { blob, mime: blob.type || 'video/mp4' };
}

// 单线程下载带进度跟踪（Range 不支持时的 fallback）
async function fetchVideoSingleThread(absUrlStr, fetchOpts) {
  const r = await fetchWithTimeout(absUrlStr, { ...fetchOpts, cache: 'no-store' }, 20000, 2);
  if (!r.ok) throw new Error('video_fetch_' + r.status);
  const contentType = (r.headers.get('Content-Type') || '').toLowerCase();
  const total = parseInt(r.headers.get('Content-Length') || '0', 10);
  if (total > 0 && r.body && typeof r.body.getReader === 'function') {
    // 流式构建 Blob，不累积 Uint8Array 数组
    let received = 0;
    const blob = await readableStreamToBlob(r.body.getReader(), contentType, (n) => {
      received += n;
      setVideoLoadHint(true, (received / total) * 100);
    });
    // 同多线程：返回后由 attachVideoLoadProgress 接管提示关闭
    return { blob, mime: blob.type || 'video/mp4' };
  }
  const blob = await r.blob();
  const mime = (contentType && !contentType.includes('octet-stream')) ? contentType : (blob.type || 'video/mp4');
  return { blob, mime };
}
// 切歌时统一释放所有被 blob 化的视频资源，避免内存泄漏
function releaseAllVideoBlobs() {
  for (const v of State.videoBlobCache.values()) { try { v.revoke(); } catch (e) {} }
  State.videoBlobCache.clear();
  State.videoFallbackSet.clear();
}

// ============ 合唱切换（图片 / 视频） ============
async function loadMarkers(id) {
  State.markers = [];
  State.preloadedVideos = {}; // 清空上一首的预加载视频
  try {
    let url = 'api/chorus.php?';
    // 通过 UUID 链接访问时，优先用 uuid 请求高潮信息（不暴露真 ID）
    const song = State.songs[State.index];
    if (State.viaUuid && song && song.uuid) {
      url += 'uuid=' + encodeURIComponent(song.uuid);
    } else {
      url += 'id=' + id;
    }
    const r = await API.get(url);
    if (r.ok) State.markers = r.markers || [];
  } catch (e) {}
  preloadChorusMedia();
}

// 高潮段媒体预加载（切歌后立即执行，避免播放到高潮段时临时加载导致卡顿）：
// - 图片：提前发起请求进 HTTP 缓存，setBg 切换时秒显
// - 视频：POST 代理拉取封装成 blob URL（GET 直链会被 IDM 嗅探），离屏预缓冲；
//   第一个视频高潮段直接挂到背景视频层，进入高潮段时无需再 load()，即点即播。
//   并发策略：每次最多 2 个视频同时加载（fetchVideoBlob + createElement('video') + load()），
//   一个完成立即补下一个，避免高峰时段集中抢占带宽又把单首延迟拉到很大。
async function preloadChorusMedia() {
  const imgs = new Set();
  const vids = [];
  const firstWithVideo = State.markers.find((m) => m.video_url);
  State.markers.forEach((m) => {
    if (m.image_url) imgs.add(m.image_url);
    if (m.video_url) vids.push(m.video_url);
  });
  imgs.forEach((u) => {
    const im = new Image();
    im.referrerPolicy = 'no-referrer';
    im.src = u;
  });

  const tasks = [];
  const bv = $('#bg-video');

  // —— 第一个视频：预加载到 IndexedDB 缓存并挂到背景视频层 ——
  if (bv && firstWithVideo) {
    const firstUrl = firstWithVideo.video_url;
    tasks.push((async () => {
      // 统一走 fetchVideoBlob：同源/异源都会先查 IndexedDB 缓存，命中则零网络
      try {
        const entry = await fetchVideoBlob(firstUrl);
        if (entry && absUrl(bv.src) !== absUrl(entry.blobUrl)) {
          bv.pause();
          bv.src = entry.blobUrl;
          bv._pendingOffset = null;
          bv._pendingSrc = null;
          bv.load();
        }
        State.preloadedVideos[firstUrl] = bv;
      } catch (e) {}
    })());
  }

  // —— 其余视频：离屏预加载，每次最多 2 个并发 ——
  const firstUrl = firstWithVideo ? firstWithVideo.video_url : '';
  const rest = vids.filter((u) => u && u !== firstUrl);
  const CONCURRENCY = 2;
  let cursor = 0;

  async function preloadOneVideo(u) {
    if (!u || State.preloadedVideos[u]) return;
    // 统一走 fetchVideoBlob：同源/异源都会先查 IndexedDB 缓存，命中则零网络
    let entry;
    try { entry = await fetchVideoBlob(u); } catch (e) { return; }
    if (!entry) return;
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    v.src = entry.blobUrl;
    try { v.load(); } catch (e) {}
    State.preloadedVideos[u] = v;
  }

  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= rest.length) return;
      await preloadOneVideo(rest[i]);
    }
  }

  const workerCount = Math.min(CONCURRENCY, Math.max(rest.length, 0));
  for (let i = 0; i < workerCount; i++) tasks.push(worker());

  await Promise.all(tasks);
}

// 相对路径转绝对 URL：video.src 读取时浏览器总返回绝对地址，
// 与相对路径直接比较会永远不等，导致反复 load() 请求被中止（黑屏+流量爆炸）
function absUrl(u) {
  try { return new URL(u, location.href).href; } catch (e) { return u; }
}

// 清理 bg-video（高潮视频）元素：
//  NOTE：正常"段结束但视频仍在播放"（视频时长 > 段区间）的情况，绝对不要调用此函数！
//        必须等 video.ended 事件再自然收尾，否则会出现"视频没播完你切干嘛"。
//
//  仅在以下 3 个场景强制释放 src：
//   ① 用户切换歌曲（playIndex 开头，资源整体重置）；
//   ② 切到新段 media（上一段是视频/下一段是图 → 必须释放上一段视频下载流，避免背景还在播放）；
//   ③ 用户在视频续播阶段手动暂停了音频（主动不要继续了 → 立即释放），
//      或者 ended 事件里确认视频真的播完 → 释放资源。
function releaseChorusVideoSrc() {
  const v = $('#bg-video');
  if (!v) return;
  // 释放 src 时主动拆离加载进度监听，避免后续不再触发 canplay 导致提示残留
  if (typeof detachVideoLoadProgress === 'function') detachVideoLoadProgress(v);
  try {
    if (!v.paused) v.pause();
  } catch (e) {}
  try {
    v.style.opacity = '0';
    v.removeAttribute('src');
    v._pendingOffset = null;
    v._pendingSrc = null;
    v._chorusUrl = '';
    v.load();
  } catch (e) {}
}

// 软收尾：让 bg-video（高潮视频）"画面消失+播放停不释放"，用于"音频段区间越过但视频仍在续播"的情况。
// 此时只做 pause / opacity=0，**不 touch src / 不 load()**：
//   - 如果视频还没播完（!ended），下一步 Case1 会把它 resume() 回来继续播到结束；
//   - 如果你硬把 src 清掉，就会出现用户骂的"视频tm没有播放完成你切干嘛"。
//
// 另：_pendingOffset / _pendingSrc 不清，因为它可能马上就被 resume() 用到（同一视频继续 seek 对齐）。
function softHideChorusVideo() {
  const v = $('#bg-video');
  if (!v) return;
  try { if (!v.paused) v.pause(); } catch (e) {}
  try { v.style.opacity = '0'; } catch (e) {}
}

// 恢复默认背景（非高潮阶段）：
//   图片/视频互斥规则同 playSong——有任何视频就完全不显示图片，否则按"歌曲图片 → 默认图片"顺序选
function applyDefaultMedia() {
  const video = $('#bg-video');
  const bgMain = $('#bg-video-main');
  const song = State.songs[State.index];
  const effectiveVideo = (song && (song.bg_video_url || '')) || (State.settings && State.settings.default_bg_video) || '';
  const hasSongVideo = !!effectiveVideo;
  const hasSongImg = !!(song && song.bg_url);
  // 有视频时不显示任何图片（包括默认）；无视频时按"歌曲图片 → 默认图片"回退
  const bgImg = hasSongVideo ? '' : (hasSongImg ? song.bg_url : ((State.settings && State.settings.default_bg) || ''));

  // 1) 图片层（双缓冲 A/B 切换，setBg 内有 dissolve）；有视频时 noFallback 避免拉必应壁纸
  setBg(bgImg || '', hasSongVideo ? { noFallback: true } : undefined);

  // 2) 高潮视频层：只做软隐藏。
  // 关键：**绝对不要**在回到默认时释放 src —— 因为现在正处在"段区间越过了但视频还在续播"
  // 的窗口期，updateChorus Case1 下一帧会把 video 重新 resume，直到它真正 ended 再收尾。
  softHideChorusVideo();

  // 3) 循环背景视频层：有配置就淡入播放，没有就透明停掉
  if (bgMain) {
    if (State.currentBgVideo) {
      // 不直接设 opacity=0.55，避免音频未播放视频就出现在画面上
      // 交给 syncBgVideoPlay 按音频「已播过」标志决定可见性
      syncBgVideoPlay();
    } else {
      if (!bgMain.paused) bgMain.pause();
      bgMain.style.opacity = '0';
    }
  }
}

// 进入高潮图片段：只保留图片层溶解切换，其他两层（高潮视频 / 循环背景）全部隐藏不播放，防叠加
function applyChorusImage(url) {
  // 弱网默认资产策略：高潮段不切换背景图（仅保留歌曲图片背景 + 频谱/歌词 UI）
  if (State.weakAssets) {
    console.debug('[chorus-img] skip: weakAssets enabled');
    return;
  }
  const A = $('#bg-layer');
  const B = $('#bg-layer-2');
  const bothZero = A && B && parseFloat(A.style.opacity || '1') <= 0.02 && parseFloat(B.style.opacity || '1') <= 0.02;
  // 去重：相同 URL 不重切，但如果背景层被视频段清零了（bothZero），必须让 setBg 恢复显示
  if (url && State.currentBg === url && !bothZero) return;

  console.debug('[chorus-img] apply url=', url, 'currentBg=', State.currentBg, 'bothZero=', bothZero);
  const bgMain = $('#bg-video-main');
  // 高潮视频层：**切换 media 类型**（上一段是视频 → 下一段是图），这是强制释放 src 的合法场景。
  // 只有这里才释放；段区间结束、回到默认图片溶解、用户继续听后续音频 → 都别释放。
  releaseChorusVideoSrc();
  // 循环背景视频：让位不显示
  if (bgMain) {
    if (!bgMain.paused) bgMain.pause();
    bgMain.style.opacity = '0';
  }
  setBg(url || '');
}

// 进入高潮视频段：只显示高潮视频层；图片层溶解为透明、循环背景视频停掉——绝对不叠加。
// targetVideoUrl 是原始 URL（可能是 uploads/.../xx.mp4）。
// 同源视频：直接用 src 播放，走 CDN/浏览器缓存，秒开。
// 异源视频：通过 fetchVideoBlob 代理拉取 blob，避免 IDM 嗅探。
// 返回 true 表示视频成功启动/继续，false 表示失败（调用方应回退到图片）
async function applyChorusVideo(targetVideoUrl, offset) {
  const video = $('#bg-video');
  const bgMain = $('#bg-video-main');
  if (!video || !targetVideoUrl) return false;
  if (State.settings && State.settings._no_video) {
    State.chorusVideoActive = false;
    fallbackChorusToImage();
    return false;
  }
  // 弱网默认资产策略：仅图片背景，不加载高潮视频（除非用户手动允许视频）
  if (State.weakAssets && !State.weakVideoAllowed) {
    State.chorusVideoActive = false;
    fallbackChorusToImage();
    return false;
  }
  // 弱网且用户手动允许视频：先测速——5s 内元数据未就绪则放弃该段视频（退回图片背景，避免卡死）
  if (State.weakAssets && State.weakVideoAllowed) {
    if (!State._weakVideoSkipped) State._weakVideoSkipped = new Set();
    if (State._weakVideoSkipped.has(targetVideoUrl)) {
      State.chorusVideoActive = false;
      fallbackChorusToImage();
      return false;
    }
    if (video._weakProbe) clearTimeout(video._weakProbe);
    video._weakProbe = setTimeout(() => {
      if (State.destroyed) return;
      if (video.readyState < 1) {
        State._weakVideoSkipped.add(targetVideoUrl);
        softHideChorusVideo();
        State.chorusVideoActive = false;
        fallbackChorusToImage();
      }
    }, 5000);
  } else if (video._weakProbe) {
    clearTimeout(video._weakProbe);
  }

  // 清理其他层：循环背景/图片 全隐藏
  if (bgMain) {
    if (!bgMain.paused) bgMain.pause();
    bgMain.style.opacity = '0';
  }
  const bgA = $('#bg-layer');
  const bgB = $('#bg-layer-2');
  if (bgA) bgA.style.opacity = '0';
  if (bgB) bgB.style.opacity = '0';

  video.style.opacity = '0.55';
  video._chorusUrl = targetVideoUrl;

  // 统一走 fetchVideoBlob：同源/异源都会先查 IndexedDB 7 天缓存，
  // 命中则零网络请求直接用 blob URL 播放；未命中才 fetch 下载并存入缓存
  let entry;
  if (State.videoBlobCache.has(targetVideoUrl)) {
    entry = State.videoBlobCache.get(targetVideoUrl);
  } else if (State.fetchingVideoUrl === targetVideoUrl) {
    return false; // 已经在拉
  } else {
    State.fetchingVideoUrl = targetVideoUrl;
    try {
      entry = await fetchVideoBlob(targetVideoUrl);
    } catch (e) { entry = null; }
    if (State.fetchingVideoUrl === targetVideoUrl) State.fetchingVideoUrl = null;
  }
  if (!entry) {
    State.chorusVideoActive = false;
    fallbackChorusToImage();
    return false;
  }

  if (video.src !== entry.blobUrl) {
    video.pause();
    video.src = entry.blobUrl;
    video._pendingOffset = null;
    video._pendingSrc = null;
    video.load();
    attachVideoLoadProgress(video);
  }
  if (isFinite(offset) && offset >= 0) {
    if (video.readyState >= 1) {
      try { video.currentTime = Math.max(0, offset); } catch (e) {}
    } else {
      video._pendingOffset = offset;
      video._pendingSrc = entry.blobUrl;
    }
  }
  if (curAudio() && !curAudio().paused && video.paused) {
    video.play().catch(() => {});
  }
  return true;
}

// 视频加载失败/超时时：回退到段内图片或默认背景
function fallbackChorusToImage() {
  if (!State.chorusVideoMarker) return;
  const m = State.chorusVideoMarker;
  if (m.image_url) {
    applyChorusImage(m.image_url);
  } else {
    applyDefaultMedia();
  }
}

function currentMarker(t) {
  if (!State.markers || !State.markers.length) return null;
  for (const m of State.markers) {
    if (t >= m.start_time && t <= m.end_time) return m;
  }
  return null;
}

// 获取"视频应该正在播放"的 marker（考虑 video_delay 提前/延迟）
// 返回：{ marker, videoActive } —— marker 是当前或即将到来的段，videoActive 表示此刻视频是否应该显示
function currentVideoMarker(t) {
  if (!State.markers || !State.markers.length) return null;
  // 不加载视频设置开启：永远不激活视频
  if (State.settings && State.settings._no_video) return null;
  for (const m of State.markers) {
    if (!m.video_url) continue;
    const delay = parseFloat(m.video_delay || 0);
    const videoStart = m.start_time + delay;
    // 视频活跃期：从 videoStart 开始，直到段结束（续播窗口期内也仍然活跃）
    // 正向延迟：start_time <= t < videoStart → 段内但视频还没开始（显示图片/默认）
    //           t >= videoStart && t <= end_time → 视频播放中
    // 负向延迟：t >= videoStart && t < start_time → 预播期（视频先于高潮开始）
    //           t >= start_time && t <= end_time → 高潮内视频播放中
    if (t >= videoStart && t <= m.end_time) return m;
  }
  // 续播场景：已经过了 end_time，但视频还在播放 → 由 chorusVideoActive 状态判断，不走这里
  return null;
}

function updateChorus(t) {
  if (State.settings.disable_image_switch == '1') return;
  if (State.seeking) return;

  const m = currentMarker(t);
  const vm = currentVideoMarker(t); // 考虑 video_delay 的视频激活 marker
  const prev = State.chorusMarker || null;
  const video = $('#bg-video');
  const sameMarker = (prev && m && prev.id === m.id);
  const sameVideoMarker = (prev && vm && prev.id === vm.id);

  // 续播窗口的"活着"判定：
  const videoStillAlive = !!(video && !video.paused && !video.ended);
  const stillContinuingVideo = (
    !m && prev && prev.video_url &&
    State.chorusVideoActive && !State.chorusVideoDone &&
    State.chorusVideoMarker && State.chorusVideoMarker.id === prev.id &&
    videoStillAlive
  );

  // —— Case 0：预播期启动（负向延迟，t < start_time 但视频应该已经在播）——
  // 当前不在任何段内，但 vm 指向一个即将到来的段（负延迟），且视频还没激活 → 启动视频
  // 注意：不设置 State.chorusMarker，避免歌词框/信息框等 UI 效果提前触发
  if (!m && vm && !State.chorusVideoActive) {
    State.chorusVideoActive = true;
    State.chorusVideoMarker = vm;
    State.chorusVideoDone = null;
    const delay = parseFloat(vm.video_delay || 0);
    const want = t - (vm.start_time + delay);
    applyChorusVideo(vm.video_url, Math.max(0, want));
    return;
  }

  // 预播期持续中（视频已在播，但还没到高潮段起点）
  const preRollOngoing = (
    !m && vm &&
    State.chorusVideoActive && !State.chorusVideoDone &&
    State.chorusVideoMarker && State.chorusVideoMarker.id === vm.id &&
    videoStillAlive
  );

  // —— Case 1：段内 / 续播 / 预播 ——
  if (sameMarker || stillContinuingVideo || preRollOngoing) {
    const active = m || prev || vm;
    if (m) State.chorusMarker = m; // 只有真正进入段内才更新 chorusMarker（用于 UI 显隐）
    if (active.video_url && !State.chorusVideoDone) {
      // 视频已播完 → 立即收尾
      if (video && video.ended) {
        onChorusVideoEnded();
        // 收尾后不再 return；让代码继续往下走，根据当前 t 重新判断该显示什么
      } else {
        const delay = parseFloat(active.video_delay || 0);
        const videoStart = active.start_time + delay;
        // 判断：此刻视频是否应该处于激活状态
        const videoShouldBeActive = (vm && vm.id === active.id) || stillContinuingVideo;

        if (videoShouldBeActive) {
          // 视频应该在播
          const want = t - videoStart;
          // 如果视频还没激活（比如刚到正向延迟的启动点）→ 初始化加载视频
          if (!State.chorusVideoActive) {
            State.chorusVideoActive = true;
            State.chorusVideoMarker = active;
            State.chorusVideoDone = null;
            applyChorusVideo(active.video_url, Math.max(0, want));
            return;
          }
          // 正常的 seek / 播放 / 暂停 同步逻辑
          if (video && video.readyState >= 1 && isFinite(video.currentTime)) {
            if (Math.abs(video.currentTime - want) > 1.0) {
              try { video.currentTime = Math.max(0, want); } catch (e) {}
            }
          } else if (video && video.readyState < 1) {
            video._pendingOffset = Math.max(0, want);
          }
          if (video) {
            if (curAudio() && curAudio().paused && !video.paused) {
              video.pause();
              video.style.opacity = '0';
            } else if (curAudio() && !curAudio().paused && video.paused && !video.ended) {
              video.style.opacity = '0.55';
              video.play().catch(() => {});
            }
          }
          return;
        } else {
          // 在段内但视频还没开始（正向延迟）→ 视频不激活，显示段内图片或默认背景
          if (State.chorusVideoActive) {
            softHideChorusVideo();
            State.chorusVideoActive = false;
          }
          if (active.image_url) {
            applyChorusImage(active.image_url);
            return;
          }
          // 没有图片 → 继续往下走，最终到 Case 4 默认背景
        }
      }
    } else if (m && m.image_url) {
      // 段内纯图片段（无视频）→ 直接应用图片
      applyChorusImage(m.image_url);
      return;
    }
  }

  // —— Case 2：切段 / 段结束：先把上一段遗留的视频做收尾 ——
  //   续播窗口继续条件：audio 正在播 → video 继续播到 ended；
  //
  //   【用户需求】视频时长 > 段区间（段结束了视频还没播完）→ **必须继续播放直到视频真正播完**，
  //               等自然 ended → onChorusVideoEnded() 统一收尾切默认图。
  //               不要在段区间刚越过时就 releaseChorusVideoSrc()（会被用户骂"还没播完你切干嘛"）。
  if (prev && prev.video_url && State.chorusVideoActive && !State.chorusVideoDone && video) {
    const jumpedBack = t < prev.end_time - 1.5;
    const crossed = m && m.id !== prev.id;
    const continue_allowed = curAudio() && !curAudio().paused && !video.paused && !video.ended;
    // 只要视频还在真正播放、且没跨段/没回跳 → 仍然显示视频 + 下一帧继续让它播
    if (!jumpedBack && !crossed && (continue_allowed || !video.ended)) {
      State.chorusMarker = prev;
      // 视频层保持可见，等 ended 事件收尾；如果音频暂停则 opacity=0 软隐藏画面，
      // 避免"两段中间空白卡暂停帧"（audio.play 又恢复时，Case1 会把 opacity 重新亮起来）。
      if (curAudio() && curAudio().paused) {
        if (!video.paused) video.pause();
        video.style.opacity = '0';
      } else {
        if (video.paused) video.play().catch(() => {});
        video.style.opacity = '0.55';
      }
      return;
    }
    // 跨段 / 回跳 → 上一段遗留视频软收尾（注意：仍然只软隐藏，不释放 src）
    softHideChorusVideo();
    State.chorusVideoActive = false;
    State.chorusVideoMarker = null;
    State.chorusVideoDone = null;
  }

  // —— Case 3：进入新的高潮段 ——
  if (m) {
    State.chorusMarker = m;
    if (m.video_url) {
      // 用户设置了"不加载视频" → 视频直接当作不存在，走图片或默认背景
      if (State.settings && State.settings._no_video) {
        if (State.chorusVideoActive) {
          releaseChorusVideoSrc();
          State.chorusVideoActive = false;
          State.chorusVideoMarker = null;
          State.chorusVideoDone = null;
        }
        // fall through：下面的 m.image_url 判断会处理图片
      } else if (State.chorusVideoDone && State.chorusVideoDone.id === m.id) {
        // 视频已播完，不显示视频；但如果段内有图片则用图片，否则走默认背景
        if (m.image_url) {
          applyChorusImage(m.image_url);
          return;
        }
        // 没有图片 → 走默认背景（Case 4）
      } else {
        const delay = parseFloat(m.video_delay || 0);
        const videoStart = m.start_time + delay;
        // 视频是否已经在播（负延迟预播情况）
        const alreadyPlaying = (
          video &&
          State.chorusVideoMarker && State.chorusVideoMarker.id === m.id &&
          State.chorusVideoActive && !State.chorusVideoDone
        );
        if (t >= videoStart) {
          // 已经到达视频开始时间 → 启动/继续视频
          if (!alreadyPlaying) {
            // 只有当前 src 不是目标视频时才释放，避免预加载后重复 load()
            const targetSame = video && absUrl(video.src || '') === absUrl(m.video_url);
            if (State.chorusVideoActive && !targetSame) releaseChorusVideoSrc();
            State.chorusVideoActive = true;
            State.chorusVideoMarker = m;
            State.chorusVideoDone = null;
            applyChorusVideo(m.video_url, Math.max(0, t - videoStart));
          }
          return;
        } else {
          // 还没到视频开始时间（正向延迟）→ 先显示段内图片或默认背景
          if (State.chorusVideoActive) {
            softHideChorusVideo();
            State.chorusVideoActive = false;
          }
          if (m.image_url) {
            applyChorusImage(m.image_url);
            return;
          }
          // 没有图片 → 走默认背景（Case 4）
        }
      }
    }
    if (m.image_url) {
      // 从视频段 → 图片段：合法释放上一段视频（media 类型切换）
      if (State.chorusVideoActive) {
        releaseChorusVideoSrc();
      }
      State.chorusVideoActive = false;
      State.chorusVideoMarker = null;
      State.chorusVideoDone = null;
      applyChorusImage(m.image_url);
      return;
    }
  }

  // —— Case 4：没有任何段 → 回默认媒体 ——
  //   关键点：只要 video.ended 没到（且 video 没 paused），就**不** releaseChorusVideoSrc！
  //   这是续播窗口的本质：段区间结束 → 图片切回默认溶解 → 视频在后面继续放，直到自然 ended。
  if (State.chorusVideoActive && video && video.ended) {
    onChorusVideoEnded();
    return;
  }
  // 仅兜底：已经 chorusVideoActive 标记还在，但是视频被真正 paused/播完 → 才释放
  if (State.chorusVideoActive && video && (video.paused || video.ended)) {
    softHideChorusVideo();
    State.chorusVideoActive = false;
    State.chorusVideoMarker = null;
    State.chorusVideoDone = null;
  }
  State.chorusMarker = null;
  applyDefaultMedia();
}

// bg-video（高潮视频）播完 → 立即收尾：清 video 层 + 释放 src + 恢复默认媒体（图片/循环背景）
// 只有这里是"视频自然播完真正收尾"的唯一入口。其他 case 都只做软隐藏/暂停/opacity。
function onChorusVideoEnded() {
  const video = $('#bg-video');
  const am = State.chorusVideoMarker;
  if (!am) return;
  State.chorusVideoDone = am;
  State.chorusVideoActive = false;
  State.chorusMarker = null;
  // 真正播完 → 此时才强制释放 src，彻底关闭下载/缓冲。
  releaseChorusVideoSrc();
  applyDefaultMedia();
}

// ============ 界面方框显隐（后台可控：总开关 / 带视频高潮段自动隐藏 / 自定义时间段） ============
// 时间文本解析：支持秒（62.5）或 mm:ss（1:02.5）
function parseTimeStr(str) {
  str = (str || '').trim();
  if (str === '') return 0;
  if (str.indexOf(':') >= 0) {
    const p = str.split(':');
    return parseFloat(p[0]) * 60 + parseFloat(p[1] || 0);
  }
  return parseFloat(str) || 0;
}

// 解析隐藏时间段：如 "60-120; 3:00-3:30" → [[60,120],[180,210]]（分隔符兼容中英文分号/逗号/换行）
function parseHideRanges(str) {
  return (str || '').split(/[;；,，\n]+/).map((s) => s.trim()).filter(Boolean).map((seg) => {
    const p = seg.split(/[-—~～]+/);
    if (p.length !== 2) return null;
    const a = parseTimeStr(p[0]), b = parseTimeStr(p[1]);
    return b > a ? [a, b] : null;
  }).filter(Boolean);
}

// 方框在时刻 t 是否应隐藏（prefix: 'lyric_box' / 'info_box' / 'controls'）
// NOTE：fs-clean 简洁模式下"歌词框"可以被开关控制；但**歌曲信息框必须强制隐藏**。
//       用户明确要求全屏模式下不要显示歌曲信息外框，不能因为显隐开关又"加回去"。
//
// 2026-08-29 新增：每段独立的"隐藏歌词 / 隐藏信息 / 隐藏控件"覆盖（chorus_markers.hide_*）。
//   优先级：段内独立开关（1=hide/0=show）> 管理员全局设置。空串=不覆盖。
function uiBoxHidden(prefix, t) {
  const s = State.settings;
  if (prefix !== 'controls' && String(s[prefix + '_show']) === '0') return true; // 总开关：始终隐藏（controls 无全局总开关）
  const fsClean = document.body.classList.contains('fs-clean');
  if (fsClean) {
    // F11 简洁模式：歌曲信息外框 → CSS 已去掉方框背景，只保留文字+封面悬浮显示
    // 歌词框 → 管理员/用户端 F11 隐藏开关生效
    if (prefix === 'lyric_box' && s._lyric_box_fs_hide) return true;
  }
  // ===== 段内独立显隐覆盖（只在全屏模式生效，普通模式忽略）=====
  // 用户要求："元素是否显示只对全屏模式生效"
  if (fsClean) {
    const m = currentMarker(t) || State.chorusMarker || null;
    if (m) {
      const perMarker = (prefix === 'lyric_box') ? (m.hide_lyrics   || '').toString()
                      : (prefix === 'info_box')  ? (m.hide_info     || '').toString()
                      : (prefix === 'controls')  ? (m.hide_controls || '').toString()
                      : '';
      if (perMarker === '1') return true;
      if (perMarker === '0') return false;
    }
    // 带视频的高潮段自动隐藏（视频不被方框遮挡；含音频越过区间后的续播阶段，视频播完才重现）
    if (prefix !== 'controls' && String(s[prefix + '_hide_chorus']) === '1' && State.chorusVideoActive) return true;
  }
  // 自定义隐藏时间段（普通模式也生效；如果只需要全屏生效可在后台留空）
  return parseHideRanges(s[prefix + '_hide_ranges']).some((r) => t >= r[0] && t <= r[1]);
}

function updateUiBoxes(t) {
  const lb = $('#lyrics-box'), np = $('#now-playing'), ct = $('#controls'), fsc = $('#fs-controls');
  const fsSeekbar = $('#fs-seekbar');
  if (lb) lb.classList.toggle('ui-hidden', uiBoxHidden('lyric_box', t));
  const fsClean = document.body.classList.contains('fs-clean');
  const ctrlHidden = uiBoxHidden('controls', t);
  if (fsClean) {
    // F11 简洁模式下：按 per-marker / hide_chorus / 用户开关 控制 #now-playing 显隐
    if (np) np.classList.toggle('ui-hidden', uiBoxHidden('info_box', t));
    // #controls（普通模式控制条）在 F11 下由 CSS 隐藏，但仍同步 ui-hidden 状态以保持逻辑一致
    if (ct) ct.classList.toggle('ui-hidden', ctrlHidden);
    // F11 迷你控制按钮（#fs-controls）：按 hide_controls 控制
    if (fsc) fsc.classList.toggle('ui-hidden', ctrlHidden);
    // 2026-09-12 修复：#fs-seekbar（迷你进度条）**永远显示**，
    //   hide_controls 只控制"控制按钮（播放/暂停/上/下首）"的可见性，不应把进度条一起吞掉。
    //   用户明确反馈"为什么我进度条消失了"——进度条是核心信息载体，必须保持可见，
    //   否则用户连"歌曲进度到哪了"都看不到，且无法 seek。
    if (fsSeekbar) fsSeekbar.classList.remove('ui-hidden');
  } else {
    // 普通模式：#now-playing 和 #controls 是核心 UI，**永远可见**。
    //   - 高潮段 hide_info=1 / hide_controls=1 在普通模式**不生效**（perMarker 只在 fsClean 分支执行）
    //   - 但 F11 期间被加上的 ui-hidden class 不会随 fs-clean 移除而自动清掉，
    //     所以这里强制 remove 一次，确保退出 F11 立即恢复显示
    if (np) np.classList.remove('ui-hidden');
    if (ct) ct.classList.remove('ui-hidden');
    if (fsc) fsc.classList.remove('ui-hidden');
    if (fsSeekbar) fsSeekbar.classList.remove('ui-hidden');
  }
}

// ============ F11 全屏专属布局：歌词位置 / 进度条位置（全局设置，仅全屏生效） ============
// 歌词位置：center(居中 7 行) / bottom / top / left / right（上下左右只显示一行当前歌词）
// 进度条位置：bottom(默认) / top（置顶时倒三角翻转指向轨道，时间文字不翻转）
const FS_LYRIC_POS_LIST = ['center', 'bottom', 'top', 'left', 'right'];
function fsLyricPos() {
  const p = String((State.settings && State.settings.fs_lyric_pos) || 'center');
  return FS_LYRIC_POS_LIST.indexOf(p) >= 0 ? p : 'center';
}
function fsProgressPos() {
  return String((State.settings && State.settings.fs_progress_pos) || 'bottom') === 'top' ? 'top' : 'bottom';
}
// 当前生效的沉浸布局：优先取"当前高潮段"的每段覆盖，空 / 0 则回落全局设置
// （与频谱色、段内显隐等既有"每段覆盖"规则保持一致）
// 实时用 currentMarker(t) 查找当前段，而非依赖 State.chorusMarker
// （State.chorusMarker 在预播/续播/Case4 等分支可能为 null 或指向旧段）
function effectiveFsLayout() {
  const a = curAudio();
  const t = a ? a.currentTime : 0;
  const m = currentMarker(t) || State.chorusMarker || null;
  // 歌词位置
  let pos = (m && m.lyric_pos) ? String(m.lyric_pos) : '';
  if (FS_LYRIC_POS_LIST.indexOf(pos) < 0) pos = fsLyricPos();
  // 距边缘距离（cm）
  let dist = (m && m.lyric_dist && Number(m.lyric_dist) > 0) ? Number(m.lyric_dist) : NaN;
  if (!isFinite(dist) || dist <= 0) dist = parseFloat(State.settings && State.settings.fs_lyric_dist);
  if (!isFinite(dist)) dist = 15;
  dist = Math.max(1, Math.min(20, dist));   // 2026-09-12：1-20cm
  // 进度条位置
  let prog = (m && m.progress_pos) ? String(m.progress_pos) : '';
  if (prog !== 'top' && prog !== 'bottom') prog = fsProgressPos();
  return { pos: pos, dist: dist, prog: prog };
}
function applyFsLayout() {
  const L = effectiveFsLayout();
  const a = curAudio();
  const t = a ? a.currentTime : 0;
  const cm = currentMarker(t);
  const mid = cm ? cm.id : (State.chorusMarker ? State.chorusMarker.id : 0);
  const key = L.pos + '|' + L.dist + '|' + L.prog + '|' + mid;
  if (applyFsLayout._key === key) return;   // 无变化则不重复写 DOM（timeupdate 高频调用）
  applyFsLayout._key = key;
  const b = document.body.classList;
  FS_LYRIC_POS_LIST.forEach((p) => b.remove('fs-lyric-' + p));
  b.add('fs-lyric-' + L.pos);
  b.remove('fs-progress-top', 'fs-progress-bottom');
  b.add('fs-progress-' + L.prog);
  document.documentElement.style.setProperty('--fs-lyric-dist', L.dist + 'cm');
}
// 随机亮色（用于出处水印）：HSL 固定饱和/亮度，保证颜色各异且清晰可读
function randomHexColor() {
  const h = Math.floor(Math.random() * 360);
  const s = 0.72, l = 0.62;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, bl = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; bl = x; } else if (h < 240) { g = x; bl = c; }
  else if (h < 300) { r = x; bl = c; } else { r = c; bl = x; }
  const to = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(bl);
}
// 单行歌词 + 出处水印刷新（仅 F11 + 非居中位置时生效）
// 水印规则：相邻两句歌词时间间隔 > 15s（末句 = 距歌曲结束 > 15s）时，在歌词框上方显示出处小字
//
// 2026-09-12 修复：用 effectiveFsLayout() 判断「当前实际生效的位置」，
// 否则当「全局=居中」但「当前高潮段覆盖=bottom/top/left/right」时，
// #lyrics-box 已被 CSS 定位到指定位置，但 #lyric-solo 不会被填入歌词 → 整屏看不到歌词。
function updateLyricSolo(idx, curText, color) {
  const wm = document.getElementById('lyric-watermark');
  const solo = document.getElementById('lyric-solo');
  const fs = document.body.classList.contains('fs-clean');
  const singleLine = fs && effectiveFsLayout().pos !== 'center';
  if (!singleLine) {
    if (wm) { wm.classList.remove('show'); wm._shown = false; wm._line = -2; }
    if (solo) solo.textContent = '';
    return;
  }
  if (solo) {
    const line = (idx >= 0 && State.lyrics && State.lyrics[idx]) ? State.lyrics[idx] : null;
    solo.style.color = color;
    // 逐字歌词：行号变化时才重建逐字 span（timeupdate 高频调用，不能每次都重建）
    if (State.wordLyricEnabled && line && line.words && line.words.length) {
      if (solo._wlLine !== idx) {
        solo._wlLine = idx;
        renderFsWordLine(solo, line);
      }
    } else {
      solo._wlLine = -2;
      const txt = curText || '';
      if (solo.textContent !== txt) solo.textContent = txt;
    }
  }
  if (!wm) return;
  let gap = Infinity;
  if (idx >= 0 && State.lyrics && State.lyrics.length) {
    if (idx + 1 < State.lyrics.length) {
      gap = State.lyrics[idx + 1].t - State.lyrics[idx].t;
    } else {
      const a = curAudio();
      const dur = (a && isFinite(a.duration) && a.duration > 0) ? a.duration : 0;
      gap = dur > 0 ? (dur - State.lyrics[idx].t) : Infinity;
    }
  }
  if (gap > 15) {
    if (wm._line !== idx) {
      wm._line = idx;
      wm.textContent = '播放系统由Player.modern-chat.top提供';
      wm.style.color = randomHexColor(); // 颜色随机
    }
    wm.classList.add('show');
    wm._shown = true;
  } else {
    wm.classList.remove('show');
    wm._shown = false;
  }
}

// ============ F11 全屏简洁模式（后台开关 fullscreen_hide_ui 控制） ============
// 隐藏登录状态 / 工具按钮 / 控制栏 / 歌单，只保留歌词框、歌曲信息框和频谱
function applyFsClean() {
  const fs = window.matchMedia('(display-mode: fullscreen)').matches
    || (window.innerWidth === screen.width && window.innerHeight === screen.height);
  const wasFs = document.body.classList.contains('fs-clean');
  const willFs = fs && String(State.settings.fullscreen_hide_ui) === '1';
  document.body.classList.toggle('fs-clean', willFs);
  // 逐字动画预设按「是否全屏」生效：CSS 里所有规则都以 body.fs-clean 为前提，
  // 这里再同步一次 data 属性，保证进出 F11 时动画开关状态与当前设置一致。
  if (typeof applyWordLyricAnim === 'function') applyWordLyricAnim();
  applyFsLayout();   // 应用歌词位置 / 进度条位置（进入或退出全屏都要刷）
  // 进入全屏：立刻按当前时间刷新一次，保证单行歌词/水印马上出现（暂停时 timeupdate 不触发）
  if (!wasFs && willFs && curAudio()) {
    const t = curAudio().currentTime;
    updateUiBoxes(t);
    updateLyric(t);
  }
  // 退出全屏时：清除 tape 上的内联 transform / transition / opacity 残留，
  // 避免沉浸模式的 JS 动画内联样式带到普通模式，导致歌词位置偏移或不显示。
  if (wasFs && !willFs) {
    const tape = $('#lyrics-tape');
    if (tape) {
      tape.style.transform = '';
      tape.style.transition = '';
      tape.style.opacity = '';
      tape._animating = false;
      tape._pendingIdx = null;
    }
    // 退出全屏时立即清除 F11 期间加上的 ui-hidden class，
    // 避免暂停状态下 onTimeUpdate 不触发导致控制按钮/歌曲信息永久消失
    const t = curAudio() ? curAudio().currentTime : 0;
    updateUiBoxes(t);
    // 强制刷新一次歌词，确保普通模式 3 行内容最新
    if (curAudio()) {
      updateLyric(curAudio().currentTime);
    }
  }
}

// 沉浸模式中部播放/暂停按钮图标与播放状态同步
function syncFsToggle(playing) {
  const el = document.getElementById('fs-toggle');
  if (el) el.innerHTML = playing ? SVG.pause : SVG.play;
}

// ============ 背景切换：图片双缓冲层（#bg-layer A + #bg-layer-2 B）交叉淡入 ============
// bgSlot=1 当前显示 #bg-layer，bgSlot=2 当前显示 #bg-layer-2；每次切换切到非显示的那个先"写backgroundImage"
// 再淡入，同时淡出"当前显示的那个"，完成后 slot 翻转，实现 1.05s 柔和 dissolve。
State.bgSlot = 1;
const BG_OPAQUE = '0.55';
const BG_FAINT = '0.25';

function setBg(url, opts) {
  const A = $('#bg-layer');
  const B = $('#bg-layer-2');
  if (!A || !B) return;
  // HTTPS 页面加载 http:// 背景图会被浏览器拦成空白（Mixed Content）；
  // 酷我等 CDN 的 https 本身也不稳定，所以统一交给 imgSrc 决定是否走本站代理
  url = imgSrc(url);
  const noFallback = !!(opts && opts.noFallback);
  // ====== 缓存强命中：相同 URL 不 new Image、不 probe、不重写 slot ======
  // 修复：进入相同高潮段图片时 timeupdate 反复命中 setBg，尽管图片已缓存，
  //       旧代码仍然 new Image probe → A/B 槽 dissolve 被重触发 → 下次"明明加载了却没显示"。
  const key = url || '';
  const cacheKey = State._bgCacheKey === undefined ? '__UNSET__' : State._bgCacheKey;
  // 但如果两层 opacity 都为 0（被高潮视频段强制清零过），即使 URL 相同也必须重绘，
  // 否则图片永远显示不出来（视频播完后一片黑）。
  const bothZero = parseFloat(A.style.opacity || '1') <= 0.02 && parseFloat(B.style.opacity || '1') <= 0.02;
  if (cacheKey !== '__UNSET__' && cacheKey === key && !bothZero) return;
  State._bgCacheKey = key;

  function doApply(finalUrl) {
    const now = State.bgSlot === 1 ? A : B;    // 当前正显示的那层（要淡出）
    const nxt = State.bgSlot === 1 ? B : A;    // 下一层（先写入 bgImage 再淡入）
    // 双保险：如果两层 opacity 都 0（被高潮视频段强制清零过），把 "当前层" 复位成基准淡色，
    // 否则 dissolve 会在"两个都是 0 → 一个 0 一个变亮"之间跳
    if (parseFloat(now.style.opacity || '1') <= 0.02 && parseFloat(nxt.style.opacity || '1') <= 0.02) {
      now.style.transition = 'none';
      nxt.style.transition = 'none';
      now.style.opacity = finalUrl ? BG_OPAQUE : BG_FAINT;
      State.bgSlot = (State.bgSlot === 1) ? 2 : 1;
      void A.offsetWidth;
    }
    const currentNow = now.style.backgroundImage || '';
    let wantUrl = finalUrl ? `url("${finalUrl}")` : '';
    const targetOpa = finalUrl ? BG_OPAQUE : BG_FAINT;
    if (finalUrl && currentNow === wantUrl && now.style.opacity === targetOpa) return;
    // —— 严格三步：写入 nxt 背景（静止 0）→ 下一帧再一起开淡入淡出过渡 ——
    nxt.style.transition = 'none';
    nxt.style.backgroundImage = wantUrl;
    nxt.style.opacity = '0';
    void nxt.offsetWidth;
    requestAnimationFrame(() => {
      nxt.style.transition = '';
      nxt.style.opacity = targetOpa;
      now.style.opacity = '0';
    });
    setTimeout(() => {
      const nowCur = State.bgSlot === 1 ? A : B;
      if (nowCur === now) {
        State.bgSlot = (State.bgSlot === 1) ? 2 : 1;
      }
      const hidden = State.bgSlot === 1 ? B : A;
      if (parseFloat(hidden.style.opacity || '1') <= 0.02) hidden.style.backgroundImage = '';
    }, 1100);
    State.currentBg = finalUrl || '';
  }

  if (url) {
    State.currentBg = url;
    // 浏览器内存缓存：complete=true 同步命中（最常见的"同图下次再进"缓存命中）→ 0 ms doApply
    // 防重复：用 _bgProbeCache 跟踪正在加载的 URL，已发起 probe 的不再重复创建 Image
    if (!State._bgProbeCache) State._bgProbeCache = new Map();
    // 先检查浏览器内存缓存：用一个临时 Image 检测（不重复设 src 如果已在加载中）
    let sync = State._bgProbeCache.get(url);
    if (sync && sync.complete && sync.naturalWidth > 0) {
      State._bgProbeCache.delete(url);
      doApply(url);
      return;
    }
    // 已有 probe 在加载同一 URL → 不再重复创建 Image，等已有 probe 的 onload 回调
    if (sync) {
      // probe 已存在，onload 回调会处理 doApply
      return;
    }
    // 新 URL：创建 probe，存入缓存防止后续重复请求
    const probe = new Image();
    probe.referrerPolicy = 'no-referrer';
    State._bgProbeCache.set(url, probe);
    probe.onload = () => {
      State._bgProbeCache.delete(url);
      if (State._bgCacheKey !== url) return;   // 期间被别的 setBg 覆盖 → 丢弃旧回调，绝不把旧图塞回
      doApply(url);
    };
    probe.onerror = () => {
      State._bgProbeCache.delete(url);
      if (State._bgCacheKey !== url) return;
      const fb = State.settings.default_bg || '';
      if (fb && fb !== url) {
        State._bgCacheKey = fb;
        State.currentBg = fb;
        setBg(fb);
        return;
      }
      // 最后兜底：尝试必应壁纸
      tryBingWallpaperAsFallback();
    };
    probe.src = url;
  } else {
    // 空 URL + noFallback：直接清空图片层（连必应壁纸都不要拉，让视频独占画面）
    if (noFallback) {
      doApply('');
      return;
    }
    // 空 URL → 先尝试必应壁纸（无则保持默认渐变）
    tryBingWallpaperAsFallback();
  }

  function tryBingWallpaperAsFallback() {
    // 如果设置里明确禁用了必应壁纸，直接走渐变
    if (State.settings && State.settings.disable_bing_wallpaper == '1') {
      doApply('');
      return;
    }
    // 如果已有一个随机背景图正在加载或已加载完成，不重复加载
    if (State._randomBgProbe && State._randomBgProbe._loading) return;
    // 随机图片API列表（允许跳转），每首歌随机选一个
    var randomApis = [
      'https://t.alcy.cc/fj',
      'https://imgapi.xl0408.top/index.php',
      'https://www.loliapi.com/acg/',
      'https://unsplash.it/1600/900?random',
      'https://api.elaina.cat/random/pc/',
      'https://t.alcy.cc/ysz'
    ];
    var pick = randomApis[Math.floor(Math.random() * randomApis.length)];
    var bustUrl = pick + (pick.indexOf('?') >= 0 ? '&' : '?') + '_t=' + Date.now();
    var probe = new Image();
    probe.referrerPolicy = 'no-referrer';
    probe._loading = true;
    State._randomBgProbe = probe;
    probe.onload = function() {
      probe._loading = false;
      // 只在当前缓存键为空（无专属背景）时才应用
      if (State._bgCacheKey !== '') return;
      doApply(bustUrl);
    };
    probe.onerror = function() {
      probe._loading = false;
      if (State._bgCacheKey !== '') return;
      // 随机图片加载失败，回退到必应壁纸
      if (State._bingWallpaperUrl && State._bingWallpaperDate === todayStr()) {
        doApply(State._bingWallpaperUrl);
        return;
      }
      if (State._bingWallpaperPromise) {
        State._bingWallpaperPromise.then(function(u) {
          if (State._bgCacheKey === '' && u) doApply(u);
          else if (State._bgCacheKey === '') doApply('');
        }).catch(function() {
          if (State._bgCacheKey === '') doApply('');
        });
        return;
      }
      State._bingWallpaperPromise = fetch('api/bing_wallpaper.php', { cache: 'force-cache' })
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (d && d.url) {
            State._bingWallpaperUrl = d.url;
            State._bingWallpaperDate = todayStr();
            return d.url;
          }
          return null;
        })
        .catch(function() { return null; })
        .finally(function() { State._bingWallpaperPromise = null; });
      State._bingWallpaperPromise.then(function(u) {
        if (State._bgCacheKey === '' && u) doApply(u);
        else if (State._bgCacheKey === '') doApply('');
      });
    };
    probe.src = bustUrl;
  }

  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
}

// ============ 歌曲背景视频（循环播放；高潮段视频临时接管时隐藏让位） ============
function setBgVideo(url) {
  const v = $('#bg-video-main');
  if (!v) return;
  // 弱网默认资产策略：不加载歌曲循环背景视频（仅图片背景）
  if (State.weakAssets && !State.weakVideoAllowed) {
    State.currentBgVideo = '';
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.style.opacity = '0';
    return;
  }
  if (State.settings && State.settings._no_video) {
    State.currentBgVideo = '';
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.style.opacity = '0';
    return;
  }
  State.currentBgVideo = url || '';
  if (url) {
    // 统一走 fetchVideoBlob：同源/异源都会先查 IndexedDB 7 天缓存，
    // 命中则零网络请求直接用 blob URL 播放；未命中才下载并存入缓存
    // 同源视频还会走多线程 Range 并发下载，比浏览器单线程缓存更快
    const cached = State.videoBlobCache.get(url);
    if (cached) {
      if (v.src !== cached.blobUrl) {
        v.pause();
        v.src = cached.blobUrl;
        v.load();
        attachVideoLoadProgress(v);
      } else if (v.readyState < 2) {
        // src 已经是这个 blob 但还没解码出画面：典型场景是"上一首刚设过同一段视频、
        // 又切回这首歌"。此时不能因为 src 相同就跳过监听，
        // 否则播放器会一直等视频、界面上却没有任何进度提示——看起来就是卡死。
        attachVideoLoadProgress(v);
      }
      const showCached = () => {
        v.removeEventListener('loadeddata', showCached);
        const a = curAudio();
        if (a && !a.paused) {
          if (a && isFinite(a.currentTime) && a.currentTime >= 0 && isFinite(v.duration)) {
            const drift = Math.abs(v.currentTime - a.currentTime);
            if (drift > 0.4) { try { v.currentTime = a.currentTime; } catch (e) {} }
          }
          syncBgVideoPlay();
        }
      };
      if (v.readyState >= 2) {
        const a = curAudio();
        if (a && isFinite(a.currentTime) && a.currentTime >= 0 && isFinite(v.duration)) {
          const drift = Math.abs(v.currentTime - a.currentTime);
          if (drift > 0.4) { try { v.currentTime = a.currentTime; } catch (e) {} }
        }
        syncBgVideoPlay();
      } else {
        v.style.opacity = '0';
        v.addEventListener('loadeddata', showCached, { once: true });
      }
    } else {
      const fbKey = 'bgv:' + url;
      if (!State.fetchingVideoUrl || State.fetchingVideoUrl === fbKey) {
        State.fetchingVideoUrl = fbKey;
        fetchVideoBlob(url).then((entry) => {
          State.fetchingVideoUrl = null;
          if (!entry) return;
          if (State.currentBgVideo !== url) return;
          if (v.src !== entry.blobUrl) {
            v.pause();
            v.src = entry.blobUrl;
            v.load();
            attachVideoLoadProgress(v);
          }
          const showFetched = () => {
            v.removeEventListener('loadeddata', showFetched);
            const a = curAudio();
            if (a && !a.paused) {
              if (a && isFinite(a.currentTime) && a.currentTime >= 0 && isFinite(v.duration)) {
                const drift = Math.abs(v.currentTime - a.currentTime);
                if (drift > 0.4) { try { v.currentTime = a.currentTime; } catch (e) {} }
              }
              syncBgVideoPlay();
            }
          };
          if (v.readyState >= 2) {
            const a = curAudio();
            if (a && isFinite(a.currentTime) && a.currentTime >= 0 && isFinite(v.duration)) {
              const drift = Math.abs(v.currentTime - a.currentTime);
              if (drift > 0.4) { try { v.currentTime = a.currentTime; } catch (e) {} }
            }
            syncBgVideoPlay();
          } else {
            v.style.opacity = '0';
            v.addEventListener('loadeddata', showFetched, { once: true });
          }
        }).catch(() => { State.fetchingVideoUrl = null; });
      }
    }
  } else {
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.style.opacity = '0';
    // 切到无视频背景的歌曲：清除可能残留的视频加载提示
    setVideoLoadHint(false);
  }
}

// 循环背景视频加载失败/超时时降级为图片背景，确保音频播放不永久阻塞
function fallbackBgVideoToImage() {
  const song = State.songs[State.index];
  if (!song) return;
  // 关闭背景视频，停止后续缓冲
  setBgVideo('');
  // 尝试使用歌曲背景图或管理员默认背景图
  const img = song.bg_url || (State.settings && State.settings.default_bg) || '';
  if (img) setBg(img);
}

// 背景视频跟随音频播放/暂停
// 视频与音频播放/暂停强同步：
//   - audio.play 时：若视频已 ready 且当前 paused → 先对齐 currentTime 再 play，确保音画同步
//   - audio.pause 时：v.pause()（保留当前帧画面，不会变黑屏）
//   - audio.seeking 时：v.currentTime = audio.currentTime，使进度条拖动时视频画面同步跳转
//   - 仅在 State.currentBgVideo 有效时生效；其他情况（如高潮段图片）不做干预
function syncBgVideoPlay() {
  const v = $('#bg-video-main');
  if (!v || !State.currentBgVideo) return;
  // 视频未就绪（无 src 或 readyState < 2）→ 不做任何播放控制，等 loadeddata 后会有 prepared 自动接管
  if (!v.src || v.readyState < 2) return;
  const audio = curAudio();
  if (audio && !audio.paused) {
    // 音频播放中：若视频未播放，先同步 currentTime 再 play（防止错位）
    if (v.paused) {
      try {
        if (isFinite(audio.currentTime) && audio.currentTime >= 0 && isFinite(v.duration)) {
          const drift = Math.abs(v.currentTime - audio.currentTime);
          if (drift > 0.4) v.currentTime = audio.currentTime;
        }
      } catch (e) {}
      v.style.opacity = '0.55';
      v.play().catch(() => {});
    }
  } else if (audio && audio._hasPlayed) {
    // 音频已播过被暂停：v.pause 让画面停在当前帧（不会变黑屏，遵循之前需求）
    if (!v.paused) v.pause();
    // opacity 维持当前值（保留可见帧）
  } else {
    // 音频从未播放过（首次加载、autoplay 被拒、还没点播放按钮）
    // → 视频彻底隐藏，避免「视频先动起来」误导用户
    if (!v.paused) v.pause();
    v.style.opacity = '0';
  }
}

// 高潮段视频（#bg-video）跟随音频 play/pause 状态同步
// updateChorus 只在 timeupdate 调用，暂停/恢复时 timeupdate 不触发，
// 需要此函数在 audio play/pause 事件中主动同步 #bg-video 的播放状态
function syncChorusVideoPlay() {
  const video = $('#bg-video');
  const audio = curAudio();
  if (!video || !audio) return;
  // 只在高潮段视频处于活跃状态时同步
  if (!State.chorusVideoActive) return;
  if (audio.paused) {
    // 音频暂停 → 暂停高潮段视频
    if (!video.paused) {
      try { video.pause(); } catch (e) {}
      video.style.opacity = '0';
    }
  } else {
    // 音频恢复播放 → 恢复高潮段视频
    if (video.paused && !video.ended) {
      video.style.opacity = '0.55';
      video.play().catch(() => {});
    }
  }
}

// 跟随音频的 currentTime 把视频同步到对应时间（拖动进度条/seek 时调用）
function syncBgVideoTime() {
  const v = $('#bg-video-main');
  const audio = curAudio();
  if (!v || !State.currentBgVideo || !audio) return;
  if (!v.src || v.readyState < 1) return;
  if (!isFinite(audio.currentTime) || audio.currentTime < 0) return;
  try {
    if (!isFinite(v.duration) || v.duration <= 0) return;
    const drift = Math.abs(v.currentTime - audio.currentTime);
    // 偏差 > 400ms 才真正 seek，避免每帧小抖动反复设 currentTime 卡顿
    if (drift > 0.4) v.currentTime = audio.currentTime;
  } catch (e) {}
}

// ============ 频谱 ============
function ensureAudioGraph() {
  // 优先复用 stream.js _playFromCache 已创建的 AudioContext / Analyser，
  // 避免"缓存播放首歌"时 _playFromCache 先建一套、ensureAudioGraph 再建一套导致
  // BufferSourcePlayer 连接的是旧 analyser、State.analyser 指向新 analyser、频谱全零
  var reusedFromCache = false;
  if (window._mpAudioCtx && !State.audioCtx) {
    State.audioCtx = window._mpAudioCtx;
    reusedFromCache = true;
  }
  if (window._mpAnalyser && !State.analyser) {
    State.analyser = window._mpAnalyser;
    State.analyser.fftSize = 2048;
    State.analyser.smoothingTimeConstant = 0.8;
    State.freqData = new Uint8Array(State.analyser.frequencyBinCount);
    State.lastFreqData = null;
    reusedFromCache = true;
  }
  if (!State.audioCtx) {
    try {
      State.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      window._mpAudioCtx = State.audioCtx;
      // createMediaElementSource 只能对真正的 audio 元素调用。
      // 在线歌曲不再渲染频谱：播放在线歌曲时（State.onlinePlaying）跳过建图，
      // 让音频走原生直出保证有声音；本地歌曲才正常接入 WebAudio 图出频谱。
      if (!State.onlinePlaying && State.audio instanceof HTMLMediaElement) {
        const src = State.audioCtx.createMediaElementSource(State.audio);
        State.audio._mpSourceCreated = true;
        State.analyser = State.audioCtx.createAnalyser();
        window._mpAnalyser = State.analyser;
        State.analyser.fftSize = 2048;
        State.analyser.smoothingTimeConstant = 0.8;
        State.freqData = new Uint8Array(State.analyser.frequencyBinCount);
        State.lastFreqData = null;
        src.connect(State.analyser);
        State.analyser.connect(State.audioCtx.destination);
      } else {
        // BufferSourcePlayer 模式：只创建 analyser（source 由 StreamPlayer 直接连）
        State.analyser = State.audioCtx.createAnalyser();
        window._mpAnalyser = State.analyser;
        State.analyser.fftSize = 2048;
        State.analyser.smoothingTimeConstant = 0.8;
        State.freqData = new Uint8Array(State.analyser.frequencyBinCount);
        State.lastFreqData = null;
        State.analyser.connect(State.audioCtx.destination);
      }
      // 新建的 AudioContext 可能处于 suspended 状态：创建时机在 play 事件回调链里、
      // 不在用户手势调用栈内（首次播放在线歌曲时必现——此前从未创建过上下文）。
      // 不 resume 会导致接入 WebAudio 图的音频整体静音（"进度条在走但没声音"）。
      if (State.audioCtx.state === 'suspended') State.audioCtx.resume();
      drawSpectrum();
    } catch (e) { console.warn('audio graph', e); }
  } else {
    // AudioContext 已存在（可能是刚从 _playFromCache 复用的，也可能是之前创建的）
    if (State.audioCtx.state === 'suspended') State.audioCtx.resume();
    // 当前音频元素是 HTMLMediaElement 且尚未接入 WebAudio 图时，补一次 createMediaElementSource。
    // 修复：去掉原先"仅 reusedFromCache 时才补建图"的限制。
    //   · 从本地歌切换到在线歌时，ensureRawAudioForOnline 会换一个全新 <audio> 元素，
    //     但 State.audioCtx 是之前已创建的（reusedFromCache 为 false），旧逻辑不会对这个新
    //     元素建图，导致在线歌曲永远接不进 analyser → 有声音但无频谱（本地歌有频谱）。
    //   · 改为：只要当前音频元素是 HTMLMediaElement、尚未建图、且未被跨域禁用，就接入 analyser。
      // 在线歌曲不建图（State.onlinePlaying 时跳过），避免不必要的 WebAudio 接管；
      // 本地歌曲才补建图。
      if (!State.onlinePlaying && State.audio instanceof HTMLMediaElement && !State.audio._mpSourceCreated) {
      try {
        // analyser 兜底：极少数情况下 audioCtx 已存在但 analyser 未创建时，先建 analyser。
        if (!State.analyser) {
          State.analyser = State.audioCtx.createAnalyser();
          window._mpAnalyser = State.analyser;
          State.analyser.fftSize = 2048;
          State.analyser.smoothingTimeConstant = 0.8;
          State.freqData = new Uint8Array(State.analyser.frequencyBinCount);
          State.lastFreqData = null;
          State.analyser.connect(State.audioCtx.destination);
        }
        const src = State.audioCtx.createMediaElementSource(State.audio);
        State.audio._mpSourceCreated = true;
        src.connect(State.analyser);
      } catch (e) { /* 已创建过或 <audio> 无 src，忽略 */ }
    }
  }
  // 从缓存复用时也需要启动频谱 RAF 循环（drawSpectrum 内部有 spectrumLoopStarted 防重）
  if (reusedFromCache) drawSpectrum();
  // 关键：每次 play 事件（首次播放 / 暂停后恢复 / 切歌）都重新拉起 rAF 循环。
  // 旧实现在 audioCtx 已存在时直接 return，导致 frame() 在暂停/切歌缓冲时因
  // playing=false 自停后，再没有事件把它拉起来，频谱就再也不渲染了。
  if (spectrumKick) spectrumKick();
  // 兜底：部分浏览器要求"真实用户手势"才能 resume AudioContext。
  // 若此刻仍处于 suspended，则在用户下一次点击/按键（捕获阶段）时再尝试恢复，
  // 保证首次播放在线歌曲（图已接管音频）不会一直无声。
  if (!window._mpCtxResumeHook) {
    window._mpCtxResumeHook = true;
    const kickCtx = () => {
      if (State.audioCtx && State.audioCtx.state === 'suspended') State.audioCtx.resume();
    };
    document.addEventListener('pointerdown', kickCtx, true);
    document.addEventListener('keydown', kickCtx, true);
  }
}
// ============ 频谱渲染（GPU 优先） ============
// GPU（WebGL）路径：每帧把全部柱子几何+颜色打包进一个顶点缓冲，一次 drawArrays 绘制；
// 圆角与逐柱颜色在顶点/片元着色器完成。四边吸附 256 段 = 1024 根柱也只是一次绘制调用，
// 相比 Canvas2D 每帧 1000+ 次 fillRect/roundRect（纯 CPU 光栅化，卡顿 + 高功耗），
// GPU 路径把光栅化交给显卡，CPU 每帧只做数值搬运。WebGL 不可用时自动回退 Canvas2D。
let spectrumLoopStarted = false;
let spectrumKick = null; // 由 drawSpectrum 赋值，供 play 事件在暂停后重新拉起 rAF 循环

// 初始化 WebGL（幂等，结果缓存在 canvas 上；失败返回 false 表示回退 2D）
function initSpectrumGL(canvas) {
  if (canvas.__mpSpecGL !== undefined) return canvas.__mpSpecGL;
  let gl = null;
  try {
    // 先在离屏 canvas 上探测支持性：一旦对 #spectrum 调用过 getContext('webgl')，
    // 同一 canvas 就无法再获取 2D 上下文，探测失败时必须保住 2D 回退路径
    const probe = document.createElement('canvas');
    const supported = !!(probe.getContext('webgl') || probe.getContext('experimental-webgl'));
    if (!supported) { canvas.__mpSpecGL = false; return false; }
    gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: true, depth: false, stencil: false });
  } catch (e) { canvas.__mpSpecGL = false; return false; }
  if (!gl) { canvas.__mpSpecGL = false; return false; }

  const VERT = [
    'attribute vec2 a_pos;',      // 柱左上角（CSS 像素）
    'attribute vec2 a_uv;',       // quad 内 0-1 局部坐标（圆角计算用）
    'attribute vec2 a_size;',     // 柱宽高（像素）
    'attribute float a_radius;',  // 圆角半径
    'attribute vec4 a_corner;',   // 四角圆角开关 [左上,右上,右下,左下]
    'attribute vec4 a_color;',
    'uniform vec2 u_res;',
    'varying vec2 v_uv; varying vec2 v_size; varying float v_radius; varying vec4 v_corner; varying vec4 v_color;',
    'void main() {',
    '  v_uv = a_uv; v_size = a_size; v_radius = a_radius; v_corner = a_corner; v_color = a_color;',
    '  gl_Position = vec4(a_pos.x / u_res.x * 2.0 - 1.0, 1.0 - a_pos.y / u_res.y * 2.0, 0.0, 1.0);',
    '}',
  ].join('\n');
  const FRAG = [
    'precision mediump float;',
    'varying vec2 v_uv; varying vec2 v_size; varying float v_radius; varying vec4 v_corner; varying vec4 v_color;',
    'void main() {',
    '  vec2 p = (v_uv - 0.5) * v_size;',      // 相对柱中心的像素偏移
    '  vec2 hs = v_size * 0.5;',
    '  float cr = v_radius;',
    '  if (p.x < 0.0) { cr *= (p.y < 0.0 ? v_corner.x : v_corner.w); }',
    '  else           { cr *= (p.y < 0.0 ? v_corner.y : v_corner.z); }',
    '  vec2 q = abs(p) - (hs - vec2(cr));',
    '  float dist = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;',
    '  if (dist > 0.0) discard;',             // 圆角外的片元丢弃（边缘由 CSS blur 覆盖，无需 AA）
    '  gl_FragColor = v_color;',
    '}',
  ].join('\n');

  // 线条（曲线）模式专用着色器：极简——顶点携带位置与颜色，直接输出
  const VERTL = [
    'attribute vec2 a_pos;',
    'attribute vec4 a_color;',
    'uniform vec2 u_res;',
    'varying vec4 v_color;',
    'void main() {',
    '  v_color = a_color;',
    '  gl_Position = vec4(a_pos.x / u_res.x * 2.0 - 1.0, 1.0 - a_pos.y / u_res.y * 2.0, 0.0, 1.0);',
    '}',
  ].join('\n');
  const FRAGL = [
    'precision mediump float;',
    'varying vec4 v_color;',
    'void main() { gl_FragColor = v_color; }',
  ].join('\n');

  const state = { gl: gl, prog: null, buf: null, loc: null, uRes: null, progLine: null, bufLine: null, locLine: null, uResLine: null, broken: false };
  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('spectrum shader', gl.getShaderInfoLog(s)); return null; }
    return s;
  }
  function buildProgram() {
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) { state.broken = true; return; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn('spectrum link', gl.getProgramInfoLog(prog)); state.broken = true; return; }
    state.prog = prog;
    state.buf = gl.createBuffer();
    state.uRes = gl.getUniformLocation(prog, 'u_res');
    state.loc = {
      pos: gl.getAttribLocation(prog, 'a_pos'),
      uv: gl.getAttribLocation(prog, 'a_uv'),
      size: gl.getAttribLocation(prog, 'a_size'),
      radius: gl.getAttribLocation(prog, 'a_radius'),
      corner: gl.getAttribLocation(prog, 'a_corner'),
      color: gl.getAttribLocation(prog, 'a_color'),
    };
    gl.useProgram(prog);
    const stride = 15 * 4;
    gl.enableVertexAttribArray(state.loc.pos);
    gl.vertexAttribPointer(state.loc.pos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(state.loc.uv);
    gl.vertexAttribPointer(state.loc.uv, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(state.loc.size);
    gl.vertexAttribPointer(state.loc.size, 2, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(state.loc.radius);
    gl.vertexAttribPointer(state.loc.radius, 1, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(state.loc.corner);
    gl.vertexAttribPointer(state.loc.corner, 4, gl.FLOAT, false, stride, 28);
    gl.enableVertexAttribArray(state.loc.color);
    gl.vertexAttribPointer(state.loc.color, 4, gl.FLOAT, false, stride, 44);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // 线条（曲线）模式程序：与柱状程序并存，渲染时各自 useProgram
    const vsl = compile(gl.VERTEX_SHADER, VERTL);
    const fsl = compile(gl.FRAGMENT_SHADER, FRAGL);
    state.progLine = null;
    if (vsl && fsl) {
      const pl = gl.createProgram();
      gl.attachShader(pl, vsl);
      gl.attachShader(pl, fsl);
      gl.linkProgram(pl);
      if (gl.getProgramParameter(pl, gl.LINK_STATUS)) {
        state.progLine = pl;
        state.bufLine = gl.createBuffer();
        state.uResLine = gl.getUniformLocation(pl, 'u_res');
        state.locLine = {
          pos: gl.getAttribLocation(pl, 'a_pos'),
          color: gl.getAttribLocation(pl, 'a_color'),
        };
      } else { console.warn('spectrum line link', gl.getProgramInfoLog(pl)); }
    }
  }
  buildProgram();
  // 上下文丢失（系统休眠恢复/驱动重置）时不永久失效，恢复事件后重建着色器与缓冲
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); state.broken = true; });
  canvas.addEventListener('webglcontextrestored', () => { state.broken = false; buildProgram(); });
  canvas.__mpSpecGL = state;
  return state;
}
