package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// ---------------------------------------------------------------- admin auth

const adminTokenTTL = 12 * time.Hour

// adminEnabled reports whether an admin password is configured. Without
// MUSIC_ADMIN_PASSWORD the whole /api/admin surface stays closed.
func (a *App) adminEnabled() bool { return a.cfg.AdminPass != "" }

func (a *App) adminSign(exp int64) string {
	mac := hmac.New(sha256.New, a.cfg.Secret)
	fmt.Fprintf(mac, "admin:%d", exp)
	return hex.EncodeToString(mac.Sum(nil))[:32]
}

func (a *App) adminToken() string {
	exp := time.Now().Add(adminTokenTTL).Unix()
	return fmt.Sprintf("%d.%s", exp, a.adminSign(exp))
}

func (a *App) verifyAdminToken(tok string) bool {
	expStr, sig, ok := strings.Cut(tok, ".")
	if !ok {
		return false
	}
	exp, err := strconv.ParseInt(expStr, 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return false
	}
	return hmac.Equal([]byte(a.adminSign(exp)), []byte(sig))
}

func (a *App) requireAdmin(c *gin.Context) {
	if !a.adminEnabled() {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "admin_disabled"})
		return
	}
	h := c.GetHeader("Authorization")
	tok := strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
	if !a.verifyAdminToken(tok) {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"ok": false, "error": "admin_unauthorized"})
		return
	}
	c.Next()
}

func (a *App) adminLogin(c *gin.Context) {
	if !a.adminEnabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "admin_disabled"})
		return
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_json"})
		return
	}
	userOK := hmac.Equal([]byte(body.Username), []byte(a.cfg.AdminUser))
	passOK := hmac.Equal([]byte(body.Password), []byte(a.cfg.AdminPass))
	if !userOK || !passOK {
		c.JSON(http.StatusUnauthorized, gin.H{"ok": false, "error": "invalid_credentials"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "token": a.adminToken(), "expires_in": int(adminTokenTTL.Seconds())})
}

func (a *App) adminMe(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"ok": true, "user": a.cfg.AdminUser, "expires_in": int(adminTokenTTL.Seconds())})
}

// ------------------------------------------------------- settings allowlist

// settingKinds is the admin settings allowlist (mirrors music-html/api/admin.php
// set_settings). Unknown keys are rejected instead of silently dropped.
var settingKinds = map[string]string{
	"default_theme_color":       "color",
	"default_spectrum_segments": "segments",
	"spectrum_style":            "style",
	"spectrum_color_mode":       "colormode",
	"spectrum_mode":             "specmode",
	"spectrum_color":            "color",
	"spectrum_chorus_color":     "color",
	"lyric_color":               "color",
	"chorus_lyric_color":        "color",
	"default_cover":             "url",
	"default_bg":                "url",
	"default_bg_video":          "url",
	"site_name":                 "text",
}

var colorSettingRE = regexp.MustCompile(`^#[0-9a-fA-F]{3,8}$`)

func safeSettingURL(s string) bool {
	if s == "" {
		return true
	}
	if strings.HasPrefix(s, "/") && !strings.HasPrefix(s, "//") {
		return true
	}
	u, err := url.Parse(s)
	if err != nil {
		return false
	}
	return u.Scheme == "http" || u.Scheme == "https"
}

func settingValueOK(kind, v string) bool {
	switch kind {
	case "color":
		return v == "" || colorSettingRE.MatchString(v)
	case "segments":
		n, err := strconv.Atoi(v)
		return err == nil && n >= 16 && n <= 256
	case "style":
		return v == "bar" || v == "line"
	case "colormode":
		return v == "solid" || v == "perbar" || v == "rainbow"
	case "specmode":
		return v == "" || v == "topbottom" || v == "leftright" || v == "all"
	case "url":
		return safeSettingURL(v)
	case "text":
		return len([]rune(v)) <= 120
	}
	return false
}

func validateChorus(m *ChorusMarker) error {
	if m.StartTime < 0 || m.EndTime <= m.StartTime {
		return errors.New("invalid_chorus_range")
	}
	// 负值 = 预播（原站语义）：视频在 start_time 之前 |delay| 秒开始
	if m.VideoDelay < -60 || m.VideoDelay > 600 {
		return errors.New("invalid_video_delay")
	}
	if m.SpectrumColor != "" && !colorSettingRE.MatchString(m.SpectrumColor) {
		return errors.New("invalid_spectrum_color")
	}
	if m.LyricColor != "" && !colorSettingRE.MatchString(m.LyricColor) {
		return errors.New("invalid_lyric_color")
	}
	if !safeSettingURL(m.ImageURL) || !safeSettingURL(m.VideoURL) {
		return errors.New("invalid_chorus_url")
	}
	switch m.SpectrumMode {
	case "", "topbottom", "leftright", "all":
	default:
		return errors.New("invalid_spectrum_mode")
	}
	switch m.LyricPos {
	case "", "center", "bottom", "top", "left", "right":
	default:
		return errors.New("invalid_lyric_pos")
	}
	switch m.ProgressPos {
	case "", "bottom", "top":
	default:
		return errors.New("invalid_progress_pos")
	}
	switch m.InfoPos {
	case "", "compact", "center", "top", "left", "right":
	default:
		return errors.New("invalid_info_pos")
	}
	if m.LyricDist < 0 || m.LyricDist > 20 || m.InfoDist < 0 || m.InfoDist > 20 {
		return errors.New("invalid_dist")
	}
	return nil
}

// --------------------------------------------------------------- admin APIs

func (a *App) adminListSongs(c *gin.Context) {
	songs, err := a.store.Songs(c.Request.Context(), "", "id_asc", 1000)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	for i := range songs {
		songs[i].StreamURL = a.streamURL(&songs[i])
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "songs": songs})
}

func (a *App) adminUpdateSong(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	var p SongPatch
	if err := c.ShouldBindJSON(&p); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_json"})
		return
	}
	if p.Title != nil && strings.TrimSpace(*p.Title) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "title_required"})
		return
	}
	if p.Title != nil && len([]rune(*p.Title)) > 200 {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "title_too_long"})
		return
	}
	for _, v := range []*string{p.CoverURL, p.BgURL, p.BgVideoURL} {
		if v != nil && !safeSettingURL(*v) {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_url"})
			return
		}
	}
	song, err := a.store.UpdateSong(c.Request.Context(), id, p)
	if err != nil {
		if errors.Is(err, errNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "song_not_found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	song.StreamURL = a.streamURL(song)
	c.JSON(http.StatusOK, gin.H{"ok": true, "song": song})
}

func (a *App) adminGetSettings(c *gin.Context) {
	kv, err := a.store.Settings(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "settings": kv, "fields": settingKinds})
}

func (a *App) adminPutSettings(c *gin.Context) {
	var body struct {
		Settings map[string]string `json:"settings"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Settings == nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_json"})
		return
	}
	for k, v := range body.Settings {
		kind, ok := settingKinds[k]
		if !ok {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "unknown_setting", "detail": k})
			return
		}
		if !settingValueOK(kind, v) {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_setting_value", "detail": k})
			return
		}
	}
	if err := a.store.UpdateSettings(c.Request.Context(), body.Settings); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	kv, err := a.store.Settings(c.Request.Context())
	if err != nil {
		kv = body.Settings
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "settings": kv})
}

func (a *App) adminListChorus(c *gin.Context) {
	songID, ok := parseID(c)
	if !ok {
		return
	}
	ms, err := a.store.Chorus(c.Request.Context(), songID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "markers": ms})
}

func (a *App) adminAddChorus(c *gin.Context) {
	songID, ok := parseID(c)
	if !ok {
		return
	}
	var m ChorusMarker
	if err := c.ShouldBindJSON(&m); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_json"})
		return
	}
	if err := validateChorus(&m); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": err.Error()})
		return
	}
	created, err := a.store.AddChorus(c.Request.Context(), songID, m)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "marker": created})
}

func (a *App) adminUpdateChorus(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	var m ChorusMarker
	if err := c.ShouldBindJSON(&m); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_json"})
		return
	}
	if err := validateChorus(&m); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": err.Error()})
		return
	}
	updated, err := a.store.UpdateChorus(c.Request.Context(), id, m)
	if err != nil {
		if errors.Is(err, errNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "chorus_not_found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "marker": updated})
}

func (a *App) adminDeleteChorus(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	if err := a.store.DeleteChorus(c.Request.Context(), id); err != nil {
		if errors.Is(err, errNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "chorus_not_found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "store_error", "detail": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}
