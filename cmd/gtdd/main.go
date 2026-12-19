// Command gtdd is the gtd server: one binary serving the JSON API and the
// embedded PWA from a single SQLite file.
//
// With no arguments it runs the server. It also has a few subcommands:
//
//	gtdd backup [path] [--keep N]   write a consistent SQLite backup
//	gtdd version                    print "gtdd <commit> <goversion>"
//	gtdd help                       print usage
package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"syscall"
	"time"
	_ "time/tzdata" // TZ works in the alpine image without its tzdata package

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/api"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/notes"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/mountpoint"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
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

// dispatch routes the command line. runServer is true only when the process
// should start the HTTP server; otherwise code is the process exit status
// (0 ok, 1 runtime failure, 2 usage error).
func dispatch(args []string, stdout, stderr io.Writer) (code int, runServer bool) {
	if len(args) == 0 {
		return 0, true
	}
	switch args[0] {
	case "backup":
		if err := runBackup(stdout, stderr, args[1:]); err != nil {
			if errors.Is(err, errUsage) {
				usage(stderr)
				return 2, false
			}
			fmt.Fprintln(stderr, err)
			return 1, false
		}
		return 0, false
	case "version", "--version", "-v":
		printVersion(stdout)
		return 0, false
	case "help", "-h", "--help":
		usage(stdout)
		return 0, false
	default:
		usage(stderr)
		return 2, false
	}
}

func printVersion(w io.Writer) {
	fmt.Fprintf(w, "gtdd %s %s\n", commit(), runtime.Version())
}

func usage(w io.Writer) {
	fmt.Fprint(w, `gtdd — self-hosted GTD server

usage:
  gtdd                     run the server (configured entirely by environment)
  gtdd backup [path]       write a consistent, compacted SQLite backup of GTD_DB
                           [--keep N]  prune old auto-named backups, keeping N
  gtdd version             print the build revision and Go version
  gtdd help                print this message

environment:
  GTD_ADDR, GTD_DB, GTD_AUTH_DB, GTD_INITIAL_USER, GTD_INITIAL_PASSWORD,
  GTD_BACKUP_DIR, GTD_MIGRATION_SNAPSHOT, GTD_MIGRATION_SNAPSHOT_MAX_BYTES,
  GTD_NOTES_INBOX (required: Strata's hand-off drop folder), TZ,
  HANDOFF_MOUNT (when set, the start is refused unless it is a mount point)
`)
}

func run(log *slog.Logger) error {
	cfg := loadConfig()

	// The notes inbox is checked before anything else: a hand-off that cannot
	// write must stop the server from starting, not fail quietly later. In
	// the image (HANDOFF_MOUNT=/handoff) the shared volume must be mounted:
	// a folder stratad cannot see would swallow references.
	if v := os.Getenv("HANDOFF_MOUNT"); v != "" {
		if err := mountpoint.Require(v, "HANDOFF_MOUNT"); err != nil {
			return err
		}
	}
	if err := notes.PrepareInbox(cfg.notesInbox); err != nil {
		return err
	}

	var opts []store.Option
	if cfg.snapshotEnabled {
		opts = append(opts, store.WithMigrationSnapshot(cfg.backupDir, cfg.snapshotMaxBytes))
	}
	db, err := store.Open(cfg.dbPath, opts...)
	if err != nil {
		return err
	}
	defer db.Close()
	log.Info("database ready", "path", cfg.dbPath)
	if p := db.MigrationSnapshotPath(); p != "" {
		log.Info("pre-migration snapshot written", "path", p)
	}

	// The shared credentials database (M28). Before 1.22 the account and the
	// device tokens lived in gtd.db; on the first start against a fresh auth.db
	// they are copied over, so no device signs out. The tables left in gtd.db
	// are no longer read or written.
	authDB, err := openAuth(log, cfg, db.DB)
	if err != nil {
		return err
	}
	defer authDB.Close()
	authStore := auth.NewStore(authDB)
	limiter := auth.NewLimiter()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// The notes hand-off (M26): one goroutine, poked after each sync push that
	// applied an item. It stops with ctx; a pass in flight finishes its file
	// write or is abandoned before the tombstone, never in between.
	poke := make(chan struct{}, 1)
	exporter := notes.New(db, cfg.notesInbox, log)
	exportDone := make(chan struct{})
	go func() {
		defer close(exportDone)
		exporter.Run(ctx, poke)
	}()
	defer func() { stop(); <-exportDone }()
	log.Info("notes hand-off ready", "inbox", cfg.notesInbox)

	srv := &http.Server{
		Addr: cfg.addr,
		Handler: api.Handler(api.Config{
			DB:        db,
			Auth:      authStore,
			Limiter:   limiter,
			WebFS:     gtdweb.FS(),
			Commit:    commit(),
			NotesPoke: poke,
		}),
		ReadHeaderTimeout: 10 * time.Second,
	}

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

// openAuth opens the shared auth.db, imports a pre-1.22 gtd.db's account and
// devices into it the first time (auth.ImportLegacy is a no-op ever after),
// and then makes sure an account exists.
func openAuth(log *slog.Logger, cfg config, gtdDB *sql.DB) (*sql.DB, error) {
	authDB, err := auth.Open(cfg.authDBPath)
	if err != nil {
		return nil, err
	}
	log.Info("auth database ready", "path", cfg.authDBPath)
	imported, n, err := auth.ImportLegacy(context.Background(), authDB, gtdDB)
	if err != nil {
		authDB.Close()
		return nil, fmt.Errorf("import account and devices from %s: %w", cfg.dbPath, err)
	}
	if imported {
		log.Info("imported the account and devices from gtd.db", "devices", n, "from", cfg.dbPath)
	}
	if err := auth.EnsureAccount(context.Background(), authDB, cfg.initialUser, cfg.initialPassword); err != nil {
		authDB.Close()
		return nil, withGtdNames(err)
	}
	return authDB, nil
}

// errNeedGtdCredentials is auth.ErrNeedInitialCredentials in gtdd's own words:
// the platform error names no app, so the operator is told which variables
// this binary reads. It still satisfies errors.Is(err, auth.ErrNeedInitialCredentials).
type errNeedGtdCredentials struct{ error }

func (errNeedGtdCredentials) Error() string {
	return "no account exists: set GTD_INITIAL_USER and GTD_INITIAL_PASSWORD to create one on first run"
}

func (e errNeedGtdCredentials) Unwrap() error { return e.error }

func withGtdNames(err error) error {
	if errors.Is(err, auth.ErrNeedInitialCredentials) {
		return errNeedGtdCredentials{err}
	}
	return err
}

type config struct {
	addr             string
	dbPath           string
	authDBPath       string
	initialUser      string
	initialPassword  string
	backupDir        string
	snapshotEnabled  bool
	snapshotMaxBytes int64
	notesInbox       string
}

func loadConfig() config {
	dbPath := env("GTD_DB", "/data/gtd.db")
	return config{
		addr:   env("GTD_ADDR", ":8080"),
		dbPath: dbPath,
		// The shared credentials database. The Dockerfile sets /auth/auth.db (its
		// own volume, which a second app mounts too); a local run keeps it next
		// to GTD_DB.
		authDBPath:       env("GTD_AUTH_DB", filepath.Join(filepath.Dir(dbPath), "auth.db")),
		initialUser:      os.Getenv("GTD_INITIAL_USER"),
		initialPassword:  os.Getenv("GTD_INITIAL_PASSWORD"),
		backupDir:        env("GTD_BACKUP_DIR", defaultBackupDir(dbPath)),
		snapshotEnabled:  env("GTD_MIGRATION_SNAPSHOT", "on") != "off",
		snapshotMaxBytes: envInt64("GTD_MIGRATION_SNAPSHOT_MAX_BYTES", 1<<30),
		// No default: the Dockerfile sets /handoff/inbox (Strata's drop
		// folder, M37), and a run without it
		// refuses to start (notes.PrepareInbox).
		notesInbox: os.Getenv("GTD_NOTES_INBOX"),
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envInt64(key string, def int64) int64 {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			return n
		}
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
