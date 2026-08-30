// Command gtdd is the gtd server: one binary serving the JSON API and the
// embedded PWA from a single SQLite file.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/api"
	"gitea.internal.joshquinto.com/josh/gtd/internal/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/store"
	"gitea.internal.joshquinto.com/josh/gtd/web"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg := loadConfig()

	db, err := store.Open(cfg.dbPath)
	if err != nil {
		return err
	}
	defer db.Close()
	log.Info("database ready", "path", cfg.dbPath)

	authStore := auth.NewStore(db.DB)
	if err := auth.EnsureAccount(context.Background(), db.DB, cfg.initialUser, cfg.initialPassword); err != nil {
		return err
	}
	limiter := auth.NewLimiter()

	srv := &http.Server{
		Addr: cfg.addr,
		Handler: api.Handler(api.Config{
			DB:      db,
			Auth:    authStore,
			Limiter: limiter,
			WebFS:   web.FS(),
			Commit:  commit(),
		}),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		log.Info("listening", "addr", cfg.addr)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		log.Info("shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}

type config struct {
	addr            string
	dbPath          string
	initialUser     string
	initialPassword string
}

func loadConfig() config {
	return config{
		addr:            env("GTD_ADDR", ":8080"),
		dbPath:          env("GTD_DB", "/data/gtd.db"),
		initialUser:     os.Getenv("GTD_INITIAL_USER"),
		initialPassword: os.Getenv("GTD_INITIAL_PASSWORD"),
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// commit reports the VCS revision stamped into the binary by `go build`.
func commit() string {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "unknown"
	}
	for _, s := range info.Settings {
		if s.Key == "vcs.revision" {
			if len(s.Value) > 12 {
				return s.Value[:12]
			}
			return s.Value
		}
	}
	return "unknown"
}
