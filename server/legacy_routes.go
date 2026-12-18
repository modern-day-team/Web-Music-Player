package main

// Legacy compat routers: every /api/<name>.php endpoint the original scripts
// call. Behaviour follows the PHP contracts extracted from music-html/api.

import (
	"encoding/base64"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

func (a *App) registerLegacy(api *gin.RouterGroup) {
	L := &legacyHandlers{app: a, rt: a.legacy}

	api.GET("/csrf_token.php", L.csrfToken)
	api.POST("/csrf_token.php", L.csrfToken)

	api.GET("/song.php", L.song)
	api.GET("/lrc.php", L.rawLyric("lrc"))
	api.GET("/yrc.php", L.rawLyric("yrc"))
	api.GET("/chorus.php", L.chorus)
	api.POST("/play.php", L.play)

	api.POST("/stream_token.php", L.streamToken)
	api.GET("/stream_get.php", L.streamGet)
	api.POST("/stream.php", L.streamFull)

	api.GET("/settings.php", L.settings)
	api.POST("/settings.php", L.settings)

	api.GET("/changelog.php", L.changelog)
	api.GET("/bing_wallpaper.php", L.bingWallpaper)
	api.GET("/uuid.php", L.uuid)
	api.GET("/img_proxy.php", L.imgProxy)

	api.POST("/video_token.php", L.videoToken)
	api.POST("/video.php", L.video)

	api.POST("/download_token.php", L.downloadToken)
	api.GET("/download.php", L.download)
	api.POST("/download.php", L.download)

	api.Any("/auth.php", L.auth)
	api.Any("/profile.php", L.profile)
	api.Any("/avatar.php", L.avatar)
	api.Any("/sso.php", L.sso)

	api.Any("/playlist.php", L.playlist)

	api.Any("/notification.php", L.notification)
	api.Any("/listen_session.php", L.listenSession)
	api.Any("/listen_time.php", L.listenTime)

	api.Any("/online_music.php", L.onlineMusic)
}

type legacyHandlers struct {
	app *App
	rt  *legacyRuntime
}

// --------------------------------------------------------------- csrf_token

func (L *legacyHandlers) csrfToken(c *gin.Context) {
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	s := L.rt.session(c)
	noCache(c)
	okJSON(c, gin.H{"csrf_token": s.CSRF})
}

// ------------------------------------------------------------------- shared

// visitSong resolves the song the request refers to via id= or uuid=.
// uuidExpired reports a uuid that used to exist but has aged out.
func (L *legacyHandlers) visitSong(c *gin.Context) (song *Song, uuidExpired bool) {
	idStr := strings.TrimSpace(c.Query("id"))
	if idStr == "" {
		idStr = strings.TrimSpace(c.PostForm("id"))
	}
	if idStr != "" {
		id, err := strconv.Atoi(idStr)
		if err != nil || id <= 0 {
			return nil, false
		}
		s, err := L.app.store.Song(c.Request.Context(), id)
		if err != nil {
			return nil, false
		}
		return s, false
	}
	u := strings.TrimSpace(c.Query("uuid"))
	shareID := strings.TrimSpace(c.Query("share_uuid"))
	if ref, ok := L.rt.lookupShare(shareID); ok && ref.Kind == "song" && ref.SongID > 0 {
		s, err := L.app.store.Song(c.Request.Context(), ref.SongID)
		if err == nil {
			return s, false
		}
	}
	if u != "" {
		if s := L.rt.songByUUID(c, u); s != nil {
			return s, false
		}
		return nil, true
	}
	return nil, false
}

func (rt *legacyRuntime) lookupShare(id string) (shareRef, bool) {
	if id == "" {
		return shareRef{}, false
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	ref, ok := rt.shareUUIDs[id]
	return ref, ok
}

// songByUUID accepts a song UUID minted by api/uuid.php or by the client
// (the desktop player generates its own per-device UUID).
func (rt *legacyRuntime) songByUUID(c *gin.Context, u string) *Song {
	u = strings.TrimSpace(u)
	if u == "" || len(u) > 64 || rt.app == nil {
		return nil
	}
	var id int
	// The desktop player generates its own per-device UUID, so a uuid on its
	// own cannot identify a song; only a known share reference can.
	if ref, ok := rt.lookupShare(u); ok && ref.Kind == "song" {
		id = ref.SongID
	}
	if id == 0 {
		return nil
	}
	s, err := rt.app.store.Song(c.Request.Context(), id)
	if err != nil {
		return nil
	}
	return s
}

// hiddenVisible reports whether the caller may see this (possibly hidden) song.
func (L *legacyHandlers) hiddenVisible(c *gin.Context, s *Song) bool {
	if s == nil {
		return false
	}
	if !s.Hidden {
		return true
	}
	u := L.rt.user(c)
	if u == nil {
		return false
	}
	if u.IsAdmin || u.IsSystem {
		return true
	}
	return s.UploaderID == u.ID
}

// canBypassDownload mirrors api/download_token.php: privileged users and the
// uploader may download a song even when allow_download is disabled.
func (L *legacyHandlers) canBypassDownload(c *gin.Context, s *Song) bool {
	u := L.rt.user(c)
	if u == nil {
		return false
	}
	if u.IsAdmin || u.IsSystem {
		return true
	}
	return s.UploaderID == u.ID
}

// --------------------------------------------------------------- bing / img

func (L *legacyHandlers) bingWallpaper(c *gin.Context) {
	// The PHP endpoint scrapes Bing's daily image. We keep the same response
	// shape but serve a locally generated gradient when the network is absent.
	noCache(c)
	okJSON(c, gin.H{"url": "/api/img_proxy.php?u=" + base64.RawURLEncoding.EncodeToString([]byte("https://bing.jsonp.im/api?cid=1"))})
}

func (L *legacyHandlers) imgProxy(c *gin.Context) {
	if c.Request.Method != http.MethodGet {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	raw := strings.TrimSpace(c.Query("u"))
	if raw == "" {
		fail(c, http.StatusBadRequest, "no_url", "未提供图片地址")
		return
	}
	target := raw
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		if b, err := base64.RawURLEncoding.DecodeString(raw); err == nil {
			target = string(b)
		}
	}
	if !imgProxyAllowed(target) {
		c.Header("Content-Type", "image/png")
		c.Header("Cache-Control", "no-store")
		c.Writer.Write(onePixelPNG)
		return
	}
	proxyImage(c, target)
}

var onePixelPNG = mustB64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")

func mustB64(s string) []byte {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return []byte{}
	}
	return b
}

// ------------------------------------------------------------- misc helpers

func (L *legacyHandlers) staticDir() string {
	dist := L.app.cfg.WebDist
	if dist == "" {
		dist = "../web/dist"
	}
	return dist
}

func absOrJoin(root, p string) string {
	if filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(root, p)
}

func ensureDir(p string) error {
	if st, err := os.Stat(p); err == nil && st.IsDir() {
		return nil
	}
	return os.MkdirAll(p, 0o755)
}

func nowSQL() string { return time.Now().Format("2006-01-02 15:04:05") }
