package main

// Legacy compatibility layer: the front-end scripts in web/public/assets/js
// were written against the PHP site and call /api/<name>.php directly. This
// file provides the shared runtime they need - sessions, CSRF tokens, users,
// play quotas - so each compat handler can stay small.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	sessionCookie = "mp_session"
	csrfHeader    = "X-CSRF-Token"

	guestPlayCap = 10
	userPlayCap  = 500

	sessionTTL = 30 * 24 * time.Hour
)

// legacyUser mirrors the columns api/auth.php exposes to the browser.
type legacyUser struct {
	ID               int
	Username         string
	Email            string
	Password         string // pbkdf2 hash, never serialised
	Avatar           string
	AvatarCleared    int
	IsAdmin          bool
	IsSystem         bool
	Deleted          bool
	ThemeColor       string
	SpectrumSegments int
	SpectrumStyle    string
	LyricColor       string
	BufferMode       string
	BufferChunk      string
	OnlineMode       string
	CreatedAt        time.Time
}

func (u *legacyUser) json() gin.H {
	return gin.H{
		"id":                u.ID,
		"username":          u.Username,
		"email":             u.Email,
		"avatar":            u.Avatar,
		"avatar_cleared":    u.AvatarCleared,
		"is_admin":          u.IsAdmin,
		"is_system":         u.IsSystem,
		"theme_color":       u.ThemeColor,
		"spectrum_segments": u.SpectrumSegments,
		"spectrum_style":    u.SpectrumStyle,
		"lyric_color":       u.LyricColor,
		"buffer_mode":       u.BufferMode,
		"buffer_chunk":      u.BufferChunk,
		"online_mode":       u.OnlineMode,
		"created_at":        u.CreatedAt.Format("2006-01-02 15:04:05"),
	}
}

type legacySession struct {
	ID         string
	UserID     int
	CSRF       string
	LoginToken string
	Created    time.Time
	Seen       time.Time
}

type legacyRuntime struct {
	cfg Config
	app *App

	mu       sync.Mutex
	sessions map[string]*legacySession

	users       map[int]*legacyUser
	userSeq     int
	usersByName map[string]int
	usersByMail map[string]int

	playCount map[string]int // "sid|2006-01-02" -> plays used

	loginFails map[string]loginFail

	shareUUIDs map[string]shareRef
}

type loginFail struct {
	Count int
	First time.Time
}

type shareRef struct {
	Kind       string // song | playlist
	SongID     int
	PlaylistID int
	Approved   bool
	Created    time.Time
}

func newLegacyRuntime(cfg Config) *legacyRuntime {
	rt := &legacyRuntime{
		cfg:         cfg,
		sessions:    map[string]*legacySession{},
		users:       map[int]*legacyUser{},
		usersByName: map[string]int{},
		usersByMail: map[string]int{},
		playCount:   map[string]int{},
		loginFails:  map[string]loginFail{},
		shareUUIDs:  map[string]shareRef{},
	}
	rt.seedAdmin()
	rt.loadUsersFromDB()
	go rt.reapLoop()
	return rt
}

func (rt *legacyRuntime) seedAdmin() {
	name := rt.cfg.AdminUser
	pass := rt.cfg.AdminPass
	if strings.TrimSpace(name) == "" || strings.TrimSpace(pass) == "" {
		return
	}
	u := &legacyUser{
		ID:               1,
		Username:         name,
		Email:            name + "@local",
		Password:         hashPassword(pass),
		IsAdmin:          true,
		IsSystem:         true,
		ThemeColor:       "#6c5ce7",
		SpectrumSegments: 64,
		SpectrumStyle:    "bar",
		BufferMode:       "normal",
		BufferChunk:      "auto",
		OnlineMode:       "global",
		CreatedAt:        time.Now(),
	}
	rt.users[1] = u
	rt.usersByName[strings.ToLower(name)] = 1
	rt.usersByMail[strings.ToLower(u.Email)] = 1
	rt.userSeq = 1
}

func (rt *legacyRuntime) reapLoop() {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for range t.C {
		cut := time.Now().Add(-sessionTTL)
		rt.mu.Lock()
		for id, s := range rt.sessions {
			if s.Seen.Before(cut) {
				delete(rt.sessions, id)
			}
		}
		rt.mu.Unlock()
	}
}

// ------------------------------------------------------------------ session

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		// crypto/rand failing means the process cannot be trusted with tokens;
		// fall back to a time-derived value rather than panicking.
		for i := range b {
			b[i] = byte(time.Now().UnixNano() >> (uint(i%8) * 8))
		}
	}
	return hex.EncodeToString(b)
}

func (rt *legacyRuntime) session(c *gin.Context) *legacySession {
	if v, ok := c.Get("legacy_session"); ok {
		if s, ok := v.(*legacySession); ok {
			return s
		}
	}
	rt.mu.Lock()
	if id, err := c.Cookie(sessionCookie); err == nil && id != "" {
		if s, ok := rt.sessions[id]; ok {
			s.Seen = time.Now()
			rt.mu.Unlock()
			c.Set("legacy_session", s)
			return s
		}
	}
	s := &legacySession{
		ID:         randomHex(24),
		CSRF:       randomHex(24),
		LoginToken: randomHex(24),
		Created:    time.Now(),
		Seen:       time.Now(),
	}
	rt.sessions[s.ID] = s
	rt.mu.Unlock()

	http.SetCookie(c.Writer, &http.Cookie{
		Name:     sessionCookie,
		Value:    s.ID,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(sessionTTL / time.Second),
	})
	c.Set("legacy_session", s)
	return s
}

// user returns the logged-in user for this request, or nil for guests.
func (rt *legacyRuntime) user(c *gin.Context) *legacyUser {
	s := rt.session(c)
	if s.UserID == 0 {
		return nil
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	u := rt.users[s.UserID]
	if u == nil || u.Deleted {
		return nil
	}
	return u
}

func (rt *legacyRuntime) login(s *legacySession, u *legacyUser) {
	rt.mu.Lock()
	s.UserID = u.ID
	s.CSRF = randomHex(24)
	s.LoginToken = randomHex(24)
	rt.mu.Unlock()
}

// ---------------------------------------------------------------- responses

func fail(c *gin.Context, status int, code, msg string) {
	body := gin.H{"ok": false, "error": code}
	if msg != "" {
		body["message"] = msg
	}
	c.JSON(status, body)
}

func okJSON(c *gin.Context, body gin.H) {
	if _, has := body["ok"]; !has {
		body["ok"] = true
	}
	c.JSON(http.StatusOK, body)
}

func noCache(c *gin.Context) {
	c.Header("Cache-Control", "no-store, no-cache, must-revalidate")
}

// rawBody reads and caches the request body so CSRF checking and the handler
// can both see it (Gin's body reader is single-use).
func rawBody(c *gin.Context) []byte {
	if v, ok := c.Get("legacy_raw_body"); ok {
		if b, ok := v.([]byte); ok {
			return b
		}
	}
	raw, _ := c.GetRawData()
	c.Set("legacy_raw_body", raw)
	return raw
}

func bodyJSON(c *gin.Context) map[string]any {
	out := map[string]any{}
	raw := rawBody(c)
	if len(raw) == 0 {
		return out
	}
	ct := c.GetHeader("Content-Type")
	if strings.Contains(ct, "application/x-www-form-urlencoded") {
		vals, _ := urlParseQuery(string(raw))
		for k, v := range vals {
			out[k] = v
		}
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

func urlParseQuery(s string) (map[string]string, error) {
	out := map[string]string{}
	for _, pair := range strings.Split(s, "&") {
		if pair == "" {
			continue
		}
		kv := strings.SplitN(pair, "=", 2)
		k, err := urlQueryUnescape(kv[0])
		if err != nil {
			continue
		}
		v := ""
		if len(kv) == 2 {
			v, _ = urlQueryUnescape(kv[1])
		}
		out[k] = v
	}
	return out, nil
}

func urlQueryUnescape(s string) (string, error) {
	return url.QueryUnescape(s)
}

func str(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch t := v.(type) {
	case string:
		return t
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case bool:
		if t {
			return "1"
		}
		return "0"
	case json.Number:
		return t.String()
	}
	return ""
}

func num(m map[string]any, key string) int {
	s := strings.TrimSpace(str(m, key))
	if s == "" {
		return 0
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return int(f)
	}
	return 0
}

func truthy(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// ------------------------------------------------------------------- csrf

// csrfCheck mirrors csrf_check('strict'): the token must match the session and
// must arrive either in the X-CSRF-Token header or in the csrf body field.
func (rt *legacyRuntime) csrfCheck(c *gin.Context, strict bool) bool {
	s := rt.session(c)
	got := strings.TrimSpace(c.GetHeader(csrfHeader))
	if got == "" {
		if raw := rawBody(c); len(raw) > 0 {
			var probe struct {
				CSRF string `json:"csrf"`
			}
			if json.Unmarshal(raw, &probe) == nil {
				got = strings.TrimSpace(probe.CSRF)
			}
			if got == "" {
				if vals, err := urlParseQuery(string(raw)); err == nil {
					got = strings.TrimSpace(vals["csrf"])
				}
			}
		}
	}
	if got == "" {
		if strict {
			fail(c, http.StatusForbidden, "csrf_missing", "缺少安全令牌")
			return false
		}
		// Lenient mode (login/register, mirroring PHP csrf_check('login-register')):
		// a missing token is acceptable so a freshly loaded page can submit.
		// A token that is present but wrong is still rejected below.
		return true
	}
	if !hmac.Equal([]byte(got), []byte(s.CSRF)) {
		fail(c, http.StatusForbidden, "csrf_invalid", "安全令牌无效，请刷新页面重试")
		return false
	}
	return true
}

// ------------------------------------------------------------------- users

func (rt *legacyRuntime) findUser(identifier string) *legacyUser {
	key := strings.ToLower(strings.TrimSpace(identifier))
	if key == "" {
		return nil
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if id, ok := rt.usersByName[key]; ok {
		return rt.users[id]
	}
	if id, ok := rt.usersByMail[key]; ok {
		return rt.users[id]
	}
	return nil
}

func (rt *legacyRuntime) userByID(id int) *legacyUser {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	return rt.users[id]
}

func (rt *legacyRuntime) usernameTaken(name string) bool {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	_, ok := rt.usersByName[strings.ToLower(name)]
	return ok
}

func (rt *legacyRuntime) emailTaken(mail string) bool {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	_, ok := rt.usersByMail[strings.ToLower(mail)]
	return ok
}

func (rt *legacyRuntime) createUser(name, mail, pass string) (*legacyUser, bool) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.userSeq++
	first := rt.userSeq == 1
	u := &legacyUser{
		ID:               rt.userSeq,
		Username:         name,
		Email:            mail,
		Password:         hashPassword(pass),
		IsAdmin:          first,
		IsSystem:         first,
		ThemeColor:       "#6c5ce7",
		SpectrumSegments: 64,
		SpectrumStyle:    "bar",
		BufferMode:       "normal",
		BufferChunk:      "auto",
		OnlineMode:       "global",
		CreatedAt:        time.Now(),
	}
	rt.users[u.ID] = u
	rt.usersByName[strings.ToLower(name)] = u.ID
	rt.usersByMail[strings.ToLower(mail)] = u.ID
	return u, first
}

// ------------------------------------------------------------- play quota

func (rt *legacyRuntime) rate(u *legacyUser) gin.H {
	capN := guestPlayCap
	if u != nil {
		capN = userPlayCap
	}
	today := time.Now().Format("2006-01-02")
	key := "anon|" + today
	if u != nil {
		key = "u" + strconv.Itoa(u.ID) + "|" + today
	}
	rt.mu.Lock()
	used := rt.playCount[key]
	rt.mu.Unlock()
	rem := capN - used
	if rem < 0 {
		rem = 0
	}
	return gin.H{
		"play": gin.H{"used": used, "cap": capN, "remaining": rem, "reset_at": today + " 24:00:00"},
		"api":  gin.H{"used": 0, "cap": 10000, "remaining": 10000},
	}
}

func (rt *legacyRuntime) rateCap(u *legacyUser) int {
	if u != nil {
		return userPlayCap
	}
	return guestPlayCap
}

func (rt *legacyRuntime) bumpPlay(sid string, u *legacyUser) (int, int) {
	today := time.Now().Format("2006-01-02")
	key := "anon|" + today
	if u != nil {
		key = "u" + strconv.Itoa(u.ID) + "|" + today
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.playCount[key]++
	return rt.playCount[key], rt.rateCap(u)
}

// ---------------------------------------------------------------- password

const pbkdfIterations = 120000

// hashPassword produces pbkdf2$sha256$<iters>$<salt b64>$<hash b64>.
func hashPassword(pw string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		copy(salt, []byte(randomHex(8)))
	}
	sum := pbkdf2([]byte(pw), salt, pbkdfIterations, 32)
	return "pbkdf2$sha256$" + strconv.Itoa(pbkdfIterations) + "$" +
		base64.RawStdEncoding.EncodeToString(salt) + "$" +
		base64.RawStdEncoding.EncodeToString(sum)
}

func verifyPassword(pw, stored string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 5 || parts[0] != "pbkdf2" || parts[1] != "sha256" {
		return false
	}
	iter, err := strconv.Atoi(parts[2])
	if err != nil || iter <= 0 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[3])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	got := pbkdf2([]byte(pw), salt, iter, len(want))
	return hmac.Equal(got, want)
}

// pbkdf2 implements PBKDF2-HMAC-SHA256 (RFC 2898) for block index 1 only, which
// is all a 32-byte derived key needs.
func pbkdf2(password, salt []byte, iter, keyLen int) []byte {
	prf := hmac.New(sha256.New, password)
	block := make([]byte, len(salt)+4)
	copy(block, salt)
	block[len(salt)+3] = 1
	prf.Write(block)
	u := prf.Sum(nil)
	out := make([]byte, len(u))
	copy(out, u)
	for i := 1; i < iter; i++ {
		prf.Reset()
		prf.Write(u)
		u = prf.Sum(u[:0])
		for j := range out {
			out[j] ^= u[j]
		}
	}
	if keyLen <= len(out) {
		return out[:keyLen]
	}
	return out
}

// passwordOK mirrors the PHP rule: 6-18 chars with upper, lower, digit, symbol.
func passwordOK(pw string) bool {
	if len(pw) < 6 || len(pw) > 18 {
		return false
	}
	var up, low, dig, sym bool
	for _, r := range pw {
		switch {
		case r >= 'A' && r <= 'Z':
			up = true
		case r >= 'a' && r <= 'z':
			low = true
		case r >= '0' && r <= '9':
			dig = true
		default:
			sym = true
		}
	}
	return up && low && dig && sym
}

func validEmail(s string) bool {
	at := strings.IndexByte(s, '@')
	if at <= 0 || at == len(s)-1 {
		return false
	}
	dot := strings.LastIndexByte(s, '.')
	return dot > at+1 && dot < len(s)-1 && !strings.ContainsAny(s, " \t\r\n")
}

// --------------------------------------------------------------- db bridge

// openLegacyDB opens a second pool on the same DSN so user/profile rows can be
// persisted without widening the Store interface. Demo mode returns nil.
func openLegacyDB(dsn string) *sql.DB {
	if strings.TrimSpace(dsn) == "" {
		return nil
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil
	}
	db.SetMaxOpenConns(8)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(time.Hour)
	return db
}
