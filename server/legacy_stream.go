package main

// api/stream_token.php, api/stream_get.php (AES-256-CTR), api/stream.php

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	streamTokenShort = 30 * time.Second
	streamTokenLong  = 600 * time.Second
	largeStreamBytes = 10 * 1024 * 1024
)

type streamGrant struct {
	Token     string
	SongID    int
	IP        string
	Expires   time.Time
	FileSize  int64
	IsLarge   bool
	Created   time.Time
	fullReads int
}

type legacyTokenStore struct {
	mu     sync.Mutex
	grants map[string]*streamGrant
}

func (ts *legacyTokenStore) put(g *streamGrant) {
	ts.mu.Lock()
	ts.grants[g.Token] = g
	ts.mu.Unlock()
}

func (ts *legacyTokenStore) get(tok string) *streamGrant {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	g, ok := ts.grants[tok]
	if !ok {
		return nil
	}
	if time.Now().After(g.Expires) {
		delete(ts.grants, tok)
		return nil
	}
	return g
}

func (ts *legacyTokenStore) touch(g *streamGrant, d time.Duration) {
	ts.mu.Lock()
	if g.Expires.Before(time.Now().Add(d)) {
		g.Expires = time.Now().Add(d)
	}
	ts.mu.Unlock()
}

var (
	sharedStreams = &legacyTokenStore{grants: map[string]*streamGrant{}}
	sharedVideos  = &legacyTokenStore{grants: map[string]*streamGrant{}}
	sharedDl      = &legacyTokenStore{grants: map[string]*streamGrant{}}
)

func clientIP(c *gin.Context) string {
	if v := strings.TrimSpace(c.GetHeader("X-Forwarded-For")); v != "" {
		if i := strings.IndexByte(v, ','); i > 0 {
			v = v[:i]
		}
		return strings.TrimSpace(v)
	}
	if v := strings.TrimSpace(c.GetHeader("X-Real-IP")); v != "" {
		return v
	}
	host, _, err := net.SplitHostPort(c.Request.RemoteAddr)
	if err != nil {
		return c.Request.RemoteAddr
	}
	return host
}

// streamKeys derives the AES-CTR key and IV exactly as the browser does:
// key = SHA-256(token + "|stream"), nonce = SHA-256(token + "|iv")[:12].
func streamKeys(token string) (key []byte, iv []byte) {
	kh := sha256.Sum256([]byte(token + "|stream"))
	ih := sha256.Sum256([]byte(token + "|iv"))
	return kh[:], ih[:12]
}

func ctrCipher(token string) (cipher.Stream, error) {
	key, nonce := streamKeys(token)
	blk, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	iv := make([]byte, 16)
	copy(iv, nonce) // remaining 4 bytes stay zero: counter starts at 0
	return cipher.NewCTR(blk, iv), nil
}

// ctrStreamAt returns a keystream positioned at the given byte offset.
func ctrStreamAt(token string, offset int64) (cipher.Stream, error) {
	key, nonce := streamKeys(token)
	blk, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	iv := make([]byte, 16)
	copy(iv, nonce)
	block := offset / aes.BlockSize
	binary.BigEndian.PutUint32(iv[12:], uint32(block))
	s := cipher.NewCTR(blk, iv)
	if rem := int(offset % aes.BlockSize); rem > 0 {
		junk := make([]byte, rem)
		s.XORKeyStream(junk, junk)
	}
	return s, nil
}

var safeSongPath = regexp.MustCompile(`(?i)\.(mp3|wav|m4a|aac|flac|ogg)$`)

func (L *legacyHandlers) streamToken(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if u := L.rt.user(c); u != nil {
		if !L.rt.csrfCheck(c, true) {
			return
		}
	}
	body := bodyJSON(c)
	id := num(body, "id")
	if id <= 0 {
		fail(c, http.StatusBadRequest, "bad_id", "")
		return
	}
	s, err := L.app.store.Song(c.Request.Context(), id)
	if err != nil || s == nil || !L.hiddenVisible(c, s) {
		fail(c, http.StatusForbidden, "forbidden", "")
		return
	}
	if !safeSongPath.MatchString(strings.TrimSpace(s.FilePath)) {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	var size int64
	if f, err := L.app.store.OpenAudio(s); err == nil {
		size = f.Size
		f.Close()
	}
	isLarge := size > largeStreamBytes
	ttl := streamTokenShort
	if isLarge {
		ttl = streamTokenLong
	}
	tok := randomHex(24)
	g := &streamGrant{Token: tok, SongID: id, IP: clientIP(c), Expires: time.Now().Add(ttl), FileSize: size, IsLarge: isLarge, Created: time.Now()}
	sharedStreams.put(g)
	noCache(c)
	okJSON(c, gin.H{"token": tok, "exp": g.Expires.Unix(), "file_size": size, "is_large": isLarge})
}

func (L *legacyHandlers) streamGet(c *gin.Context) {
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	tok := strings.TrimSpace(c.Query("tk"))
	if tok == "" {
		fail(c, http.StatusForbidden, "token_expired", "")
		return
	}
	g := sharedStreams.get(tok)
	if g == nil {
		fail(c, http.StatusForbidden, "token_expired", "")
		return
	}
	if g.IP != "" && g.IP != clientIP(c) {
		fail(c, http.StatusForbidden, "bad_ip", "")
		return
	}
	s, err := L.app.store.Song(c.Request.Context(), g.SongID)
	if err != nil || s == nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	if !safeSongPath.MatchString(strings.TrimSpace(s.FilePath)) {
		fail(c, http.StatusBadRequest, "bad_path", "")
		return
	}
	f, err := L.app.store.OpenAudio(s)
	if err != nil || f == nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	defer f.Close()
	total := f.Size

	start, end, ok := parseRange(c.GetHeader("Range"), total)
	if !ok {
		c.Header("Content-Range", "bytes */"+strconv.FormatInt(total, 10))
		c.Status(http.StatusRequestedRangeNotSatisfiable)
		return
	}
	if _, err := f.Reader.Seek(start, io.SeekStart); err != nil {
		fail(c, http.StatusNotFound, "read_failed", "")
		return
	}
	stream, err := ctrStreamAt(tok, start)
	if err != nil {
		fail(c, http.StatusInternalServerError, "encrypt_failed", "")
		return
	}
	length := end - start + 1

	c.Header("Content-Type", "application/octet-stream")
	c.Header("Accept-Ranges", "bytes")
	c.Header("Content-Length", strconv.FormatInt(length, 10))
	c.Header("Cache-Control", "no-store")
	if c.GetHeader("Range") != "" {
		c.Header("Content-Range", "bytes "+strconv.FormatInt(start, 10)+"-"+strconv.FormatInt(end, 10)+"/"+strconv.FormatInt(total, 10))
		c.Status(http.StatusPartialContent)
	} else {
		c.Status(http.StatusOK)
	}
	sharedStreams.touch(g, 5*time.Minute)

	buf := make([]byte, 256*1024)
	remaining := length
	for remaining > 0 {
		n := int64(len(buf))
		if n > remaining {
			n = remaining
		}
		got, rerr := io.ReadFull(f.Reader, buf[:n])
		if got > 0 {
			stream.XORKeyStream(buf[:got], buf[:got])
			if _, werr := c.Writer.Write(buf[:got]); werr != nil {
				return
			}
			remaining -= int64(got)
		}
		if rerr != nil {
			return
		}
	}
}

// parseRange handles "bytes=a-b", "bytes=a-" and "bytes=-n".
func parseRange(h string, total int64) (int64, int64, bool) {
	if total <= 0 {
		return 0, 0, false
	}
	h = strings.TrimSpace(h)
	if h == "" {
		return 0, total - 1, true
	}
	if !strings.HasPrefix(h, "bytes=") {
		return 0, 0, false
	}
	spec := strings.TrimPrefix(h, "bytes=")
	if i := strings.IndexByte(spec, ','); i >= 0 {
		spec = spec[:i]
	}
	parts := strings.SplitN(spec, "-", 2)
	if len(parts) != 2 {
		return 0, 0, false
	}
	a, b := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	if a == "" {
		n, err := strconv.ParseInt(b, 10, 64)
		if err != nil || n <= 0 {
			return 0, 0, false
		}
		if n > total {
			n = total
		}
		return total - n, total - 1, true
	}
	start, err := strconv.ParseInt(a, 10, 64)
	if err != nil || start < 0 || start >= total {
		return 0, 0, false
	}
	end := total - 1
	if b != "" {
		v, err := strconv.ParseInt(b, 10, 64)
		if err != nil || v < start {
			return 0, 0, false
		}
		if v < end {
			end = v
		}
	}
	return start, end, true
}

// ---------------------------------------------------------- api/stream.php
// Full-file AES-CTR payload encoded as base64 for the MediaSource fallback.

func (L *legacyHandlers) streamFull(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, true) {
		return
	}
	body := bodyJSON(c)
	id := num(body, "id")
	tk := strings.TrimSpace(str(body, "tk"))
	if id <= 0 {
		fail(c, http.StatusBadRequest, "bad_id", "")
		return
	}
	if tk == "" {
		fail(c, http.StatusBadRequest, "no_token", "")
		return
	}
	g := sharedStreams.get(tk)
	if g == nil || g.SongID != id {
		fail(c, http.StatusForbidden, "bad_token", "")
		return
	}
	s, err := L.app.store.Song(c.Request.Context(), id)
	if err != nil || s == nil || !L.hiddenVisible(c, s) {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	if !safeSongPath.MatchString(strings.TrimSpace(s.FilePath)) {
		fail(c, http.StatusBadRequest, "bad_path", "")
		return
	}
	audio, err := L.app.store.OpenAudio(s)
	if err != nil || audio == nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	defer audio.Close()
	raw, err := io.ReadAll(audio.Reader)
	if err != nil {
		fail(c, http.StatusInternalServerError, "read_failed", "")
		return
	}
	stream, err := ctrCipher(tk)
	if err != nil {
		fail(c, http.StatusInternalServerError, "encrypt_failed", "")
		return
	}
	stream.XORKeyStream(raw, raw)
	key, _ := streamKeys(tk)
	noCache(c)
	okJSON(c, gin.H{
		"id":           id,
		"data":         base64.StdEncoding.EncodeToString(raw),
		"iv":           base64.StdEncoding.EncodeToString(make([]byte, 12)),
		"key":          hex.EncodeToString(key),
		"enc":          "aes-256-ctr",
		"content_type": audioContentType(s.FilePath),
		"bytes":        len(raw),
		"duration":     s.Duration,
	})
}

// ---------------------------------------------------------------- video toks

func (L *legacyHandlers) videoToken(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	body := bodyJSON(c)
	url := strings.TrimSpace(str(body, "url"))
	if url == "" {
		url = strings.TrimSpace(c.Query("url"))
	}
	if url == "" {
		fail(c, http.StatusBadRequest, "no_url", "未提供视频地址")
		return
	}
	tok := randomHex(24)
	sharedVideos.put(&streamGrant{Token: tok, IP: clientIP(c), Expires: time.Now().Add(10 * time.Second), Created: time.Now()})
	sharedVideos.mu.Lock()
	if g := sharedVideos.grants[tok]; g != nil {
		g.FileSize = int64(len(url))
	}
	sharedVideos.mu.Unlock()
	videoURLs.Lock()
	videoURLs.m[tok] = url
	videoURLs.Unlock()
	okJSON(c, gin.H{"token": tok})
}

var videoURLs = struct {
	sync.Mutex
	m map[string]string
}{m: map[string]string{}}

func (L *legacyHandlers) video(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, true) {
		return
	}
	body := bodyJSON(c)
	tk := strings.TrimSpace(str(body, "tk"))
	g := sharedVideos.get(tk)
	videoURLs.Lock()
	target := videoURLs.m[tk]
	delete(videoURLs.m, tk)
	videoURLs.Unlock()
	if g == nil || target == "" {
		fail(c, http.StatusForbidden, "bad_token", "")
		return
	}
	if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
		serveRemoteVideo(c, target)
		return
	}
	// Local media path: resolve under the media root and refuse escapes.
	path := filepath.Clean(target)
	if strings.Contains(path, "..") {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	full := filepath.Join(L.app.cfg.MediaRoot, path)
	f, err := os.Open(full)
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	c.Header("Content-Type", videoContentType(full))
	http.ServeContent(c.Writer, c.Request, filepath.Base(full), st.ModTime(), f)
}

func (L *legacyHandlers) downloadToken(c *gin.Context) {
	if c.Request.Method != http.MethodPost {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if !L.rt.csrfCheck(c, true) {
		return
	}
	body := bodyJSON(c)
	id := num(body, "id")
	if id <= 0 {
		fail(c, http.StatusBadRequest, "bad_id", "")
		return
	}
	s, err := L.app.store.Song(c.Request.Context(), id)
	if err != nil || s == nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	if !L.hiddenVisible(c, s) {
		fail(c, http.StatusForbidden, "forbidden", "无权下载该歌曲")
		return
	}
	if s.AllowDownload == 0 && !L.canBypassDownload(c, s) {
		fail(c, http.StatusForbidden, "download_disabled", "该歌曲不允许下载")
		return
	}
	tok := randomHex(32)
	sharedDl.put(&streamGrant{Token: tok, SongID: id, IP: clientIP(c), Expires: time.Now().Add(10 * time.Second), Created: time.Now()})
	okJSON(c, gin.H{"token": tok, "download_rate": gin.H{"used": 0, "cap": 50, "remaining": 50}})
}

func (L *legacyHandlers) download(c *gin.Context) {
	tk := strings.TrimSpace(c.Query("tk"))
	idq := strings.TrimSpace(c.Query("id"))
	if tk == "" {
		body := bodyJSON(c)
		if v := strings.TrimSpace(str(body, "tk")); v != "" {
			tk = v
		}
		if idq == "" {
			idq = strconv.Itoa(num(body, "id"))
		}
	}
	g := sharedDl.get(tk)
	if g == nil {
		fail(c, http.StatusForbidden, "bad_token", "")
		return
	}
	if idq != "" && idq != "0" {
		if id, err := strconv.Atoi(idq); err == nil && id != g.SongID {
			fail(c, http.StatusForbidden, "bad_token", "")
			return
		}
	}
	s, err := L.app.store.Song(c.Request.Context(), g.SongID)
	if err != nil || s == nil {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	if !safeSongPath.MatchString(strings.TrimSpace(s.FilePath)) {
		fail(c, http.StatusBadRequest, "bad_path", "")
		return
	}
	f, err := L.app.store.OpenAudio(s)
	if err != nil || f == nil {
		fail(c, http.StatusNotFound, "missing", "")
		return
	}
	defer f.Close()
	name := s.Artist
	if name != "" {
		name += " - "
	}
	name += s.Title + filepath.Ext(s.FilePath)
	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Disposition", `attachment; filename="`+url.PathEscape(name)+`"`)
	http.ServeContent(c.Writer, c.Request, name, time.Now(), f.Reader)
}

func videoContentType(p string) string {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".ogv", ".ogg":
		return "video/ogg"
	case ".mov":
		return "video/quicktime"
	}
	return "application/octet-stream"
}

func init() {
	// crypto/rand is the only entropy source we rely on; fail loudly if broken.
	if _, err := rand.Read(make([]byte, 8)); err != nil {
		panic(err)
	}
}
