package main

// api/auth.php, api/profile.php, api/avatar.php, api/sso.php,
// api/playlist.php, api/notification.php, api/listen_session.php,
// api/listen_time.php plus the runtime helpers the song/settings endpoints
// depend on (playCountOf, listenSummary).

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// ------------------------------------------------- quota / listen helpers

// playCountOf returns today's play usage and the cap for a user (or guest).
func (rt *legacyRuntime) playCountOf(c *gin.Context, u *legacyUser) (int, int) {
	today := time.Now().Format("2006-01-02")
	key := "anon|" + today
	if u != nil {
		key = "u" + strconv.Itoa(u.ID) + "|" + today
	}
	rt.mu.Lock()
	used := rt.playCount[key]
	rt.mu.Unlock()
	return used, rt.rateCap(u)
}

var (
	listenMu      sync.Mutex
	listenSeconds = map[string]int{} // "u<id>|<date>" -> seconds listened
)

func listenKey(u *legacyUser) string {
	today := time.Now().Format("2006-01-02")
	if u == nil {
		return "anon|" + today
	}
	return "u" + strconv.Itoa(u.ID) + "|" + today
}

// listenSummary is what api/settings.php returns under listen_time.
func (rt *legacyRuntime) listenSummary(c *gin.Context, u *legacyUser) gin.H {
	listenMu.Lock()
	secs := listenSeconds[listenKey(u)]
	total := secs
	if u != nil {
		if all, ok := listenTotalSeconds[u.ID]; ok {
			total = all
		}
	}
	listenMu.Unlock()
	return gin.H{
		"today_seconds": secs,
		"today_minutes": secs / 60,
		"total_seconds": total,
	}
}

// ------------------------------------------------------------- api/auth.php

func (L *legacyHandlers) auth(c *gin.Context) {
	action := strings.TrimSpace(c.Query("action"))
	if action == "" {
		action = strings.TrimSpace(c.PostForm("action"))
	}
	if action == "" {
		action = str(bodyJSON(c), "action")
	}
	switch action {
	case "", "me":
		L.authMe(c)
	case "register":
		L.authRegister(c)
	case "login":
		L.authLogin(c)
	case "logout":
		L.authLogout(c)
	case "set_online_mode":
		L.authSetOnlineMode(c)
	default:
		fail(c, http.StatusBadRequest, "unknown_action", "")
	}
}

func (L *legacyHandlers) authMe(c *gin.Context) {
	u := L.rt.user(c)
	s := L.rt.session(c)
	var user gin.H
	if u != nil {
		user = u.json()
	}
	okJSON(c, gin.H{
		"user":         user,
		"csrf_token":   s.CSRF,
		"rate":         L.rt.rate(u),
		"captcha":      gin.H{"required": false, "geetest_id": ""},
		"online_token": "",
	})
}

func (L *legacyHandlers) authRegister(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, false) {
		return
	}
	body := bodyJSON(c)
	name := strings.TrimSpace(str(body, "username"))
	mail := strings.TrimSpace(str(body, "email"))
	pass := str(body, "password")
	if name == "" || pass == "" {
		fail(c, http.StatusBadRequest, "invalid", "请输入用户名与密码")
		return
	}
	if len([]rune(name)) > 50 {
		fail(c, http.StatusBadRequest, "too_long", "名称过长")
		return
	}
	if !passwordOK(pass) {
		fail(c, http.StatusBadRequest, "weak_password", "密码须为 6-18 位且包含大小写字母、数字和特殊符号")
		return
	}
	if mail != "" && !validEmail(mail) {
		fail(c, http.StatusBadRequest, "invalid_email", "邮箱格式不正确")
		return
	}
	L.rt.mu.Lock()
	if _, ok := L.rt.usersByName[strings.ToLower(name)]; ok {
		L.rt.mu.Unlock()
		fail(c, http.StatusConflict, "exists", "用户名已被占用")
		return
	}
	if mail != "" {
		if _, ok := L.rt.usersByMail[strings.ToLower(mail)]; ok {
			L.rt.mu.Unlock()
			fail(c, http.StatusConflict, "exists", "邮箱已被占用")
			return
		}
	}
	L.rt.mu.Unlock()
	u, first := L.rt.createUser(name, mail, pass)
	if u == nil {
		fail(c, http.StatusConflict, "exists", "用户名已被占用")
		return
	}
	s := L.rt.session(c)
	L.rt.login(s, u)
	okJSON(c, gin.H{
		"user":           u.json(),
		"is_first_admin": first,
		"csrf_token":     s.CSRF,
		"online_token":   "",
	})
}

func (L *legacyHandlers) authLogin(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, false) {
		return
	}
	body := bodyJSON(c)
	// The browser client posts "identifier" (username or email); accept the
	// legacy aliases too so older callers keep working.
	id := strings.TrimSpace(str(body, "identifier"))
	if id == "" {
		id = strings.TrimSpace(str(body, "username"))
	}
	if id == "" {
		id = strings.TrimSpace(str(body, "account"))
	}
	pass := str(body, "password")
	if id == "" || pass == "" {
		fail(c, http.StatusBadRequest, "invalid", "请输入账号与密码")
		return
	}
	u := L.rt.findUser(id)
	if u == nil || !verifyPassword(pass, u.Password) {
		fail(c, http.StatusUnauthorized, "invalid_credentials", "账号或密码错误")
		return
	}
	s := L.rt.session(c)
	L.rt.login(s, u)
	okJSON(c, gin.H{
		"user":         u.json(),
		"csrf_token":   s.CSRF,
		"rate":         L.rt.rate(u),
		"online_token": "",
	})
}

func (L *legacyHandlers) authLogout(c *gin.Context) {
	s := L.rt.session(c)
	L.rt.mu.Lock()
	s.UserID = 0
	L.rt.mu.Unlock()
	okJSON(c, gin.H{"csrf_token": s.CSRF})
}

func (L *legacyHandlers) authSetOnlineMode(c *gin.Context) {
	u := L.rt.user(c)
	if u == nil {
		fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}
	if !L.rt.csrfCheck(c, true) {
		return
	}
	mode := strings.TrimSpace(str(bodyJSON(c), "online_mode"))
	if mode != "" {
		u.OnlineMode = mode
		L.rt.persistUser(u)
	}
	okJSON(c, gin.H{"user": u.json()})
}

// ---------------------------------------------------------- api/profile.php

func (L *legacyHandlers) profile(c *gin.Context) {
	u := L.rt.user(c)
	if u == nil {
		fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, true) {
		return
	}
	body := bodyJSON(c)
	if truthy(str(body, "ack_avatar_cleared")) {
		u.AvatarCleared = 0
	}
	if v, ok := body["username"]; ok {
		name := strings.TrimSpace(strOf(v))
		if name == "" {
			fail(c, http.StatusBadRequest, "invalid", "名称不能为空")
			return
		}
		if len([]rune(name)) > 50 {
			fail(c, http.StatusBadRequest, "too_long", "名称过长")
			return
		}
		if !strings.EqualFold(name, u.Username) && L.rt.usernameTaken(name) {
			fail(c, http.StatusConflict, "exists", "名称已被占用")
			return
		}
		u.Username = name
	}
	if v, ok := body["email"]; ok {
		mail := strings.TrimSpace(strOf(v))
		if mail != "" && !validEmail(mail) {
			fail(c, http.StatusBadRequest, "invalid_email", "邮箱格式不正确")
			return
		}
		u.Email = mail
	}
	if v, ok := body["theme_color"]; ok {
		u.ThemeColor = strings.TrimSpace(strOf(v))
	}
	if v, ok := body["lyric_color"]; ok {
		u.LyricColor = strings.TrimSpace(strOf(v))
	}
	if v, ok := body["spectrum_style"]; ok {
		u.SpectrumStyle = strings.TrimSpace(strOf(v))
	}
	if v, ok := body["spectrum_segments"]; ok {
		if n, ok := toInt(v); ok {
			if n < 16 {
				n = 16
			}
			if n > 256 {
				n = 256
			}
			u.SpectrumSegments = n
		}
	}
	if v, ok := body["buffer_mode"]; ok {
		u.BufferMode = strings.TrimSpace(strOf(v))
	}
	if v, ok := body["buffer_chunk"]; ok {
		u.BufferChunk = strings.TrimSpace(strOf(v))
	}
	L.rt.persistUser(u)
	okJSON(c, gin.H{"user": u.json()})
}

// ----------------------------------------------------------- api/avatar.php

func (L *legacyHandlers) avatar(c *gin.Context) {
	u := L.rt.user(c)
	if u == nil {
		fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, true) {
		return
	}
	fh, err := c.FormFile("avatar")
	if err != nil {
		fail(c, http.StatusBadRequest, "no_file", "未选择文件")
		return
	}
	if fh.Size > 3*1024*1024 {
		fail(c, http.StatusBadRequest, "too_large", "头像不能超过 3MB")
		return
	}
	ext := strings.ToLower(filepath.Ext(fh.Filename))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp":
	default:
		fail(c, http.StatusBadRequest, "bad_type", "仅支持 JPG/PNG/GIF/WEBP")
		return
	}
	dir := filepath.Join(L.app.cfg.MediaRoot, "avatars")
	if err := ensureDir(dir); err != nil {
		fail(c, http.StatusInternalServerError, "io_error", "")
		return
	}
	name := "u" + strconv.Itoa(u.ID) + "-" + randomHex(8) + ext
	dst := filepath.Join(dir, name)
	if err := c.SaveUploadedFile(fh, dst); err != nil {
		fail(c, http.StatusInternalServerError, "io_error", "")
		return
	}
	u.Avatar = "/uploads/avatars/" + name
	u.AvatarCleared = 0
	L.rt.persistUser(u)
	okJSON(c, gin.H{"avatar": u.Avatar, "user": u.json()})
}

// -------------------------------------------------------------- api/sso.php

func (L *legacyHandlers) sso(c *gin.Context) {
	// SSO is not configured in the Go build; fall back to the local page.
	c.Redirect(http.StatusFound, "/?sso_error=disabled")
}

// --------------------------------------------------------- api/playlist.php

type legacyPlaylist struct {
	ID        int
	Name      string
	UserID    int
	IsDefault bool
	Private   bool
	Active    bool
	Cover     string
	Desc      string
	SortOrder int
	Created   string
	Songs     []int
	// Seeded marks the one-time import of the song library into the shared
	// default playlist (see seedDefaultSongs).
	Seeded bool
}

var (
	playlistMu  sync.Mutex
	playlists   = []*legacyPlaylist{}
	playlistSeq = 0
	plSongSeq   = 0
	_           = os.ErrNotExist
)

// ensureDefaultPlaylist returns the default playlist for the viewer. Guests
// share a single default list (UserID 0), matching the PHP site where the
// default playlist is one shared row instead of one per visitor.
func ensureDefaultPlaylist(u *legacyUser) *legacyPlaylist {
	uid := 0
	if u != nil {
		uid = u.ID
	}
	playlistMu.Lock()
	defer playlistMu.Unlock()
	for _, p := range playlists {
		if p.IsDefault && p.UserID == uid {
			return p
		}
	}
	playlistSeq++
	p := &legacyPlaylist{ID: playlistSeq, Name: "默认歌单", UserID: uid, IsDefault: true, Active: true, Created: nowSQL()}
	playlists = append(playlists, p)
	return p
}

func playlistJSON(p *legacyPlaylist) gin.H {
	return gin.H{
		"id":                 p.ID,
		"name":               p.Name,
		"user_id":            p.UserID,
		"is_default":         p.IsDefault,
		"is_private":         p.Private,
		"is_active":          p.Active,
		"cover_url":          p.Cover,
		"description":        p.Desc,
		"sort_order":         p.SortOrder,
		"created_at":         p.Created,
		"song_count":         len(p.Songs),
		"share_uuid":         "",
		"share_status":       "",
		"share_allow_hidden": false,
	}
}

// playlistViewerJSON adds the fields that depend on who is looking.
func (L *legacyHandlers) playlistViewerJSON(c *gin.Context, p *legacyPlaylist, songCount int) gin.H {
	h := playlistJSON(p)
	h["song_count"] = songCount
	owner := ""
	if p.UserID > 0 {
		if o := L.rt.userByID(p.UserID); o != nil {
			owner = o.Username
		}
	}
	if owner == "" {
		owner = "系统"
	}
	h["owner_name"] = owner
	u := L.rt.user(c)
	h["can_edit"] = u != nil && (p.UserID == u.ID || u.IsAdmin || u.IsSystem)
	return h
}

// intParam reads an integer from the query string, the form body or a JSON body.
func intParam(c *gin.Context, keys ...string) int {
	for _, k := range keys {
		if v := strings.TrimSpace(c.Query(k)); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				return n
			}
		}
	}
	for _, k := range keys {
		if v := strings.TrimSpace(c.PostForm(k)); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				return n
			}
		}
	}
	body := bodyJSON(c)
	for _, k := range keys {
		if v := strings.TrimSpace(str(body, k)); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				return n
			}
		}
	}
	return 0
}

// seedDefaultSongs imports the whole visible library into the shared default
// playlist once, so the player opens with a non-empty list (PHP keeps those
// rows in playlist_songs; the Go build has no such table).
func (L *legacyHandlers) seedDefaultSongs(c *gin.Context, p *legacyPlaylist) {
	if p == nil || !p.IsDefault {
		return
	}
	playlistMu.Lock()
	seeded := p.Seeded
	playlistMu.Unlock()
	if seeded {
		return
	}
	songs, err := L.app.store.Songs(c.Request.Context(), "", "", 0)
	if err != nil {
		return
	}
	u := L.rt.user(c)
	isAdmin := u != nil && (u.IsAdmin || u.IsSystem)
	ids := make([]int, 0, len(songs))
	for i := range songs {
		s := &songs[i]
		if s.Hidden && !isAdmin && (u == nil || s.UploaderID != u.ID) {
			continue
		}
		ids = append(ids, s.ID)
	}
	playlistMu.Lock()
	defer playlistMu.Unlock()
	p.Seeded = true
	if len(p.Songs) == 0 {
		p.Songs = ids
	}
}

// playlistSongs resolves a playlist into full song objects for the viewer.
func (L *legacyHandlers) playlistSongs(c *gin.Context, p *legacyPlaylist) []*Song {
	ctx := c.Request.Context()
	u := L.rt.user(c)
	isAdmin := u != nil && (u.IsAdmin || u.IsSystem)
	playlistMu.Lock()
	ids := append([]int(nil), p.Songs...)
	playlistMu.Unlock()
	out := make([]*Song, 0, len(ids))
	for _, id := range ids {
		s, err := L.app.store.Song(ctx, id)
		if err != nil || s == nil {
			continue
		}
		if !L.hiddenVisible(c, s) {
			continue
		}
		L.decorateSong(s, u, isAdmin)
		out = append(out, s)
	}
	return out
}

func (L *legacyHandlers) playlist(c *gin.Context) {
	u := L.rt.user(c)
	action := strings.TrimSpace(c.Query("action"))
	if action == "" {
		action = strings.TrimSpace(c.PostForm("action"))
	}
	if action == "" {
		action = str(bodyJSON(c), "action")
	}
	switch action {
	case "", "list":
		ensureDefaultPlaylist(u)
		playlistMu.Lock()
		out := []gin.H{}
		visible := make([]*legacyPlaylist, 0, len(playlists))
		for _, p := range playlists {
			if p.Private && (u == nil || p.UserID != u.ID) {
				continue
			}
			visible = append(visible, p)
		}
		playlistMu.Unlock()
		for _, p := range visible {
			out = append(out, L.playlistViewerJSON(c, p, len(p.Songs)))
		}
		okJSON(c, gin.H{"playlists": out})
	case "detail":
		id := intParam(c, "playlist_id", "id")
		if id <= 0 {
			fail(c, http.StatusBadRequest, "bad_id", "")
			return
		}
		if id == 1 {
			ensureDefaultPlaylist(u)
		}
		playlistMu.Lock()
		var found *legacyPlaylist
		for _, p := range playlists {
			if p.ID == id {
				found = p
				break
			}
		}
		playlistMu.Unlock()
		if found == nil {
			fail(c, http.StatusNotFound, "not_found", "")
			return
		}
		if found.Private && (u == nil || found.UserID != u.ID) {
			fail(c, http.StatusNotFound, "not_found", "")
			return
		}
		L.seedDefaultSongs(c, found)
		songs := L.playlistSongs(c, found)
		okJSON(c, gin.H{"playlist": L.playlistViewerJSON(c, found, len(songs)), "songs": songs})
	case "create":
		if u == nil {
			fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		name := strings.TrimSpace(str(bodyJSON(c), "name"))
		if name == "" {
			fail(c, http.StatusBadRequest, "name_empty", "名称不能为空")
			return
		}
		if len([]rune(name)) > 50 {
			fail(c, http.StatusBadRequest, "name_long", "名称过长")
			return
		}
		playlistMu.Lock()
		playlistSeq++
		p := &legacyPlaylist{ID: playlistSeq, Name: name, UserID: u.ID, Active: true, Created: nowSQL()}
		playlists = append(playlists, p)
		playlistMu.Unlock()
		okJSON(c, gin.H{"ok": true, "playlist_id": p.ID, "playlist": L.playlistViewerJSON(c, p, 0)})
	case "delete":
		if u == nil {
			fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		id, _ := strconv.Atoi(str(bodyJSON(c), "id"))
		playlistMu.Lock()
		idx := -1
		for i, p := range playlists {
			if p.ID == id {
				if p.UserID != u.ID {
					playlistMu.Unlock()
					fail(c, http.StatusForbidden, "forbidden", "")
					return
				}
				if p.IsDefault {
					playlistMu.Unlock()
					fail(c, http.StatusBadRequest, "cannot_delete_default", "默认歌单不能删除")
					return
				}
				idx = i
				break
			}
		}
		if idx >= 0 {
			playlists = append(playlists[:idx], playlists[idx+1:]...)
		}
		playlistMu.Unlock()
		okJSON(c, gin.H{})
	case "add_song", "add":
		if u == nil {
			fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		pid := intParam(c, "playlist_id", "id")
		sid := intParam(c, "song_id")
		playlistMu.Lock()
		var target *legacyPlaylist
		for _, p := range playlists {
			if p.ID == pid && p.UserID == u.ID {
				target = p
				break
			}
		}
		if target != nil {
			dup := false
			for _, s := range target.Songs {
				if s == sid {
					dup = true
					break
				}
			}
			if !dup {
				plSongSeq++
				target.Songs = append(target.Songs, sid)
			}
		}
		playlistMu.Unlock()
		if target == nil {
			fail(c, http.StatusNotFound, "not_found", "")
			return
		}
		okJSON(c, gin.H{"ok": true, "playlist": L.playlistViewerJSON(c, target, len(target.Songs))})
	case "remove_song", "remove":
		if u == nil {
			fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		pid := intParam(c, "playlist_id", "id")
		sid := intParam(c, "song_id")
		playlistMu.Lock()
		for _, p := range playlists {
			if p.ID == pid && p.UserID == u.ID {
				out := p.Songs[:0]
				for _, s := range p.Songs {
					if s != sid {
						out = append(out, s)
					}
				}
				p.Songs = out
				break
			}
		}
		playlistMu.Unlock()
		okJSON(c, gin.H{})
	case "share_view":
		uuid := strings.TrimSpace(c.Query("uuid"))
		if uuid == "" {
			uuid = strings.TrimSpace(str(bodyJSON(c), "uuid"))
		}
		ref, found := L.rt.shareUUIDs[uuid]
		if !found || ref.Kind != "playlist" {
			fail(c, http.StatusNotFound, "not_found", "歌单不存在！")
			return
		}
		playlistMu.Lock()
		var target *legacyPlaylist
		for _, p := range playlists {
			if p.ID == ref.PlaylistID {
				target = p
				break
			}
		}
		playlistMu.Unlock()
		if target == nil {
			fail(c, http.StatusNotFound, "not_found", "歌单不存在！")
			return
		}
		songs := L.playlistSongs(c, target)
		okJSON(c, gin.H{"playlist": L.playlistViewerJSON(c, target, len(songs)), "songs": songs})
	default:
		fail(c, http.StatusBadRequest, "unknown_action", "")
	}
}
