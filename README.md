# MusicWeb — 音乐播放器（Go + Vue 3 外壳，无 PHP）

原 `音乐类/music-html`（PHP + 原生 JS）的迁移版：**不用 PHP**，页面 DOM / 样式 / 交互与原版一致，后端是 Go + Gin，前端是 Vue 3 + TypeScript + Vite 的薄壳。

> 当前状态：本机可完整跑通（曲库 / 播放 / 歌词 / 频谱 / 歌单 / 登录 / 通知 / 听歌时长 / 在线搜索）。**尚未部署到服务器**。

---

## 1. 架构（混合渐进迁移）

原版的行为逻辑几乎全部在 15 个 `assets/js/*.js` 里（约 610 KB），逐行重写风险太高。所以走「原样接入 → 逐步替换」的路线：

- **DOM 原样**：`web/src/App.vue` 的模板 = 原 `index.php` 的 `<body>` 逐字搬入（135 个 id 原样保留，0 个 `{{`）。
- **CSS 原样**：`web/src/styles/orig-style.css` / `orig-storage-manage.css` / `orig-inline.css` 逐字拷贝原 `style.css` 与 body 内联 `<style>`；顺序与原页面一致。
- **行为原样**：`web/public/assets/js/` 下 14 个原版脚本，由 `web/src/legacy/loadLegacy.ts` 在 Vue 挂载**之后**按原 `index.php:960-973` 的顺序，用 **classic `<script>`**（非 ES module）注入 —— 原版脚本顶层用 `const $ / API / State` 等全局词法声明，只有 classic 脚本共享同一全局词法环境。
- **Vue 只是壳**：`web/src/main.ts` 挂载 `#root` → `installInlineGlue()`（复刻 index.php 末尾的内联脚本：主题切换 / 遮罩点击关闭 / 段数滑块）→ `loadLegacyScripts()`。
- **API 全部 Go**：原版 JS 仍请求相对路径 `api/*.php` → Go 在 `/api` 下注册了同名兼容端点（`server/legacy_*.go`，共 28 个 `*.php`），语义按原 PHP 源码逐条对齐（错误码、文案、字段名、状态码）。

目录：

```
音乐类/music-web/
├── server/                       # Go 后端（module: musicweb，package main）
│   ├── main.go                   # 路由 / 静态托管 / 启动
│   ├── store.go, models.go       # Store 接口 + MySQLStore + DemoStore（3 首内置合成曲 MP3）
│   ├── handlers.go, online.go    # 新版 REST API + 在线音乐（网易云）
│   ├── admin.go, admin_store.go  # /api/admin/* 管理 API
│   ├── legacy_routes.go          # 28 个 /api/*.php 兼容端点注册
│   ├── legacy_state.go           # 会话 / CSRF / 用户 / 配额 / 密码哈希
│   ├── legacy_user.go            # auth / profile / avatar / sso / playlist
│   ├── legacy_social.go          # notification / listen_session / listen_time
│   ├── legacy_song.go, legacy_stream.go, legacy_media.go, legacy_online.go, legacy_db.go
│   └── demo-assets/demo-1..3.mp3 # Demo 曲目（go:embed）
├── web/
│   ├── src/App.vue               # 原 index.php <body> 逐字搬入（多根片段）
│   ├── src/Admin.vue             # /admin 管理页（Vue）
│   ├── src/main.ts               # 入口：样式 + 挂载 + 加载 legacy 脚本
│   ├── src/legacy/loadLegacy.ts  # 按序注入 14 个原版 JS + 5 个全局令牌
│   ├── src/legacy/glue.ts        # index.php 内联脚本复刻
│   ├── src/styles/orig-*.css     # 原版 CSS（逐字）
│   ├── public/assets/js/*.js     # 14 个原版 JS（+ chorus-picker.js 已拷未加载）
│   └── dist/                     # 构建产物（index.html + index-*.js/css）
├── start.ps1                     # 一键启动（build web + build server + run）
└── README.md
```

> `web/src/` 下还留着早期纯 Vue 重写的 `store.ts / lib/* / components/SpectrumBar.vue / style.css`（未被 `main.ts` 引用，是上一版方案的遗留，可删）。

---

## 2. 快速开始

```powershell
cd 音乐类\music-web
.\start.ps1                                  # Demo 模式（无需 MySQL）
.\start.ps1 -AdminPass "s3cret"              # 同时开启 /admin 管理后台
.\start.ps1 -Dsn "user:pass@tcp(127.0.0.1:3306)/music?charset=utf8mb4&parseTime=true&loc=Local"
```

打开 <http://127.0.0.1:8787/>。Demo 模式内置 3 首合成曲（`夏夜航线` / `潮汐来信` / `慢速星球`，各 48s，带 LRC + YRC 逐字歌词，第一首 16–32s 为高潮段）。

手动分开跑：

```powershell
cd web; npm install; npm run build          # 产出 web/dist
cd ..\server
$env:Path = "D:\Go\bin;$env:Path"
go build -o musicweb.exe .
$env:MUSIC_ADMIN_PASSWORD = "s3cret"
.\musicweb.exe                              # http://127.0.0.1:8787
```

### 环境变量

| 变量 | 默认 | 含义 |
|---|---|---|
| `MUSIC_ADDR` | `:8787` | 监听地址 |
| `MUSIC_DB_DSN` | 空 | 空 → Demo 模式；非空 → MySQL（原 `db.sql` 结构） |
| `MUSIC_MEDIA_ROOT` | `../../music-html/uploads` | 音频 / 封面等媒体根目录（也挂到 `/uploads`） |
| `MUSIC_WEB_DIST` | `../web/dist` | 前端构建产物目录 |
| `MUSIC_ADMIN_USER` / `MUSIC_ADMIN_PASSWORD` | `admin` / 空 | `/api/admin/*` + `/admin` 的登录凭据（空 → admin API 关闭） |
| `MUSIC_SECRET` | 随机 | 流 token 的 HMAC 密钥（随机时重启失效） |

### 管理后台

<http://127.0.0.1:8787/admin>（`Admin.vue`，走 `/api/admin/*`：login / me / songs / settings / chorus CRUD）。

---

## 3. API 一览

### 3.1 原版兼容层：`/api/*.php`（旧前端直接调用）

| 分组 | 端点 |
|---|---|
| 引导 / 配置 | `csrf_token.php` `settings.php` `changelog.php` `uuid.php` `bing_wallpaper.php` `img_proxy.php` |
| 歌曲 / 歌词 | `song.php` `lrc.php` `yrc.php` `chorus.php` `play.php` |
| 加密流 / 下载 / 视频 | `stream_token.php` `stream_get.php` `stream.php` `video_token.php` `video.php` `download_token.php` `download.php` |
| 账户 | `auth.php` `profile.php` `avatar.php` `sso.php` |
| 歌单 | `playlist.php` |
| 通知 / 听歌时长 | `notification.php` `listen_session.php` `listen_time.php` |
| 在线音源 | `online_music.php` |

行为细节（节选）：

- **会话 / CSRF**：cookie `mp_session`（HttpOnly，30 天）；`X-CSRF-Token` 头或 JSON 的 `csrf`。`csrfCheck(c, false)`（login / register，与 PHP `csrf_check('login-register')` 同口径）缺 token 放行；`strict` 缺 → 403 `csrf_missing`，错 → 403 `csrf_invalid`。
- **加密流**：`stream_token.php` → 48 字符 token（IP 绑定，普通 30s / >10MiB 600s）；`stream_get.php?tin` 用 `key=SHA-256(token+"|stream")`、`nonce=SHA-256(token+"|iv")[:12]` 的 AES-256-CTR 逐块 XOR，支持 `Range`（206 + Content-Range）。原前端 `stream.js` 三路线（IndexedDB 解密 / MSE / 整文件）可以直接工作。
- **`settings.php`**：返回 `{ok, settings, user, rate, listen_time, csrf_token}`（原文件 0 字节，是老前端唯一的配置入口）。
- **`playlist.php`**：`list / detail / create / delete / add_song / remove_song / share_view` …；`detail` 认 `playlist_id`（也认 `id`），返回 `{playlist, songs}` 完整歌曲对象；默认歌单（id=1，「默认歌单」）懒创建，`detail` 也可直接取到。
- **`notification.php`**：`list / unread_count / read / send / admin_list`，`is_read` 输出 **0/1**（JS 真值）。
- **`listen_session.php`**：`register / heartbeat / release / status`，TTL 90s，`skipped` / `active_client` / `write_ok` 齐全。
- **`listen_time.php`**：`submit / mine / admin_list`；**page_token 校验已放宽**：Go SPA 里 `__MP_PAGE_TOKEN__` 是空串，故「缺 page_token 放行，给了但不匹配才 403 `invalid_page_token`」（见 §5 已知偏差）。
- **`online_music.php`**：`search / song_url / lyric / boards / …`；目前**只稳定实现网易云**，其余音源按「尽力而为」返回结构化错误，前端沿用原版逐源降级。
- **`sso.php`**：未接入授权中心 → 302 回 `/?sso_error=disabled`。
- **`img_proxy.php`**：域名白名单 + 拒私网，≤10MiB，失败返回 1×1 PNG。
- 静态：`/uploads` 直接映射 `MUSIC_MEDIA_ROOT`；`/assets` → `web/dist/assets`；其他非 `/api` 路径回退 `index.html`（SPA）。

### 3.2 新版 REST（备用）

`/api/health` `/api/songs` `/api/songs/:id` `/api/songs/:id/lyric` `/api/songs/:id/chorus` `/api/stream/:id` `/api/settings` `/api/playlists` `/api/online/search|stream|lyric`；管理后台 `/api/admin/login|me|songs|settings|chorus`。

---

## 4. 关键实现说明 / 已知偏差

- **`/uploads` 静态目录**：已注册 `r.Static("/uploads", cfg.MediaRoot)`，头像上传落到 `MUSIC_MEDIA_ROOT/avatars/`。
- **`hidden` / `allow_download`**：原 `db.sql` 的 `songs` 表顶层没有这两列（生产库由 `db_heal.php` 补），Go 查询直接 select 并 `COALESCE(...,0/1)` —— 请使用 healed 后的库结构（或手动 `ALTER TABLE songs ADD …`）。
- **`listen_time.php` 的 page_token** 放宽（见 §3.1）—— 与 PHP 原文的 `no_page_token` 校验不同，是本迁移有意为之。
- **`share_view`**：`shareUUIDs` 内存表命中才返回（当前没有生成 share_uuid 的入口）；未命中 → 404 `歌单不存在！`。
- **内存态**：Demo 模式下 users / sessions / playlists / notifications / listen 时间都在内存；配 `MUSIC_DB_DSN` 时 users 走 `legacy_db.go` 的 MySQL 持久化。
- **Demo 音频**：`store.go` 用 `go:embed demo-assets/*.mp3` 内嵌（LAME 128k，769 KB/首）；旧 WAV 合成保留为兜底。48s 合成曲（Am-F-C-G）由原 `buildDemoWAV` 重放生成。
- **移动端 `mobile.php` 不在范围内**：移动 UA 只写 `mp_force_desktop`，不跳转；`sw-audio.js` 未注册（`stream.js` 走主线程 MSE 解密，不依赖 SW）。
- **原版脚本未改**：`web/public/assets/js/` 下 14 个 JS 是原版逐字节拷贝（约束）。

---

## 5. 验证记录（本机）

- `go vet ./...` / `go build` 通过（`musicweb.exe`）。
- 接口冒烟（curl 级）：`/api/health` 200；`/api/settings.php` / `csrf_token.php` / `song.php` / `playlist.php?action=detail&playlist_id=1`（3 首）200；注册 → `csrf_token` → `play.php` 200；加密流 `stream_token` → `stream_get` 206 `Content-Range: bytes 0-1023/769087`；`download_token` → `download?tk=` 206；`notification` 登录后 `send`/`list` 200 且 `is_read` 为 0/1；`listen_session` register/status/heartbeat 200；`listen_time` submit → mine 3 分钟 200。
- 浏览器（CDP 无头 Chrome）端到端：页面 `State.songs` = 3，DOM 3 条 track（`夏夜航线`），点击播放后 `audioPaused=false`、`readyState=4`、`currentTime` 推进、歌词逐句高亮、`spectrumDrawn=true`、`NETFAILS=[]`；`/admin` 可登录。
- 上一版（纯 Vue 重写）的验证脚本、临时产物已清理。

---

## 6. 已知限制 / 下一步

- 在线音源仅网易云可靠；QQ / 酷狗 / 酷我 / 咪咕 / 汽水 的私有签名未复刻（按约定「尽力而为」）。
- `listen_time` page_token 校验放宽（见上）；如需严格对齐，可在 `loadLegacy.ts` 里先 fetch 一个 page_token 接口回填 `window.__MP_PAGE_TOKEN__`。
- `sso.php` 未接实现（302 `sso_error=disabled`）。
- `web/src/` 遗留的纯 Vue 重写文件可删除（无引用）。
- 尚未部署服务器（用户明确要求暂不部署）。
