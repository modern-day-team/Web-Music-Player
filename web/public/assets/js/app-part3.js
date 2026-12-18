'use strict';
function drawSpectrum() {
  // 手机端完全不初始化频谱（性能考虑），避免创建 AudioContext / WebGL / Canvas2D 上下文
  if (isMobileDevice()) return;
  // ensureAudio 每次重建音频图都会调用 drawSpectrum，保证帧循环只启动一次
  if (spectrumLoopStarted) return;
  spectrumLoopStarted = true;
  const canvas = $('#spectrum');
  const glState = initSpectrumGL(canvas);
  const ctx = (glState && !glState.broken) ? null : canvas.getContext('2d');
  const hasRound = !!(ctx && typeof ctx.roundRect === 'function');
  // 主题基色缓存：仅当 spectrum_color / --accent 变化时才重新解析，避免每帧 getComputedStyle
  const baseColorCache = { key: null, val: '#6c5ce7' };
  function currentBaseColor() {
    const spec = (State.settings.spectrum_color && State.settings.spectrum_color !== '') ? State.settings.spectrum_color : '';
    const theme = (document.documentElement.style.getPropertyValue('--accent') || '').trim();
    const key = spec + '|' + theme;
    if (baseColorCache.key !== key) {
      baseColorCache.key = key;
      baseColorCache.val = spec || theme
        || (getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6c5ce7');
    }
    return baseColorCache.val;
  }
  // 10cm 长度上限：上下左右任一方向的延伸都不得超过 10cm（CSS cm 换算像素，结果缓存）
  let capCache = null;
  function lengthCap() {
    if (capCache === null) {
      const d = document.createElement('div');
      d.style.cssText = 'position:absolute;visibility:hidden;height:10cm;';
      document.body.appendChild(d);
      capCache = d.getBoundingClientRect().height || 378;
      d.remove();
    }
    return capCache;
  }
  // ---------- 几何 + 颜色缓冲（GL / 2D 双后端共用同一份计算结果） ----------
  // barGeo 每柱 8 个 float：x, y, w, h, r, g, b, a；barCorner 为四角圆角位掩码（1=左上 2=右上 4=右下 8=左下）
  const BAR_MAX = 2048;
  const barGeo = new Float32Array(BAR_MAX * 8);
  const barCorner = new Uint8Array(BAR_MAX);
  let n = 0;
  const colTmp = [0.42, 0.36, 0.9];
  let alphaTmp = 1;
  const hexCache = new Map();
  function hexTo01(str, out) {
    let c = hexCache.get(str);
    if (!c) {
      const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(str || '').trim());
      if (!m) { c = [0.42, 0.36, 0.9]; }
      else {
        let hx = m[1];
        if (hx.length === 3) hx = hx[0] + hx[0] + hx[1] + hx[1] + hx[2] + hx[2];
        c = [parseInt(hx.substr(0, 2), 16) / 255, parseInt(hx.substr(2, 2), 16) / 255, parseInt(hx.substr(4, 2), 16) / 255];
      }
      hexCache.set(str, c);
    }
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
  }
  function hue2rgb(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }
  function hslTo01(h, s, l, out) {
    const hn = (((h % 360) + 360) % 360) / 360;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    out[0] = hue2rgb(p, q, hn + 1 / 3);
    out[1] = hue2rgb(p, q, hn);
    out[2] = hue2rgb(p, q, hn - 1 / 3);
  }
  function pushBar(x, y, bw, bh, mask) {
    if (bw <= 0.5 || bh <= 0.5 || n >= BAR_MAX) return;
    const o = n * 8;
    barGeo[o] = x; barGeo[o + 1] = y; barGeo[o + 2] = bw; barGeo[o + 3] = bh;
    barGeo[o + 4] = colTmp[0]; barGeo[o + 5] = colTmp[1]; barGeo[o + 6] = colTmp[2]; barGeo[o + 7] = alphaTmp;
    barCorner[n] = mask;
    n++;
  }
  // ---------- GL 顶点缓冲：每柱 6 顶点（两三角形）× 15 float ----------
  const verts = (glState && !glState.broken) ? new Float32Array(BAR_MAX * 6 * 15) : null;
  function renderGL() {
    const gl = glState.gl;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (n === 0 || glState.broken || !glState.prog || !verts) return;
    gl.useProgram(glState.prog);
    // 关掉线条着色器遗留的顶点属性，避免其继续引用旧缓冲读取越界
    if (glState.locLine) {
      if (glState.locLine.pos >= 0) gl.disableVertexAttribArray(glState.locLine.pos);
      if (glState.locLine.color >= 0) gl.disableVertexAttribArray(glState.locLine.color);
    }
    gl.uniform2f(glState.uRes, window.innerWidth, window.innerHeight);
    let vi = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      const x = barGeo[o], y = barGeo[o + 1], bw = barGeo[o + 2], bh = barGeo[o + 3];
      const cr = barGeo[o + 4], cg = barGeo[o + 5], cb = barGeo[o + 6], ca = barGeo[o + 7];
      const rad = Math.min(bw / 2, bh / 2, 4);
      const m = barCorner[i];
      const ctl = m & 1, ctr = m & 2, cbr = m & 4, cbl = m & 8;
      const x2 = x + bw, y2 = y + bh;
      // 两个三角形：v0(x,y) v1(x2,y) v2(x,y2) / v1(x2,y) v3(x2,y2) v2(x,y2)
      // 每顶点 15 float：pos(2) uv(2) size(2) radius(1) corner(4) color(4)
      verts[vi++] = x;  verts[vi++] = y;  verts[vi++] = 0; verts[vi++] = 0; verts[vi++] = bw; verts[vi++] = bh; verts[vi++] = rad; verts[vi++] = ctl; verts[vi++] = ctr; verts[vi++] = cbr; verts[vi++] = cbl; verts[vi++] = cr; verts[vi++] = cg; verts[vi++] = cb; verts[vi++] = ca;
      verts[vi++] = x2; verts[vi++] = y;  verts[vi++] = 1; verts[vi++] = 0; verts[vi++] = bw; verts[vi++] = bh; verts[vi++] = rad; verts[vi++] = ctl; verts[vi++] = ctr; verts[vi++] = cbr; verts[vi++] = cbl; verts[vi++] = cr; verts[vi++] = cg; verts[vi++] = cb; verts[vi++] = ca;
      verts[vi++] = x;  verts[vi++] = y2; verts[vi++] = 0; verts[vi++] = 1; verts[vi++] = bw; verts[vi++] = bh; verts[vi++] = rad; verts[vi++] = ctl; verts[vi++] = ctr; verts[vi++] = cbr; verts[vi++] = cbl; verts[vi++] = cr; verts[vi++] = cg; verts[vi++] = cb; verts[vi++] = ca;
      verts[vi++] = x2; verts[vi++] = y;  verts[vi++] = 1; verts[vi++] = 0; verts[vi++] = bw; verts[vi++] = bh; verts[vi++] = rad; verts[vi++] = ctl; verts[vi++] = ctr; verts[vi++] = cbr; verts[vi++] = cbl; verts[vi++] = cr; verts[vi++] = cg; verts[vi++] = cb; verts[vi++] = ca;
      verts[vi++] = x2; verts[vi++] = y2; verts[vi++] = 1; verts[vi++] = 1; verts[vi++] = bw; verts[vi++] = bh; verts[vi++] = rad; verts[vi++] = ctl; verts[vi++] = ctr; verts[vi++] = cbr; verts[vi++] = cbl; verts[vi++] = cr; verts[vi++] = cg; verts[vi++] = cb; verts[vi++] = ca;
      verts[vi++] = x;  verts[vi++] = y2; verts[vi++] = 0; verts[vi++] = 1; verts[vi++] = bw; verts[vi++] = bh; verts[vi++] = rad; verts[vi++] = ctl; verts[vi++] = ctr; verts[vi++] = cbr; verts[vi++] = cbl; verts[vi++] = cr; verts[vi++] = cg; verts[vi++] = cb; verts[vi++] = ca;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, glState.buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts.subarray(0, vi), gl.DYNAMIC_DRAW);
    const loc = glState.loc, stride = 60;
    for (const k in loc) if (loc[k] >= 0) gl.enableVertexAttribArray(loc[k]);
    gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, stride, 8);
    gl.vertexAttribPointer(loc.size, 2, gl.FLOAT, false, stride, 16);
    gl.vertexAttribPointer(loc.radius, 1, gl.FLOAT, false, stride, 24);
    gl.vertexAttribPointer(loc.corner, 4, gl.FLOAT, false, stride, 28);
    gl.vertexAttribPointer(loc.color, 4, gl.FLOAT, false, stride, 44);
    gl.drawArrays(gl.TRIANGLES, 0, vi / 15);
  }
  function render2D() {
    // GL 中途丢失（broken）时 ctx 为 null：静默跳过，等 webglcontextrestored 重建后恢复
    if (!ctx) return;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      const x = barGeo[o], y = barGeo[o + 1], bw = barGeo[o + 2], bh = barGeo[o + 3];
      const r = Math.min(bw / 2, bh / 2, 4);
      const m = barCorner[i];
      ctx.fillStyle = 'rgb(' + ((barGeo[o + 4] * 255) | 0) + ',' + ((barGeo[o + 5] * 255) | 0) + ',' + ((barGeo[o + 6] * 255) | 0) + ')';
      ctx.globalAlpha = barGeo[o + 7];
      ctx.beginPath();
      if (hasRound) {
        ctx.roundRect(x, y, bw, bh, [m & 1 ? r : 0, m & 2 ? r : 0, m & 4 ? r : 0, m & 8 ? r : 0]);
      } else {
        ctx.rect(x, y, bw, bh);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  // ---------- 线条（曲线）模式：类 lx-music 桌面频谱的平滑彩色波形线 ----------
  // 管线：频谱采样 → 时间平滑(快攻慢放，丝滑起伏) + 空间平滑(3 次 1-2-1 卷积) →
  //       Catmull-Rom 细分出平滑曲线 → 沿法线 ±halfTh 展宽成恒宽色带三角带；
  //       每条曲线画两遍（宽+低透明度柔光层 / 细+高透明度芯线层），全部追加进同一个
  //       三角带缓冲，一次 drawArrays 画完。与柱状一致：topbottom=顶/底两曲线贴边，
  //       leftright=左/右两曲线贴边，all=四边各一条；频率按到屏幕中线距离映射，由中间向两侧铺开。
  const LN_SUB = 1;                             // 线形模式不插值：N 段直接对应 N 条可见折线段
  const LS_MAX = 256;                           // 采样点上限（= 频谱段数）
  const LN_MAXPTS = LS_MAX;                     // 不插值，最大点数 = 最大段数
  // 四边模式下同时 4 条曲线（上下左右）× 两层，N=256 时约 16352 顶点，上限留足余量
  const LN_VERTMAX = 22000;                     // 色带顶点上限
  const lineVerts = (glState && !glState.broken) ? new Float32Array(LN_VERTMAX * 6) : null;
  let lineN = 0;
  const lsVal = new Float32Array(LS_MAX);       // 时间平滑值（跨帧保留）
  const lsSm = new Float32Array(LS_MAX);        // 空间平滑值
  const lsTmp = new Float32Array(LS_MAX);
  const lsCol = new Float32Array(LS_MAX * 3);   // 逐采样点颜色（沿曲线位置渐变）
  const lnX = new Float32Array(LN_MAXPTS);
  const lnY = new Float32Array(LN_MAXPTS);
  const lnCr = new Float32Array(LN_MAXPTS);
  const lnCg = new Float32Array(LN_MAXPTS);
  const lnCb = new Float32Array(LN_MAXPTS);
  let lnCount = 0;
  function catmull(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }
  function pushLineV(x, y, r, g, b, a) {
    if (!lineVerts || lineN >= LN_VERTMAX) return;
    const o = lineN * 6;
    lineVerts[o] = x; lineVerts[o + 1] = y; lineVerts[o + 2] = r; lineVerts[o + 3] = g; lineVerts[o + 4] = b; lineVerts[o + 5] = a;
    lineN++;
  }
  // 构建一条「边缘锚定」的平滑曲线：side ∈ 'top'|'bottom'|'left'|'right'
  // top/bottom：横向曲线，紧贴上/下边缘、向屏内延伸 amp*value；left/right：纵向曲线，同理。
  // 频率按「到屏幕中线的距离」映射（中线=低频、边缘=高频），自然形成由中间向两侧铺开的对称波形，
  // 与柱状 topbottom/leftright/all 的吸附与镜像行为完全一致。
  function buildCurve(side, amp, colorInto, w, h, boostSolid, N) {
    const horizontal = (side === 'top' || side === 'bottom');
    N = Math.max(16, Math.min(LS_MAX, N | 0));
    const bins = State.analyser.frequencyBinCount;
    const maxBin = Math.max(2, Math.floor(bins * 0.85));
    const cx = w / 2, cy = h / 2, halfW = w / 2, halfH = h / 2;
    // 每采样点频率值 + 时间平滑（快攻慢放：上冲灵敏、回落丝滑）
    for (let i = 0; i < N; i++) {
      const pos = i / (N - 1);
      const ratio = horizontal ? Math.abs(pos * w - cx) / halfW : Math.abs(pos * h - cy) / halfH;
      const r = ratio < 0 ? 0 : (ratio > 1 ? 1 : ratio);
      const bin = Math.min(maxBin, Math.floor(1 + (maxBin - 1) * Math.pow(r, 1.8)));
      const v = State.freqData[bin] / 255;
      const prev = lsVal[i] || 0;
      lsVal[i] = prev + (v - prev) * (v > prev ? 0.55 : 0.16);
    }
    lsSm.set(lsVal.subarray(0, N));
    // 仅做 1 次轻量空间平滑，保留段间差异，让 256 段清晰可见
    lsTmp.set(lsSm.subarray(0, N));
    for (let i = 0; i < N; i++) {
      lsSm[i] = (lsTmp[Math.max(0, i - 1)] + 2 * lsTmp[i] + lsTmp[Math.min(N - 1, i + 1)]) * 0.25;
    }
    for (let i = 0; i < N; i++) {
      const pos = i / (N - 1);
      const ratio = horizontal ? Math.abs(pos * w - cx) / halfW : Math.abs(pos * h - cy) / halfH;
      const cr2 = ratio < 0 ? 0 : (ratio > 1 ? 1 : ratio);
      colorInto(cr2, lsSm[i]);
      // 单色模式下的线条按能量提亮，形成"流光"般的亮度渐变（高潮色不提亮）
      if (boostSolid) {
        const boost = 0.18 + lsSm[i] * 0.4;
        lsCol[i * 3] = colTmp[0] + (1 - colTmp[0]) * boost;
        lsCol[i * 3 + 1] = colTmp[1] + (1 - colTmp[1]) * boost;
        lsCol[i * 3 + 2] = colTmp[2] + (1 - colTmp[2]) * boost;
      } else {
        lsCol[i * 3] = colTmp[0]; lsCol[i * 3 + 1] = colTmp[1]; lsCol[i * 3 + 2] = colTmp[2];
      }
    }
    const M = (N - 1) * LN_SUB + 1;
    function cv(i) { const ii = i < 0 ? 0 : (i > N - 1 ? N - 1 : i); return lsSm[ii]; }
    for (let i = 0; i < N - 1; i++) {
      const p0 = cv(i - 1), p1 = cv(i), p2 = cv(i + 1), p3 = cv(i + 2);
      const cA = i * 3, cB = (i + 1) * 3;
      for (let k = 0; k < LN_SUB; k++) {
        const t = k / LN_SUB;
        const d = Math.max(0, catmull(p0, p1, p2, p3, t)); // 边缘锚定：只向屏内延伸，不越过边缘
        const idx = i * LN_SUB + k;
        const pos = (i + t) / (N - 1);
        let x, y;
        if (horizontal) {
          x = pos * w;
          y = (side === 'top') ? (d * amp) : (h - d * amp);
        } else {
          y = pos * h;
          x = (side === 'left') ? (d * amp) : (w - d * amp);
        }
        lnCr[idx] = lsCol[cA] + (lsCol[cB] - lsCol[cA]) * t;
        lnCg[idx] = lsCol[cA + 1] + (lsCol[cB + 1] - lsCol[cA + 1]) * t;
        lnCb[idx] = lsCol[cA + 2] + (lsCol[cB + 2] - lsCol[cA + 2]) * t;
        lnX[idx] = x; lnY[idx] = y;
      }
    }
    const last = M - 1;
    const dLast = Math.max(0, cv(N - 1));
    let lx, ly;
    if (horizontal) {
      lx = w; ly = (side === 'top') ? (dLast * amp) : (h - dLast * amp);
    } else {
      ly = h; lx = (side === 'left') ? (dLast * amp) : (w - dLast * amp);
    }
    lnX[last] = lx; lnY[last] = ly;
    lnCr[last] = lsCol[(N - 1) * 3]; lnCg[last] = lsCol[(N - 1) * 3 + 1]; lnCb[last] = lsCol[(N - 1) * 3 + 2];
    lnCount = M;
  }
  // 把曲线展宽成恒宽色带：每点沿法线偏移 ±halfTh 生成两顶点（三角带）；
  // 已有带子时自动插入退化顶点，避免两条带之间出现斜连接
  function emitRibbon(halfTh, alpha) {
    if (lnCount < 2 || !lineVerts) return;
    let started = false;
    for (let j = 0; j < lnCount; j++) {
      const j0 = j > 0 ? j - 1 : 0, j1 = j < lnCount - 1 ? j + 1 : lnCount - 1;
      let tx = lnX[j1] - lnX[j0], ty = lnY[j1] - lnY[j0];
      let tl = Math.sqrt(tx * tx + ty * ty);
      if (tl < 1e-6) { tx = 1; ty = 0; tl = 1; }
      const nx = -ty / tl, ny = tx / tl;
      const ax = lnX[j] + nx * halfTh, ay = lnY[j] + ny * halfTh;
      const bx = lnX[j] - nx * halfTh, by = lnY[j] - ny * halfTh;
      const r = lnCr[j], g = lnCg[j], b = lnCb[j];
      if (!started) {
        started = true;
        if (lineN > 0) { // 复用上一条带末顶点，形成退化三角形
          const pv = (lineN - 1) * 6;
          pushLineV(lineVerts[pv], lineVerts[pv + 1], lineVerts[pv + 2], lineVerts[pv + 3], lineVerts[pv + 4], lineVerts[pv + 5]);
        }
        pushLineV(ax, ay, r, g, b, alpha);
        pushLineV(ax, ay, r, g, b, alpha);
        pushLineV(bx, by, r, g, b, alpha);
      } else {
        pushLineV(ax, ay, r, g, b, alpha);
        pushLineV(bx, by, r, g, b, alpha);
      }
    }
  }
  function renderLineGL() {
    const gl = glState.gl;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (lineN === 0 || glState.broken || !glState.progLine || !lineVerts || !glState.locLine) return;
    // 关掉柱状着色器遗留的全部顶点属性（含 pos/color，数值上可能与线条属性 location 重叠），
    // 避免柱状残留的 uv/size 等数组继续按线条 program 的属性索引被读取而污染颜色
    if (glState.loc) {
      for (const key in glState.loc) {
        const l = glState.loc[key];
        if (l >= 0) gl.disableVertexAttribArray(l);
      }
    }
    gl.useProgram(glState.progLine);
    gl.uniform2f(glState.uResLine, window.innerWidth, window.innerHeight);
    gl.bindBuffer(gl.ARRAY_BUFFER, glState.bufLine);
    gl.bufferData(gl.ARRAY_BUFFER, lineVerts.subarray(0, lineN * 6), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(glState.locLine.pos);
    gl.vertexAttribPointer(glState.locLine.pos, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(glState.locLine.color);
    gl.vertexAttribPointer(glState.locLine.color, 4, gl.FLOAT, false, 24, 8);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, lineN);
  }
  // 2D 回退：同一条曲线用两次描边（宽+低透明度柔光 / 细+高透明度芯线），渐变取自曲线点颜色
  function drawLine2D() {
    if (!ctx || lnCount < 2) return;
    const vertical = (Math.abs(lnY[lnCount - 1] - lnY[0]) > Math.abs(lnX[lnCount - 1] - lnX[0]));
    const grad = vertical ? ctx.createLinearGradient(0, 0, 0, window.innerHeight)
      : ctx.createLinearGradient(0, 0, window.innerWidth, 0);
    for (let k = 0; k <= 8; k++) {
      const j = Math.min(lnCount - 1, Math.round((k / 8) * (lnCount - 1)));
      grad.addColorStop(k / 8, 'rgb(' + ((lnCr[j] * 255) | 0) + ',' + ((lnCg[j] * 255) | 0) + ',' + ((lnCb[j] * 255) | 0) + ')');
    }
    ctx.beginPath();
    ctx.moveTo(lnX[0], lnY[0]);
    for (let j = 1; j < lnCount; j++) ctx.lineTo(lnX[j], lnY[j]);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = grad;
    // 2D 回退：线宽也按段数自适应
    const span = vertical ? window.innerHeight : window.innerWidth;
    const th = Math.max(1.5, Math.min(4, span / lnCount / 2));
    ctx.globalAlpha = 0.2; ctx.lineWidth = th * 3.5; ctx.stroke();  // 柔光层
    ctx.globalAlpha = 0.95; ctx.lineWidth = th; ctx.stroke(); // 芯线层
    ctx.globalAlpha = 1;
  }
  let spectrumRAF = 0;
  // 拉起渲染循环：先取消可能残留的（切后台被浏览器挂起的）rAF，再重新 schedule，
  // 确保「切后台又切回页面」能立刻开始渲染，且不会重复堆叠多个循环
  function kickSpectrum() {
    if (spectrumRAF !== 0) { try { cancelAnimationFrame(spectrumRAF); } catch (e) {} spectrumRAF = 0; }
    spectrumRAF = requestAnimationFrame(frame);
  }
  spectrumKick = kickSpectrum;
  function frame() {
    const useGL = glState && !glState.broken;
    // 渲染条件（分两档）：
    //   structuralOk：结构性条件（页面可见 + 频谱启用 + 非手机端）——不满足时**清屏 + 停 RAF**
    //   liveOk：实时频谱（音频在播 + analyser 已初始化）——不满足时**保留最后一帧**继续渲染
    // 这样保证：暂停 / 切歌缓冲 / seek 等瞬时状态下，频谱静止可见，
    // 用户不会看到"频谱突然消失 → 一帧后又跳出来"的视觉跳动
    const structuralOk = State.spectrumEnabled && !isMobileDevice() && !document.hidden && !State.onlinePlaying;
    if (!structuralOk) {
      if (useGL) {
        const gl = glState.gl;
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      } else if (ctx) {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      }
      spectrumRAF = 0;
      return;
    }
    const a = curAudio();
    const liveOk = a && !a.paused && window._mpAnalyser && State.freqData;
    if (liveOk) {
      // 播放中：清除「用户暂停态清除」标记，频谱恢复正常实时渲染
      State.spectrumCleared = false;
      // 播放中：刷新实时频谱 + 缓存到 lastFreqData 用于暂停时显示
      State.analyser.getByteFrequencyData(State.freqData);
      if (!State.lastFreqData || State.lastFreqData.length !== State.freqData.length) {
        State.lastFreqData = new Uint8Array(State.freqData.length);
      }
      State.lastFreqData.set(State.freqData);
    } else if (State.lastFreqData) {
      // 暂停 / 切歌缓冲 / seek 等待：把 State.freqData 指向缓存，让 frame 体内继续用"最后一帧"渲染
      //   这样频谱不会清屏消失，而是静止保留最近一次的形态
      State.freqData = State.lastFreqData;
      // 全屏 + 暂停下用户按 C 主动清除频谱：仅当确为「暂停」状态时保持空白，不绘制。
      // 缓冲 / seek 等待（未暂停）即便标记被置位也照常显示最后一帧，符合"仅暂停模式下"的约束。
      if (State.spectrumCleared && a && a.paused) {
        if (useGL) {
          const gl = glState.gl;
          gl.viewport(0, 0, canvas.width, canvas.height);
          gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        } else if (ctx) {
          ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        }
        spectrumRAF = requestAnimationFrame(frame);
        return;
      }
    } else {
      // init 阶段（还没播放过）：analyser 没创建，freqData 还是 null。
      // 不绘制但继续 RAF，等 ensureAudio 调用后开始渲染
      spectrumRAF = requestAnimationFrame(frame);
      return;
    }
    if (!State.freqData || !State.analyser) {
      spectrumRAF = requestAnimationFrame(frame);
      return;
    }
    spectrumRAF = requestAnimationFrame(frame);
    resizeCanvas(canvas, useGL ? glState.gl : null);
    const w = window.innerWidth, h = window.innerHeight;
    n = 0;
    // 实时频谱刷新已在上面的 liveOk 分支完成（暂停时用 lastFreqData 静态缓存，无需再刷新）
    // 修复：吸附位置/颜色模式/段数必须在每帧重读。
    // 旧实现把这些值在 drawSpectrum() 首次调用（DOM 解析阶段、settings.php 尚未返回）时
    // 冻结进闭包，导致"左右/四边吸附"及一切后续设置修改永不生效。
    const segs = Math.max(16, Math.min(256, parseInt(State.settings.spectrum_segments || 64, 10) || 64));
    // 频谱吸附位置：优先用当前高潮段的设置，空则用全局
    let mode = (State.settings.spectrum_mode || 'topbottom');
    // 实时查找当前时间所在的高潮段，而非依赖 State.chorusMarker
    // （State.chorusMarker 在续播/预播/Case4 等分支可能为 null 或指向旧段）
    {
      const cm = curAudio() ? currentMarker(curAudio().currentTime) : null;
      if (cm && cm.spectrum_mode) {
        mode = cm.spectrum_mode;
      }
    }
    const colorMode = (State.settings.spectrum_color_mode || 'solid');
    const baseColor = currentBaseColor();
    const chorusColor = (State.settings.spectrum_chorus_color && State.settings.spectrum_chorus_color !== '')
      ? State.settings.spectrum_chorus_color : '#ff4d6d';
    // 频谱纵向/横向：按屏 22%，且任一方向延伸不得超过 10cm
    const cap = lengthCap();
    const maxH = Math.min(h * 0.22, cap);
    const maxW = Math.min(w * 0.22, cap);
    // 频段映射：按幂律（近似对数）分布，让能量集中的中低频铺开到更宽的屏幕区域；
    // 128K 等低码率音频高频能量普遍很弱，单靠线性映射远端线高趋近 0 会"铺不满"，
    // 这里配合"最低可见高度"，保证频谱从中线一直延伸铺满到屏幕两侧
    const bins = State.analyser.frequencyBinCount;
    const minBin = 1;
    const maxBin = Math.max(minBin + 1, Math.floor(bins * 0.85));
    function binAt(ratio) {
      const r = ratio < 0 ? 0 : (ratio > 1 ? 1 : ratio);
      return Math.min(maxBin, Math.floor(minBin + (maxBin - minBin) * Math.pow(r, 1.8)));
    }
    const now = performance.now() / 1000;
    // 高潮段判定（进入合唱点区间时，整屏频谱颜色被高潮色覆盖；
    // 段落设置了自定义频谱颜色时优先于全局高潮色）
    let isChorus = false;
    let markerSpecColor = '';
    if (State.markers && State.markers.length) {
      const t = curAudio() ? curAudio().currentTime : 0;
      for (const m of State.markers) {
        if (t >= m.start_time && t <= m.end_time) { isChorus = true; markerSpecColor = m.spectrum_color || ''; break; }
      }
    }
    const effChorusColor = markerSpecColor || chorusColor;
    // 单根柱颜色（ratio 为 0-1 的频段位置，供彩虹/逐柱取色）——直接算成 0-1 RGB
    function colorInto(ratio, v) {
      if (isChorus) { hexTo01(effChorusColor, colTmp); }
      else if (colorMode === 'rainbow') { hslTo01(ratio * 360 + now * 50, 0.75, 0.55 + v * 0.12, colTmp); }
      else if (colorMode === 'perbar') { hslTo01(ratio * 360, 0.70, 0.55 + v * 0.12, colTmp); }
      else { hexTo01(baseColor, colTmp); }
      // 颜色加深（用户需求：保留色相不变但更深更亮）：
      // 把最大 RGB 通道按比例放大到接近 1，所有通道同比例 → 色相不变（hue 一致），亮度提升
      // 这样频谱在亮视频背景上仍清晰可见，且不会被 mix-blend-mode 改变颜色感
      const mx = Math.max(colTmp[0], colTmp[1], colTmp[2]);
      if (mx > 0.01 && mx < 0.96) {
        const k = 0.96 / mx;
        colTmp[0] *= k; colTmp[1] *= k; colTmp[2] *= k;
      } else if (mx >= 0.96) {
        // 已接近满色（纯红/绿/蓝/白等）：整体微提（每通道 +0.04）让色相不变同时稍亮
        colTmp[0] = Math.min(1, colTmp[0] + 0.04);
        colTmp[1] = Math.min(1, colTmp[1] + 0.04);
        colTmp[2] = Math.min(1, colTmp[2] + 0.04);
      }
    }
    // 频谱样式：bar（柱状光束，默认）/ line（曲线流光线条，类 lx-music 桌面频谱）
    const style = (State.settings.spectrum_style || 'bar');
    canvas.classList.toggle('spec-line', style === 'line');
    if (style === 'line') {
      // 线条模式：与柱状完全一致的边缘吸附 + 由屏幕中线向两侧镜像延伸
      // topbottom：顶/底两条贴近边缘的曲线；leftright：左/右两条；all：四边各一条
      if (!useGL && ctx) ctx.clearRect(0, 0, w, h);
      lineN = 0; // 每帧重置，避免顶点无限累加导致画面卡死
      const lineSegs = Math.max(16, Math.min(LS_MAX, Math.max(16, Math.min(256, parseInt(State.settings.spectrum_segments || 64, 10) || 64))));
      const boostSolid = !isChorus && colorMode === 'solid';
      // 线宽按段数自适应：段数越多线越细，保证 N 段可见且不过度重叠
      const thickH = Math.max(1.2, Math.min(3.2, w / lineSegs / 2.4));
      const thickV = Math.max(1.2, Math.min(3.2, h / lineSegs / 2.4));
      const emit = (horizontal) => {
        const th = horizontal ? thickH : thickV;
        if (useGL) { emitRibbon(th * 1.8, 0.14); emitRibbon(th * 0.6, 0.92); }
        else drawLine2D();
      };
      if (mode === 'topbottom' || mode === 'all') {
        buildCurve('top', maxH, colorInto, w, h, boostSolid, lineSegs); emit(true);
        buildCurve('bottom', maxH, colorInto, w, h, boostSolid, lineSegs); emit(true);
      }
      if (mode === 'leftright' || mode === 'all') {
        buildCurve('left', maxW, colorInto, w, h, boostSolid, lineSegs); emit(false);
        buildCurve('right', maxW, colorInto, w, h, boostSolid, lineSegs); emit(false);
      }
      if (useGL) renderLineGL();
      return;
    }
    // 上下吸附 + 由屏幕中间向两边延伸：低频从屏幕中线出发，向左右两侧对称铺开，
    // 每根频谱为 5-9px 细线（线频谱，比原 4-7px 略粗，CSS 模糊后扩散更广更显眼）
    if (mode === 'topbottom' || mode === 'all') {
      const half = Math.ceil(segs / 2);
      const barW = w / half;
      const lw = Math.max(5, Math.min(9, barW * 0.26)); // 线宽（4-7 提到 5-9）
      const cx = w / 2;
      for (let i = 0; i < half; i++) {
        const ratio = i / half;
        const bin = binAt(ratio);
        const v = State.freqData[bin] / 255;
        const bh = Math.max(maxH * 0.05, v * maxH); // 最低可见高度：安静频段也保留短光束
        const off = i * barW + barW / 2; // 细线中心到屏幕中线的距离
        colorInto(ratio, v);
        // alpha 下限 0.85（之前 0.7）：保证 7px blur + 亮视频背景下弱频段仍可见；
        //   v=0 安静段也保持 0.85 高 alpha，blur 后成柔光斑而非不可见
        alphaTmp = 0.85 + v * 0.15;
        // 同一频段在左右两侧各画一根细线，实现中线向两边镜像延伸；位掩码 3=左上+右上圆角，12=右下+左下
        pushBar(cx - off - lw / 2, 0, lw, bh, 3);      // 顶-左
        pushBar(cx + off - lw / 2, 0, lw, bh, 3);      // 顶-右
        pushBar(cx - off - lw / 2, h - bh, lw, bh, 12); // 底-左
        pushBar(cx + off - lw / 2, h - bh, lw, bh, 12); // 底-右
      }
    }
    // 左右吸附 + 由屏幕中间向两边延伸：与上下吸附风格统一——低频从屏幕纵向中线出发，
    // 向上下两侧对称铺开，细线左线向右生长、右线向左生长
    if (mode === 'leftright' || mode === 'all') {
      const half = Math.ceil(segs / 2);
      const barH = h / half;
      const lh = Math.max(5, Math.min(9, barH * 0.26)); // 线宽（4-7 提到 5-9）
      const cy = h / 2;
      for (let i = 0; i < half; i++) {
        const ratio = i / half;
        const bin = binAt(ratio);
        const v = State.freqData[bin] / 255;
        const len = Math.max(maxW * 0.05, v * maxW); // 最低可见长度：安静频段也保留短光束
        const off = i * barH + barH / 2; // 细线中心到屏幕中线的距离
        colorInto(ratio, v);
        // alpha 下限 0.85（之前 0.7）：保证 7px blur + 亮视频背景下弱频段仍可见
        alphaTmp = 0.85 + v * 0.15;
        // 同一频段在上下两侧各画一根细线，实现中线向两边镜像延伸；位掩码 9=左上+左下，6=右上+右下
        pushBar(0, cy - off - lh / 2, len, lh, 9);       // 左-上
        pushBar(0, cy + off - lh / 2, len, lh, 9);       // 左-下
        pushBar(w - len, cy - off - lh / 2, len, lh, 6); // 右-上
        pushBar(w - len, cy + off - lh / 2, len, lh, 6); // 右-下
      }
    }
    useGL ? renderGL() : render2D();
  }
  frame();
}
function resizeCanvas(c, gl) {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth, h = window.innerHeight;
  if (c.width !== w * dpr || c.height !== h * dpr) {
    c.width = w * dpr; c.height = h * dpr;
    // GL 激活后 getContext('2d') 返回 null：优先走频谱 GL 状态，2D 回退时再取 2D 上下文
    if (!gl && c.__mpSpecGL && c.__mpSpecGL.gl) gl = c.__mpSpecGL.gl;
    if (gl) {
      gl.viewport(0, 0, c.width, c.height);
    } else {
      const c2d = c.getContext('2d');
      if (c2d) c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }
}

// ============ 设置面板 ============
// 设置频谱渲染开关：桌面端用户可自由开关；手机端始终视为关闭
function setSpectrumEnabled(on) {
  State.spectrumEnabled = !!on && !isMobileDevice();
  saveLocalSettings({ spectrum_enabled: State.spectrumEnabled ? 1 : 0 });
  if (State.spectrumEnabled) {
    if (spectrumLoopStarted) {
      if (typeof spectrumKick === 'function') spectrumKick();
    } else {
      ensureAudioGraph(); // 首次开启：搭建音频图并启动循环
    }
  }
  // 关闭时无需额外操作：下一帧 frame() 会因 canRender=false 自动清屏并停止循环
}

function openSettings() {
  const p = $('#settings-modal');
  // 主题色 / 频谱段数 / 歌词色 / 频谱样式：用户自定义优先，未自定义则跟随管理员全局
  // 注意：颜色字段必须走 applyPickerColor 同步"可见色块+HEX框"，直接改 .value 界面不会刷新
  applyPickerColor('set-color', State.settings.theme_color || '#6c5ce7');
  const segVal = parseInt(State.settings.spectrum_segments || 64, 10);
  const segClamped = Math.max(16, Math.min(256, isNaN(segVal) ? 64 : segVal));
  State.settings.spectrum_segments = segClamped; // 同步到运行时设置
  $('#set-seg').value = segClamped;
  $('#set-seg').style.setProperty('--val', segClamped);
  $('#set-seg-val').textContent = segClamped;
  applyPickerColor('set-lyric-color', State.settings.lyric_color || '');
  // 频谱样式：柱状 / 曲线（与视频开关同款 segmented 控件）
  const stWrap = $('#set-spectrum-style');
  if (stWrap) {
    const stVal = State.settings.spectrum_style || 'bar';
    stWrap.curValue = stVal;
    stWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === stVal);
      b.onclick = () => {
        stWrap.curValue = String(b.dataset.v || 'bar');
        stWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 频谱渲染开关：仅电脑端显示（手机端隐藏，且强制关闭）
  const seWrap = $('#set-spectrum-enabled');
  const seField = document.getElementById('set-spectrum-enabled-field');
  const seHint = document.getElementById('set-spectrum-enabled-hint');
  if (isMobileDevice()) {
    if (seField) seField.style.display = 'none';
  } else if (seWrap) {
    seWrap.curValue = State.spectrumEnabled ? '1' : '0';
    seWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === seWrap.curValue);
      b.onclick = () => {
        seWrap.curValue = String(b.dataset.v || '1');
        seWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
    if (seHint) seHint.style.display = '';
  }
  // 不加载视频：三选一（跟随全局 / 正常加载 / 不加载）
  const nvWrap = $('#set-no-video');
  if (nvWrap) {
    nvWrap.curValue = State.user ? (State.user.no_video != null && State.user.no_video !== '' ? String(State.user.no_video) : '') : '';
    nvWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === String(nvWrap.curValue || ''));
      b.onclick = () => {
        nvWrap.curValue = String(b.dataset.v || '');
        nvWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 实验性功能：逐字歌词（本地开关，仅存 localStorage）
  const wlWrap = $('#set-word-lyric');
  if (wlWrap) {
    wlWrap.curValue = State.wordLyricEnabled ? '1' : '0';
    wlWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === wlWrap.curValue);
      b.onclick = () => {
        wlWrap.curValue = String(b.dataset.v || '0');
        wlWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 全屏逐字动画：入场 / 循环 / 填充方式（三级优先级：管理员限制 > 用户 > 管理员默认）
  applyWlAnimPanelState();
  // 缓冲模式：普通 / 弱网（读取用户保存值，不用临时状态）
  const bmWrap = $('#set-buffer-mode');
  if (bmWrap) {
    const savedBm = (State.user && State.user.buffer_mode) ? State.user.buffer_mode
      : (State.settings && State.settings.buffer_mode ? State.settings.buffer_mode : 'normal');
    const bmVal = savedBm || 'normal';
    bmWrap.curValue = bmVal;
    const bcWrap = document.getElementById('buf-chunk-wrap');
    if (bcWrap) bcWrap.style.display = (bmVal === 'weak') ? '' : 'none';
    bmWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === bmVal);
      b.onclick = () => {
        bmWrap.curValue = String(b.dataset.v || 'normal');
        bmWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
        if (bcWrap) bcWrap.style.display = (bmWrap.curValue === 'weak') ? '' : 'none';
      };
    });
  }
  // 弱网分片大小
  const bcSel = $('#set-buffer-chunk');
  if (bcSel) bcSel.value = State.bufferChunk || 'auto';
  // 本地缓存：三选一（跟随全局 / 开启 / 关闭）
  const clWrap = $('#set-cache-local');
  if (clWrap) {
    clWrap.curValue = State.user ? (State.user.cache_local != null && State.user.cache_local !== '' ? String(State.user.cache_local) : '') : '';
    clWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === String(clWrap.curValue || ''));
      b.onclick = () => {
        clWrap.curValue = String(b.dataset.v || '');
        clWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 在线音质：四档（128K / 320K / FLAC / 最高音质），存 localStorage（设备级偏好，不动数据库）
  const oqWrap = $('#set-online-quality');
  if (oqWrap) {
    var oqVal = '320k';
    try {
      var oqLs = loadLocalSettings();
      if (oqLs && oqLs.online_quality) oqVal = oqLs.online_quality;
    } catch (e) {}
    if (State.settings && State.settings.online_quality) oqVal = State.settings.online_quality;
    if (oqVal !== '128k' && oqVal !== '320k' && oqVal !== 'flac' && oqVal !== 'highest') oqVal = '320k';
    oqWrap.curValue = oqVal;
    oqWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === oqWrap.curValue);
      b.onclick = () => {
        oqWrap.curValue = String(b.dataset.v || '320k');
        oqWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 在线歌曲缓存开关（默认关闭），存 localStorage（设备级）
  const ocWrap = $('#set-online-cache');
  if (ocWrap) {
    var ocVal = 0;
    try { var ocLs = loadLocalSettings(); if (ocLs && ocLs.online_cache) ocVal = ocLs.online_cache; } catch (e) {}
    ocWrap.curValue = String(ocVal);
    ocWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === ocWrap.curValue);
      b.onclick = () => {
        ocWrap.curValue = String(b.dataset.v || '0');
        ocWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 全屏按钮：开启 / 关闭（仅桌面端，默认开启）
  const fsbWrap = $('#set-fullscreen-btn');
  if (fsbWrap) {
    let fsbVal = '1';
    try { const ls = loadLocalSettings(); if (ls && ls.fullscreen_btn != null) fsbVal = String(ls.fullscreen_btn); } catch (e) {}
    if (fsbVal !== '0' && fsbVal !== '1') fsbVal = '1';
    fsbWrap.curValue = fsbVal;
    fsbWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === fsbWrap.curValue);
      b.onclick = () => {
        fsbWrap.curValue = String(b.dataset.v || '1');
        fsbWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 额度信息展示（is_admin=true 显示管理员徽章，cap=-1）
  const rate = State.rate || {};
  const badge = $('#set-rate-badge');
  if (rate.is_admin) {
    $('#set-rate-rem').textContent = '∞';
    $('#set-rate-cap').textContent = '∞';
    badge.style.display = 'inline-block';
  } else {
    const cap = Math.max(0, rate.cap ?? (State.user ? 500 : 10));
    const rem = Math.max(0, (rate.remaining ?? cap));
    $('#set-rate-rem').textContent = rem;
    $('#set-rate-cap').textContent = cap;
    badge.style.display = 'none';
  }
  // 听歌时长展示
  const lt = State.listen_time || State.settings?.listen_time || null;
  if (lt && State.user) {
    // 累计听歌时长格式化：不满 1 小时显示「XX分钟」，不满 24 小时显示「X小时XX分」，
    // 满 24 小时自动进位为「X天XX时XX分」
    const fmtMin = function(m) {
      m = Math.max(0, Math.floor(Number(m) || 0));
      if (m < 60) return m + '分钟';
      const d = Math.floor(m / 1440);
      const h = Math.floor((m % 1440) / 60);
      const mm = m % 60;
      const p2 = (n) => String(n).padStart(2, '0');
      if (d > 0) return d + '天' + p2(h) + '时' + p2(mm) + '分';
      return h + '小时' + mm + '分';
    };
    $('#set-listen-today').textContent = fmtMin(lt.today_minutes || 0);
    $('#set-listen-total').textContent = fmtMin(lt.total_minutes || 0);
  } else if (!State.user) {
    $('#set-listen-today').textContent = '登录后记录';
    $('#set-listen-total').textContent = '登录后记录';
  }

  // 居中额度提示：三选一，游客也能选（游客空字符串=跟随全局，0=开，1=关）
  const wrap = $('#set-rate-tip');
  wrap.curValue = State.user ? (State.user.hide_rate_tip != null && State.user.hide_rate_tip !== '' ? String(State.user.hide_rate_tip) : '') : State.settings.hide_rate_tip || '';
  if (rate.is_admin) wrap.style.opacity = '0.55';
  else wrap.style.opacity = '1';
  wrap.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.v === String(wrap.curValue || ''));
    b.onclick = () => {
      if (rate.is_admin) { toast('管理员无额度提示可配置', true); return; }
      wrap.curValue = String(b.dataset.v || '');
      wrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    };
  });
  p.classList.add('show');
}

// 渲染「全屏逐字动画」设置项：按三级优先级决定可选性与当前值。
// 独立成模块级函数而非嵌套在 openSettings 里，saveSettings 之后也要用它刷新面板。
// 受限时（管理员锁定）控件置灰且点击无效，但仍显示管理员指定的值，让用户知道正在用哪种效果。
function applyWlAnimPanelState() {
  const locked = !!State.wlAnimLocked;
  const lockTip = $('#wl-anim-lock-tip');
  const hintEl = $('#set-wl-anim-hint');
  if (lockTip) lockTip.style.display = locked ? '' : 'none';
  if (hintEl) {
    hintEl.textContent = locked
      ? '管理员已锁定动画设置，下方选项仅作展示，保存后仍按管理员指定的效果播放。'
      : '入场动画在该字开始唱时触发一次，循环动画在该字演唱期间持续。两者可自由组合。';
  }
  const wlInSel = $('#set-wl-in');
  if (wlInSel) {
    wlInSel.value = normalizeWlAnimIn(State.wlAnimIn);
    wlInSel.disabled = locked;
  }
  const wlLoopSel = $('#set-wl-loop');
  if (wlLoopSel) {
    wlLoopSel.value = normalizeWlLoop(State.wlAnimLoop);
    wlLoopSel.disabled = locked;
  }
  // 填充方式：逐字扫描 / 整字淡入
  const wlFillWrap = $('#set-wl-fill');
  if (wlFillWrap) {
    const fillVal = (State.wlFillMode === 'opacity') ? 'opacity' : 'scan';
    wlFillWrap.curValue = fillVal;
    wlFillWrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === fillVal);
      b.disabled = locked;
      b.onclick = () => {
        if (State.wlAnimLocked) return;   // 受限状态下点击无效
        wlFillWrap.curValue = String(b.dataset.v || 'scan');
        wlFillWrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  }
  // 逐字浮现提前量（0.1-3.0s）：滑动时实时回显数值，并即时生效
  const wlDelay = $('#set-wl-delay');
  const wlDelayVal = $('#set-wl-delay-val');
  if (wlDelay) {
    let d = Number(State.wlAnimDelay);
    if (!isFinite(d) || d <= 0) d = 0.3;
    d = Math.max(0.1, Math.min(3, d));
    wlDelay.value = String(d);
    wlDelay.disabled = locked;
    const syncDelayLabel = () => {
      if (wlDelayVal) wlDelayVal.textContent = Number(wlDelay.value).toFixed(1) + 's';
    };
    syncDelayLabel();
    wlDelay.oninput = () => {
      // 拖动过程中只更新回显与运行时值，让正在播放的歌词立即按新提前量浮现
      State.wlAnimDelay = Math.max(0.1, Math.min(3, Number(wlDelay.value) || 0.3));
      syncDelayLabel();
    };
  }
}

async function saveSettings() {
  const color = $('#set-color').value;
  const seg = parseInt($('#set-seg').value, 10);
  // 「留空=跟随管理员默认」：增强控件空值时原生 input.value 不可靠（会被浏览器强制成 #000000），
  // 用 isEmpty() 判定才能正确保存为空串、真正跟随全局。
  const lyricEl = $('#set-lyric-color');
  const lyricColor = (lyricEl && lyricEl._colorPicker && lyricEl._colorPicker.isEmpty())
    ? '' : (lyricEl ? (lyricEl.value || '') : '');
  const wrap = $('#set-rate-tip');
  const hideTip = wrap ? String(wrap.curValue || '') : '';
  const nvWrap = $('#set-no-video');
  const noVideo = nvWrap ? String(nvWrap.curValue || '') : '';
  const stWrap = $('#set-spectrum-style');
  const specStyle = stWrap ? String(stWrap.curValue || 'bar') : 'bar';
  // 频谱渲染开关（仅电脑端生效；手机端忽略，保持关闭）
  const seWrap = $('#set-spectrum-enabled');
  const specEnabled = (seWrap && !isMobileDevice()) ? (seWrap.curValue !== '0') : false;
  const bmWrap = $('#set-buffer-mode');
  const bufferMode = bmWrap ? String(bmWrap.curValue || 'normal') : 'normal';
  const bcSel = $('#set-buffer-chunk');
  const bufferChunk = bcSel ? String(bcSel.value || 'auto') : 'auto';
  const clWrap = $('#set-cache-local');
  const cacheLocal = clWrap ? String(clWrap.curValue || '') : '';
  // 在线音质偏好（设备级，存 localStorage）
  const oqWrap = $('#set-online-quality');
  const onlineQuality = oqWrap ? String(oqWrap.curValue || '320k') : '320k';
  // 在线歌曲缓存开关（设备级，存 localStorage）
  const ocWrap = $('#set-online-cache');
  const onlineCache = ocWrap ? (ocWrap.curValue === '1' ? 1 : 0) : 0;
  // 实验性逐字歌词开关（仅本地）
  const wlSaveWrap = $('#set-word-lyric');
  const wordLyricOn = wlSaveWrap ? (wlSaveWrap.curValue === '1') : State.wordLyricEnabled;
  // 全屏逐字动画：入场 / 循环 / 填充方式
  // ★ 管理员锁定时一律沿用当前生效值（即管理员值），绝不把界面上"看着被改过"的值提交上去。
  const wlLocked = !!State.wlAnimLocked;
  const wlInSelSave = $('#set-wl-in');
  const wlInVal = wlLocked
    ? normalizeWlAnimIn(State.wlAnimIn)
    : normalizeWlAnimIn(wlInSelSave ? wlInSelSave.value : State.wlAnimIn);
  const wlLoopSelSave = $('#set-wl-loop');
  const wlLoopVal = wlLocked
    ? normalizeWlLoop(State.wlAnimLoop)
    : normalizeWlLoop(wlLoopSelSave ? wlLoopSelSave.value : State.wlAnimLoop);
  const wlFillSaveWrap = $('#set-wl-fill');
  const wlFillVal = wlLocked
    ? ((State.wlFillMode === 'opacity') ? 'opacity' : 'scan')
    : ((wlFillSaveWrap && wlFillSaveWrap.curValue === 'opacity') ? 'opacity' : 'scan');
  State.wlAnimIn = wlInVal;
  State.wlAnimLoop = wlLoopVal;
  State.wlFillMode = wlFillVal;
  // 逐字浮现提前量（0.1-3.0s）
  const wlDelaySave = $('#set-wl-delay');
  let wlDelayVal2 = wlDelaySave ? Number(wlDelaySave.value) : State.wlAnimDelay;
  if (!isFinite(wlDelayVal2)) wlDelayVal2 = 0.3;
  wlDelayVal2 = Math.max(0.1, Math.min(3, wlDelayVal2));
  State.wlAnimDelay = wlDelayVal2;
  // 智能预解码（本地开关）
  const pdSaveWrap = $('#set-pre-decode');
  const preDecodeOn = pdSaveWrap ? (pdSaveWrap.curValue === '1') : (State.preDecodeNext !== false);
  State.preDecodeNext = preDecodeOn;
  if (!preDecodeOn && window.AudioCache && AudioCache.clearDecoded) {
    try { AudioCache.clearDecoded(); } catch (e) {}   // 关掉即释放已占用的解码内存
  }
  // 外观字段：写入运行时设置，并持久化到用户资料（登录）或 localStorage（游客）
  State.settings.theme_color = color;
  State.settings.spectrum_segments = seg;
  State.settings.spectrum_style = specStyle;
  State.settings.lyric_color = lyricColor;
  State.bufferMode = bufferMode;
  State.bufferChunk = bufferChunk;
  State.settings.online_quality = onlineQuality;
  // 应用频谱渲染开关（桌面端有效，手机端忽略）
  if (!isMobileDevice()) setSpectrumEnabled(specEnabled);
  // 持久化：登录用户写入 profile，游客写入 localStorage（刷新后仍以用户自身设置为准）
  // 全屏按钮开关（仅桌面端，默认开启）
  const fsbWrap = $('#set-fullscreen-btn');
  const fullscreenBtn = fsbWrap ? String(fsbWrap.curValue || '1') : '1';
  saveLocalSettings({ theme_color: color, spectrum_segments: seg, spectrum_style: specStyle, lyric_color: lyricColor,
    hide_rate_tip: hideTip, no_video: noVideo, buffer_mode: bufferMode, buffer_chunk: bufferChunk, cache_local: cacheLocal,
    word_lyric: wordLyricOn ? 1 : 0, online_quality: onlineQuality, online_cache: onlineCache,
    wl_anim_in: wlInVal, wl_anim_loop: wlLoopVal, wl_fill: wlFillVal,
    wl_anim_delay: wlDelayVal2,
    pre_decode: preDecodeOn ? 1 : 0,
    fullscreen_btn: fullscreenBtn });
  // 全屏按钮开关立即生效
  applyFullscreenBtnSetting();
  // 应用逐字歌词开关：开启后对当前列表兜底补切分（已有真实逐字数据的行不受影响）
  setWordLyricEnabled(wordLyricOn);
  // 应用新的逐字动画预设（内部会重建当前行，立即看到效果）
  if (typeof reapplyWordLyricAnim === 'function') reapplyWordLyricAnim();
  applyTheme(color);
  if (State.user) {
    // 外观字段随用户保存，刷新后由 api/settings.php 回传 users.* 覆盖全局默认
    const body = {
      theme_color: color,
      spectrum_segments: seg,
      spectrum_style: specStyle,
      lyric_color: lyricColor,
    };
    if (hideTip !== '') body.hide_rate_tip = (hideTip === '1' ? '1' : '');
    body.no_video = noVideo; // 空字符串 = 跟随全局；'1' = 不加载；'0' = 正常加载
    body.buffer_mode = (bufferMode === 'weak' ? 'weak' : '');
    body.buffer_chunk = (bufferMode === 'weak' ? bufferChunk : 'auto');
    body.cache_local = cacheLocal; // 空字符串 = 跟随全局；'1' = 开启；'0' = 关闭
    // 全屏逐字动画：仅在未受限时提交用户选择；受限时提交空串（= 跟随管理员）
    body.wl_anim_in = wlLocked ? '' : wlInVal;
    body.wl_anim_loop = wlLocked ? '' : wlLoopVal;
    body.wl_fill = wlLocked ? '' : wlFillVal;
    try {
      const res = await API.post('api/profile.php', body);
      // 关键：落库失败必须显式提示，避免"界面看着保存了、其实服务器没存"
      if (res && res.error) throw new Error(res.message || res.error);
      // 落库确认：profile.php 返回的 user 是重新读库的结果，用它核对主色真的存下了
      if (res && res.user) {
        State.user = res.user;
        const svTheme = String(res.user.theme_color || '').toLowerCase();
        if (color && svTheme && svTheme !== String(color).toLowerCase()) {
          toast('服务器未保存成功，请刷新后重试', 4200);
          return;
        }
      }
      const me = await API.get('api/auth.php?action=me');
      if (me && me.user) State.user = me.user;
      if (me && me.csrf_token) window.__MP_CSRF__ = me.csrf_token;
    } catch (e) {
      toast('保存到服务器失败：' + ((e && e.message) ? e.message : '请刷新页面重试'), 4200);
      return;
    }
  }
  // 立即按新缓冲模式重算弱网资产策略
  applyBufferMode();
  // 立即同步本次会话的视频开关状态
  if (noVideo === '1') State.settings._no_video = true;
  else if (noVideo === '0') State.settings._no_video = false;
  // 本地缓存开关同步
  if (cacheLocal === '1') State.settings._cache_local = true;
  else if (cacheLocal === '0') State.settings._cache_local = false;
  // 若选了"跟随全局"，重新读 settings 以拿到管理员默认值
  else {
    const fresh = await API.get('api/settings.php');
    if (fresh.ok) {
      State.settings = Object.assign({}, fresh.settings);
      State.rate = fresh.rate;
    }
  }
  // 额度提示同步（同上）
  if (hideTip === '1') State.settings._hide_rate_tip = true;
  else if (hideTip === '0') State.settings._hide_rate_tip = false;
  // 管理员全局值只在管理员登录或"跟随全局"时用到，不影响本次
  toast('已保存外观设置');
  $('#settings-modal').classList.remove('show');
}

// 设置面板"测试并选择"：现代化测速弹窗，实时显示各分片速度，柱状图展示结果
async function probeAndSelect() {
  if (State.index < 0 || !State.songs[State.index]) { toast('请先播放一首歌再测试'); return; }

  // 创建现代化测速弹窗
  const sizes = [
    { bytes: 1048576, label: '1MB', speed: 0, time: 0, status: 'pending' },
    { bytes: 524288, label: '512KB', speed: 0, time: 0, status: 'pending' },
    { bytes: 262144, label: '256KB', speed: 0, time: 0, status: 'pending' },
    { bytes: 131072, label: '128KB', speed: 0, time: 0, status: 'pending' },
  ];

  const mask = document.createElement('div');
  mask.className = 'modal-mask show';
  mask.innerHTML = `
    <div class="modal modern-modal-form probe-modal">
      <div class="modal-head">
        <h2 class="modal-title-left">网络测速</h2>
        <button class="modal-close" data-close>
          <svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="probe-status">
          <div class="probe-ring">
            <svg viewBox="0 0 80 80">
              <circle cx="40" cy="40" r="34" class="probe-ring-bg"/>
              <circle cx="40" cy="40" r="34" class="probe-ring-fg" id="probe-ring-fg"/>
            </svg>
            <div class="probe-ring-text">
              <div class="probe-speed" id="probe-speed">—</div>
              <div class="probe-speed-label">当前速度</div>
            </div>
          </div>
          <div class="probe-status-text" id="probe-status-text">准备开始测速…</div>
        </div>
        <div class="probe-bars" id="probe-bars">
          ${sizes.map((s, i) => `
            <div class="probe-bar-row" data-idx="${i}">
              <div class="probe-bar-label">${s.label}</div>
              <div class="probe-bar-track">
                <div class="probe-bar-fill" style="width:0%"></div>
              </div>
              <div class="probe-bar-val" id="probe-val-${i}">等待中</div>
            </div>
          `).join('')}
        </div>
        <div class="probe-recommend" id="probe-recommend" style="display:none">
          <div class="probe-rec-icon">
            <svg viewBox="0 0 24 24"><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm-2 15l-5-5 1.4-1.4L10 14.2l7.6-7.6L19 8l-9 9z" fill="currentColor"/></svg>
          </div>
          <div class="probe-rec-text">
            <div class="probe-rec-title">推荐分片：<span id="probe-rec-size">—</span></div>
            <div class="probe-rec-desc">5秒内可缓冲完成，播放最流畅</div>
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn modal-btn-secondary" data-close>关闭</button>
        <button class="btn primary modal-btn-primary" id="probe-apply" disabled>应用推荐设置</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => { mask.remove(); };
  mask.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });

  // 获取 token
  let token;
  try {
    const csrf = (typeof window !== 'undefined' && window.__MP_CSRF__) || '';
    const tkRes = await fetch('api/stream_token.php', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: Object.assign({ 'Content-Type': 'application/json' }, csrf ? { 'X-CSRF-Token': csrf } : {}),
      body: JSON.stringify(Object.assign(csrf ? { id: State.songs[State.index].id, csrf } : { id: State.songs[State.index].id }, State.sharePlaylistUuid ? { share_uuid: State.sharePlaylistUuid } : {}))
    });
    if (!tkRes.ok) throw new Error('token获取失败');
    const tk = await tkRes.json();
    if (!tk.ok || !tk.token) throw new Error('token无效');
    token = tk.token;
  } catch (e) {
    document.getElementById('probe-status-text').textContent = '测速失败：' + (e.message || '网络错误');
    return;
  }

  let recommended = 0;
  let finished = 0;

  // 逐个测速
  for (let i = 0; i < sizes.length; i++) {
    const s = sizes[i];
    s.status = 'testing';
    document.getElementById('probe-status-text').textContent = `正在测试 ${s.label} 分片…`;
    const row = mask.querySelector(`[data-idx="${i}"]`);
    if (row) row.classList.add('testing');
    document.getElementById(`probe-val-${i}`).textContent = '测试中';

    const t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 5000);
      const r = await fetch('api/stream_get.php?tk=' + encodeURIComponent(token), {
        method: 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: { Range: 'bytes=0-' + (s.bytes - 1) },
        signal: ctrl.signal,
      });
      if (!r.ok && r.status !== 206) throw new Error('http_' + r.status);
      await r.arrayBuffer();
      clearTimeout(to);
      const dt = ((typeof performance !== 'undefined') ? performance.now() : Date.now()) - t0;
      s.time = dt;
      s.speed = (s.bytes / 1024) / (dt / 1000); // KB/s
      s.status = 'done';

      // 更新UI
      const pct = Math.min(100, Math.max(5, (s.speed / 1024) * 100)); // 以1MB/s为满格
      const fill = row.querySelector('.probe-bar-fill');
      if (fill) fill.style.width = pct + '%';
      document.getElementById(`probe-val-${i}`).textContent =
        (s.speed >= 1024 ? (s.speed / 1024).toFixed(1) + ' MB/s' : s.speed.toFixed(0) + ' KB/s');
      document.getElementById('probe-speed').textContent =
        (s.speed >= 1024 ? (s.speed / 1024).toFixed(1) + ' MB/s' : s.speed.toFixed(0) + ' KB/s');

      // 5秒内完成的第一个（最大分片）就是推荐
      if (dt <= 5000 && recommended === 0) {
        recommended = s.bytes;
      }
      finished++;

      // 更新进度环
      const ring = document.getElementById('probe-ring-fg');
      if (ring) {
        const prog = finished / sizes.length;
        const circ = 2 * Math.PI * 34;
        ring.style.strokeDasharray = (circ * prog) + ' ' + circ;
      }

      row.classList.remove('testing');
      row.classList.add('done');

      // 找到推荐的就停止（从大到小测，第一个5s内完成的就是最优）
      if (recommended > 0) break;
    } catch (e) {
      s.status = 'fail';
      document.getElementById(`probe-val-${i}`).textContent = '超时';
      row.classList.remove('testing');
      row.classList.add('fail');
      finished++;
      const ring = document.getElementById('probe-ring-fg');
      if (ring) {
        const prog = finished / sizes.length;
        const circ = 2 * Math.PI * 34;
        ring.style.strokeDasharray = (circ * prog) + ' ' + circ;
      }
    }
  }

  // 都超时了，兜底用最小分片
  if (recommended === 0) recommended = 131072;

  // 显示推荐结果
  const recSize = sizes.find((s) => s.bytes === recommended);
  document.getElementById('probe-status-text').textContent = '测速完成';
  document.getElementById('probe-rec-size').textContent = recSize ? recSize.label : '128KB';
  const recEl = document.getElementById('probe-recommend');
  recEl.style.display = 'flex';
  const applyBtn = document.getElementById('probe-apply');
  applyBtn.disabled = false;

  // 高亮推荐项
  const recRow = mask.querySelector(`[data-idx="${sizes.findIndex(s => s.bytes === recommended)}"]`);
  if (recRow) recRow.classList.add('recommended');

  // 应用按钮
  applyBtn.addEventListener('click', () => {
    const sel = document.getElementById('set-buffer-chunk');
    if (sel) sel.value = String(recommended);
    State.bufferChunk = String(recommended);
    toast('已应用推荐分片大小');
    close();
  });
}

// ============ 更新日志 ============
// 右上角文档按钮弹窗：拉取 api/changelog.php 渲染，每行一条；
// 以 "- " 或 "* " 开头的行显示为带圆点标记的列表项（无 emoji，纯 CSS 标记）
// 更新日志颜色标记解析：
//   [color={#XXXXXX}] 开始一个带色 span（# 后接 3/4/6/8 位十六进制）
//   [color_end={#XXXXXX}] 关闭：从栈顶依次闭合直到匹配该颜色（支持套娃）；
//     若该颜色未在栈中（标签不匹配）则忽略此关闭标签；末尾未闭合的自动收尾。
// 文本段会做 HTML 转义，并支持 **加粗**。返回已是安全 HTML。
function parseChangelogColor(raw) {
  if (!raw) return '';
  const openRe = /\[color=\{(#[0-9a-fA-F]{3,8})\}\]/g;
  const closeRe = /\[color_end=\{(#[0-9a-fA-F]{3,8})\}\]/g;
  const boldRe = /\*\*/g;
  const events = [];
  let m;
  openRe.lastIndex = 0;
  while ((m = openRe.exec(raw)) !== null) events.push({ type: 'co', idx: m.index, len: m[0].length, color: m[1] });
  closeRe.lastIndex = 0;
  while ((m = closeRe.exec(raw)) !== null) events.push({ type: 'cc', idx: m.index, len: m[0].length, color: m[1] });
  boldRe.lastIndex = 0;
  while ((m = boldRe.exec(raw)) !== null) events.push({ type: 'bold', idx: m.index, len: 2 });
  events.sort((a, b) => a.idx - b.idx);

  const baseStack = []; // {type:'color'|'bold', color?}
  let displayed = [];   // {open, close}
  let out = '';
  let cursor = 0;

  function tagOpen(tag) {
    if (tag.type === 'color') return '<span class="cl-color" style="color:' + tag.color + '">';
    return '<strong>';
  }
  function tagClose(tag) {
    return tag.type === 'color' ? '</span>' : '</strong>';
  }
  function syncTags() {
    const desired = baseStack.map((t) => ({ open: tagOpen(t), close: tagClose(t) }));
    let common = 0;
    while (common < displayed.length && common < desired.length && displayed[common].open === desired[common].open) common++;
    for (let i = displayed.length - 1; i >= common; i--) out += displayed[i].close;
    for (let i = common; i < desired.length; i++) out += desired[i].open;
    displayed = desired;
  }

  for (const ev of events) {
    if (ev.idx > cursor) out += esc(raw.slice(cursor, ev.idx));
    cursor = ev.idx + ev.len;
    if (ev.type === 'co') {
      baseStack.push({ type: 'color', color: ev.color });
    } else if (ev.type === 'cc') {
      const pos = baseStack.map((t) => t.type === 'color' && t.color === ev.color).lastIndexOf(true);
      if (pos !== -1) baseStack.splice(pos);
    } else if (ev.type === 'bold') {
      if (baseStack.length && baseStack[baseStack.length - 1].type === 'bold') {
        baseStack.pop();
      } else {
        baseStack.push({ type: 'bold' });
      }
    }
    syncTags();
  }
  if (cursor < raw.length) out += esc(raw.slice(cursor));
  baseStack.length = 0;
  syncTags();
  return out;
}

// 将单条更新日志渲染为时间线条目（手动弹窗与自动公告共用）
function changelogEntryHtml(e) {
  const lines = String(e.content || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const items = lines.map((l) => {
    const h = l.match(/^#{1,6}\s+(.+)$/);
    if (h) {
      return `<div class="cl-item-line cl-item-head">${parseChangelogColor(h[1])}</div>`;
    }
    const bullet = /^[-*+]\s+/.test(l);
    const text = bullet ? l.replace(/^[-*+]\s+/, '') : l;
    return `<div class="cl-item-line${bullet ? ' cl-item-bullet' : ''}">${parseChangelogColor(text)}</div>`;
  }).join('');
  const date = String(e.created_at || '').substring(0, 10);
  return `
    <div class="cl-entry">
      <div class="cl-entry-head">
        <span class="cl-dot"></span>
        <span class="cl-entry-title">${esc(e.title)}</span>
        <span class="cl-entry-date">${esc(date)}</span>
      </div>
      <div class="cl-entry-body">${items || '<div class="cl-item-line cl-item-empty">（无内容）</div>'}</div>
    </div>`;
}

function openChangelog() {
  const box = $('#cl-list');
  if (!box) return;
  $('#changelog-modal').classList.add('show');
  box.innerHTML = '<div class="cl-empty">正在加载...</div>';

  // 逐条获取更新日志：每次请求 index=N，返回 entry=null 时停止
  let idx = 0;
  let html = '';
  let total = 0;

  function fetchNext() {
    API.get('api/changelog.php?index=' + idx).then((r) => {
      if (!r || !r.ok) {
        box.innerHTML = html || '<div class="cl-empty">暂无更新日志</div>';
        return;
      }
      if (r.entry === null) {
        // 不存在：结束
        box.innerHTML = html || '<div class="cl-empty">暂无更新日志</div>';
        return;
      }
      total = r.total || total;
      html += changelogEntryHtml(r.entry);
      idx++;
      // 先渲染已获取的，再继续获取下一条
      box.innerHTML = html;
      fetchNext();
    }).catch(() => {
      box.innerHTML = html || '<div class="cl-empty">加载失败，请稍后重试</div>';
    });
  }

  fetchNext();
}

// 自动公告：发布更新日志后，用户下次打开弹出「最新一条」；点"我已知晓"在本地记录已读，
// 之后不再弹出。仅弹最新（id 最大者），旧公告不论，手动点右上角按钮仍可查看全部。
function checkAnnouncement() {
  try {
    // 只获取第一条（最新）判断是否已读
    API.get('api/changelog.php?index=0').then((r) => {
      if (!r || !r.ok || !r.entry) return;
      const latest = r.entry;
      const KEY = 'mp_announce_read';
      let read = null;
      try { read = localStorage.getItem(KEY); } catch (e) {}
      if (String(read) === String(latest.id)) return; // 已读，不再弹
      const box = $('#ann-content');
      if (!box) return;
      box.innerHTML = changelogEntryHtml(latest);
      const modal = $('#announcement-modal');
      if (modal) modal.classList.add('show');
      const done = () => {
        try { localStorage.setItem(KEY, String(latest.id)); } catch (e) {}
        if (modal) modal.classList.remove('show');
      };
      const btn = $('#ann-confirm');
      if (btn) btn.onclick = done;
    }).catch(() => {});
  } catch (e) {}
}

// 头像被管理员清除：用户下次登录弹窗提示，确认后清零标记
function checkAvatarCleared() {
  if (!State.user || !State.user.avatar_cleared) return; // 仅登录用户且被标记才弹
  const modal = $('#avatar-cleared-modal');
  if (modal) modal.classList.add('show');
  const done = () => {
    if (modal) modal.classList.remove('show');
    State.user.avatar_cleared = 0;
    API.post('api/profile.php', { ack_avatar_cleared: 1 }).then((r) => {
      if (r && r.user) State.user = r.user;
    }).catch(() => {});
  };
  const btn = $('#avatar-cleared-confirm');
  if (btn) btn.onclick = done;
}

// ============ 缓冲模式 ============
// 从 用户覆盖 > 管理员全局默认 计算当前缓冲模式与分片大小，并推导弱网资产策略
function applyBufferMode() {
  State.bufferMode = (State.user && State.user.buffer_mode) ? State.user.buffer_mode
    : (State.settings.buffer_mode || 'normal');
  if (State.bufferMode !== 'normal' && State.bufferMode !== 'weak') State.bufferMode = 'normal';
  const rawChunk = (State.user && State.user.buffer_chunk !== undefined && State.user.buffer_chunk !== '')
    ? String(State.user.buffer_chunk)
    : String(State.settings.buffer_chunk || 'auto');
  const validChunks = ['auto', '131072', '262144', '524288', '1048576'];
  State.bufferChunk = validChunks.includes(rawChunk) ? rawChunk : 'auto';
  // 弱网资产策略：默认仅图片背景；用户显式"正常加载视频"(no_video='0')才允许视频
  State.weakAssets = (State.bufferMode === 'weak');
  State.weakVideoAllowed = !State.weakAssets || !!(State.user && State.user.no_video === '0');
}

// 分片字节数 → 人类可读标签
function chunkLabel(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576) + 'MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + 'KB';
  return bytes + 'B';
}

// ============ 初始化 ============
async function init() {
  // 登录态拉取：如果 session 存在，顺便把 CSRF token 写进全局变量，
  // 让后续"登后写接口"（profile 修改、上传头像、下载等）都能通过 csrf_check。
  try {
    const me = await API.get('api/auth.php?action=me');
    if (me && me.csrf_token) window.__MP_CSRF__ = me.csrf_token;
    if (me && me.captcha) State._captchaRequired = !!me.captcha.required;
    if (me && me.online_token) { try { localStorage.setItem('online_token', me.online_token); } catch(e) {} }
  } catch (e) {}
  // 设置
  try {
    const s = await API.get('api/settings.php');
    if (s.ok) {
      State.settings = Object.assign(State.settings, s.settings);
      State.user = s.user;
      State.rate = s.rate || State.rate || null;
      State.listen_time = s.listen_time || null;
      // 确保 spectrum_segments 为整数（PHP PDO 可能返回字符串）
      State.settings.spectrum_segments = Math.max(16, Math.min(256,
        parseInt(State.settings.spectrum_segments || 64, 10) || 64));
      // 游客：用 localStorage 中自己保存的外观覆盖全局默认（登录用户已由 settings.php 回传 users.*）
      if (!State.user) {
        const local = loadLocalSettings();
        if (local.theme_color) State.settings.theme_color = local.theme_color;
        if (local.spectrum_segments) {
          const ls = parseInt(local.spectrum_segments, 10);
          if (!isNaN(ls) && ls >= 16 && ls <= 256) State.settings.spectrum_segments = ls;
        }
        if (local.spectrum_style) State.settings.spectrum_style = local.spectrum_style;
        if (local.lyric_color) State.settings.lyric_color = local.lyric_color;
      }
    }
  } catch (e) {}
  // 缓冲模式：用户覆盖 > 管理员全局默认（游客取全局默认）
  applyBufferMode();
  // 移动端：强制禁用背景视频和高潮视频的加载与显示（节省流量/性能）
  // PC 端由用户设置 no_video 决定（空=跟随全局默认, 1=不加载, 0=正常加载）
  if (isMobileDevice()) {
    State.settings._no_video = true;
  }
  applyTheme(State.settings.theme_color);
  // F11 全屏简洁模式：加载设置后立即应用一次，并随窗口尺寸变化实时切换
  applyFsClean();
  window.addEventListener('resize', applyFsClean);
  renderAuth();
  // 统一账号登录失败（?sso_error=...）时给一次提示
  if (typeof checkSSOError === 'function') checkSSOError();
  // 频谱渲染开关：手机端强制关闭并提示用户；桌面端读取本地持久化设置（默认开启）
  if (isMobileDevice()) {
    State.spectrumEnabled = false;
    saveLocalSettings({ spectrum_enabled: 0 });
    toast('检测到手机设备，已为您禁用频谱渲染；如需使用请使用浏览器的“访问电脑端”或类似选项卡', 4200);
  } else {
    const seSaved = loadLocalSettings().spectrum_enabled;
    State.spectrumEnabled = (seSaved === 0 || seSaved === '0') ? false : true;
  }
  // 鎭㈠鎾斁妯″紡
  const localSet = loadLocalSettings();
  if (localSet.play_mode && PLAY_MODES.some(function(m) { return m.key === localSet.play_mode; })) {
    State.playMode = localSet.play_mode;
  }
  // 实验性逐字歌词开关：读取本地持久化设置（默认关闭）
  State.wordLyricEnabled = (localSet.word_lyric === 1 || localSet.word_lyric === '1');
  // 全屏逐字动画：按「管理员限制 > 用户个人 > 游客本地 > 管理员默认」解析
  // （settings.php 已算好权威结果放在 State.settings.wl_anim，这里只负责落地）
  if (typeof applyWlAnimFromServer === 'function') applyWlAnimFromServer(localSet);
  // 逐字浮现提前量（0.1-3.0s，默认 0.3）
  var wlDelayLs = Number(localSet.wl_anim_delay);
  State.wlAnimDelay = (isFinite(wlDelayLs) && wlDelayLs > 0) ? Math.max(0.1, Math.min(3, wlDelayLs)) : 0.3;
  // 智能预解码（默认开启）
  State.preDecodeNext = (localSet.pre_decode === 0 || localSet.pre_decode === '0') ? false : true;
  // 把动画预设写到 body，供 CSS 选择 animation（必须在首帧前完成，否则进全屏会闪一下无动画状态）
  if (typeof applyWordLyricAnim === 'function') applyWordLyricAnim();
  bindModeButton();
  updateModeButton();
  refreshRate();
  // 预热：提前打开 IndexedDB 连接和创建 AudioContext，避免首次播放时阻塞
  if (window.AudioCache) { try { AudioCache.get(0); } catch (e) {} }
  if (!window._mpAudioCtx) {
    try {
      window._mpAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
      window._mpAudioCtx.suspend().catch(function(){});
    } catch (e) {}
  }
  // 若 URL 带有播放/搜索/歌单深链参数，初始化时不加载默认歌单，
  // 避免默认歌单与深链目标竞争导致列表/播放状态乱跳。
  const __usp = new URLSearchParams(location.search);
  State._deepLinkPending = !!(__usp.get('uuid') || __usp.get('share_uuid') || __usp.get('id') ||
    __usp.get('music') || __usp.get('search') || __usp.get('list') || __usp.get('music_list_uuid') || __usp.get('list_id'));
  await loadPlaylists();
  // 深链串行处理（与默认歌单加载互斥），处理完再启动自动刷新
  await tryUuidLink();
  await tryDeepLinkMusic();
  State._deepLinkPending = false;
  // 歌单歌曲列表每 60s 静默刷新一次（页面隐藏时自动跳过）
  startPlaylistAutoRefresh();

  // 通知系统 & 听歌时长
  if (typeof Notify !== "undefined") Notify.init();
  if (typeof ListenTime !== "undefined") ListenTime.init();
  // Media Session：注册系统媒体控制按钮（播放/暂停/上一首/下一首/跳转）
  setupMediaSessionActionHandlers();

  // 视频本地缓存：启动时清理 7 天过期 + LRU 超额条目（视频比音频大很多，必须严格限额）
  if (window.VideoCache && typeof window.VideoCache.prune === 'function') {
    try { window.VideoCache.prune(); } catch (e) {}
  }

  // UUID 深链：?uuid=xxx 直接播放分享歌曲 / ?share_uuid=xxx 加载分享歌单
  async function tryUuidLink() {
    const usp = new URLSearchParams(location.search);
    // 与 music/search/list/music_list_uuid 深链互斥：后者优先
    if (usp.get('music') || usp.get('search') || usp.get('list') || usp.get('music_list_uuid')) return;
    const uuid = usp.get('uuid');
    const shareUuid = usp.get('share_uuid');
    const songId = parseInt(usp.get('id'), 10) || 0;
    if (!uuid && !songId && !shareUuid) {
      // 没有播放音乐时也加载随机背景图
      setBg('');
      return;
    }

    // 分享歌单：加载到播放器并播放
    if (shareUuid) {
      try {
        const r = await API.get('api/playlist.php?action=share_view&uuid=' + encodeURIComponent(shareUuid));
        if (!r || !r.ok || !r.playlist) return;
        State.songs = r.songs || [];
        State.index = -1;
        State.currentPlaylistId = 0;
        State.sharePlaylistName = r.playlist.name;
        State.sharePlaylistUuid = shareUuid;
        // 隐藏歌单选择框，显示分享歌单名称
        const sel = $('#playlist-select');
        if (sel) {
          sel.innerHTML = '<option value="0" selected>' + esc(r.playlist.name) + ' (分享歌单)</option>';
        }
        const info = $('#playlist-info');
        if (info) {
          info.textContent = (r.songs || []).length + ' 首歌曲 · ' + esc(r.playlist.owner_name) + ' 创建';
        }
        if (State.playMode === 'shuffle') generateShuffleOrder();
        renderPlaylist();
        if (State.songs.length > 0) playIndex(0);
      } catch (e) {}
      return;
    }

    try {
      let song = null;
      if (uuid) {
        const r = await API.get('api/uuid.php?u=' + encodeURIComponent(uuid));
        if (!r || !r.ok) return;
        if (r.type === 'playlist') {
          // 歌单 UUID：加载到播放器（不再跳转 share.php 只读页）
          const sv = await API.get('api/playlist.php?action=share_view&uuid=' + encodeURIComponent(uuid));
          if (!sv || !sv.ok || !sv.playlist) return;
          State.songs = sv.songs || [];
          State.index = -1;
          State.currentPlaylistId = 0;
          State.sharePlaylistName = sv.playlist.name;
          State.sharePlaylistUuid = uuid;
          const sel2 = $('#playlist-select');
          if (sel2) {
            sel2.innerHTML = '<option value="0" selected>' + esc(sv.playlist.name) + ' (分享歌单)</option>';
          }
          const info2 = $('#playlist-info');
          if (info2) {
            info2.textContent = (sv.songs || []).length + ' 首歌曲 · ' + esc(sv.playlist.owner_name) + ' 创建';
          }
          if (State.playMode === 'shuffle') generateShuffleOrder();
          renderPlaylist();
          if (State.songs.length > 0) playIndex(0);
          return;
        }
        if (r.type !== 'song' || !r.song) return;
        if (r.expired) {
          showUuidExpiredModal('UUID已过期，无法播放歌曲');
          return;
        }
        song = r.song;
        State.viaUuid = true; // 通过 UUID 链接访问，chorus 请求用 uuid
      } else {
        const r = await API.get('api/song.php?id=' + songId);
        if (!r.ok || !r.song) return;
        song = r.song;
      }
      const existingIdx = State.songs.findIndex((s) => s.id === song.id);
      if (existingIdx >= 0) {
        playIndex(existingIdx);
      } else {
        State.songs.unshift(song);
        renderPlaylist();
        playIndex(0);
      }
    } catch (e) {}
  }

  // 头像点击：设置头像 URL
  (function bindAvatarClick() {
    const avatar = $('#avatar');
    if (!avatar) return;
    avatar.style.cursor = 'pointer';
    avatar.title = '点击设置头像';
    avatar.addEventListener('click', openAvatarSetting);
  })();

  // 分享按钮：根据当前状态生成在线歌曲/歌单深链并复制到剪贴板
  (function bindShareClick() {
    const btn = $('#icon-share');
    if (!btn) return;
    btn.addEventListener('click', shareCurrentMusic);
  })();

  // 深链：?music=xxx&choose=n 自动定位并切歌尝试播放
  // music 支持 4 种模式（命中优先级从高到低）：
  //   1) 纯数字      → 歌曲 ID（原行为）
  //   2) 完全精确匹配 → 歌名 / 歌手名 / 歌曲名+歌手 全称
  //   3) 名称拼音首字母   → 歌名首字母 / 歌手首字母 / (歌名首字母+歌手首字母) 不含空格，不区分大小写
  //   4) 模糊包含匹配 → 歌名或歌手包含 query
  // 命中多条时，默认播放第 1 条；传 &choose=2 / 3 / … 可选择第 N 条（1 基）。
  // 找不到匹配：静默忽略，不自动播放。
  // 同时兼容 ?search=关键词（未传 music 时默认本地模式）。
  async function tryDeepLinkMusic() {
    const usp = new URLSearchParams(location.search);
    const q = usp.get('music');
    const qTrim = String(q || '').trim();
    const hasMode = qTrim === 'local' || qTrim === 'online';
    const hasList = !!(usp.get('list') || usp.get('music_list_uuid') || usp.get('list_id'));
    const hasSearch = !!usp.get('search');

    // 新模式：music=local|online，或仅传 search/list/music_list_uuid（默认本地）
    if (hasMode || hasList || hasSearch) {
      const mode = hasMode ? qTrim : 'local';
      await handleMusicModeDeepLink(mode, usp);
      return;
    }

    // 旧模式：music=关键词 / ID / 拼音首字母
    if (!qTrim) return;
    const chooseRaw = parseInt(usp.get('choose') || '', 10);
    const choose = Number.isFinite(chooseRaw) && chooseRaw >= 1 ? chooseRaw : 1;

    let results = [];
    const songs = State.songs || [];

    // 1) ID
    const idOnly = /^\d+$/.test(qTrim);
    if (idOnly) {
      const i = songs.findIndex((s) => s.id === parseInt(qTrim, 10));
      if (i >= 0) results = [songs[i]];
    }

    const qLow = qTrim.toLowerCase().replace(/\s+/g, '');

    function initialsMatch(s) {
      const titleIni = pinyinInitials(s.title || '').toLowerCase();
      const artistIni = pinyinInitials(s.artist || '').toLowerCase();
      return titleIni === qLow || artistIni === qLow
          || (titleIni + artistIni) === qLow
          || (artistIni + titleIni) === qLow
          || titleIni.startsWith(qLow)
          || artistIni.startsWith(qLow);
    }

    function exactMatch(s) {
      const t = (s.title || '').trim();
      const a = (s.artist || '').trim();
      const comb = (t + a).toLowerCase().replace(/\s+/g, '');
      const ta = (t + ' ' + a).toLowerCase().replace(/\s+/g, '');
      const at = (a + ' ' + t).toLowerCase().replace(/\s+/g, '');
      const q = qLow;
      return (t.toLowerCase() === qTrim.toLowerCase())
          || (a.toLowerCase() === qTrim.toLowerCase())
          || comb === q || ta === q || at === q;
    }

    function fuzzyMatch(s) {
      const t = (s.title || '').toLowerCase();
      const a = (s.artist || '').toLowerCase();
      const qq = qTrim.toLowerCase();
      return t.includes(qq) || a.includes(qq);
    }

    if (results.length === 0) {
      const bucket = [[], [], [], []]; // exact, initials, starts-with title/artist, fuzzy
      for (const s of songs) {
        if (exactMatch(s)) { bucket[0].push(s); continue; }
        if (initialsMatch(s)) { bucket[1].push(s); continue; }
        const t = (s.title || '').toLowerCase();
        const a = (s.artist || '').toLowerCase();
        const qq = qTrim.toLowerCase();
        if (t.startsWith(qq) || a.startsWith(qq)) { bucket[2].push(s); continue; }
        if (fuzzyMatch(s)) bucket[3].push(s);
      }
      results = bucket[0].concat(bucket[1]).concat(bucket[2]).concat(bucket[3]);
    }

    if (!results.length) return;
    const pick = results[Math.min(choose - 1, results.length - 1)];
    const idx = songs.findIndex((s) => s.id === pick.id);
    if (idx < 0) return;
    State.deepAutoplay = true;
    playIndex(idx);
    history.replaceState(null, '', location.pathname);
  }

  window.addEventListener('error', () => {});
}

// ============================================================
//   拼音首字母工具（?music=纯首字母 定位歌曲）
//   纯前端、零依赖：利用 Intl.Collator('zh-CN') 对汉字按拼音排序，
//   用 23 个"各字母代表字"和目标字比大小，二分定位落在哪个字母区间，
//   覆盖 99% 的简体/繁体汉字，浏览器原生实现，不用庞大 Unicode 映射表。
// ============================================================
(function installPinyinTool() {
  // 23 个分界字：每个是该字母在"按拼音升序"下"字库中第一个常用字"附近；
  // Collator 比较时，若目标字 < 分界字N，则属于上一个字母区间；若 >=，则是此字母或下一个。
  // V 不用（汉语无 V 开头拼音），U/I/O 单列
  const SPLITTERS = [
    '吖', '八', '擦', '搭', '蛾', '发', '噶', '哈', '丌', '咔', '垃', '妈',
    '拿', '哦', '啪', '七', '然', '仨', '他', '挖', '夕', '压', '匝'
  ];
  const LETTERS  = ['A','B','C','D','E','F','G','H','J','K','L','M','N','O','P','Q','R','S','T','W','X','Y','Z'];
  // 按拼音升序比较（中文：拼音→笔画；ASCII 字母按 A-Z）
  const zh = typeof Intl !== 'undefined' && Intl.Collator
    ? new Intl.Collator('zh-Hans-CN', { sensitivity: 'base', numeric: false })
    : { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };

  function oneChar(ch) {
    if (!ch) return '';
    const code = ch.charCodeAt(0);
    // ASCII 字母直接大写；数字/符号跳过
    if (code < 128) {
      if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) return ch.toUpperCase();
      return '';
    }
    // 非中文 Unicode 字符：跳过
    if (code < 0x3400) return '';
    // 二分找字母
    let lo = 0, hi = SPLITTERS.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = zh.compare(ch, SPLITTERS[mid]);
      if (c >= 0) { idx = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return idx >= 0 ? LETTERS[idx] : '';
  }
  // 缓存：相同字返回同一结果（长歌单里重复字很多）
  const cache = new Map();
  window.pinyinInitials = function (s) {
    s = String(s || '');
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      let v = cache.get(ch);
      if (v === undefined) { v = oneChar(ch); cache.set(ch, v); }
      out += v;
    }
    return out;
  };
})();

  // 控制事件
  $('#btn-play').onclick = () => {
    if (State.onlinePlaying) {
      const a = curAudio();
      if (a) { if (a.paused) a.play().catch(() => {}); else a.pause(); }
      return;
    }
    if (State.index < 0) { if (State.songs.length) playIndex(0); return; }
    const a = curAudio();
    // 音频 / 背景视频未缓冲完：拦截播放并提示，等 onready 自动起播
    if (a.paused && !isMediaReady()) { toast(mediaNotReadyTip()); return; }
    if (a.paused) a.play().catch(() => {}); else a.pause();
  };
  $('#btn-prev').onclick = () => {
    if (State.onlinePlaying) { if (window.OnlineTempPlaylist && window.OnlineTempPlaylist.playPrev) window.OnlineTempPlaylist.playPrev(); return; }
    if (State.index > 0) playIndex(State.index - 1);
  };
  $('#btn-next').onclick = () => {
    if (State.onlinePlaying) { if (window.OnlineTempPlaylist && window.OnlineTempPlaylist.playNext) window.OnlineTempPlaylist.playNext(); return; }
    if (State.index < State.songs.length - 1) playIndex(State.index + 1);
  };
  $('#btn-download').onclick = async () => {
    if (State.onlinePlaying) { toast('在线歌曲不支持下载'); return; }
    if (State.index < 0) return;
    const btn = $('#btn-download');
    if (btn.classList.contains('dl-downloading')) return;
    const song = State.songs[State.index];
    const isAdmin = !!(State.user && (State.user.is_admin || State.user.is_system));
    if (!isAdmin && song.allow_download === 0) { toast('该歌曲不允许下载'); return; }
    const id = song.id;
    const payload = { id };
    if (song.uuid) payload.uuid = song.uuid;
    const r = await API.post('api/download_token.php', payload);
    if (r.error) { toast(r.message || '无法创建下载', true); return; }

    // 浏览器内部下载（fetch + Blob），IDM 无法嗅探 fetch 请求
    const ringBar = btn.querySelector('.dl-ring-bar');
    const RING_C = 2 * Math.PI * 20; // 周长
    btn.classList.add('dl-downloading');
    if (ringBar) { ringBar.style.strokeDashoffset = RING_C; }
    try {
      const csrf = (typeof window !== 'undefined' && window.__MP_CSRF__) || '';
      const csrfHeader = csrf ? { 'X-CSRF-Token': csrf } : {};
      const res = await fetch('api/download.php', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: Object.assign({ 'Content-Type': 'application/json' }, csrfHeader),
        body: JSON.stringify({ tk: r.token, id: id }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        toast(errJson.message || '下载失败', true);
        return;
      }
      const total = parseInt(res.headers.get('Content-Length') || '0', 10);
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (ringBar && total > 0) {
          const pct = Math.min(1, received / total);
          ringBar.style.strokeDashoffset = RING_C * (1 - pct);
        }
      }
      const blob = new Blob(chunks, { type: 'audio/mpeg' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = (song.title || 'audio').replace(/[^\w\u4e00-\u9fa5\-]/g, '_');
      a.href = url;
      a.download = safeName + '.mp3';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast('下载失败：' + (e.message || '网络错误'), true);
    } finally {
      btn.classList.remove('dl-downloading');
      if (ringBar) { ringBar.style.strokeDashoffset = RING_C; }
    }
  };
  // 进度条：拖动中只更新视觉（避免每像素都触发 audio.currentTime 重新解码、卡死），
  // 松手（change）时才真正 seek 到目标位置。
  $('#seek').addEventListener('input', (e) => {
    const a = curAudio();
    if (!a || !a.duration) return;
    State.seeking = true;
    const t = (e.target.value / 100) * a.duration;
    // 拖动中只更新已播放部分填充色和当前时间文本，不实际 seek
    e.target.style.setProperty('--pct', e.target.value + '%');
    $('#cur').textContent = fmtTime(t);
  });
  $('#seek').addEventListener('change', (e) => {
    const a = curAudio();
    if (!a || !a.duration) { State.seeking = false; return; }
    const t = (e.target.value / 100) * a.duration;
    try { a.currentTime = t; } catch (err) {}
    // 兜底：1.5s 后强制清除（正常情况下 seeked 事件会先清除）
    setTimeout(() => { State.seeking = false; }, 1500);
  });
  // 兼容鼠标离开后没触发 change 的情况
  $('#seek').addEventListener('mouseup', () => {
    const a = curAudio();
    if (State.seeking && a && a.duration) {
      const t = (parseFloat($('#seek').value) / 100) * a.duration;
      try { a.currentTime = t; } catch (err) {}
      setTimeout(() => { State.seeking = false; }, 1500);
    }
  });
  $('#vol').oninput = (e) => {
    const a = curAudio();
    if (a) a.volume = e.target.value / 100;
    updateVolFill(e.target.value);
    try { localStorage.setItem('mp_volume', String(e.target.value)); } catch (ex) {}
  };
  function updateVolFill(val) {
    const v = $('#vol');
    if (!v) return;
    const a = curAudio();
    const pct = val != null ? val : (a ? a.volume * 100 : 100);
    v.style.setProperty('--vol-pct', pct + '%');
  }

  // ============ F11 沉浸模式中部控制条：上一首 / 播放暂停 / 下一首 ============
  const fsPrev = $('#fs-prev'), fsToggle = $('#fs-toggle'), fsNext = $('#fs-next');
  if (fsPrev && fsToggle && fsNext) {
    fsPrev.innerHTML = SVG.prev;
    fsToggle.innerHTML = SVG.play;
    fsNext.innerHTML = SVG.next;
    fsPrev.onclick = () => {
      if (State.onlinePlaying) { if (window.OnlineTempPlaylist && window.OnlineTempPlaylist.playPrev) window.OnlineTempPlaylist.playPrev(); return; }
      if (State.index > 0) playIndex(State.index - 1);
    };
    fsNext.onclick = () => {
      if (State.onlinePlaying) { if (window.OnlineTempPlaylist && window.OnlineTempPlaylist.playNext) window.OnlineTempPlaylist.playNext(); return; }
      if (State.index < State.songs.length - 1) playIndex(State.index + 1);
    };
    fsToggle.onclick = () => {
      // 在线播放模式：直接切换在线音频，不走本地歌单逻辑（State.index 可能为 -1）
      if (State.onlinePlaying) {
        const oa = curAudio();
        if (oa) { if (oa.paused) oa.play().catch(() => {}); else oa.pause(); }
        return;
      }
      if (State.index < 0) { if (State.songs.length) playIndex(0); return; }
      const a = curAudio();
      // 未缓冲完成时拦截，避免点了无反应
      if (a.paused && !isMediaReady()) { toast(mediaNotReadyTip()); return; }
      if (a.paused) a.play().catch(() => {}); else a.pause();
  };
  }

  // ============ F11 沉浸模式交互：底部迷你进度条 + 键盘控制 ============
  const fsBar = $('#fs-seekbar');
  // 点击 / 拖动迷你进度条跳转（拖动中复用 State.seeking 防止 onTimeUpdate 拉回）
  let fsDragging = false;
  function fsSeekTo(clientX) {
    const a = curAudio();
    if (!a || !a.duration) return;
    const rect = fsBar.querySelector('.bar').getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    try { a.currentTime = ratio * a.duration; } catch (e) {}
    $('#fs-fill').style.width = (ratio * 100) + '%';
    $('#fs-arrow').style.left = (ratio * 100) + '%';
    $('#fs-time').textContent = fmtTime(ratio * a.duration) + ' / ' + fmtTime(a.duration);
    const c = currentSeekColor(ratio * a.duration);
    document.documentElement.style.setProperty('--fs-seek-color', c);
  }
  fsBar.addEventListener('pointerdown', (e) => {
    const a = curAudio();
    if (!a || !a.duration) return;
    fsDragging = true;
    State.seeking = true;
    fsBar.setPointerCapture(e.pointerId);
    fsSeekTo(e.clientX);
  });
  fsBar.addEventListener('pointermove', (e) => { if (fsDragging) fsSeekTo(e.clientX); });
  fsBar.addEventListener('pointerup', () => {
    if (!fsDragging) return;
    fsDragging = false;
    setTimeout(() => { State.seeking = false; }, 1500);
  });
  fsBar.addEventListener('pointercancel', () => { fsDragging = false; State.seeking = false; });

  // 键盘控制（仅在 F11 沉浸模式生效；输入框聚焦时不拦截）
  document.addEventListener('keydown', (e) => {
    // 全屏模式（F11 浏览器全屏 或 简洁全屏 fs-clean）下启用快捷键；普通模式交给浏览器默认行为
    const inFullscreen = document.body.classList.contains('fs-clean')
      || !!(document.fullscreenElement || document.webkitFullscreenElement)
      || (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches);
    if (!inFullscreen) return;
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) return;
    const a = curAudio();
    const syncVol = () => {
      const v = $('#vol');
      if (v) {
        v.value = Math.round(a.volume * 100);
        v.style.setProperty('--vol-pct', Math.round(a.volume * 100) + '%');
      }
    };
    switch (e.key) {
      case ' ':
        e.preventDefault();
        // 在线播放模式：直接切换在线音频，不走本地歌单逻辑（State.index 可能为 -1）
        if (State.onlinePlaying) {
          if (a) { if (a.paused) a.play().catch(() => {}); else a.pause(); }
          break;
        }
        if (State.index < 0) { if (State.songs.length) playIndex(0); break; }
        // 空格键播放也仅在媒体就绪后才允许触发
        if (a.paused && !isMediaReady()) { toast(mediaNotReadyTip()); break; }
        if (a.paused) a.play().catch(() => {}); else a.pause();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (a.duration) a.currentTime = Math.max(0, a.currentTime - 5);
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (a.duration) a.currentTime = Math.min(a.duration, a.currentTime + 5);
        break;
      case 'ArrowUp':
        e.preventDefault();
        a.volume = Math.min(1, a.volume + 0.05);
        syncVol();
        try { localStorage.setItem('mp_volume', String(Math.round(a.volume * 100))); } catch (ex) {}
        toast('音量 ' + Math.round(a.volume * 100) + '%');
        break;
      case 'ArrowDown':
        e.preventDefault();
        a.volume = Math.max(0, a.volume - 0.05);
        syncVol();
        try { localStorage.setItem('mp_volume', String(Math.round(a.volume * 100))); } catch (ex) {}
        toast('音量 ' + Math.round(a.volume * 100) + '%');
        break;
    }
  });
  $('#search').oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$('#playlist .track').forEach((el) => {
      const s = State.songs[parseInt(el.dataset.i, 10)];
      const hit = !q || (s.title + ' ' + (s.artist || '')).toLowerCase().includes(q);
      el.style.display = hit ? '' : 'none';
    });
  };
  $('#icon-settings').onclick = openSettings;
  $('#set-save').onclick = saveSettings;
  $('#set-close').onclick = () => $('#settings-modal').classList.remove('show');
  // 设置面板分类切换
  const tabTitles = { appearance: '外观', lyric: '歌词', spectrum: '频谱', playback: '播放与缓存', account: '账户', storage: '存储管理' };
  document.querySelectorAll('.settings-nav .nav-item').forEach((btn) => {
    btn.onclick = () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.settings-nav .nav-item').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.settings-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
      const t = $('#settings-head-title');
      if (t && tabTitles[tab]) t.textContent = tabTitles[tab];
    };
  });
  // 增强颜色选择器
  document.querySelectorAll('#settings-modal input[type="color"]').forEach((el) => {
    // 歌词色支持"留空=跟随管理员默认"，必须开启 allowEmpty
    enhanceColorPicker(el, { allowEmpty: el.id === 'set-lyric-color' });
  });
  $('#icon-changelog').onclick = openChangelog;
  const clClose = $('#cl-close');
  if (clClose) clClose.onclick = () => $('#changelog-modal').classList.remove('show');
  const probeBtn = $('#set-buffer-probe');
  if (probeBtn) probeBtn.onclick = probeAndSelect;

  // 频谱初始化延迟到首次播放（ensureAudioGraph 内调用 drawSpectrum）。
  // 这样「一打开页面」不会创建 WebGL 上下文、也不会启动 rAF 循环，彻底避免空转占 GPU 费电；
  // 暂停/未播放时帧循环也自会停摆（见 frame 的 playing 判定）。
  checkAnnouncement(); // 打开页面时检查是否有未读的最新公告并弹出
  checkAvatarCleared(); // 头像被管理员清除的用户，下次登录弹窗提示


