'use strict';

/**
 * MPChorus - 共享高潮段选择器
 * 供用户中心和管理后台复用：歌词解析、歌词点选弹窗、颜色字段、显隐三态 pill、时间工具等。
 * 无 emoji，图标一律内联 SVG。
 */
const MPChorus = (function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function fmtTime(s) {
    s = Math.max(0, Math.floor(s || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function fmtLyricTime(t) {
    t = Math.max(0, t || 0);
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  function parseTime(str) {
    str = (str || '').trim();
    if (str === '') return 0;
    if (str.indexOf(':') >= 0) {
      const p = str.split(':');
      return parseFloat(p[0]) * 60 + parseFloat(p[1] || 0);
    }
    return parseFloat(str) || 0;
  }

  function parseLrcMeta(text) {
    const out = { title: '', artist: '', album: '' };
    if (!text) return out;
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const grab = (tag) => {
      const re = new RegExp('\\[\\s*' + tag + ':\\s*([^\\]\\r\\n]*?)\\s*\\]', 'gi');
      let m, last;
      while ((m = re.exec(text)) !== null) last = m[1];
      return (last || '').trim();
    };
    out.title = grab('ti');
    out.artist = grab('ar');
    out.album = grab('al');
    return out;
  }

  function parseLrcLines(text) {
    const lines = [];
    if (!text) return lines;
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    text.split(/\r?\n/).forEach((line) => {
      const tags = [];
      const re = /\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g;
      let m;
      while ((m = re.exec(line))) tags.push(parseInt(m[1], 10) * 60 + parseFloat(m[2]));
      if (!tags.length) return;
      const content = line.replace(/\[[^\]]*\]/g, '').trim();
      tags.forEach((t) => lines.push({ t, text: content }));
    });
    lines.sort((a, b) => a.t - b.t);
    return lines;
  }

  function colorFieldHtml(id, labelText) {
    return `<span class="c-field" style="display:inline-flex;align-items:center;gap:8px;white-space:nowrap">
      <label class="check compact" style="display:inline-flex;align-items:center;gap:5px;margin:0">
        <input type="checkbox" id="${id}-en">
        <span class="box"></span>
        <span style="font-size:12px;color:var(--text-faint)">${esc(labelText)}</span>
      </label>
      <span class="color-picker compact" id="${id}-wrap" style="opacity:.4;pointer-events:none;transition:opacity .15s">
        <span class="color-picker-swatch"><input type="color" id="${id}" value="#6c5ce7" disabled style="padding:0;border:none;width:28px;height:28px;cursor:pointer;border-radius:6px;background:transparent"></span>
        <span class="color-picker-hex"><span class="hash">#</span><input type="text" id="${id}-hex" value="6C5CE7" maxlength="6" disabled style="width:54px;font-size:12px"></span>
      </span>
    </span>`;
  }

  function bindColorField(root, id) {
    const en = root.querySelector('#' + id + '-en');
    const c = root.querySelector('#' + id);
    const hex = root.querySelector('#' + id + '-hex');
    const wrap = root.querySelector('#' + id + '-wrap');
    if (!en || !c) return;
    const setSwatch = () => {
      try { wrap.style.background = c.value; } catch (e) {}
    };
    const setEnabled = () => {
      c.disabled = !en.checked;
      if (hex) hex.disabled = !en.checked;
      if (wrap) {
        wrap.style.opacity = en.checked ? '1' : '.4';
        wrap.style.pointerEvents = en.checked ? 'auto' : 'none';
      }
    };
    en.addEventListener('change', setEnabled);
    c.addEventListener('input', () => { if (hex) hex.value = c.value.replace('#', '').toUpperCase(); setSwatch(); });
    if (hex) {
      hex.addEventListener('input', () => {
        const val = hex.value.replace(/[^0-9A-Fa-f]/g, '').slice(0, 6).toUpperCase();
        hex.value = val;
        if (val.length === 6) { c.value = '#' + val; setSwatch(); }
      });
      hex.addEventListener('blur', () => {
        const val = hex.value.replace(/[^0-9A-Fa-f]/g, '').slice(0, 6);
        if (val.length === 6) { c.value = '#' + val.toUpperCase(); setSwatch(); }
        else { hex.value = c.value.replace('#', '').toUpperCase(); }
      });
      hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') hex.blur(); });
    }
    setEnabled();
    setSwatch();
  }

  function colorValue(root, id) {
    const en = root.querySelector('#' + id + '-en');
    const c = root.querySelector('#' + id);
    if (en && en.checked && c) return c.value;
    return '';
  }

  function setColorValue(root, id, hex) {
    const en = root.querySelector('#' + id + '-en');
    const c = root.querySelector('#' + id);
    const hexInput = root.querySelector('#' + id + '-hex');
    if (!en || !c) return;
    if (hex && /^#[0-9A-Fa-f]{6}$/.test(hex)) {
      en.checked = true;
      c.disabled = false;
      c.value = hex.toUpperCase();
      if (hexInput) { hexInput.disabled = false; hexInput.value = hex.replace('#', '').toUpperCase(); }
      const wrap = root.querySelector('#' + id + '-wrap');
      if (wrap) { wrap.style.opacity = '1'; wrap.style.pointerEvents = 'auto'; wrap.style.background = c.value; }
    } else {
      en.checked = false;
      c.disabled = true;
      if (hexInput) { hexInput.disabled = true; hexInput.value = ''; }
      const wrap = root.querySelector('#' + id + '-wrap');
      if (wrap) { wrap.style.opacity = '.4'; wrap.style.pointerEvents = 'none'; }
    }
  }

  function hideSegHtml(id, labelText) {
    return `<span class="seg" style="display:inline-flex;align-items:center;gap:6px;margin:0" data-seg="${id}">
      <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">${esc(labelText)}</span>
      <span class="seg-group" role="tablist" aria-label="${esc(labelText)}">
        <button type="button" class="seg-btn" data-val="">跟随</button>
        <button type="button" class="seg-btn" data-val="1">隐藏</button>
        <button type="button" class="seg-btn" data-val="0">显示</button>
      </span>
    </span>`;
  }

  function bindSeg(root, id, initial) {
    const host = root.querySelector('[data-seg="' + id + '"]');
    if (!host) return;
    const btns = host.querySelectorAll('.seg-btn');
    const setActive = (v) => btns.forEach((b) => b.classList.toggle('active', (b.dataset.val || '') === String(v == null ? '' : v)));
    setActive(initial);
    host._segGet = () => {
      let cur = '';
      btns.forEach((b) => { if (b.classList.contains('active')) cur = b.dataset.val || ''; });
      return cur;
    };
    btns.forEach((b) => {
      b.addEventListener('click', () => {
        const val = b.dataset.val || '';
        setActive(val);
        host.dispatchEvent(new CustomEvent('segchange', { detail: { value: val }, bubbles: true }));
      });
    });
  }

  function segValue(root, id) {
    const host = root.querySelector('[data-seg="' + id + '"]');
    if (!host || typeof host._segGet !== 'function') return '';
    return host._segGet();
  }

  function setSegValue(root, id, val) {
    const host = root.querySelector('[data-seg="' + id + '"]');
    if (!host) return;
    const btns = host.querySelectorAll('.seg-btn');
    btns.forEach((b) => b.classList.toggle('active', (b.dataset.val || '') === String(val == null ? '' : val)));
  }

  function createModal(title, bodyHtml, buttons) {
    return new Promise((resolve) => {
      const mask = document.createElement('div');
      mask.className = 'modal-mask show';
      mask.innerHTML = `
        <div class="modal modal-wide">
          <div class="modal-head"><h2>${esc(title)}</h2><button class="modal-close" data-close><svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg></button></div>
          <div class="modal-body">${bodyHtml}</div>
          <div class="modal-actions">${buttons.map((b, i) => `<button class="btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}" data-btn="${i}">${esc(b.label)}</button>`).join('')}</div>
        </div>`;
      document.body.appendChild(mask);
      const close = (val) => { mask.remove(); resolve(val); };
      mask.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(null)));
      mask.addEventListener('click', (e) => { if (e.target === mask) close(null); });
      mask.querySelectorAll('[data-btn]').forEach((b) => b.addEventListener('click', function () {
        const idx = parseInt(this.dataset.btn, 10);
        if (buttons[idx] && typeof buttons[idx].onClick === 'function') {
          const res = buttons[idx].onClick();
          if (res !== false) close(res);
        } else {
          close(idx);
        }
      }));
    });
  }

  function openLyricPicker(lines, options) {
    options = options || {};
    if (!lines || !lines.length) {
      if (typeof toast !== 'undefined') toast('没有可点选的歌词行，请确认 LRC 含时间戳', true);
      return Promise.reject(new Error('no_lines'));
    }
    const markers = (Array.isArray(options.markers) ? options.markers.slice() : []);
    const markerRanges = markers.map((m) => {
      const s = parseFloat(m.start_time || m.start || 0), e = parseFloat(m.end_time || m.end || 0);
      let sIdx = -1, eIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (sIdx < 0 && (i === lines.length - 1 ? true : lines[i + 1].t > s)) sIdx = i;
        if (lines[i].t >= e) { eIdx = i; break; }
        eIdx = i;
      }
      if (sIdx < 0) sIdx = 0;
      if (eIdx < sIdx) eIdx = sIdx;
      return { marker: m, sIdx, eIdx };
    });
    const isUsedIndex = (i) => markerRanges.some((r) => i >= r.sIdx && i <= r.eIdx);
    const markerAt = (i) => markerRanges.find((r) => i >= r.sIdx && i <= r.eIdx);

    let selStart = -1, selEnd = -1;
    if (markerRanges.length) { selStart = markerRanges[0].sIdx; selEnd = markerRanges[0].eIdx; }

    const bodyHtml = `
      <div class="lp-tip" id="lp-tip">第 1 步：点击<strong>开始句</strong>（灰色行 = 已有设置；可左键重新框选）</div>
      <div class="lp-list" id="lp-list"></div>
      <div class="lp-media" style="margin-top:10px">
        <div class="field" style="margin-bottom:8px"><label>图片链接（可选）</label><input id="lp-img" type="url" placeholder="https://..." style="width:100%"></div>
        <div class="field" style="margin-bottom:8px"><label>视频链接（可选，时长需等于高潮区间）</label><input id="lp-vid" type="url" placeholder="https://...mp4" style="width:100%"></div>
        <div class="hint" id="lp-vid-check"></div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:6px">
          ${colorFieldHtml('lp-spec', '该段频谱颜色')}
          ${colorFieldHtml('lp-lyric', '该段歌词颜色')}
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:10px">
          ${hideSegHtml('lp-hl', '歌词框')}
          ${hideSegHtml('lp-hi', '歌曲信息')}
          ${hideSegHtml('lp-hc', '控制按钮')}
        </div>
        <div class="field" style="margin-top:10px;max-width:220px"><label>视频延迟（秒，负=提前）</label><input id="lp-vdelay" type="number" step="0.1" value="0" placeholder="0" style="width:100%"></div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:10px">
          <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">该段歌词位置</span>
          <select id="lp-lyricpos" style="width:130px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
            <option value="">跟随全局</option>
            <option value="center">屏幕中间</option>
            <option value="bottom">屏幕下方</option>
            <option value="top">屏幕上方</option>
            <option value="left">屏幕左侧</option>
            <option value="right">屏幕右侧</option>
          </select>
          <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">距边缘(cm)</span>
          <input id="lp-lyricdist" type="number" min="1" max="20" step="1" placeholder="跟随全局" style="width:95px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
          <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">该段进度条</span>
          <select id="lp-progresspos" style="width:120px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
            <option value="">跟随全局</option>
            <option value="bottom">屏幕底部</option>
            <option value="top">屏幕顶部</option>
          </select>
        </div>
        <div class="hint">以上三项仅在该段的 F11 全屏沉浸模式下覆盖生效；留空 = 跟随全局。</div>
      </div>`;

    const p = createModal('点选高潮段', bodyHtml, [
      { label: '重新选择', onClick: () => { selStart = -1; selEnd = -1; refresh(); return false; } },
      { label: '确定添加', primary: true, onClick: () => {
        if (selStart < 0 || selEnd < 0 || selEnd <= selStart) {
          if (typeof toast !== 'undefined') toast('请先选择开始句和结束句', true);
          return false;
        }
        const start = lines[selStart].t;
        const end = lines[selEnd].t;
        const mask = document.querySelector('.modal-mask.show');
        const img = mask.querySelector('#lp-img').value.trim();
        const vid = mask.querySelector('#lp-vid').value.trim();
        if (!img && !vid) {
          if (typeof toast !== 'undefined') toast('请填写图片或视频链接', true);
          return false;
        }
        return {
          start, end,
          image: img,
          video: vid,
          spectrum_color: colorValue(mask, 'lp-spec'),
          lyric_color: colorValue(mask, 'lp-lyric'),
          hide_lyrics: segValue(mask, 'lp-hl'),
          hide_info: segValue(mask, 'lp-hi'),
          hide_controls: segValue(mask, 'lp-hc'),
          video_delay: parseFloat(mask.querySelector('#lp-vdelay').value) || 0,
          spectrum_mode: mask.querySelector('#lp-specmode') ? mask.querySelector('#lp-specmode').value : '',
          // F11 沉浸布局（空 / 0 = 跟随全局）
          lyric_pos: mask.querySelector('#lp-lyricpos') ? (mask.querySelector('#lp-lyricpos').value || '') : '',
          lyric_dist: parseInt(mask.querySelector('#lp-lyricdist') ? mask.querySelector('#lp-lyricdist').value : '', 10) || 0,
          progress_pos: mask.querySelector('#lp-progresspos') ? (mask.querySelector('#lp-progresspos').value || '') : ''
        };
      }}
    ]);

    const maskPromise = p.then((v) => v);

    // 绑定需要在 mask 插入 DOM 后执行
    setTimeout(() => {
      const mask = document.querySelector('.modal-mask.show');
      if (!mask) return;
      bindColorField(mask, 'lp-spec');
      bindColorField(mask, 'lp-lyric');
      bindSeg(mask, 'lp-hl', '');
      bindSeg(mask, 'lp-hi', '');
      bindSeg(mask, 'lp-hc', '');
      // 回填已有设置
      if (markerRanges.length) {
        const f = markerRanges[0].marker;
        if (f.image_url || f.image) mask.querySelector('#lp-img').value = f.image_url || f.image || '';
        if (f.video_url || f.video) mask.querySelector('#lp-vid').value = f.video_url || f.video || '';
        setColorValue(mask, 'lp-spec', f.spectrum_color || '');
        setColorValue(mask, 'lp-lyric', f.lyric_color || '');
        setSegValue(mask, 'lp-hl', f.hide_lyrics || '');
        setSegValue(mask, 'lp-hi', f.hide_info || '');
        setSegValue(mask, 'lp-hc', f.hide_controls || '');
        if (f.video_delay != null) mask.querySelector('#lp-vdelay').value = f.video_delay;
        // F11 布局回填（空 = 跟随全局）
        const _lp = mask.querySelector('#lp-lyricpos');
        if (_lp) _lp.value = f.lyric_pos || '';
        const _ld = mask.querySelector('#lp-lyricdist');
        if (_ld) _ld.value = (f.lyric_dist && Number(f.lyric_dist) > 0) ? String(f.lyric_dist) : '';
        const _pp = mask.querySelector('#lp-progresspos');
        if (_pp) _pp.value = f.progress_pos || '';
      }
      const list = mask.querySelector('#lp-list');
      const tip = mask.querySelector('#lp-tip');
      const okBtn = mask.querySelector('[data-btn="1"]');
      list.innerHTML = lines.map((l, i) => `
        <div class="lp-line ${isUsedIndex(i) ? 'lp-used' : ''}" data-i="${i}" title="${isUsedIndex(i) ? '该段已有高潮设置（可继续框选覆盖更新）' : '点击选择'}">
          <span class="lp-time">${fmtLyricTime(l.t)}</span>
          <span class="lp-text">${l.text ? esc(l.text) : '<i>（间奏 / 空行）</i>'}</span>
        </div>`).join('');

      function refresh() {
        list.querySelectorAll('.lp-line').forEach((el) => {
          const i = +el.dataset.i;
          el.classList.toggle('lp-start', i === selStart);
          el.classList.toggle('lp-end', i === selEnd);
          el.classList.toggle('lp-in', selStart >= 0 && selEnd > selStart && i > selStart && i < selEnd);
          el.classList.toggle('lp-selected', selStart >= 0 && selEnd > selStart && i >= selStart && i <= selEnd);
        });
        if (selStart < 0) {
          tip.innerHTML = '第 1 步：点击<strong>开始句</strong>';
          if (okBtn) okBtn.disabled = true;
        } else if (selEnd < 0) {
          tip.innerHTML = `第 2 步：点击<strong>结束句</strong>（开始：<strong>${fmtLyricTime(lines[selStart].t)}</strong> ${esc(lines[selStart].text || '（间奏）')}）`;
          if (okBtn) okBtn.disabled = true;
        } else {
          const dur = lines[selEnd].t - lines[selStart].t;
          const hit = markerAt(selStart);
          const overlapHit = hit && selEnd >= hit.sIdx && selStart <= hit.eIdx;
          tip.innerHTML = overlapHit
            ? `已选：<strong>${fmtLyricTime(lines[selStart].t)} → ${fmtLyricTime(lines[selEnd].t)}</strong>（时长 ${dur.toFixed(1)} 秒，<span style="color:#ff6b6b">该段已有高潮设置，保存会覆盖原设置</span>）。填好图/视频后点「确定添加」，或直接点击歌词重新选。`
            : `已选：<strong>${fmtLyricTime(lines[selStart].t)} → ${fmtLyricTime(lines[selEnd].t)}</strong>（时长 ${dur.toFixed(1)} 秒）。填好图片或视频后点「确定添加」，或直接点击歌词重新选。`;
          if (okBtn) okBtn.disabled = false;
        }
        const mark = list.querySelector(selEnd >= 0 ? '.lp-end' : '.lp-start');
        if (mark) mark.scrollIntoView({ block: 'nearest' });
      }

      list.addEventListener('click', (e) => {
        const el = e.target.closest('.lp-line');
        if (!el) return;
        const i = +el.dataset.i;
        if (selStart < 0 || (selStart >= 0 && selEnd >= 0)) {
          selStart = i; selEnd = -1;
        } else if (selEnd < 0) {
          if (i < selStart) { selEnd = selStart; selStart = i; }
          else { selEnd = i; }
        }
        refresh();
      });
      refresh();
    }, 0);

    return maskPromise;
  }

  function renderChorusRow(container, data, options) {
    options = options || {};
    const row = document.createElement('div');
    row.className = 'chorus-row';
    row.style.cssText = 'padding:12px;background:var(--bg-input);border-radius:10px;margin-bottom:10px;border:1px solid var(--line)';
    const idx = options.index || 0;
    row.innerHTML = `
      <div style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap">
        <div style="flex:1;min-width:120px"><label style="font-size:12px;color:var(--text-faint)">开始</label><input class="c-start" placeholder="秒/mm:ss" value="${data && data.start != null ? esc(String(data.start)) : ''}" style="width:100%"></div>
        <div style="flex:1;min-width:120px"><label style="font-size:12px;color:var(--text-faint)">结束</label><input class="c-end" placeholder="秒/mm:ss" value="${data && data.end != null ? esc(String(data.end)) : ''}" style="width:100%"></div>
        <div style="display:flex;align-items:flex-end;gap:6px">
          <button type="button" class="btn c-pick" style="font-size:12px;padding:6px 10px">从歌词选择</button>
          <button type="button" class="btn danger c-del" style="font-size:12px;padding:6px 10px">删除</button>
        </div>
      </div>
      <div style="margin-bottom:8px"><label style="font-size:12px;color:var(--text-faint)">图片 URL</label><input class="c-img" type="url" placeholder="https://..." value="${data && data.image ? esc(data.image) : ''}" style="width:100%"></div>
      <div style="margin-bottom:8px"><label style="font-size:12px;color:var(--text-faint)">视频 URL</label><input class="c-vid" type="url" placeholder="https://...mp4" value="${data && data.video ? esc(data.video) : ''}" style="width:100%"></div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px;align-items:center">
        ${colorFieldHtml('c-spec-' + idx, '频谱色')}
        ${colorFieldHtml('c-lyric-' + idx, '歌词色')}
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px">
        ${hideSegHtml('c-hl-' + idx, '歌词框')}
        ${hideSegHtml('c-hi-' + idx, '歌曲信息')}
        ${hideSegHtml('c-hc-' + idx, '控制按钮')}
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center">
        <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">频谱吸附</span>
        <select class="c-specmode" style="width:120px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
          <option value="">跟随全局</option>
          <option value="topbottom">上下</option>
          <option value="leftright">左右</option>
          <option value="all">四边</option>
        </select>
        <span style="font-size:12px;color:var(--text-faint);white-space:nowrap;margin-left:6px">视频延迟(s)</span>
        <input class="c-vdelay" type="number" step="0.1" value="${data && data.video_delay != null ? esc(String(data.video_delay)) : '0'}" style="width:80px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:8px">
        <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">歌词位置</span>
        <select class="c-lyricpos" style="width:120px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
          <option value="">跟随全局</option>
          <option value="center">屏幕中间</option>
          <option value="bottom">屏幕下方</option>
          <option value="top">屏幕上方</option>
          <option value="left">屏幕左侧</option>
          <option value="right">屏幕右侧</option>
        </select>
        <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">距边缘(cm)</span>
        <input class="c-lyricdist" type="number" min="1" max="20" step="1" placeholder="跟随全局" style="width:95px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
        <span style="font-size:12px;color:var(--text-faint);white-space:nowrap">进度条</span>
        <select class="c-progresspos" style="width:120px;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)">
          <option value="">跟随全局</option>
          <option value="bottom">屏幕底部</option>
          <option value="top">屏幕顶部</option>
        </select>
      </div>`;
    container.appendChild(row);
    bindColorField(row, 'c-spec-' + idx);
    bindColorField(row, 'c-lyric-' + idx);
    bindSeg(row, 'c-hl-' + idx, data ? (data.hide_lyrics ?? '') : '');
    bindSeg(row, 'c-hi-' + idx, data ? (data.hide_info ?? '') : '');
    bindSeg(row, 'c-hc-' + idx, data ? (data.hide_controls ?? '') : '');
    if (data && data.spectrum_mode != null) {
      const sel = row.querySelector('.c-specmode');
      if (sel) sel.value = data.spectrum_mode;
    }
    setColorValue(row, 'c-spec-' + idx, data && data.spectrum_color ? data.spectrum_color : '');
    setColorValue(row, 'c-lyric-' + idx, data && data.lyric_color ? data.lyric_color : '');
    // F11 沉浸布局回填（空 / 0 = 跟随全局）
    const lpSel = row.querySelector('.c-lyricpos');
    if (lpSel) lpSel.value = (data && data.lyric_pos) || '';
    const ldInp = row.querySelector('.c-lyricdist');
    if (ldInp) ldInp.value = (data && data.lyric_dist && Number(data.lyric_dist) > 0) ? String(data.lyric_dist) : '';
    const ppSel = row.querySelector('.c-progresspos');
    if (ppSel) ppSel.value = (data && data.progress_pos) || '';
    return row;
  }

  function readChorusRow(row) {
    const start = parseTime(row.querySelector('.c-start').value);
    const end = parseTime(row.querySelector('.c-end').value);
    const specInput = row.querySelector('input[type="color"][id^="c-spec-"]');
    const idxMatch = specInput ? specInput.id.match(/c-spec-(\d+)/) : null;
    const idx = idxMatch ? idxMatch[1] : '0';
    return {
      start,
      end,
      image: row.querySelector('.c-img').value.trim(),
      video: row.querySelector('.c-vid').value.trim(),
      spectrum_color: colorValue(row, 'c-spec-' + idx),
      lyric_color: colorValue(row, 'c-lyric-' + idx),
      hide_lyrics: segValue(row, 'c-hl-' + idx),
      hide_info: segValue(row, 'c-hi-' + idx),
      hide_controls: segValue(row, 'c-hc-' + idx),
      video_delay: parseFloat(row.querySelector('.c-vdelay').value) || 0,
      spectrum_mode: row.querySelector('.c-specmode').value || '',
      // F11 沉浸布局（空 / 0 = 跟随全局）
      lyric_pos: (row.querySelector('.c-lyricpos') || {}).value || '',
      lyric_dist: parseInt((row.querySelector('.c-lyricdist') || {}).value, 10) || 0,
      progress_pos: (row.querySelector('.c-progresspos') || {}).value || ''
    };
  }

  return {
    esc,
    fmtTime,
    fmtLyricTime,
    parseTime,
    parseLrcMeta,
    parseLrcLines,
    colorFieldHtml,
    bindColorField,
    colorValue,
    setColorValue,
    hideSegHtml,
    bindSeg,
    segValue,
    setSegValue,
    createModal,
    openLyricPicker,
    renderChorusRow,
    readChorusRow
  };
})();
