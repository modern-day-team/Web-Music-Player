package main

// Adapters that let the legacy api/online_music.php endpoint reuse the NetEase
// implementation in online.go. Those handlers work on *gin.Context, while the
// legacy dispatcher only has a context.Context, so these helpers take the raw
// context and return plain values.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// searchOnline returns normalized tracks for a keyword query.
func (a *App) searchOnline(ctx context.Context, name string, limit int) ([]OnlineTrack, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return []OnlineTrack{}, nil
	}
	if limit < 1 || limit > 50 {
		limit = 30
	}
	u := fmt.Sprintf("%s?s=%s&type=1&offset=0&limit=%d", neSearchURL, url.QueryEscape(name), limit)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")
	resp, err := onlineClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	var parsed neSearchResp
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.Code != 200 {
		return nil, fmt.Errorf("upstream_bad_response")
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
	return tracks, nil
}

// onlineURL resolves a NetEase song id to a playable media URL by following the
// outer-url redirect.
func (a *App) onlineURL(ctx context.Context, id string) (string, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return "", fmt.Errorf("bad_id")
	}
	// Verify the id is numeric to avoid SSRF via crafted values.
	if _, err := strconv.Atoi(id); err != nil {
		return "", fmt.Errorf("bad_id")
	}
	u := neOuterURL + "?id=" + url.QueryEscape(id)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")
	resp, err := onlineClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return "", fmt.Errorf("upstream_%d", resp.StatusCode)
	}
	if resp.Request != nil && resp.Request.URL != nil {
		final := resp.Request.URL.String()
		if strings.Contains(final, "music.163.com") && strings.Contains(final, "outer") {
			return "", fmt.Errorf("no_url")
		}
		return final, nil
	}
	return u, nil
}

// onlineLyricText fetches the LRC text for a NetEase song id.
func (a *App) onlineLyricText(ctx context.Context, id string) (string, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return "", fmt.Errorf("bad_id")
	}
	if _, err := strconv.Atoi(id); err != nil {
		return "", fmt.Errorf("bad_id")
	}
	u := fmt.Sprintf("%s?id=%s&lv=-1&kv=-1&tv=-1", neLyricURL, url.QueryEscape(id))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")
	resp, err := onlineClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return "", err
	}
	var parsed struct {
		Lrc struct {
			Lyric string `json:"lyric"`
		} `json:"lrc"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", err
	}
	return parsed.Lrc.Lyric, nil
}
