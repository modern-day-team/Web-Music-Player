package main

import (
	"bytes"
	"context"
	"database/sql"
	"embed"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// AudioFile is a seekable audio payload (file on disk or in-memory demo WAV).
type AudioFile struct {
	Reader io.ReadSeeker
	Size   int64
	Name   string
	Closer io.Closer
}

func (a *AudioFile) Close() error {
	if a.Closer != nil {
		return a.Closer.Close()
	}
	return nil
}

// Store is the data source used by the HTTP layer. MySQLStore is the
// production implementation; DemoStore keeps the app runnable without MySQL.
type Store interface {
	Songs(ctx context.Context, q, sortBy string, limit int) ([]Song, error)
	Song(ctx context.Context, id int) (*Song, error)
	Settings(ctx context.Context) (map[string]string, error)
	Chorus(ctx context.Context, songID int) ([]ChorusMarker, error)
	Playlists(ctx context.Context) ([]Playlist, error)
	Lyrics(ctx context.Context, song *Song) (LyricPayload, error)
	OpenAudio(song *Song) (*AudioFile, error)

	// Write side of the admin API.
	UpdateSong(ctx context.Context, id int, p SongPatch) (*Song, error)
	UpdateSettings(ctx context.Context, kv map[string]string) error
	AddChorus(ctx context.Context, songID int, c ChorusMarker) (*ChorusMarker, error)
	UpdateChorus(ctx context.Context, id int, c ChorusMarker) (*ChorusMarker, error)
	DeleteChorus(ctx context.Context, id int) error
}

// ---------------------------------------------------------------- MySQL

type MySQLStore struct {
	db        *sql.DB
	mediaRoot string
}

func NewMySQLStore(dsn, mediaRoot string) (*MySQLStore, error) {
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(16)
	db.SetMaxIdleConns(4)
	db.SetConnMaxLifetime(time.Hour)
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return &MySQLStore{db: db, mediaRoot: mediaRoot}, nil
}

const songColumns = "id,COALESCE(title,''),COALESCE(artist,''),COALESCE(album,''),COALESCE(duration,0),COALESCE(file_path,''),COALESCE(lrc_path,''),COALESCE(yrc_path,''),COALESCE(cover_url,''),COALESCE(bg_url,''),COALESCE(bg_video_url,''),COALESCE(uploader_id,0),COALESCE(sort_order,0),created_at,COALESCE(hidden,0),COALESCE(allow_download,1)"

func (m *MySQLStore) Songs(ctx context.Context, q, sortBy string, limit int) ([]Song, error) {
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	order := "sort_order ASC, id ASC"
	switch sortBy {
	case "id_desc":
		order = "id DESC"
	case "title_asc":
		order = "title ASC"
	case "title_desc":
		order = "title DESC"
	case "duration_asc":
		order = "duration ASC"
	case "duration_desc":
		order = "duration DESC"
	case "created_desc":
		order = "created_at DESC"
	}
	query := "SELECT " + songColumns + " FROM songs"
	args := []any{}
	if s := strings.TrimSpace(q); s != "" {
		query += " WHERE title LIKE ? OR artist LIKE ? OR album LIKE ?"
		like := "%" + s + "%"
		args = append(args, like, like, like)
	}
	query += " ORDER BY " + order + " LIMIT ?"
	args = append(args, limit)

	rows, err := m.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Song{}
	for rows.Next() {
		var s Song
		var created time.Time
		if err := rows.Scan(&s.ID, &s.Title, &s.Artist, &s.Album, &s.Duration, &s.FilePath,
			&s.LrcPath, &s.YrcPath, &s.CoverURL, &s.BgURL, &s.BgVideoURL,
			&s.UploaderID, &s.SortOrder, &created, &s.Hidden, &s.AllowDownload); err != nil {
			return nil, err
		}
		s.CreatedAt = created.Format("2006-01-02 15:04")
		s.HasLyric = s.LrcPath != "" || s.YrcPath != ""
		out = append(out, s)
	}
	return out, rows.Err()
}

func (m *MySQLStore) Song(ctx context.Context, id int) (*Song, error) {
	var s Song
	var created time.Time
	err := m.db.QueryRowContext(ctx,
		"SELECT "+songColumns+" FROM songs WHERE id=?",
		id).Scan(&s.ID, &s.Title, &s.Artist, &s.Album, &s.Duration, &s.FilePath, &s.LrcPath,
		&s.YrcPath, &s.CoverURL, &s.BgURL, &s.BgVideoURL, &s.UploaderID, &s.SortOrder, &created, &s.Hidden, &s.AllowDownload)
	if err != nil {
		return nil, err
	}
	s.CreatedAt = created.Format("2006-01-02 15:04")
	s.HasLyric = s.LrcPath != "" || s.YrcPath != ""
	return &s, nil
}

func (m *MySQLStore) Settings(ctx context.Context) (map[string]string, error) {
	out := map[string]string{}
	rows, err := m.db.QueryContext(ctx, "SELECT `key`, COALESCE(`value`,'') FROM settings")
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err == nil {
			out[k] = v
		}
	}
	return out, rows.Err()
}

func (m *MySQLStore) Chorus(ctx context.Context, songID int) ([]ChorusMarker, error) {
	rows, err := m.db.QueryContext(ctx,
		"SELECT id,song_id,start_time,end_time,image_url,video_url,spectrum_color,lyric_color,hide_lyrics,hide_info,hide_controls,video_delay,spectrum_mode,lyric_pos,lyric_dist,progress_pos,info_pos,info_dist FROM chorus_markers WHERE song_id=? ORDER BY start_time",
		songID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChorusMarker{}
	for rows.Next() {
		var c ChorusMarker
		if err := rows.Scan(&c.ID, &c.SongID, &c.StartTime, &c.EndTime, &c.ImageURL, &c.VideoURL,
			&c.SpectrumColor, &c.LyricColor, &c.HideLyrics, &c.HideInfo, &c.HideControls,
			&c.VideoDelay, &c.SpectrumMode, &c.LyricPos, &c.LyricDist, &c.ProgressPos, &c.InfoPos, &c.InfoDist); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (m *MySQLStore) Playlists(ctx context.Context) ([]Playlist, error) {
	rows, err := m.db.QueryContext(ctx,
		"SELECT p.id,p.name,COALESCE(p.description,''),COALESCE(p.cover_url,''),p.user_id,(p.is_private=0),p.created_at,(SELECT COUNT(*) FROM playlist_songs ps WHERE ps.playlist_id=p.id) FROM playlists p WHERE p.is_active=1 ORDER BY p.sort_order,p.id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Playlist{}
	for rows.Next() {
		var p Playlist
		var created time.Time
		var isPublic int
		if err := rows.Scan(&p.ID, &p.Name, &p.Description, &p.CoverURL, &p.CreatorID, &isPublic, &created, &p.SongCount); err != nil {
			return nil, err
		}
		p.IsPublic = isPublic == 1
		p.CreatedAt = created.Format("2006-01-02")
		out = append(out, p)
	}
	return out, rows.Err()
}

// mediaPath resolves a DB-stored relative path (e.g. "uploads/music/a.mp3")
// against mediaRoot, rejecting anything that escapes the root.
func (m *MySQLStore) mediaPath(rel string) (string, error) {
	rel = strings.TrimSpace(rel)
	if rel == "" {
		return "", fmt.Errorf("empty media path")
	}
	rel = strings.ReplaceAll(rel, "\\", "/")
	rel = strings.TrimPrefix(rel, "./")
	rel = strings.TrimPrefix(rel, "uploads/")
	rel = strings.TrimPrefix(rel, "/")
	root, err := filepath.Abs(m.mediaRoot)
	if err != nil {
		return "", err
	}
	full := filepath.Join(root, filepath.FromSlash(rel))
	if full != root && !strings.HasPrefix(full, root+string(os.PathSeparator)) {
		return "", fmt.Errorf("invalid media path")
	}
	return full, nil
}

func (m *MySQLStore) Lyrics(ctx context.Context, song *Song) (LyricPayload, error) {
	var p LyricPayload
	read := func(rel string, subdirs ...string) string {
		if strings.TrimSpace(rel) == "" {
			return ""
		}
		if full, err := m.mediaPath(rel); err == nil {
			if b, err := os.ReadFile(full); err == nil {
				return string(b)
			}
		}
		for _, dir := range subdirs {
			if full, err := m.mediaPath(dir + "/" + rel); err == nil {
				if b, err := os.ReadFile(full); err == nil {
					return string(b)
				}
			}
		}
		return ""
	}
	p.LRC = read(song.LrcPath, "lrc", "lyrics")
	if song.YrcPath != "" {
		p.YRC = read(song.YrcPath, "yrc", "lrc", "lyrics")
	}
	if p.YRC == "" && song.LrcPath != "" {
		base := strings.TrimSuffix(song.LrcPath, filepath.Ext(song.LrcPath))
		p.YRC = read(base+".yrc", "yrc", "lrc", "lyrics")
	}
	return p, nil
}

// OpenAudio opens the raw file for a DB-backed song. The HTTP layer serves it
// with Range support, so nothing is buffered in memory.
func (m *MySQLStore) OpenAudio(song *Song) (*AudioFile, error) {
	path, err := m.mediaPath(song.FilePath)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	return &AudioFile{Reader: f, Size: st.Size(), Name: filepath.Base(path), Closer: f}, nil
}

// ---------------------------------------------------------------- demo

type DemoStore struct {
	mu        sync.RWMutex
	songs     []Song
	lyrics    map[int]LyricPayload
	media     map[int][]byte
	chorus    map[int][]ChorusMarker
	playlists []Playlist
	settings  map[string]string
}

//go:embed demo-assets/*.mp3
var demoAudioFS embed.FS

func NewDemoStore() *DemoStore {
	d := &DemoStore{
		lyrics:   map[int]LyricPayload{},
		media:    map[int][]byte{},
		chorus:   map[int][]ChorusMarker{},
		settings: map[string]string{},
	}
	tracks := []struct {
		title, artist, album string
		lines                []string
	}{
		{"夏夜航线", "Demo Synth", "夜航手记", []string{
			"霓虹落在潮湿的街", "风把旧旋律吹回耳边", "我们沿着夏夜航线", "把心事交给星点",
			"城市在窗外慢慢退远", "你的名字像月光盘旋", "如果时间可以倒卷", "我想再听一遍",
			"让节拍穿过这房间", "让灯光替我们说想念", "这一刻不必再多语言", "音乐就是答案",
		}},
		{"潮汐来信", "Demo Synth", "夜航手记", []string{
			"海面写满细碎的光", "潮汐把信推到岸上", "字迹被盐粒轻轻擦亮", "读到最后一句是原谅",
			"我把回信折成纸船", "放它漂向更深的蓝", "如果有天你回头看", "会看见灯火未晚",
			"让浪花替我们合唱", "让夜色把故事收藏", "等下一次潮水上涨", "我们还在老地方",
		}},
		{"慢速星球", "Demo Synth", "夜航手记", []string{
			"把时钟拨慢一点点", "让黄昏多停一瞬间", "我们绕过喧嚣表面", "落在安静的背面",
			"这里重力轻得像烟", "脚步踩着云的边缘", "你笑着说别走太远", "宇宙不过一个房间",
			"让星光慢慢落肩", "让呼吸对齐鼓点", "在这颗慢速星球上面", "时间终于属于我们",
		}},
	}
	for i, t := range tracks {
		id := i + 1
		lrc, yrc := buildDemoLyrics(t.lines)
		song := Song{
			ID: id, Title: t.title, Artist: t.artist, Album: t.album,
			Duration: 48, FilePath: fmt.Sprintf("demo-%d.mp3", id),
			CreatedAt: "2026-12-18 09:00", SortOrder: id, HasLyric: true, AllowDownload: 1,
		}
		d.songs = append(d.songs, song)
		d.lyrics[id] = LyricPayload{LRC: lrc, YRC: yrc}
		if mp3, err := demoAudioFS.ReadFile(fmt.Sprintf("demo-assets/demo-%d.mp3", id)); err == nil {
			d.media[id] = mp3
		} else {
			d.media[id] = buildDemoWAV(id)
		}
	}
	d.chorus[1] = []ChorusMarker{{
		ID: 1, SongID: 1, StartTime: 16, EndTime: 32,
		SpectrumColor: "#ff4d6d", LyricColor: "#ffd6e0", SpectrumMode: "all",
	}}
	return d
}

func (d *DemoStore) Songs(_ context.Context, q, sortBy string, limit int) ([]Song, error) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := []Song{}
	for _, s := range d.songs {
		if q != "" && !strings.Contains(strings.ToLower(s.Title+s.Artist+s.Album), strings.ToLower(q)) {
			continue
		}
		out = append(out, s)
	}
	switch sortBy {
	case "id_desc":
		sort.Slice(out, func(i, j int) bool { return out[i].ID > out[j].ID })
	case "title_asc":
		sort.Slice(out, func(i, j int) bool { return out[i].Title < out[j].Title })
	case "title_desc":
		sort.Slice(out, func(i, j int) bool { return out[i].Title > out[j].Title })
	case "duration_desc":
		sort.Slice(out, func(i, j int) bool { return out[i].Duration > out[j].Duration })
	}
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (d *DemoStore) Song(_ context.Context, id int) (*Song, error) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	for i := range d.songs {
		if d.songs[i].ID == id {
			s := d.songs[i]
			return &s, nil
		}
	}
	return nil, sql.ErrNoRows
}

func (d *DemoStore) Settings(context.Context) (map[string]string, error) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make(map[string]string, len(demoDefaults)+len(d.settings))
	for k, v := range demoDefaults {
		out[k] = v
	}
	for k, v := range d.settings {
		out[k] = v
	}
	return out, nil
}

func (d *DemoStore) Chorus(_ context.Context, songID int) ([]ChorusMarker, error) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	src := d.chorus[songID]
	out := make([]ChorusMarker, len(src))
	copy(out, src)
	return out, nil
}

func (d *DemoStore) Playlists(context.Context) ([]Playlist, error) { return []Playlist{}, nil }

func (d *DemoStore) Lyrics(_ context.Context, song *Song) (LyricPayload, error) {
	return d.lyrics[song.ID], nil
}

func (d *DemoStore) OpenAudio(song *Song) (*AudioFile, error) {
	b, ok := d.media[song.ID]
	if !ok {
		return nil, os.ErrNotExist
	}
	return &AudioFile{Reader: bytes.NewReader(b), Size: int64(len(b)), Name: song.FilePath}, nil
}

// buildDemoLyrics produces a YRC (word-level) and LRC version of the lines.
func buildDemoLyrics(lines []string) (string, string) {
	var lrc, yrc strings.Builder
	for i, line := range lines {
		start := 500 + i*3900
		lineDur := 3600
		fmt.Fprintf(&lrc, "[%02d:%05.2f]%s\n", start/60000, float64(start%60000)/1000, line)
		runes := []rune(line)
		charDur := lineDur / len(runes)
		fmt.Fprintf(&yrc, "[%d,%d]", start, lineDur)
		for j, r := range runes {
			ws := start + j*charDur
			fmt.Fprintf(&yrc, "(%d,%d,0)%c", ws, charDur-20, r)
		}
		yrc.WriteString("\n")
	}
	return lrc.String(), yrc.String()
}

// buildDemoWAV synthesizes a 48s ambient loop so the player works with no
// media files on disk. Mono 16-bit / 44.1 kHz, with a chorus lift after 16s.
func buildDemoWAV(seed int) []byte {
	const rate = 44100
	const seconds = 48
	n := rate * seconds
	samples := make([]int16, n)
	chords := [][3]float64{
		{220.00, 261.63, 329.63}, // Am
		{174.61, 220.00, 261.63}, // F
		{261.63, 329.63, 392.00}, // C
		{196.00, 246.94, 293.66}, // G
	}
	phase := float64(seed) * 0.7
	buf := make([]byte, 44+n*2)
	copy(buf, []byte("RIFF"))
	binary.LittleEndian.PutUint32(buf[4:], uint32(36+n*2))
	copy(buf[8:], []byte("WAVEfmt "))
	binary.LittleEndian.PutUint32(buf[16:], 16)
	binary.LittleEndian.PutUint16(buf[20:], 1)
	binary.LittleEndian.PutUint16(buf[22:], 1)
	binary.LittleEndian.PutUint32(buf[24:], rate)
	binary.LittleEndian.PutUint32(buf[28:], rate*2)
	binary.LittleEndian.PutUint16(buf[32:], 2)
	binary.LittleEndian.PutUint16(buf[34:], 16)
	copy(buf[36:], []byte("data"))
	binary.LittleEndian.PutUint32(buf[40:], uint32(n*2))

	for i := 0; i < n; i++ {
		t := float64(i) / rate
		chordIdx := int(t/8) % len(chords)
		local := math.Mod(t, 8)
		env := math.Min(local/1.0, 1) * math.Min((8-local)/1.2, 1)
		var v float64
		for _, f := range chords[chordIdx] {
			v += math.Sin(2*math.Pi*f*t+phase) * 0.16
			v += math.Sin(2*math.Pi*f*2*t+phase*0.5) * 0.035
		}
		// arpeggio pluck every 0.5s on chord tones
		step := int(t*2) % 4
		note := chords[chordIdx][step%3] * math.Pow(2, float64(step)/12)
		frac := math.Mod(t, 0.5) / 0.5
		v += math.Sin(2*math.Pi*note*2*t) * 0.13 * math.Exp(-4.5*frac)
		// bass
		v += math.Sin(2*math.Pi*chords[chordIdx][0]/2*t) * 0.11
		// chorus lift
		if t > 16 {
			v *= 1.35
			v += math.Sin(2*math.Pi*chords[chordIdx][1]*2*t) * 0.04
		}
		v *= env
		v = math.Tanh(v * 1.2)
		samples[i] = int16(v * 24000)
		binary.LittleEndian.PutUint16(buf[44+i*2:], uint16(samples[i]))
	}
	return buf
}
