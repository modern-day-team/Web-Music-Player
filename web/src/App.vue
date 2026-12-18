<template>

  <div id="bg-layer"></div>
  <div id="bg-layer-2"></div><!-- 图片层双缓冲：交叉淡入（从 视频→图 / 图→默认 / 图→别的图 / 默认→图 等全部走这里） -->
  <video id="bg-video-main" muted loop playsinline preload="auto"></video>
  <video id="bg-video" muted playsinline preload="auto"></video>
  <div id="bg-overlay"></div>
  <canvas id="spectrum"></canvas>

  <!-- 左上角登录状态 -->
  <div id="auth-panel"></div>

  <!-- 右上角工具 -->
  <div id="tools">
    <button class="theme-toggle" data-theme-toggle title="切换主题" aria-label="切换主题">
      <svg class="icon-sun" viewBox="0 0 24 24"><path d="M12 7a5 5 0 100 10 5 5 0 000-10zm0-5v2m0 16v2M4.2 4.2l1.4 1.4m12.8 12.8l1.4 1.4M1 12h2m18 0h2M4.2 19.8l1.4-1.4m12.8-12.8l1.4-1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
      <svg class="icon-moon" viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/></svg>
    </button>
    <button class="icon-btn" id="icon-changelog" title="更新日志" aria-label="更新日志">
      <svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zm-1 7V3.5L18.5 9H13zM6 12h12v2H6v-2zm0 4h12v2H6v-2z"/></svg>
    </button>
    <button class="icon-btn" id="icon-settings" title="外观设置">
      <svg viewBox="0 0 24 24"><path d="M12 8a4 4 0 100 8 4 4 0 000-8zm9 4l-2-.4a7 7 0 00-.6-1.4l1.2-1.7-1.4-1.4-1.7 1.2a7 7 0 00-1.4-.6L14 5h-2l-.4 2a7 7 0 00-1.4.6L8.5 6.4 7.1 7.8l1.2 1.7a7 7 0 00-.6 1.4L5 13v2l2 .4a7 7 0 00.6 1.4L6.4 18.5l1.4 1.4 1.7-1.2a7 7 0 001.4.6L11 21h2l.4-2a7 7 0 001.4-.6l1.7 1.2 1.4-1.4-1.2-1.7a7 7 0 00.6-1.4L21 13z"/></svg>
    </button>
    <button class="icon-btn" id="icon-fullscreen" title="全屏" aria-label="全屏">
      <svg viewBox="0 0 24 24"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
    </button>
    <button class="icon-btn" id="icon-online-music" title="在线音乐">
      <svg viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z"/></svg>
    </button>
    <button class="icon-btn" id="icon-share" title="分享" aria-label="分享">
      <svg viewBox="0 0 24 24"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/></svg>
    </button>
    <a class="icon-btn icon-link" id="icon-mobile" href="#" title="手机版" @click.prevent="onMobileLink">
      <svg viewBox="0 0 24 24"><path d="M17 1H7a2 2 0 00-2 2v18a2 2 0 002 2h10a2 2 0 002-2V3a2 2 0 00-2-2zm0 18H7V5h10v14zM12 19a1 1 0 110-2 1 1 0 010 2z"/></svg>
    </a>
  </div>

  <!-- 主区域 -->
  <div id="app">
    <div id="now-playing">
      <img id="cover" src="" alt="">
      <div class="np-info">
        <div class="np-title" id="np-title">未在播放</div>
        <div class="np-artist" id="np-artist">选择一首歌曲开始</div>
      </div>
    </div>

    <!-- 歌词区块：
           - 非沉浸：卡片式，显示 上一句 / 当前 / 下一句（3 行，有动画）；
           - 沉浸：外容器固定高度 + 7 行（[-3,-2,-1,0,+1,+2,+3]），用密码锁式 translateY 平滑滚动切句。-->
    <div id="lyrics-box">
      <!-- F11 单行模式：歌词框上方出处小字（相邻两句间隔 > 15s 时显示，颜色随机） -->
      <div id="lyric-watermark" class="lyric-watermark" aria-hidden="true"></div>
      <!-- F11 单行模式：仅显示当前播放的一句歌词（上下左右定位时用） -->
      <div id="lyric-solo" class="lyric-solo"></div>
      <div id="lyrics-tape" class="lyrics-tape">
        <!-- 三行简洁布局（普通模式用） -->
        <div class="lyric-line lyric-prev" id="lyric-prev"></div>
        <div class="lyric-line lyric-cur"  id="lyric-cur"></div>
        <div class="lyric-line lyric-next" id="lyric-next"></div>
        <!-- 沉浸 9 行磁带：索引 -1(前置上缓冲) ~ 7(后置下缓冲)；
             窗口中央正好显示 data-idx=0..6 的 7 行（0=上上上 … 3=当前 … 6=下下下）。
             切句时整卷向上/下平移 46px，正好露出 data-idx=-1 或 7 的缓冲行，
             不会再出现"顶/底空白""先跳一下"的反直觉效果。-->
        <div class="lyric-line lyric-fs-buffer" data-idx="-1"></div>
        <div class="lyric-line lyric-fs" data-idx="0"></div>
        <div class="lyric-line lyric-fs" data-idx="1"></div>
        <div class="lyric-line lyric-fs" data-idx="2"></div>
        <div class="lyric-line lyric-fs lyric-cur-fs" data-idx="3"></div>
        <div class="lyric-line lyric-fs" data-idx="4"></div>
        <div class="lyric-line lyric-fs" data-idx="5"></div>
        <div class="lyric-line lyric-fs" data-idx="6"></div>
        <div class="lyric-line lyric-fs-buffer" data-idx="7"></div>
      </div>
    </div>

    <div id="controls">
      <div class="seek-row">
        <span class="time" id="cur">0:00</span>
        <input type="range" class="seek" id="seek" min="0" max="100" value="0" step="0.1">
        <span class="time" id="dur">0:00</span>
      </div>
      <!-- 进度条下方的状态提示（如：正在加载本地数据），避免用户以为卡住 -->
      <div class="load-hint" id="load-hint" aria-live="polite"></div>
      <div class="btns">
        <button class="round" id="btn-prev" title="上一首">
          <svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
        </button>
        <button class="round play" id="btn-play" title="播放/暂停">
          <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
        </button>
        <button class="round" id="btn-next" title="下一首">
          <svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>
        </button>
                <button class="round" id="btn-mode" title="列表循环">
          <svg viewBox="0 0 24 24" id="mode-icon"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>
        </button>
        <button class="round" id="btn-download" title="下载">
          <svg viewBox="0 0 24 24"><path d="M12 3v10.6l3.3-3.3 1.4 1.4L12 17.4 7.3 12.7l1.4-1.4L12 13.6V3zM5 19h14v2H5z"/></svg>
          <svg class="dl-ring" viewBox="0 0 44 44"><circle class="dl-ring-track" cx="22" cy="22" r="20" /><circle class="dl-ring-bar" cx="22" cy="22" r="20" /></svg>
        </button>
      </div>
      <div class="vol-row">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="#9aa3b2"><path d="M3 9v6h4l5 5V4L7 9zm13.5 3a4.5 4.5 0 00-2.5-4v8a4.5 4.5 0 002.5-4z"/></svg>
        <input type="range" id="vol" min="0" max="100" value="100">
      </div>
      <div class="limited-note" id="rate-info"></div>
    </div>

    <div id="playlist-wrap">
      <div id="playlist-head">
        <div class="pl-head-row">
          <select id="playlist-select"></select>
          <input type="text" id="search" placeholder="搜索歌曲 / 艺人">
        </div>
        <div class="pl-info" id="playlist-info"></div>
      </div>
      <div id="playlist"></div>
    </div>
  </div>

  <!-- 在线音乐搜索模态框 -->
  <div class="modal-mask" id="online-music-modal">
    <div class="modal">
      <div class="modal-head">
        <h2>
          <svg viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z"/></svg>
          在线音乐
        </h2>
        <button class="modal-close" id="online-music-close">
          <svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="om-mode-tabs" id="om-mode-tabs">
          <button type="button" class="om-mode-tab active" data-mode="search">搜索</button>
          <button type="button" class="om-mode-tab" data-mode="board">排行榜</button>
          <button type="button" class="om-mode-tab" data-mode="songlist">歌单</button>
        </div>
        <div class="om-tools">
          <button type="button" class="om-tool-btn" id="om-manage-saved">管理已保存在线歌单</button>
          <button type="button" class="om-tool-btn ghost" id="om-clear-imgcache">清空图片缓存</button>
        </div>
        <div class="om-search-bar" id="om-search-bar">
          <div class="om-tip-wrap">
            <input type="text" id="om-search-input" placeholder="搜索歌曲、歌手、专辑..." autocomplete="off">
            <div class="om-tip-dropdown" id="om-tip-dropdown"></div>
          </div>
          <button id="om-search-btn">搜索</button>
        </div>
        <div class="om-source-tabs" id="om-source-tabs">
          <button class="om-tab active" data-source="kw">酷我</button>
          <button class="om-tab" data-source="kg">酷狗</button>
          <button class="om-tab" data-source="tx">QQ</button>
          <button class="om-tab" data-source="wy">网易</button>
          <button class="om-tab" data-source="mg">咪咕</button>
          <button class="om-tab" data-source="qs">汽水</button>
        </div>
        <div class="om-boards" id="om-boards"></div>
        <button type="button" class="om-songlist-back" id="om-songlist-back" style="display:none">← 返回歌单列表</button>
        <div class="om-loading-wrap" id="om-loading">
          <div class="om-spinner"></div>
          <div class="om-loading-text">搜索中...</div>
        </div>
        <div class="om-results" id="om-results"></div>
        <div class="om-empty" id="om-empty">
          <svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 10-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1114 9.5 4.5 4.5 0 019.5 14z"/></svg>
          <div class="om-empty-text">没有找到相关歌曲</div>
        </div>
        <div class="om-pagination" id="om-pagination">
          <button class="om-page-btn" id="om-prev">上一页</button>
          <span class="om-page-info" id="om-page-info"></span>
          <button class="om-page-btn" id="om-next">下一页</button>
        </div>
      </div>
    </div>
  </div>

  <!-- 已保存在线歌单管理 -->
  <div class="modal-mask" id="om-manage-mask" style="display:none">
    <div class="modal modern-modal" id="om-manage-modal">
      <div class="modal-head">
        <h2>管理已保存在线歌单</h2>
        <button class="modal-close" id="om-manage-close">
          <svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="om-manage-bar">
          <span id="om-manage-count" class="om-manage-count"></span>
          <button type="button" class="om-tool-btn danger" id="om-manage-clear">清空全部</button>
        </div>
        <div class="om-manage-list" id="om-manage-list"></div>
      </div>
    </div>
  </div>

  <!-- 登录/注册模态框 -->
  <div class="modal-mask" id="auth-modal">
    <div class="modal modern-modal modern-modal-form">
      <div class="modal-head">
        <h2 class="modal-title-left" id="auth-title">登录</h2>
      </div>
      <div class="modal-body" id="auth-fields"></div>
      <div class="modal-actions">
        <button class="btn modal-btn-secondary" @click="closeAuth">取消</button>
        <button class="btn primary modal-btn-primary" id="auth-submit">登录</button>
      </div>
      <div class="switch-link"></div>
    </div>
  </div>

  <!-- 外观设置模态框（左右分栏布局） -->
  <div class="modal-mask" id="settings-modal">
    <div class="modal modern-modal settings-modal">
      <div class="settings-sidebar">
        <div class="settings-brand">
          <div class="settings-icon">
            <svg viewBox="0 0 24 24"><path d="M12 8a4 4 0 100 8 4 4 0 000-8zm9 4l-2-.4a7 7 0 00-.6-1.4l1.2-1.7-1.4-1.4-1.7 1.2a7 7 0 00-1.4-.6L14 5h-2l-.4 2a7 7 0 00-1.4.6L8.5 6.4 7.1 7.8l1.2 1.7a7 7 0 00-.6 1.4L5 11v2l2 .4a7 7 0 00.6 1.4L6.4 16.5l1.4 1.4 1.7-1.2a7 7 0 001.4.6L11 19h2l.4-2a7 7 0 001.4-.6l1.7 1.2 1.4-1.4-1.2-1.7a7 7 0 00.6-1.4L21 13z" fill="currentColor"/></svg>
          </div>
          <div class="settings-title">设置</div>
        </div>
        <nav class="settings-nav">
          <button class="nav-item active" data-tab="appearance">
            <svg viewBox="0 0 24 24"><path d="M12 3l4 8h-2v8h-4v-8H8l4-8z" fill="currentColor"/></svg>
            <span>外观</span>
          </button>
          <button class="nav-item" data-tab="lyric">
            <svg viewBox="0 0 24 24"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4zm0 5h7v2H4z" fill="currentColor"/></svg>
            <span>歌词</span>
          </button>
          <button class="nav-item" data-tab="spectrum">
            <svg viewBox="0 0 24 24"><path d="M3 17h2v4H3zm4-8h2v12H7zm4 4h2v8h-2zm4-6h2v14h-2zm4-2h2v16h-2zm4-4h2v20h-2z" fill="currentColor"/></svg>
            <span>频谱</span>
          </button>
          <button class="nav-item" data-tab="playback">
            <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>
            <span>播放与缓存</span>
          </button>
          <button class="nav-item" data-tab="account">
            <svg viewBox="0 0 24 24"><path d="M12 1a4 4 0 104 4 4 4 0 00-4-4zm0 8c-3.3 0-9 1.7-9 5v3h18v-3c0-3.3-5.7-5-9-5z" fill="currentColor"/></svg>
            <span>账户</span>
          </button>
          <button class="nav-item" data-tab="storage">
            <svg viewBox="0 0 24 24"><path d="M4 7h16v2H4zm0 4h16v2H4zm0 4h10v2H4zm0 4h7v2H4z" fill="currentColor"/></svg>
            <span>存储管理</span>
          </button>
        </nav>
      </div>
      <div class="settings-content">
        <div class="settings-content-head">
          <h2 class="settings-head-title" id="settings-head-title">外观</h2>
        </div>
        <div class="settings-panels">
          <!-- 外观 -->
          <div class="settings-panel active" data-panel="appearance">
            <div class="field">
              <label>页面主色</label>
              <input type="color" id="set-color" value="#6c5ce7">
            </div>
            <div class="field">
              <label>全屏按钮 <span style="color:var(--text-faint);font-weight:400">（桌面端右上角图标，点击进入 / 退出全屏）</span></label>
              <div id="set-fullscreen-btn" class="segmented">
                <button data-v="1" class="active">开启</button>
                <button data-v="0">关闭</button>
              </div>
              <div class="hint" style="margin-top:6px">默认开启；关闭后隐藏桌面端全屏图标。</div>
            </div>
          </div>
          <!-- 歌词 -->
          <div class="settings-panel" data-panel="lyric">
            <div class="field">
              <label>已播放歌词颜色（留空则跟随管理员默认）</label>
              <input type="color" id="set-lyric-color" value="">
            </div>
            <div class="field">
              <label>居中额度提示（开始播放时显示今日还剩）</label>
              <div id="set-rate-tip" class="segmented">
                <button data-v="" class="active">跟随管理员全局</button>
                <button data-v="0">始终显示</button>
                <button data-v="1">始终隐藏</button>
              </div>
              <div class="hint" style="margin-top:6px">管理员账号下永远不显示，不受此选项影响。</div>
            </div>
            <div class="field">
              <label>实验性功能：逐字歌词（卡拉OK式逐字高亮）</label>
              <div id="set-word-lyric" class="segmented">
                <button data-v="0" class="active">关闭</button>
                <button data-v="1">开启</button>
              </div>
              <div class="hint" style="margin-top:6px">优先使用歌词接口返回的 lxlyric 逐字数据；网易云源自动向 vkeys API 补拉 yrc，QQ 源补拉 QRC；都没有时按前后句时间差平均切分到每个字。翻译歌词显示在主歌词下方小字中。</div>
            </div>
            <div class="field">
              <label>全屏 F11 逐字动画 <span style="color:var(--text-faint);font-weight:400">（仅全屏模式生效）</span></label>
              <div id="wl-anim-lock-tip" class="wl-lock-tip" style="display:none">
                管理员已锁定动画设置，当前使用管理员指定的效果。
              </div>
              <div class="wl-anim-grid">
                <div class="wl-anim-item">
                  <span class="wl-anim-label">入场动画</span>
                  <select id="set-wl-in" class="modern-select">
                    <option value="none">无（直接显示）</option>
                    <option value="pop">弹跳放大</option>
                    <option value="bounce">落体回弹</option>
                    <option value="up">自下而上</option>
                    <option value="down">自上而下</option>
                    <option value="left">自左滑入</option>
                    <option value="right">自右滑入</option>
                    <option value="blur">模糊聚焦</option>
                    <option value="flip">翻转登场</option>
                    <option value="spin">旋转入场</option>
                    <option value="zoom">缩放拉近</option>
                    <option value="drop">坠落砸下</option>
                    <option value="type">打字机</option>
                    <option value="wipe">向上揭开</option>
                    <option value="glide">斜切掠过</option>
                  </select>
                </div>
                <div class="wl-anim-item">
                  <span class="wl-anim-label">循环动画</span>
                  <select id="set-wl-loop" class="modern-select">
                    <option value="none">无</option>
                    <option value="breathe">呼吸</option>
                    <option value="pulse">脉动发光</option>
                    <option value="heartbeat">心跳</option>
                    <option value="float">漂浮</option>
                    <option value="shake">抖动</option>
                    <option value="swing">摇摆</option>
                    <option value="blink">闪烁</option>
                    <option value="glow">霓虹呼吸</option>
                  </select>
                </div>
              </div>
              <div class="hint" id="set-wl-anim-hint" style="margin-top:6px">入场动画在该字开始唱时触发一次，循环动画在该字演唱期间持续。两者可自由组合。</div>
            </div>
            <div class="field">
              <label>逐字浮现提前量 <span style="color:var(--text-faint);font-weight:400">（0.1-3.0 秒）</span></label>
              <div class="seg-row">
                <input type="range" id="set-wl-delay" min="0.1" max="3" step="0.1" value="0.3">
                <span class="val" id="set-wl-delay-val">0.3s</span>
              </div>
              <div class="hint" id="set-wl-delay-hint" style="margin-top:6px">启用了入场动画时，还没唱到的字会隐藏，等到该它出场才浮现。这里设置「提前多少秒现身」：调大可以让眼睛更早跟上歌词，调到最小 0.1s 则几乎开口那一刻才出现。</div>
            </div>
            <div class="field">
              <label>全屏逐字填充方式</label>
              <div id="set-wl-fill" class="segmented">
                <button data-v="scan" class="active">逐字扫描（卡拉OK）</button>
                <button data-v="opacity">整字淡入</button>
              </div>
              <div class="hint" style="margin-top:6px">逐字扫描：当前字内按时间从左到右填色，与剪映卡拉OK字幕一致。整字淡入为旧版表现，老旧浏览器会自动回退到此模式。</div>
            </div>
          </div>
          <!-- 频谱 -->
          <div class="settings-panel" data-panel="spectrum">
            <div class="field">
              <label>频谱段数（16-256，偶数）</label>
              <div class="seg-row">
                <input type="range" id="set-seg" min="16" max="256" step="2" value="64">
                <span class="val" id="set-seg-val">64</span>
              </div>
            </div>
            <div class="field">
              <label>频谱样式</label>
              <div id="set-spectrum-style" class="segmented">
                <button data-v="bar" class="active">柱状光束</button>
                <button data-v="line">曲线流光</button>
              </div>
              <div class="hint" style="margin-top:6px">曲线流光：类 lx-music 桌面的平滑彩色波形线。</div>
            </div>
            <div class="field" id="set-spectrum-enabled-field">
              <label>频谱渲染</label>
              <div id="set-spectrum-enabled" class="segmented">
                <button data-v="1" class="active">开启</button>
                <button data-v="0">关闭</button>
              </div>
              <div class="hint" id="set-spectrum-enabled-hint" style="margin-top:6px">仅电脑端可开关；手机端已自动禁用以节省性能。</div>
            </div>
          </div>
          <!-- 播放与缓存 -->
          <div class="settings-panel" data-panel="playback">
            <div class="field">
              <label>视频加载 <span style="color:var(--text-faint);font-weight:400">（网络较差时可关闭）</span></label>
              <div id="set-no-video" class="segmented">
                <button data-v="" class="active">跟随管理员全局</button>
                <button data-v="0">正常加载</button>
                <button data-v="1">不加载视频</button>
              </div>
              <div class="hint" style="margin-top:6px">关闭视频后，背景视频和高潮段视频都不会加载，仅显示图片背景。</div>
            </div>
            <div class="field">
              <label>缓冲模式 <span style="color:var(--text-faint);font-weight:400">（弱网分片更流畅）</span></label>
              <div id="set-buffer-mode" class="segmented">
                <button data-v="normal" class="active">普通模式</button>
                <button data-v="weak">弱网模式</button>
              </div>
              <div id="buf-chunk-wrap" style="margin-top:10px">
                <label style="font-size:13px">弱网分片大小</label>
                <div class="buf-chunk-row">
                  <select id="set-buffer-chunk" class="modern-select">
                    <option value="auto">自动（测速选择）</option>
                    <option value="1048576">1MB</option>
                    <option value="524288">512KB</option>
                    <option value="262144">256KB</option>
                    <option value="131072">128KB</option>
                  </select>
                  <button type="button" class="btn modal-btn-secondary" id="set-buffer-probe">测试并选择</button>
                </div>
              </div>
            </div>
            <div class="field">
              <label>本地缓存 <span style="color:var(--text-faint);font-weight:400">（加密缓存，秒开播放）</span></label>
              <div id="set-cache-local" class="segmented">
                <button data-v="" class="active">跟随管理员全局</button>
                <button data-v="1">开启</button>
                <button data-v="0">关闭</button>
              </div>
              <div class="hint" style="margin-top:6px">加密数据缓存到 IndexedDB，全程不生成可双击的音频文件。</div>
            </div>
            <div class="field">
              <label>智能预解码 <span style="color:var(--text-faint);font-weight:400">（切歌更快，占内存）</span></label>
              <div id="set-pre-decode" class="segmented">
                <button data-v="1" class="active">开启</button>
                <button data-v="0">关闭</button>
              </div>
              <div class="hint" style="margin-top:6px">开启后会在浏览器空闲时把「下一首」和「刚听过的歌」提前解密并解码常驻内存，重播与切换几乎零等待；代价是每首约几十 MB 内存（最多保留 3 首，超出自动淘汰）。内存较小的设备建议关闭。</div>
            </div>
            <div class="field">
              <label>在线音质 <span style="color:var(--text-faint);font-weight:400">（无对应音质自动降级，播放失败自动降音质重试）</span></label>
              <div id="set-online-quality" class="segmented">
                <button data-v="128k">128K</button>
                <button data-v="320k" class="active">320K</button>
                <button data-v="flac">FLAC</button>
                <button data-v="highest">最高音质</button>
              </div>
              <div class="hint" style="margin-top:6px">仅对在线歌曲（搜索 / 排行榜）生效；优先使用所选档位，缺失时自动选最低可用档位。</div>
            </div>
            <div class="field">
              <label>在线歌曲缓存 <span style="color:var(--text-faint);font-weight:400">（开启后把在线歌曲下载到本地，下次同歌直接本地播放，免 API 直链）</span></label>
              <div id="set-online-cache" class="segmented">
                <button data-v="1">开启</button>
                <button data-v="0" class="active">关闭</button>
              </div>
              <div class="hint" style="margin-top:6px">注意：选择最高音质或 FLAC 音质时，缓存会占用更多本地空间，请谨慎开启。缓存可在「存储管理」中按模块清除。</div>
            </div>
          </div>
          <!-- 账户 -->
          <div class="settings-panel" data-panel="account">
            <div class="field">
              <label>今日额度 <span style="color:var(--text-faint);font-weight:400">（播放一次 = 消耗一次）</span></label>
              <div id="set-rate-now" style="font-size:20px;font-weight:600;font-variant-numeric:tabular-nums">
                <span class="accent" id="set-rate-rem">—</span>
                <span style="opacity:0.7">/</span>
                <span id="set-rate-cap">—</span>
                <span style="font-size:13px;font-weight:400;color:var(--text-dim);opacity:0.85;margin-left:6px">次</span>
                <span id="set-rate-badge" style="margin-left:10px;font-size:12px;padding:3px 8px;border-radius:999px;background:var(--accent-soft);color:var(--accent);display:none">管理员·无限制</span>
              </div>
            </div>
            <div class="field">
              <label>听歌时长</label>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                <div style="padding:12px;border-radius:10px;background:var(--bg-input);text-align:center">
                  <div style="font-size:11px;color:var(--text-faint);margin-bottom:4px">今日听歌</div>
                  <div style="font-size:18px;font-weight:600" id="set-listen-today">—</div>
                </div>
                <div style="padding:12px;border-radius:10px;background:var(--bg-input);text-align:center">
                  <div style="font-size:11px;color:var(--text-faint);margin-bottom:4px">累计听歌</div>
                  <div style="font-size:18px;font-weight:600" id="set-listen-total">—</div>
                </div>
              </div>
            </div>
          </div>
          <!-- 存储管理 -->
          <div class="settings-panel" data-panel="storage">
            <div class="field">
              <label>本地存储管理 <span style="color:var(--text-faint);font-weight:400">（按模块清理，释放本地空间）</span></label>
              <div class="hint" style="margin-bottom:10px">音频、视频、封面等缓存会占用本地存储；可按模块单独清除，或一键清空全部。清除后相关功能会重新从网络加载。</div>
              <div id="storage-manage-root"></div>
            </div>
          </div>
        </div>
        <div class="settings-actions">
          <button class="btn modal-btn-secondary" id="set-close">关闭</button>
          <button class="btn primary modal-btn-primary" id="set-save">保存</button>
        </div>
      </div>
    </div>
  </div>

  <!-- 更新日志模态框：游客/登录用户均可查看，内容来自管理员后台维护 -->
  <div class="modal-mask" id="changelog-modal">
    <div class="modal modern-modal-form changelog-modal">
      <div class="modal-head">
        <h2 class="modal-title-left">
          <svg viewBox="0 0 24 24" style="width:17px;height:17px;fill:var(--accent);vertical-align:-2px;margin-right:7px"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zm-1 7V3.5L18.5 9H13zM6 12h12v2H6v-2zm0 4h12v2H6v-2z"/></svg>更新日志
        </h2>
        <button class="modal-close" id="cl-close" title="关闭">
          <svg viewBox="0 0 24 24"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
        </button>
      </div>
      <div class="modal-body">
        <div id="cl-list" class="cl-list"></div>
      </div>
    </div>
  </div>

  <!-- 更新公告：管理员发布后，用户下次打开自动弹出「最新一条」；点"我已知晓"在本地记录已读，之后不再弹出 -->
  <div class="modal-mask" id="announcement-modal">
    <div class="modal modern-modal-form changelog-modal announcement-modal">
      <div class="modal-head">
        <h2 class="modal-title-left">
          <svg viewBox="0 0 24 24" style="width:17px;height:17px;fill:var(--accent);vertical-align:-2px;margin-right:7px"><path d="M12 2a7 7 0 00-7 7v4l-2 3v1h18v-1l-2-3V9a7 7 0 00-7-7zm0 20a3 3 0 002.8-2H9.2A3 3 0 0012 22z"/></svg>更新公告
        </h2>
      </div>
      <div class="modal-body">
        <div id="ann-content" class="cl-list" style="max-height:min(50vh,460px)"></div>
      </div>
      <div class="modal-foot">
        <button class="modal-btn-primary" id="ann-confirm">我已知晓</button>
      </div>
    </div>
  </div>

  <div id="toast"></div>

  <!-- 头像被管理员清除：用户下次登录弹窗提示 -->
  <div class="modal-mask" id="avatar-cleared-modal">
    <div class="modal modern-modal-form">
      <div class="modal-head">
        <h2 class="modal-title-left">
          <svg viewBox="0 0 24 24" style="width:17px;height:17px;fill:var(--accent);vertical-align:-2px;margin-right:7px"><path d="M12 2a7 7 0 00-7 7v4l-2 3v1h18v-1l-2-3V9a7 7 0 00-7-7zm0 20a3 3 0 002.8-2H9.2A3 3 0 0012 22z"/></svg>头像已重置
        </h2>
      </div>
      <div class="modal-body">
        <div class="cl-item-line">您的头像已被管理员清除，请重新设置您喜欢的头像。</div>
      </div>
      <div class="modal-foot">
        <button class="modal-btn-primary" id="avatar-cleared-confirm">我知道了</button>
      </div>
    </div>
  </div>

  <!-- F11 沉浸模式中部控制条：上一首 / 播放暂停 / 下一首（不影响顶部信息与底部进度条） -->
  <div id="fs-controls" aria-hidden="true">
    <button type="button" id="fs-prev" title="上一首"></button>
    <button type="button" id="fs-toggle" title="播放 / 暂停"></button>
    <button type="button" id="fs-next" title="下一首"></button>
  </div>

  <!-- F11 沉浸模式底部迷你进度条：紧贴屏幕底部（B站TV端风格），
       轨道上方倒三角随当前歌词颜色变化；三角上方显示 当前时间 / 总时长 -->
  <div id="fs-seekbar" aria-hidden="true">
    <div class="bar">
      <div class="fill" id="fs-fill"></div>
      <div class="arrow-wrap" id="fs-arrow">
        <div class="time" id="fs-time">0:00 / 0:00</div>
        <div class="arrow" id="fs-arrow-tri"></div>
      </div>
    </div>
    <!-- F11 迷你进度条上的状态提示（如：正在加载本地数据） -->
    <div class="load-hint" id="fs-load-hint" aria-live="polite"></div>
  </div>

  <!-- 播放开始时居中显示：今日额度剩余 XXX/总 （半透明方框，用户端或管理员全局可关，管理员不显示）-->
  <div id="rate-tip" class="rate-tip" aria-hidden="true">
    <div class="rate-tip-line-1">今日还剩</div>
    <div class="rate-tip-line-2">
      <span id="rate-tip-used" class="used">0</span>
      <span class="sep">/</span>
      <span id="rate-tip-cap" class="cap">500</span>
      <span class="unit">次</span>
    </div>
  </div>


</template>

<script setup lang="ts">
// 原站行为由 public/assets/js 下的原版脚本接管（路线 3：混合渐进迁移）。
// 本组件只负责渲染与原版逐字一致的 DOM，并把模板里两个内联事件转发给原版全局函数。
function closeAuth() {
  const fn = (window as any).closeAuth;
  if (typeof fn === 'function') fn();
  else {
    const m = document.getElementById('auth-modal');
    if (m) m.classList.remove('show');
  }
}

function onMobileLink() {
  // 移动版页面（mobile.php）不在本次范围内：保持桌面版渲染，不跳转。
  try {
    localStorage.setItem('mp_force_desktop', '1');
  } catch (e) {}
}
</script>