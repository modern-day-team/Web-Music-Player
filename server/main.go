package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type Config struct {
	Addr      string
	DBDSN     string
	MediaRoot string
	WebDist   string
	Secret    []byte
	AdminUser string
	AdminPass string
}

func loadConfig() Config {
	c := Config{
		Addr:      env("MUSIC_ADDR", ":8787"),
		DBDSN:     env("MUSIC_DB_DSN", ""),
		MediaRoot: env("MUSIC_MEDIA_ROOT", filepath.Join("..", "..", "music-html", "uploads")),
		WebDist:   env("MUSIC_WEB_DIST", filepath.Join("..", "web", "dist")),
		AdminUser: env("MUSIC_ADMIN_USER", "admin"),
		AdminPass: env("MUSIC_ADMIN_PASSWORD", ""),
	}
	secret := env("MUSIC_SECRET", "")
	if secret == "" {
		buf := make([]byte, 32)
		if _, err := rand.Read(buf); err != nil {
			log.Fatalf("[musicweb] cannot generate random secret: %v", err)
		}
		secret = hex.EncodeToString(buf)
		log.Printf("[musicweb] MUSIC_SECRET is empty -> generated an ephemeral secret (stream tokens reset on restart)")
	}
	c.Secret = []byte(secret)
	if c.AdminPass == "" {
		log.Printf("[musicweb] MUSIC_ADMIN_PASSWORD is empty -> admin API disabled (set MUSIC_ADMIN_PASSWORD to enable /admin)")
	} else {
		log.Printf("[musicweb] admin API enabled for user %q", c.AdminUser)
	}
	return c
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

type App struct {
	cfg    Config
	store  Store
	legacy *legacyRuntime
	db     *sql.DB
}

func main() {
	cfg := loadConfig()
	gin.SetMode(gin.ReleaseMode)

	var store Store
	if cfg.DBDSN != "" {
		ms, err := NewMySQLStore(cfg.DBDSN, cfg.MediaRoot)
		if err != nil {
			log.Fatalf("[musicweb] MySQL connection failed: %v", err)
		}
		log.Printf("[musicweb] using MySQL, media root %s", cfg.MediaRoot)
		store = ms
	} else {
		log.Printf("[musicweb] MUSIC_DB_DSN is empty -> demo mode (3 synthesized tracks)")
		store = NewDemoStore()
	}

	app := &App{cfg: cfg, store: store}
	app.legacy = newLegacyRuntime(cfg)
	app.legacy.app = app
	app.db = openLegacyDB(cfg.DBDSN)
	r := gin.New()
	r.Use(gin.Logger(), gin.Recovery(), cors())

	api := r.Group("/api")
	app.registerLegacy(api)
	{
		api.GET("/health", app.health)
		api.GET("/songs", app.listSongs)
		api.GET("/songs/:id", app.getSong)
		api.GET("/songs/:id/lyric", app.getLyric)
		api.GET("/songs/:id/chorus", app.getChorus)
		api.GET("/stream/:id", app.stream)
		api.GET("/settings", app.getSettings)
		api.GET("/playlists", app.listPlaylists)
		api.GET("/online/search", app.onlineSearch)
		api.GET("/online/stream", app.onlineStream)
		api.GET("/online/lyric", app.onlineLyric)
	}

	admin := api.Group("/admin")
	{
		admin.POST("/login", app.adminLogin)
		auth := admin.Group("")
		auth.Use(app.requireAdmin)
		{
			auth.GET("/me", app.adminMe)
			auth.GET("/songs", app.adminListSongs)
			auth.PATCH("/songs/:id", app.adminUpdateSong)
			auth.GET("/settings", app.adminGetSettings)
			auth.PUT("/settings", app.adminPutSettings)
			auth.GET("/songs/:id/chorus", app.adminListChorus)
			auth.POST("/songs/:id/chorus", app.adminAddChorus)
			auth.PATCH("/chorus/:id", app.adminUpdateChorus)
			auth.DELETE("/chorus/:id", app.adminDeleteChorus)
		}
	}

	// Static frontend (Vite build) with SPA fallback.
	dist := cfg.WebDist
	if abs, err := filepath.Abs(dist); err == nil {
		dist = abs
	}
	index := filepath.Join(dist, "index.html")
	if _, err := os.Stat(index); err == nil {
		r.Static("/assets", filepath.Join(dist, "assets"))
		r.StaticFile("/favicon.svg", filepath.Join(dist, "favicon.svg"))
		r.Static("/uploads", cfg.MediaRoot)
		r.NoRoute(func(c *gin.Context) {
			if strings.HasPrefix(c.Request.URL.Path, "/api/") {
				c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "not_found"})
				return
			}
			c.File(index)
		})
		log.Printf("[musicweb] serving frontend from %s", dist)
	} else {
		log.Printf("[musicweb] frontend build not found at %s (run `npm run build` in web/)", index)
		r.NoRoute(func(c *gin.Context) {
			if strings.HasPrefix(c.Request.URL.Path, "/api/") {
				c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "not_found"})
				return
			}
			c.String(http.StatusOK, "MusicWeb API is running. Build the frontend: cd web && npm install && npm run build\n")
		})
	}

	log.Printf("[musicweb] listening on %s", cfg.Addr)
	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           r,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func cors() gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Vary", "Origin")
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Access-Control-Allow-Headers", "Content-Type, Range, Authorization")
			c.Header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
			c.Header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
		}
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

func (a *App) signStream(id int, exp int64) string {
	mac := hmac.New(sha256.New, a.cfg.Secret)
	fmt.Fprintf(mac, "%d:%d", id, exp)
	return hex.EncodeToString(mac.Sum(nil))[:24]
}

func (a *App) streamURL(s *Song) string {
	exp := time.Now().Add(6 * time.Hour).Unix()
	return fmt.Sprintf("/api/stream/%d?exp=%d&tk=%s", s.ID, exp, a.signStream(s.ID, exp))
}

func (a *App) verifyStream(id int, exp int64, tk string) bool {
	if time.Now().Unix() > exp {
		return false
	}
	return hmac.Equal([]byte(a.signStream(id, exp)), []byte(tk))
}

func (a *App) health(c *gin.Context) {
	mode := "demo"
	if a.cfg.DBDSN != "" {
		mode = "mysql"
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "mode": mode, "time": time.Now().Format(time.RFC3339)})
}

func parseID(c *gin.Context) (int, bool) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "invalid_id"})
		return 0, false
	}
	return id, true
}
