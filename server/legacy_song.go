package main

// api/song.php, api/lrc.php, api/yrc.php, api/chorus.php, api/play.php

import (
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

// ------------------------------------------------------------- api/song.php

func (L *legacyHandlers) song(c *gin.Context) {
	if c.Request.Method != http.MethodGet {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	ctx := c.Request.Context()
	u := L.rt.user(c)
	isAdmin := u != nil && (u.IsAdmin || u.IsSystem)

	// Single song by id.
	if v := strings.TrimSpace(c.Query("id")); v != "" {
		id, err := strconv.Atoi(v)
		if err != nil || id <= 0 {
			fail(c, http.StatusBadRequest, "bad_id", "")
			return
		}
		s, err := L.app.store.Song(ctx, id)
		if err != nil || s == nil {
			fail(c, http.StatusNotFound, "not_found", "")
			return
		}
		if !L.hiddenVisible(c, s) {
			fail(c, http.StatusNotFound, "not_found", "")
			return
		}
		L.decorateSong(s, u, isAdmin)
		okJSON(c, gin.H{"song": s, "is_admin": isAdmin})
		return
	}

	// Single song by uuid.
	if v := strings.TrimSpace(c.Query("uuid")); v != "" {
		s := L.rt.songByUUID(c, v)
		if s == nil {
			fail(c, http.StatusForbidden, "uuid_expired", "")
			return
		}
		if !L.hiddenVisible(c, s) {
			fail(c, http.StatusNotFound, "not_found", "")
			return
		}
		L.decorateSong(s, u, isAdmin)
		lite := *s
		okJSON(c, gin.H{"song": &lite, "via_uuid": true})
		return
	}

	q := strings.TrimSpace(c.Query("q"))
	scope := strings.TrimSpace(c.Query("scope"))
	sortBy := strings.TrimSpace(c.Query("sort"))
	if scope == "mine" {
		if u == nil {
			fail(c, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
	}

	songs, err := L.app.store.Songs(ctx, "", string(sortKeyToSQL(sortBy)), 0)
	if err != nil {
		fail(c, http.StatusInternalServerError, "server_error", "")
		return
	}

	out := make([]Song, 0, len(songs))
	lq := strings.ToLower(q)
	for i := range songs {
		s := &songs[i]
		if scope == "mine" {
			if !isAdmin && s.UploaderID != u.ID {
				continue
			}
		} else if !L.hiddenVisible(c, s) {
			continue
		}
		if lq != "" {
			hay := strings.ToLower(s.Title + "\x00" + s.Artist + "\x00" + s.Album)
			if !strings.Contains(hay, lq) {
				continue
			}
		}
		L.decorateSong(s, u, isAdmin)
		out = append(out, *s)
	}
	sortSongs(out, sortBy)
	okJSON(c, gin.H{"songs": out, "is_admin": isAdmin})
}

func sortKeyToSQL(k string) string { return k }

// decorateSong applies the field visibility rules of api/song.php.
func (L *legacyHandlers) decorateSong(s *Song, u *legacyUser, isAdmin bool) {
	guest := u == nil
	if guest {
		s.BgURL, s.BgVideoURL = "", ""
	}
	if !isAdmin {
		s.IsUploader = u != nil && s.UploaderID == u.ID
		s.UploaderID = 0
	}
}

func sortSongs(list []Song, key string) {
	switch key {
	case "id_asc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].ID < list[j].ID })
	case "id_desc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].ID > list[j].ID })
	case "title_asc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].Title < list[j].Title })
	case "title_desc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].Title > list[j].Title })
	case "duration_asc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].Duration < list[j].Duration })
	case "duration_desc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].Duration > list[j].Duration })
	case "created_desc":
		sort.SliceStable(list, func(i, j int) bool { return list[i].CreatedAt > list[j].CreatedAt })
	}
}

// -------------------------------------------------------- api/lrc / yrc.php

func (L *legacyHandlers) rawLyric(kind string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method != http.MethodGet {
			fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
			return
		}
		id, err := strconv.Atoi(strings.TrimSpace(c.Query("id")))
		if err != nil || id <= 0 {
			fail(c, http.StatusBadRequest, "bad_id", "")
			return
		}
		c.Header("Content-Type", "text/plain; charset=utf-8")
		c.Header("Cache-Control", "no-store")
		s, err := L.app.store.Song(c.Request.Context(), id)
		if err != nil || s == nil {
			c.String(http.StatusOK, "")
			return
		}
		if !L.hiddenVisible(c, s) {
			c.String(http.StatusOK, "")
			return
		}
		payload, err := L.app.store.Lyrics(c.Request.Context(), s)
		body := ""
		if err == nil {
			if kind == "yrc" {
				body = payload.YRC
			} else {
				body = payload.LRC
			}
		}
		c.String(http.StatusOK, body)
	}
}

// ---------------------------------------------------------- api/chorus.php

func (L *legacyHandlers) chorus(c *gin.Context) {
	if c.Request.Method != http.MethodGet {
		fail(c, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	s, _ := L.visitSong(c)
	if s == nil || !L.hiddenVisible(c, s) {
		okJSON(c, gin.H{"markers": []ChorusMarker{}})
		return
	}
	markers, err := L.app.store.Chorus(c.Request.Context(), s.ID)
	if err != nil || markers == nil {
		markers = []ChorusMarker{}
	}
	for i := range markers {
		if markers[i].SpectrumMode == "" {
			markers[i].SpectrumMode = "topbottom"
		}
	}
	okJSON(c, gin.H{"markers": markers})
}

// ------------------------------------------------------------ api/play.php

func (L *legacyHandlers) play(c *gin.Context) {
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
	ctx := c.Request.Context()
	s, err := L.app.store.Song(ctx, id)
	if err != nil || s == nil || !L.hiddenVisible(c, s) {
		fail(c, http.StatusNotFound, "not_found", "")
		return
	}
	u := L.rt.user(c)
	if u == nil || !(u.IsAdmin || u.IsSystem) {
		used, capN := L.rt.playCountOf(c, u)
		if used >= capN {
			c.JSON(http.StatusForbidden, gin.H{
				"ok":      false,
				"limited": true,
				"rate":    L.rt.rate(u),
				"message": "今日额度已用尽，登录后可提升至 500 次/日",
			})
			return
		}
	}
	L.rt.bumpPlay(strconv.Itoa(s.ID), u)
	okJSON(c, gin.H{"rate": L.rt.rate(u)})
}
