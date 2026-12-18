package main

import "time"

// Song mirrors the `songs` table from music-html/db.sql.
type Song struct {
	ID         int     `json:"id"`
	Title      string  `json:"title"`
	Artist     string  `json:"artist"`
	Album      string  `json:"album"`
	Duration   float64 `json:"duration"`
	FilePath   string  `json:"-"`
	LrcPath    string  `json:"-"`
	YrcPath    string  `json:"-"`
	CoverURL   string  `json:"cover_url"`
	BgURL      string  `json:"bg_url"`
	BgVideoURL string  `json:"bg_video_url"`
	UploaderID int     `json:"uploader_id"`
	SortOrder  int     `json:"sort_order"`
	CreatedAt  string  `json:"created_at"`

	// Legacy contract fields (api/song.php).
	Hidden        bool `json:"hidden"`
	AllowDownload int  `json:"allow_download"`

	StreamURL  string `json:"stream_url,omitempty"`
	HasLyric   bool   `json:"has_lyric"`
	IsUploader bool   `json:"is_uploader,omitempty"`
}

type ChorusMarker struct {
	ID            int     `json:"id"`
	SongID        int     `json:"song_id"`
	StartTime     float64 `json:"start_time"`
	EndTime       float64 `json:"end_time"`
	ImageURL      string  `json:"image_url"`
	VideoURL      string  `json:"video_url"`
	SpectrumColor string  `json:"spectrum_color"`
	LyricColor    string  `json:"lyric_color"`
	HideLyrics    string  `json:"hide_lyrics"`
	HideInfo      string  `json:"hide_info"`
	HideControls  string  `json:"hide_controls"`
	VideoDelay    float64 `json:"video_delay"`
	SpectrumMode  string  `json:"spectrum_mode"`
	LyricPos      string  `json:"lyric_pos"`
	LyricDist     int     `json:"lyric_dist"`
	ProgressPos   string  `json:"progress_pos"`
	InfoPos       string  `json:"info_pos"`
	InfoDist      int     `json:"info_dist"`
}

type Playlist struct {
	ID          int     `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	CoverURL    string  `json:"cover_url"`
	CreatorID   int     `json:"creator_id"`
	IsPublic    bool    `json:"is_public"`
	CreatedAt   string  `json:"created_at"`
	SongCount   int     `json:"song_count"`
}

// LyricPayload is what the frontend receives for a song.
type LyricPayload struct {
	LRC string `json:"lrc"`
	YRC string `json:"yrc"`
}

// StreamToken is appended to /api/stream/:id URLs; it expires.
type StreamToken struct {
	SongID int
	Exp    time.Time
}

// OnlineTrack is the normalized shape used by the online search panel.
type OnlineTrack struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist"`
	Album    string  `json:"album"`
	Duration float64 `json:"duration"`
	CoverURL string  `json:"cover_url"`
	Source   string  `json:"source"`
	URL      string  `json:"url,omitempty"` // playable proxy URL, may be resolved lazily
}
