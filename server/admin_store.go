package main

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
)

// errNotFound is returned by write operations when the target row is gone.
var errNotFound = errors.New("not_found")

// SongPatch carries the editable fields of a song. Every field is optional so
// a PATCH only touches what the admin panel actually sends.
type SongPatch struct {
	Title      *string  `json:"title"`
	Artist     *string  `json:"artist"`
	Album      *string  `json:"album"`
	Duration   *float64 `json:"duration"`
	CoverURL   *string  `json:"cover_url"`
	BgURL      *string  `json:"bg_url"`
	BgVideoURL *string  `json:"bg_video_url"`
	SortOrder  *int     `json:"sort_order"`
}

func (p SongPatch) empty() bool {
	return p.Title == nil && p.Artist == nil && p.Album == nil && p.Duration == nil &&
		p.CoverURL == nil && p.BgURL == nil && p.BgVideoURL == nil && p.SortOrder == nil
}

// ---------------------------------------------------------------- MySQL

func (m *MySQLStore) UpdateSong(ctx context.Context, id int, p SongPatch) (*Song, error) {
	sets := []string{}
	args := []any{}
	add := func(col string, v any) {
		sets = append(sets, col+"=?")
		args = append(args, v)
	}
	if p.Title != nil {
		add("title", *p.Title)
	}
	if p.Artist != nil {
		add("artist", *p.Artist)
	}
	if p.Album != nil {
		add("album", *p.Album)
	}
	if p.Duration != nil {
		add("duration", *p.Duration)
	}
	if p.CoverURL != nil {
		add("cover_url", *p.CoverURL)
	}
	if p.BgURL != nil {
		add("bg_url", *p.BgURL)
	}
	if p.BgVideoURL != nil {
		add("bg_video_url", *p.BgVideoURL)
	}
	if p.SortOrder != nil {
		add("sort_order", *p.SortOrder)
	}
	if len(sets) > 0 {
		args = append(args, id)
		q := "UPDATE songs SET " + strings.Join(sets, ", ") + " WHERE id=?"
		if _, err := m.db.ExecContext(ctx, q, args...); err != nil {
			return nil, err
		}
	}
	song, err := m.Song(ctx, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errNotFound
		}
		return nil, err
	}
	return song, nil
}

func (m *MySQLStore) UpdateSettings(ctx context.Context, kv map[string]string) error {
	if len(kv) == 0 {
		return nil
	}
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, "INSERT INTO settings (`key`,`value`) VALUES (?,?) ON DUPLICATE KEY UPDATE `value`=VALUES(`value`)")
	if err != nil {
		return err
	}
	defer stmt.Close()
	keys := make([]string, 0, len(kv))
	for k := range kv {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if _, err := stmt.ExecContext(ctx, k, kv[k]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

const chorusCols = "song_id,start_time,end_time,image_url,video_url,spectrum_color,lyric_color,hide_lyrics,hide_info,hide_controls,video_delay,spectrum_mode,lyric_pos,lyric_dist,progress_pos,info_pos,info_dist"

func chorusArgs(m ChorusMarker) []any {
	return []any{
		m.SongID, m.StartTime, m.EndTime, m.ImageURL, m.VideoURL, m.SpectrumColor, m.LyricColor,
		m.HideLyrics, m.HideInfo, m.HideControls, m.VideoDelay, m.SpectrumMode, m.LyricPos,
		m.LyricDist, m.ProgressPos, m.InfoPos, m.InfoDist,
	}
}

func (m *MySQLStore) AddChorus(ctx context.Context, songID int, c ChorusMarker) (*ChorusMarker, error) {
	c.SongID = songID
	q := "INSERT INTO chorus_markers (" + chorusCols + ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
	res, err := m.db.ExecContext(ctx, q, chorusArgs(c)...)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	c.ID = int(id)
	return &c, nil
}

func (m *MySQLStore) UpdateChorus(ctx context.Context, id int, c ChorusMarker) (*ChorusMarker, error) {
	q := "UPDATE chorus_markers SET start_time=?,end_time=?,image_url=?,video_url=?,spectrum_color=?,lyric_color=?,hide_lyrics=?,hide_info=?,hide_controls=?,video_delay=?,spectrum_mode=?,lyric_pos=?,lyric_dist=?,progress_pos=?,info_pos=?,info_dist=? WHERE id=?"
	args := chorusArgs(c)[1:]
	args = append(args, id)
	res, err := m.db.ExecContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		var exists int
		if err := m.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM chorus_markers WHERE id=?", id).Scan(&exists); err == nil && exists == 0 {
			return nil, errNotFound
		}
	}
	c.ID = id
	return &c, nil
}

func (m *MySQLStore) DeleteChorus(ctx context.Context, id int) error {
	res, err := m.db.ExecContext(ctx, "DELETE FROM chorus_markers WHERE id=?", id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return errNotFound
	}
	return nil
}

// ---------------------------------------------------------------- demo

// demoDefaults are the settings a fresh demo store exposes.
var demoDefaults = map[string]string{
	"default_theme_color":       "#6c5ce7",
	"default_spectrum_segments": "64",
	"spectrum_style":            "bar",
	"spectrum_color_mode":       "solid",
	"spectrum_mode":             "topbottom",
	"spectrum_color":            "#6c5ce7",
	"spectrum_chorus_color":     "#ff4d6d",
	"lyric_color":               "#eef1f6",
	"chorus_lyric_color":        "#6c5ce7",
	"default_cover":             "",
	"default_bg":                "",
	"default_bg_video":          "",
	"site_name":                 "MusicWeb",
}

func (d *DemoStore) UpdateSong(_ context.Context, id int, p SongPatch) (*Song, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for i := range d.songs {
		if d.songs[i].ID != id {
			continue
		}
		s := &d.songs[i]
		if p.Title != nil {
			s.Title = *p.Title
		}
		if p.Artist != nil {
			s.Artist = *p.Artist
		}
		if p.Album != nil {
			s.Album = *p.Album
		}
		if p.Duration != nil {
			s.Duration = *p.Duration
		}
		if p.CoverURL != nil {
			s.CoverURL = *p.CoverURL
		}
		if p.BgURL != nil {
			s.BgURL = *p.BgURL
		}
		if p.BgVideoURL != nil {
			s.BgVideoURL = *p.BgVideoURL
		}
		if p.SortOrder != nil {
			s.SortOrder = *p.SortOrder
		}
		cp := *s
		return &cp, nil
	}
	return nil, errNotFound
}

func (d *DemoStore) UpdateSettings(_ context.Context, kv map[string]string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.settings == nil {
		d.settings = map[string]string{}
	}
	for k, v := range kv {
		d.settings[k] = v
	}
	return nil
}

func (d *DemoStore) AddChorus(_ context.Context, songID int, c ChorusMarker) (*ChorusMarker, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	c.SongID = songID
	maxID := 0
	for _, list := range d.chorus {
		for _, m := range list {
			if m.ID > maxID {
				maxID = m.ID
			}
		}
	}
	c.ID = maxID + 1
	list := d.chorus[songID]
	d.chorus[songID] = append(list, c)
	sort.SliceStable(d.chorus[songID], func(i, j int) bool {
		return d.chorus[songID][i].StartTime < d.chorus[songID][j].StartTime
	})
	cp := c
	return &cp, nil
}

func (d *DemoStore) UpdateChorus(_ context.Context, id int, c ChorusMarker) (*ChorusMarker, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for songID, list := range d.chorus {
		for i := range list {
			if list[i].ID != id {
				continue
			}
			c.ID = id
			c.SongID = list[i].SongID
			list[i] = c
			d.chorus[songID] = list
			cp := c
			return &cp, nil
		}
	}
	return nil, errNotFound
}

func (d *DemoStore) DeleteChorus(_ context.Context, id int) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	for songID, list := range d.chorus {
		for i := range list {
			if list[i].ID != id {
				continue
			}
			d.chorus[songID] = append(list[:i:i], list[i+1:]...)
			return nil
		}
	}
	return errNotFound
}
