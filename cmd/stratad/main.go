// Command stratad is the Strata server: one binary serving Strata's JSON sync
// API and its embedded PWA from strata.db, with logins checked against the
// shared auth.db that gtdd also uses.
//
//	stratad                          run the server (configured by environment)
//	stratad backup [path] [--keep N] write a consistent SQLite backup of STRATA_DB
//	stratad version                  print "stratad <commit> <goversion>"
//	stratad help                     print usage
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"runtime/debug"
	"syscall"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/backupcli"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/api"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
	stratweb "gitea.internal.joshquinto.com/josh/gtd/web/strata"
)

func main() {
	code, runServer := dispatch(os.Args[1:], os.Stdout, os.Stderr)
	if !runServer {
		os.Exit(code)
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("fatal", "err", err)
		os.Exit(1)
	}
}

// dispatch routes the command line: runServer is true only for a bare
// `stratad`; otherwise code is the exit status (0 ok, 1 failure, 2 usage).
// An unknown argument is a usage error and never starts the server.
func dispatch(args []string, stdout, stderr io.Writer) (code int, runServer bool) {
	if len(args) == 0 {
		return 0, true
	}
	switch args[0] {
	case "backup":
		cfg := loadConfig()
		err := backupcli.Run(stdout, stderr, args[1:], backupcli.Spec{
			BackupDir: cfg.backupDir,
			Sources:   []backupcli.Source{{Prefix: "strata", Path: cfg.dbPath, Required: true}},
		})
		if errors.Is(err, backupcli.ErrUsage) {
			usage(stderr)
			return 2, false
		}
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1, false
		}
		return 0, false
	case "version", "--version", "-v":
		fmt.Fprintf(stdout, "stratad %s %s\n", commit(), runtime.Version())
		return 0, false
	case "help", "-h", "--help":
		usage(stdout)
		return 0, false
	default:
		usage(stderr)
		return 2, false
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `stratad — the Strata outliner server

usage:
  stratad                  run the server (configured entirely by environment)
  stratad backup [path]    write a consistent, compacted SQLite backup of STRATA_DB
                           [--keep N]  prune old auto-named backups, keeping N
  stratad version          print the build revision and Go version
  stratad help             print this message

environment:
  STRATA_ADDR, STRATA_DB, STRATA_BACKUP_DIR,
  STRATA_AUTH_DB (required: the auth.db gtdd shares; gtdd creates the account)
`)
}

// errNoAccount: Strata never creates an account. The login is GTD's.
var errNoAccount = errors.New("no account in auth.db yet: start gtdd first, it creates the account (GTD_INITIAL_USER / GTD_INITIAL_PASSWORD)")

func run(log *slog.Logger) error {
	cfg := loadConfig()
	if cfg.authDBPath == "" {
		return errors.New("STRATA_AUTH_DB is not set: point it at the auth.db gtdd uses (the compose file mounts it at /auth/auth.db)")
	}
	db, err := store.Open(cfg.dbPath)
	if err != nil {
		return err
	}
	defer db.Close()
	log.Info("database ready", "path", cfg.dbPath)

	authDB, err := auth.Open(cfg.authDBPath)
	if err != nil {
		return err
	}
	defer authDB.Close()
	authStore := auth.NewStore(authDB)
	if ok, err := authStore.AccountExists(context.Background()); err != nil {
		return err
	} else if !ok {
		return errNoAccount
	}
	log.Info("auth database ready", "path", cfg.authDBPath)

	srv := &http.Server{
		Addr: cfg.addr,
		Handler: api.Handler(api.Config{
			DB: db, Auth: authStore, Limiter: auth.NewLimiter(), WebFS: stratweb.FS(), Commit: commit(),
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
	addr, dbPath, authDBPath, backupDir string
}

func loadConfig() config {
	dbPath := env("STRATA_DB", "strata.db")
	return config{
		addr:       env("STRATA_ADDR", ":8080"),
		dbPath:     dbPath,
		authDBPath: os.Getenv("STRATA_AUTH_DB"),
		backupDir:  env("STRATA_BACKUP_DIR", backupcli.DefaultDir(dbPath)),
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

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
