package main

// MySQL persistence for legacy users. In demo mode (no DSN) every method is a
// no-op and the in-memory map is authoritative.

import (
	"database/sql"
	"errors"
	"log"
	"strings"
	"time"
)

var errLegacyNoDB = errors.New("legacy: no database configured")

func (rt *legacyRuntime) loadUsersFromDB() {
	if rt.app == nil || rt.app.db == nil {
		return
	}
	rows, err := rt.app.db.Query(`SELECT id,username,COALESCE(email,''),COALESCE(password,''),
		COALESCE(avatar,''),COALESCE(is_admin,0),COALESCE(is_system,0),COALESCE(deleted,0),
		COALESCE(theme_color,'#6c5ce7'),COALESCE(spectrum_segments,64),COALESCE(spectrum_style,'bar'),
		COALESCE(lyric_color,''),COALESCE(buffer_mode,'normal'),COALESCE(buffer_chunk,'auto'),created_at
		FROM users`)
	if err != nil {
		log.Printf("[musicweb] legacy users load failed: %v", err)
		return
	}
	defer rows.Close()
	rt.mu.Lock()
	defer rt.mu.Unlock()
	for rows.Next() {
		u := &legacyUser{}
		var isAdmin, isSystem, deleted, segs int
		var created sql.NullTime
		if err := rows.Scan(&u.ID, &u.Username, &u.Email, &u.Password, &u.Avatar,
			&isAdmin, &isSystem, &deleted, &u.ThemeColor, &segs, &u.SpectrumStyle,
			&u.LyricColor, &u.BufferMode, &u.BufferChunk, &created); err != nil {
			log.Printf("[musicweb] legacy user row: %v", err)
			continue
		}
		u.IsAdmin, u.IsSystem, u.Deleted = isAdmin != 0, isSystem != 0, deleted != 0
		u.SpectrumSegments = segs
		if created.Valid {
			u.CreatedAt = created.Time
		}
		rt.users[u.ID] = u
		rt.usersByName[strings.ToLower(u.Username)] = u.ID
		if u.Email != "" {
			rt.usersByMail[strings.ToLower(u.Email)] = u.ID
		}
		if u.ID > rt.userSeq {
			rt.userSeq = u.ID
		}
	}
}

// persistUser writes a user row; returns nil when running without MySQL.
func (rt *legacyRuntime) persistUser(u *legacyUser) error {
	if rt.app == nil || rt.app.db == nil {
		return nil
	}
	_, err := rt.app.db.Exec(`INSERT INTO users
		(id,username,email,password,avatar,is_admin,is_system,deleted,theme_color,
		 spectrum_segments,spectrum_style,lyric_color,buffer_mode,buffer_chunk,created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON DUPLICATE KEY UPDATE username=VALUES(username),email=VALUES(email),
		 password=VALUES(password),avatar=VALUES(avatar),theme_color=VALUES(theme_color),
		 spectrum_segments=VALUES(spectrum_segments),spectrum_style=VALUES(spectrum_style),
		 lyric_color=VALUES(lyric_color),buffer_mode=VALUES(buffer_mode),buffer_chunk=VALUES(buffer_chunk)`,
		u.ID, u.Username, u.Email, u.Password, u.Avatar, boolInt(u.IsAdmin), boolInt(u.IsSystem),
		boolInt(u.Deleted), u.ThemeColor, u.SpectrumSegments, u.SpectrumStyle, u.LyricColor,
		u.BufferMode, u.BufferChunk, u.CreatedAt.Format("2006-01-02 15:04:05"))
	if err != nil {
		log.Printf("[musicweb] legacy user write failed: %v", err)
	}
	return err
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (rt *legacyRuntime) now() time.Time { return time.Now() }
