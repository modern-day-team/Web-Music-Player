package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// NetEase is the only online provider wired up for the core-first release.
// The original project aggregated six providers through includes/online_direct.php;
// this proxy keeps the same normalized response shape so more providers can be
// added behind the same endpoints later.
const (
	neSearchURL = "https://music.163.com/api/search/get/"
	neLyricURL  = "https://music.163.com/api/song/lyric"
	neOuterURL  = "https://music.163.com/song/media/outer/url"
)

var onlineClient = &http.Client{Timeout: 12 * time.Second}

func onlineRequest(rawURL string) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")
	req.Header.Set("Accept", "application/json, text/plain, */*")
	return onlineClient.Do(req)
}

type neSearchResp struct {
	Code   int `json:"code"`
	Result struct {
		SongCount int `json:"songCount"`
		Songs     []struct {
			ID       int    `json:"id"`
			Name     string `json:"name"`
			Duration int    `json:"duration"`
			Artists  []struct {
				Name string `json:"name"`
			} `json:"artists"`
			Album struct {
				Name   string `json:"name"`
				PicURL string `json:"picUrl"`
			} `json:"album"`
		} `json:"songs"`
	} `json:"result"`
}

func (a *App) onlineSearch(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if q == "" {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "missing_query"})
		return
	}
	source := strings.ToLower(c.DefaultQuery("source", "netease"))
	if source != "netease" {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "unsupported_source", "detail": "核心版仅接入网易云；其余音源可在 online.go 中按同一响应结构扩展"})
		return
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	if page < 1 {
		page = 1
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if limit < 1 || limit > 50 {
		limit = 20
	}
	u := fmt.Sprintf("%s?s=%s&type=1&offset=%d&limit=%d", neSearchURL, url.QueryEscape(q), (page-1)*limit, limit)
	resp, err := onlineRequest(u)
	if err != nil {
		log.Printf("[musicweb] online search upstream: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_error"})
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_read_error"})
		return
	}
	var parsed neSearchResp
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.Code != 200 {
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_bad_response"})
		return
	}
	tracks := make([]OnlineTrack, 0, len(parsed.Result.Songs))
	for _, s := range parsed.Result.Songs {
		names := make([]string, 0, len(s.Artists))
		for _, ar := range s.Artists {
			names = append(names, ar.Name)
		}
		tracks = append(tracks, OnlineTrack{
			ID:       strconv.Itoa(s.ID),
			Title:    s.Name,
			Artist:   strings.Join(names, " / "),
			Album:    s.Album.Name,
			Duration: float64(s.Duration) / 1000,
			CoverURL: strings.Replace(s.Album.PicURL, "http://", "https://", 1),
			Source:   "netease",
			URL:      "/api/online/stream?id=" + strconv.Itoa(s.ID),
		})
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "tracks": tracks, "total": parsed.Result.SongCount, "source": source, "page": page})
}

func (a *App) onlineLyric(c *gin.Context) {
	id := strings.TrimSpace(c.Query("id"))
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "missing_id"})
		return
	}
	u := fmt.Sprintf("%s?id=%s&lv=-1&kv=-1&tv=-1", neLyricURL, url.QueryEscape(id))
	resp, err := onlineRequest(u)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_error"})
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_read_error"})
		return
	}
	var parsed struct {
		LRC  struct{ Lyric string } `json:"lrc"`
		YRC  struct{ Lyric string } `json:"yrc"`
		TLRC struct{ Lyric string } `json:"tlyric"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_bad_response"})
		return
	}
	if parsed.LRC.Lyric == "" && parsed.YRC.Lyric == "" {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "lyric_not_found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "lrc": parsed.LRC.Lyric, "yrc": parsed.YRC.Lyric, "translation": parsed.TLRC.Lyric})
}

func (a *App) onlineStream(c *gin.Context) {
	id := strings.TrimSpace(c.Query("id"))
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "missing_id"})
		return
	}
	u := fmt.Sprintf("%s?id=%s.mp3", neOuterURL, url.QueryEscape(id))
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"ok": false, "error": "bad_request"})
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")
	if r := c.GetHeader("Range"); r != "" {
		req.Header.Set("Range", r)
	}
	resp, err := onlineClient.Do(req)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "upstream_error"})
		return
	}
	defer resp.Body.Close()

	ctype := resp.Header.Get("Content-Type")
	if resp.StatusCode >= 400 || (!strings.HasPrefix(ctype, "audio/") && !strings.HasPrefix(ctype, "application/octet-stream")) {
		// NetEase returns a tiny HTML page for unavailable tracks.
		log.Printf("[online] track %s unavailable: status=%d type=%s", id, resp.StatusCode, ctype)
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "error": "track_unavailable", "detail": "该曲目无法获取播放地址（可能需要会员或已下架）"})
		return
	}
	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control"} {
		if v := resp.Header.Get(h); v != "" {
			c.Header(h, v)
		}
	}
	c.Status(resp.StatusCode)
	if _, err := io.Copy(c.Writer, resp.Body); err != nil {
		log.Printf("[online] stream copy aborted: %v", err)
	}
}
