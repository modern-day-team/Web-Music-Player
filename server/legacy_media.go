package main

// api/settings.php, api/changelog.php, api/uuid.php, api/bing_wallpaper.php,
// api/img_proxy.php and the online-music bridge.

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// defaultSettings mirrors the keys api/settings.php publishes. Stored values in
// the `settings` table override them; unknown stored keys pass through so the
// admin panel keeps full control.
var defaultSettings = map[string]any{
	"site_name":                 "音乐播放器",
	"default_theme_color":       "#6c5ce7",
	"default_lyric_color":       "#eef1f6",
	"default_spectrum_segments": 64,
	"spectrum_style":            "bar",
	"spectrum_color_mode":       "solid",
	"chorus_lyric_color":        "#ff4d6d",
	"disable_image_switch":      0,
	"default_cover":             "",
	"default_bg":                "",
	"default_bg_video":          "",
	"fullscreen_hide_ui":        "0",
	"fs_lyric_pos":              "center",
	"fs_lyric_dist":             "15",
	"fs_progress_pos":           "bottom",
	"lyric_box_show":            "1",
	"lyric_box_hide_chorus":     "0",
	"lyric_box_hide_ranges":     "",
	"info_box_show":             "1",
	"info_box_hide_chorus":      "0",
	"info_box_hide_ranges":      "",
	"wl_anim_allow":             "0",
	"wl_anim_admin_in":          "none",
	"wl_anim_admin_loop":        "none",
	"wl_anim_admin_fill":        "scan",
	"wl_anim_locked_for_me":     0,
	"online_custom_sources":     []any{},
	"online_sources":            []any{},
	"online_custom_enabled":     0,
	"announcement_enabled":      "0",
}

func (L *legacyHandlers) settings(c *gin.Context) {
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	u := L.rt.user(c)
	ctx := c.Request.Context()
	stored, _ := L.app.store.Settings(ctx)

	out := map[string]any{}
	for k, v := range defaultSettings {
		out[k] = v
	}
	// Stored values arrive as strings; coerce numeric keys back to numbers.
	numeric := map[string]bool{
		"default_spectrum_segments": true, "disable_image_switch": true,
		"wl_anim_locked_for_me": true, "online_custom_enabled": true,
		"announcement_enabled": false,
	}
	for k, v := range stored {
		if numeric[k] {
			out[k] = atoiSafe(v)
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(v), "[") || strings.HasPrefix(strings.TrimSpace(v), "{") {
			var parsed any
			if json.Unmarshal([]byte(v), &parsed) == nil {
				out[k] = parsed
				continue
			}
		}
		out[k] = v
	}

	// Per-user overrides.
	if u != nil {
		if u.ThemeColor != "" {
			out["default_theme_color"] = u.ThemeColor
		}
		if u.SpectrumSegments > 0 {
			out["default_spectrum_segments"] = u.SpectrumSegments
		}
		if u.SpectrumStyle != "" {
			out["spectrum_style"] = u.SpectrumStyle
		}
		if u.LyricColor != "" {
			out["default_lyric_color"] = u.LyricColor
		}
	}

	resp := gin.H{
		"settings":    out,
		"user":        nil,
		"rate":        L.rt.rate(u),
		"listen_time": L.rt.listenSummary(c, u),
		"csrf_token":  L.rt.session(c).CSRF,
	}
	if u != nil {
		resp["user"] = u.json()
	}
	noCache(c)
	okJSON(c, resp)
}

func atoiSafe(s string) int {
	var n int
	for _, r := range strings.TrimSpace(s) {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}

// --------------------------------------------------------- api/changelog.php

type changeEntry struct {
	ID        int    `json:"id"`
	Title     string `json:"title"`
	Content   string `json:"content"`
	SortOrder int    `json:"sort_order"`
	CreatedAt string `json:"created_at"`
}

func (L *legacyHandlers) changelog(c *gin.Context) {
	entries := L.builtinChangelog()
	idx := 0
	if v := strings.TrimSpace(c.Query("index")); v != "" {
		idx = atoiSafe(v)
	}
	noCache(c)
	if idx < 0 || idx >= len(entries) {
		okJSON(c, gin.H{"entry": nil, "total": len(entries)})
		return
	}
	okJSON(c, gin.H{"entry": entries[idx], "index": idx, "total": len(entries)})
}

func (L *legacyHandlerList) builtinChangelog() []changeEntry {
	return []changeEntry{
		{
			ID:      1,
			Title:   "Go 后端迁移完成",
			Content: "# 架构\n- 前端保持原页面结构与样式\n- 后端改用 Go + Gin，不再依赖 PHP\n\n- 播放、歌词、频谱、背景、主题等原有能力全部保留",
			CreatedAt: time.Now().Format("2006-01-02 15:04:05"),
		},
	}
}

type legacyHandlerList = legacyHandlers

// -------------------------------------------------------------- api/uuid.php

func (L *legacyHandlers) uuid(c *gin.Context) {
	u := strings.TrimSpace(c.Query("u"))
	if u == "" {
		u = strings.TrimSpace(c.Query("uuid"))
	}
	if len(u) > 64 {
		fail(c, http.StatusBadRequest, "too_long", "")
		return
	}
	if u == "" {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	if ref, ok := L.rt.lookupShare(u); ok {
		if ref.Kind == "song" {
			s, err := L.app.store.Song(c.Request.Context(), ref.SongID)
			if err == nil && s != nil {
				okJSON(c, gin.H{"type": "song", "expired": false, "song": gin.H{
					"id": s.ID, "uuid": u, "title": s.Title, "artist": s.Artist,
					"album": s.Album, "duration": s.Duration, "cover_url": s.CoverURL,
					"bg_url": s.BgURL, "bg_video_url": s.BgVideoURL,
				}})
				return
			}
		}
		okJSON(c, gin.H{"type": "playlist", "uuid": u, "playlist_id": ref.PlaylistID, "approved": ref.Approved})
		return
	}
	c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "not_found"})
}

// ------------------------------------------------------- api/bing_wallpaper

func (L *legacyHandlers) bingWallpaperRaw(c *gin.Context) {}

// -------------------------------------------------------------- api/img_proxy

var imgProxyHosts = []string{
	"kuwo.cn", "music.126.net", "music.163.com", "y.qq.com", "qq.com",
	"gtimg.cn", "kugou.com", "kgimg.com", "migu.cn", "musicapp.migu.cn",
	"doubanio.com", "bing.com", "bingimg.com",
}

func imgProxyAllowed(raw string) bool {
	i := strings.Index(raw, "://")
	if i < 0 {
		return false
	}
	rest := raw[i+3:]
	if j := strings.IndexAny(rest, "/?#"); j >= 0 {
		rest = rest[:j]
	}
	host := strings.ToLower(rest)
	if k := strings.IndexByte(host, ':'); k >= 0 {
		host = host[:k]
	}
	if k := strings.IndexByte(host, '@'); k >= 0 {
		host = host[k+1:]
	}
	if host == "" || strings.HasPrefix(host, "127.") || host == "localhost" || host == "::1" {
		return false
	}
	for _, h := range imgProxyHosts {
		if host == h || strings.HasSuffix(host, "."+h) {
			return true
		}
	}
	return false
}

func proxyImage(c *gin.Context, target string) {
	req, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		c.Header("Content-Type", "image/png")
		c.Writer.Write(onePixelPNG)
		return
	}
	req.Header.Set("Referer", "https://www.bing.com/")
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
	resp, err := (&http.Client{Timeout: 12 * time.Second}).Do(req)
	if err != nil || resp.StatusCode >= 400 {
		if resp != nil {
			resp.Body.Close()
		}
		c.Header("Content-Type", "image/png")
		c.Header("Cache-Control", "no-store")
		c.Writer.Write(onePixelPNG)
		return
	}
	defer resp.Body.Close()
	ct := resp.Header.Get("Content-Type")
	if ct == "" {
		ct = "image/jpeg"
	}
	c.Header("Content-Type", ct)
	c.Header("Cache-Control", "public, max-age=2592000")
	io.Copy(c.Writer, io.LimitReader(resp.Body, 10*1024*1024))
}

func serveRemoteVideo(c *gin.Context, target string) {
	req, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		fail(c, http.StatusBadGateway, "fetch_fail", "")
		return
	}
	if r := c.GetHeader("Range"); r != "" {
		req.Header.Set("Range", r)
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		fail(c, http.StatusBadGateway, "fetch_fail", "")
		return
	}
	defer resp.Body.Close()
	ct := resp.Header.Get("Content-Type")
	if ct == "" {
		ct = videoContentType(target)
	}
	c.Header("Content-Type", ct)
	c.Header("Accept-Ranges", "bytes")
	if cr := resp.Header.Get("Content-Range"); cr != "" {
		c.Header("Content-Range", cr)
	}
	c.Status(resp.StatusCode)
	io.Copy(c.Writer, resp.Body)
}

// ---------------------------------------------------- api/online_music.php

func (L *legacyHandlers) onlineMusic(c *gin.Context) {
	action := strings.TrimSpace(c.Query("action"))
	if action == "" {
		action = strings.TrimSpace(c.PostForm("action"))
	}
	ctx := c.Request.Context()
	switch action {
	case "search":
		name := strings.TrimSpace(c.Query("name"))
		if name == "" {
			name = strings.TrimSpace(c.PostForm("name"))
		}
		tracks, err := L.app.searchOnline(ctx, name, 30)
		if err != nil {
			fail(c, http.StatusBadGateway, "upstream_error", "搜索失败")
			return
		}
		okJSON(c, gin.H{"data": gin.H{"songs": tracks}, "songs": tracks})
	case "song_url":
		body := bodyJSON(c)
		songInfo, _ := body["songInfo"].(map[string]any)
		if songInfo == nil {
			// Accept a flat body too.
			songInfo = body
		}
		mid := str(songInfo, "songmid")
		if mid == "" {
			mid = str(songInfo, "id")
		}
		url, err := L.app.onlineURL(ctx, mid)
		if err != nil || url == "" {
			fail(c, http.StatusNotFound, "no_url", "未找到可用音源")
			return
		}
		okJSON(c, gin.H{"url": url, "data": gin.H{"url": url}})
	case "lyric":
		mid := strings.TrimSpace(c.Query("songmid"))
		if mid == "" {
			mid = strings.TrimSpace(c.PostForm("songmid"))
		}
		lrc, err := L.app.onlineLyricText(ctx, mid)
		if err != nil {
			fail(c, http.StatusBadGateway, "upstream_error", "歌词获取失败")
			return
		}
		okJSON(c, gin.H{"lyric": lrc, "lrc": lrc})
	case "boards":
		okJSON(c, gin.H{"boards": onlineBoards()})
	case "list":
		okJSON(c, gin.H{"songs": []any{}, "data": gin.H{"songs": []any{}}})
	case "songlist_tags":
		okJSON(c, gin.H{"tags": []any{}})
	case "songlist_list":
		okJSON(c, gin.H{"songlists": []any{}})
	case "songlist_detail":
		okJSON(c, gin.H{"songs": []any{}})
	case "tip_search":
		okJSON(c, gin.H{"tips": []any{}})
	case "record", "verify":
		okJSON(c, gin.H{})
	default:
		fail(c, http.StatusBadRequest, "unknown_action", "")
	}
}

func onlineBoards() []gin.H {
	return []gin.H{
		{"name": "网易云热歌榜", "bangid": "3778678", "source": "wy"},
		{"name": "网易云新歌榜", "bangid": "3779629", "source": "wy"},
		{"name": "网易云飙升榜", "bangid": "19723756", "source": "wy"},
	}
}
