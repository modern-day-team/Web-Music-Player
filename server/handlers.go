package main

import (
	"database/sql"
	"errors"
	"log"
	"mime"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

func (a *App) listSongs(c *gin.Context) {
	limit := 500
	if v, err := strconv.Atoi(c.Query("limit")); err == nil && v > 0 {
		limit = v
	}
	songs, err := a.store.Songs(c.Request.Context(), c.Query("q"), c.Query("sort"), limit)
	if err != nil {
		log.Printf("[musicweb] listSongs: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "db_error"})
		return
	}
	for i := range songs {
		songs[i].StreamURL = a.streamURL(&songs[i])
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "songs": songs, "total": len(songs)})
}

func (a *App) getSong(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	s, err := a.store.Song(c.Request.Context(), id)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, sql.ErrNoRows) {
			status = http.StatusNotFound
		}
		c.JSON(status, gin.H{"ok": false, "error": "song_not_found"})
		return
	}
	s.StreamURL = a.streamURL(s)
	c.JSON(http.StatusOK, gin.H{"ok": true, "song": s})
}

func (a *App) getLyric(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	s, err := a.store.Song(c.Request.Context(), id)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "song_not_found"})
		return
	}
	l, err := a.store.Lyrics(c.Request.Context(), s)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "lyric_error"})
		return
	}
	if l.LRC == "" && l.YRC == "" {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "lyric_not_found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "lrc": l.LRC, "yrc": l.YRC, "song_id": id})
}

func (a *App) getChorus(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	list, err := a.store.Chorus(c.Request.Context(), id)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "db_error"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "markers": list})
}

func (a *App) getSettings(c *gin.Context) {
	m, err := a.store.Settings(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "db_error"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "settings": m})
}

func (a *App) listPlaylists(c *gin.Context) {
	list, err := a.store.Playlists(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"ok": true, "playlists": []Playlist{}})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "playlists": list})
}

func (a *App) stream(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	exp, _ := strconv.ParseInt(c.Query("exp"), 10, 64)
	if !a.verifyStream(id, exp, c.Query("tk")) {
		c.JSON(http.StatusForbidden, gin.H{"ok": false, "error": "invalid_stream_token"})
		return
	}
	s, err := a.store.Song(c.Request.Context(), id)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "song_not_found"})
		return
	}
	af, err := a.store.OpenAudio(s)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "audio_missing"})
		return
	}
	defer af.Close()

	ctype := audioContentType(af.Name)
	c.Header("Content-Type", ctype)
	c.Header("Accept-Ranges", "bytes")
	c.Header("Cache-Control", "private, max-age=300")
	http.ServeContent(c.Writer, c.Request, af.Name, time.Time{}, af.Reader)
}

// audioContentType avoids relying on the OS registry (Windows mime lookup can
// return unexpected values), preferring explicit audio types.
func audioContentType(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".m4a":
		return "audio/mp4"
	case ".aac":
		return "audio/aac"
	case ".flac":
		return "audio/flac"
	case ".ogg":
		return "audio/ogg"
	}
	if t := mime.TypeByExtension(filepath.Ext(name)); t != "" {
		return t
	}
	return "application/octet-stream"
}
