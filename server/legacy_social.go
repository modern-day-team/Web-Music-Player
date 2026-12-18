package main

import (
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// ----------------------------------------------------- api/notification.php

type legacyNotice struct {
	ID      int
	UserID  int
	Type    string
	Title   string
	Content string
	Read    bool
	Created string
}

func (n *legacyNotice) json(isRead bool) gin.H {
	r := 0
	if isRead {
		r = 1
	}
	return gin.H{
		"id":         n.ID,
		"user_id":    n.UserID,
		"type":       n.Type,
		"title":      n.Title,
		"content":    n.Content,
		"is_read":    r,
		"created_at": n.Created,
	}
}

var (
	notifyMu        sync.Mutex
	notifySeq       = 0
	notifyItems     []*legacyNotice
	notifyBroadRead = map[int]int{} // uid -> highest broadcast id already read
)

func (L *legacyHandlers) notification(c *gin.Context) {
	action := strings.TrimSpace(c.Query("action"))
	if action == "" {
		action = strings.TrimSpace(c.PostForm("action"))
	}
	if action == "" {
		action = str(bodyJSON(c), "action")
	}
	u := L.rt.user(c)
	isAdmin := u != nil && (u.IsAdmin || u.IsSystem)

	switch action {
	case "", "list":
		if u == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized", "message": "请先登录"})
			return
		}
		unreadOnly := truthy(c.Query("unread"))
		limit := atoiSafe(strings.TrimSpace(c.Query("limit")))
		if limit < 10 {
			limit = 50
		}
		if limit > 100 {
			limit = 100
		}
		notifyMu.Lock()
		broadRead := notifyBroadRead[u.ID]
		unread := 0
		all := make([]gin.H, 0, len(notifyItems))
		for i := len(notifyItems) - 1; i >= 0; i-- {
			n := notifyItems[i]
			if n.UserID != 0 && n.UserID != u.ID {
				continue
			}
			isRead := n.Read
			if n.UserID == 0 && n.ID > broadRead {
				isRead = false
			}
			if !isRead {
				unread++
			}
			if unreadOnly && isRead {
				continue
			}
			all = append(all, n.json(isRead))
		}
		notifyMu.Unlock()
		if len(all) > limit {
			all = all[:limit]
		}
		okJSON(c, gin.H{"ok": true, "notifications": all, "unread_count": unread})

	case "unread_count":
		if u == nil {
			okJSON(c, gin.H{"ok": true, "unread_count": 0})
			return
		}
		notifyMu.Lock()
		broadRead := notifyBroadRead[u.ID]
		n := 0
		for _, it := range notifyItems {
			if it.UserID != 0 && it.UserID != u.ID {
				continue
			}
			if it.Read {
				continue
			}
			if it.UserID == 0 && it.ID <= broadRead {
				continue
			}
			n++
		}
		notifyMu.Unlock()
		okJSON(c, gin.H{"ok": true, "unread_count": n})

	case "read":
		if u == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized", "message": "请先登录"})
			return
		}
		if c.Request.Method != http.MethodPost {
			fail(c, http.StatusMethodNotAllowed, "method", "")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		in := bodyJSON(c)
		all := truthy(str(in, "all")) || truthy(c.PostForm("all"))
		notifyMu.Lock()
		if all {
			maxBroad := 0
			for _, it := range notifyItems {
				if it.UserID == 0 {
					if it.ID > maxBroad {
						maxBroad = it.ID
					}
					continue
				}
				if it.UserID == u.ID {
					it.Read = true
				}
			}
			if maxBroad > 0 {
				notifyBroadRead[u.ID] = maxBroad
			}
		} else {
			id := intParam(c, "id")
			for _, it := range notifyItems {
				if it.ID != id {
					continue
				}
				if it.UserID == 0 {
					if it.ID > notifyBroadRead[u.ID] {
						notifyBroadRead[u.ID] = it.ID
					}
				} else if it.UserID == u.ID {
					it.Read = true
				}
			}
		}
		notifyMu.Unlock()
		okJSON(c, gin.H{"ok": true})

	case "send":
		if !isAdmin {
			fail(c, http.StatusForbidden, "forbidden", "")
			return
		}
		if c.Request.Method != http.MethodPost {
			fail(c, http.StatusMethodNotAllowed, "method", "")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		in := bodyJSON(c)
		title := strings.TrimSpace(str(in, "title"))
		if title == "" {
			title = strings.TrimSpace(c.PostForm("title"))
		}
		content := strings.TrimSpace(str(in, "content"))
		if content == "" {
			content = strings.TrimSpace(c.PostForm("content"))
		}
		broadcast := truthy(str(in, "broadcast")) || truthy(c.PostForm("broadcast"))
		target := num(in, "user_id")
		if title == "" || content == "" {
			fail(c, http.StatusBadRequest, "empty_content", "标题和内容不能为空")
			return
		}
		notice := &legacyNotice{Title: title, Content: content, Created: nowSQL()}
		notifyMu.Lock()
		notifySeq++
		notice.ID = notifySeq
		if broadcast {
			notice.Type = "broadcast"
		} else if target > 0 {
			notice.UserID = target
			notice.Type = "admin"
		} else {
			notifyMu.Unlock()
			fail(c, http.StatusBadRequest, "bad_target", "")
			return
		}
		notifyItems = append(notifyItems, notice)
		notifyMu.Unlock()
		if broadcast {
			okJSON(c, gin.H{"ok": true, "message": "已发送全体通知"})
		} else {
			okJSON(c, gin.H{"ok": true})
		}

	case "admin_list":
		if !isAdmin {
			fail(c, http.StatusForbidden, "forbidden", "")
			return
		}
		limit := atoiSafe(strings.TrimSpace(c.Query("limit")))
		if limit < 10 {
			limit = 50
		}
		if limit > 200 {
			limit = 200
		}
		notifyMu.Lock()
		out := make([]gin.H, 0, limit)
		for i := len(notifyItems) - 1; i >= 0 && len(out) < limit; i-- {
			n := notifyItems[i]
			row := n.json(n.Read)
			name := ""
			if n.UserID > 0 {
				if uu := L.rt.userByID(n.UserID); uu != nil {
					name = uu.Username
				}
			}
			row["user_name"] = name
			out = append(out, row)
		}
		notifyMu.Unlock()
		okJSON(c, gin.H{"ok": true, "notifications": out})

	default:
		fail(c, http.StatusBadRequest, "unknown_action", "")
	}
}

// ---------------------------------------------------- api/listen_session.php

const listenSessionTTL = 90 * time.Second

type legacyListenSession struct {
	Client     string
	DeviceID   string
	DeviceName string
	Updated    time.Time
}

var (
	listenSessMu sync.Mutex
	listenSess   = map[int]*legacyListenSession{}
)

func (s *legacyListenSession) expired() bool {
	if s == nil || s.Updated.IsZero() {
		return true
	}
	d := time.Since(s.Updated)
	if d < 0 {
		return false
	}
	return d > listenSessionTTL
}

func (L *legacyHandlers) listenRead(uid int) *legacyListenSession {
	listenSessMu.Lock()
	defer listenSessMu.Unlock()
	s := listenSess[uid]
	if s == nil {
		return nil
	}
	cp := *s
	return &cp
}

func clipRunes(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		r = r[:n]
	}
	return string(r)
}

func (L *legacyHandlers) listenSession(c *gin.Context) {
	u := L.rt.user(c)
	if u == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized", "message": "请先登录"})
		return
	}
	action := strings.TrimSpace(c.Query("action"))
	if action == "" {
		action = strings.TrimSpace(c.PostForm("action"))
	}
	if action == "" {
		action = str(bodyJSON(c), "action")
	}
	in := bodyJSON(c)
	client := strings.TrimSpace(str(in, "client"))
	if client == "" {
		client = strings.TrimSpace(c.PostForm("client"))
	}
	if client != "web" {
		client = "pc"
	}
	deviceID := clipRunes(str(in, "device_id"), 128)
	if deviceID == "" {
		deviceID = clipRunes(c.PostForm("device_id"), 128)
	}
	deviceName := clipRunes(str(in, "device_name"), 128)
	if deviceName == "" {
		deviceName = clipRunes(c.PostForm("device_name"), 128)
	}
	steal := truthy(str(in, "steal")) || truthy(c.PostForm("steal"))

	switch action {
	case "", "status":
		cur := L.listenRead(u.ID)
		active, devID, devName, updated := "", "", "", ""
		expired := true
		if cur != nil {
			active, devID, devName = cur.Client, cur.DeviceID, cur.DeviceName
			if !cur.Updated.IsZero() {
				updated = cur.Updated.Format("2006-01-02 15:04:05")
			}
			expired = cur.expired()
		}
		body := gin.H{
			"ok":            true,
			"active_client": active,
			"device_id":     devID,
			"device_name":   devName,
			"updated_at":    updated,
			"expired":       expired,
			"last_error":    "",
		}
		if expired && active != "" {
			body["stale_client"] = active
		}
		okJSON(c, body)

	case "register":
		prev := L.listenRead(u.ID)
		prevClient, prevDevice, prevDeviceID, prevUpdated := "", "", "", ""
		if prev != nil {
			prevClient, prevDevice = prev.Client, prev.DeviceName
			prevDeviceID = prev.DeviceID
			if !prev.Updated.IsZero() {
				prevUpdated = prev.Updated.Format("2006-01-02 15:04:05")
			}
		}
		if prevClient != "" && prev.expired() {
			listenSessMu.Lock()
			delete(listenSess, u.ID)
			listenSessMu.Unlock()
			prev, prevClient, prevDevice, prevDeviceID, prevUpdated = nil, "", "", "", ""
		}
		other := prevClient != "" && prevClient != client
		if !steal && other {
			okJSON(c, gin.H{
				"ok":              true,
				"skipped":         true,
				"client":          client,
				"active_client":   prevClient,
				"device_id":       prevDeviceID,
				"device_name":     prevDevice,
				"previous_client": prevClient,
				"previous_device": prevDevice,
				"updated_at":      prevUpdated,
			})
			return
		}
		now := time.Now()
		ns := &legacyListenSession{Client: client, DeviceID: deviceID, DeviceName: deviceName, Updated: now}
		listenSessMu.Lock()
		listenSess[u.ID] = ns
		listenSessMu.Unlock()
		okJSON(c, gin.H{
			"ok":              true,
			"skipped":         false,
			"client":          client,
			"active_client":   client,
			"write_ok":        true,
			"device_id":       deviceID,
			"device_name":     deviceName,
			"previous_client": prevClient,
			"previous_device": prevDevice,
			"updated_at":      now.Format("2006-01-02 15:04:05"),
		})

	case "heartbeat":
		prev := L.listenRead(u.ID)
		if prev == nil || prev.Client == "" {
			okJSON(c, gin.H{"ok": true, "heartbeat": false, "reason": "empty"})
			return
		}
		if prev.expired() {
			okJSON(c, gin.H{"ok": true, "heartbeat": false, "reason": "expired"})
			return
		}
		if prev.Client != client {
			okJSON(c, gin.H{"ok": true, "heartbeat": false, "reason": "other", "active_client": prev.Client})
			return
		}
		listenSessMu.Lock()
		if cur := listenSess[u.ID]; cur != nil {
			cur.Updated = time.Now()
		}
		listenSessMu.Unlock()
		okJSON(c, gin.H{"ok": true, "heartbeat": true, "reason": "renewed", "client": client, "active_client": client})

	case "release":
		listenSessMu.Lock()
		delete(listenSess, u.ID)
		listenSessMu.Unlock()
		okJSON(c, gin.H{"ok": true, "released": true})

	default:
		fail(c, http.StatusBadRequest, "unknown_action", "")
	}
}

// ------------------------------------------------------- api/listen_time.php

// listenSeconds (today) and listenMu live in legacy_user.go.
var listenTotalSeconds = map[int]int{} // uid -> all-time seconds

func listenMinutesToday(u *legacyUser) int {
	listenMu.Lock()
	defer listenMu.Unlock()
	return listenSeconds[listenKey(u)] / 60
}

func listenMinutesTotal(uid int) int {
	listenMu.Lock()
	defer listenMu.Unlock()
	return listenTotalSeconds[uid] / 60
}

func (L *legacyHandlers) listenTime(c *gin.Context) {
	action := strings.TrimSpace(c.Query("action"))
	if action == "" {
		action = strings.TrimSpace(c.PostForm("action"))
	}
	if action == "" {
		action = str(bodyJSON(c), "action")
	}
	u := L.rt.user(c)

	switch action {
	case "submit":
		if c.Request.Method != http.MethodPost {
			fail(c, http.StatusMethodNotAllowed, "method", "")
			return
		}
		if !L.rt.csrfCheck(c, true) {
			return
		}
		in := bodyJSON(c)
		minutes := num(in, "minutes")
		if minutes == 0 {
			if v, ok := toInt(in["minutes"]); ok {
				minutes = v
			}
		}
		if minutes <= 0 {
			fail(c, http.StatusBadRequest, "bad_params", "")
			return
		}
		if u == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized", "message": "请先登录"})
			return
		}
		listenMu.Lock()
		listenSeconds[listenKey(u)] += minutes * 60
		listenTotalSeconds[u.ID] += minutes * 60
		total := listenTotalSeconds[u.ID] / 60
		listenMu.Unlock()
		okJSON(c, gin.H{"ok": true, "total": total})

	case "mine":
		if u == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized", "message": "请先登录"})
			return
		}
		today := listenMinutesToday(u)
		total := listenMinutesTotal(u.ID)
		okJSON(c, gin.H{"ok": true, "total_minutes": total, "today_minutes": today, "user_total": total})

	case "admin_list":
		if u == nil || !(u.IsAdmin || u.IsSystem) {
			fail(c, http.StatusForbidden, "forbidden", "")
			return
		}
		limit := atoiSafe(strings.TrimSpace(c.Query("limit")))
		if limit < 10 {
			limit = 50
		}
		if limit > 100 {
			limit = 100
		}
		listenMu.Lock()
		type row struct {
			id    int
			total int
		}
		rows := make([]row, 0, len(listenTotalSeconds))
		for id, secs := range listenTotalSeconds {
			rows = append(rows, row{id: id, total: secs / 60})
		}
		listenMu.Unlock()
		sort.Slice(rows, func(i, j int) bool { return rows[i].total > rows[j].total })
		out := make([]gin.H, 0, limit)
		for _, r := range rows {
			if len(out) >= limit {
				break
			}
			name := ""
			if uu := L.rt.userByID(r.id); uu != nil {
				name = uu.Username
			}
			out = append(out, gin.H{
				"id":                   r.id,
				"username":             name,
				"total_listen_minutes": r.total,
				"calc_total":           r.total,
			})
		}
		okJSON(c, gin.H{"ok": true, "users": out})

	default:
		fail(c, http.StatusBadRequest, "unknown_action", "")
	}
}

// ------------------------------------------------------------- misc helpers

func strOf(v any) string {
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case nil:
		return ""
	default:
		return strings.TrimSpace(fmt.Sprintf("%v", t))
	}
}

func toInt(v any) (int, bool) {
	switch t := v.(type) {
	case float64:
		return int(t), true
	case int:
		return t, true
	case int64:
		return int(t), true
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(t))
		if err != nil {
			return 0, false
		}
		return n, true
	}
	return 0, false
}
