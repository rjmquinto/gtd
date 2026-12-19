// Command stratad is the Strata server: one binary serving Strata's JSON sync
// API and its embedded PWA from strata.db, with logins checked against the
// shared auth.db that gtdd also uses.
//
//	stratad                            run the server (configured by environment)
//	stratad backup [path] [--keep N]   write a consistent SQLite backup of STRATA_DB
//	stratad export <out.zip | ->       write every live page of STRATA_DB as Markdown in a zip
//	stratad import [--apply] <dir|zip> import a SilverBullet space into STRATA_DB (a dry run without --apply)
//	stratad version                    print "stratad <commit> <goversion>"
//	stratad help                       print usage
package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/backupcli"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/mountpoint"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/api"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/handoff"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/importsb"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
	stratweb "gitea.internal.joshquinto.com/josh/gtd/web/strata"
	_ "time/tzdata" // TZ works in the alpine image without its tzdata package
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
	case "export":
		// A flag (--help, -h) is never a file name; a lone "-" is stdout.
		if len(args) != 2 || args[1] == "" || (strings.HasPrefix(args[1], "-") && args[1] != "-") {
			usage(stderr)
			return 2, false
		}
		if err := exportZip(loadConfig().dbPath, args[1], stdout, stderr, time.Now()); err != nil {
			fmt.Fprintln(stderr, err)
			return 1, false
		}
		return 0, false
	case "import":
		apply, src, ok := importArgs(args[1:])
		if !ok {
			usage(stderr)
			return 2, false
		}
		if err := importSpace(loadConfig().dbPath, src, apply, stdout); err != nil {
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
  stratad export <out.zip> write every live page of STRATA_DB as Markdown files
                           in a zip (read-only; never overwrites; - is stdout)
  stratad import <dir|zip> import a SilverBullet space (a folder of .md files, or
                           a zip of one) into STRATA_DB; prints a report and
                           writes nothing unless --apply is given. Pages whose
                           title Strata already has are skipped, so a re-run
                           is safe. Take a backup first.
  stratad version          print the build revision and Go version
  stratad help             print this message

environment:
  STRATA_ADDR, STRATA_DB, STRATA_BACKUP_DIR,
  STRATA_AUTH_DB (required: the auth.db gtdd shares; gtdd creates the account)
  STRATA_HANDOFF (required: the GTD hand-off drop folder gtdd writes references
                  into, an absolute path whose parent exists; "off" disables it)
  HANDOFF_MOUNT  (when set, the start is refused unless it is a mount point)
`)
}

// errNoAccount: Strata never creates an account. The login is GTD's.
var errNoAccount = errors.New("no account in auth.db yet: start gtdd first, it creates the account (GTD_INITIAL_USER / GTD_INITIAL_PASSWORD)")

func run(log *slog.Logger) error {
	cfg := loadConfig()
	if cfg.authDBPath == "" {
		return errors.New("STRATA_AUTH_DB is not set: point it at the auth.db gtdd uses (the compose file mounts it at /auth/auth.db)")
	}
	// Checked before the database is opened, so an unmounted handoff volume
	// fails loudly and touches nothing.
	if cfg.handoff != handoff.Off {
		// In the image (HANDOFF_MOUNT=/handoff) the shared volume must be
		// mounted, or gtdd's references would never arrive here.
		if v := os.Getenv("HANDOFF_MOUNT"); v != "" {
			if err := mountpoint.Require(v, "HANDOFF_MOUNT"); err != nil {
				return err
			}
		}
		if err := handoff.PrepareInbox(cfg.handoff); err != nil {
			return err
		}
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
	if cfg.handoff == handoff.Off {
		log.Info("gtd hand-off disabled (STRATA_HANDOFF=off)")
	} else {
		log.Info("gtd hand-off ready", "dir", cfg.handoff)
		im := handoff.New(db, cfg.handoff, log)
		hctx, cancel := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); im.Run(hctx) }()
		// Stopped and waited for before the database closes.
		defer func() { cancel(); <-done }()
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

// exportZip writes the Markdown export of the database at dbPath to out, or
// to stdout for "-". The database is opened read-only (never store.Open, so
// no migration runs and nothing is written to it). A file is written to a
// temporary name in out's folder and linked into place, so a failure never
// leaves a partial zip and an existing file is never overwritten.
func exportZip(dbPath, out string, stdout, stderr io.Writer, now time.Time) error {
	if out != "-" {
		if _, err := os.Lstat(out); err == nil {
			return fmt.Errorf("export: %s already exists", out)
		}
	}
	db, err := store.OpenReadOnly(dbPath)
	if err != nil {
		return err
	}
	defer db.Close()
	ctx := context.Background()
	if out == "-" {
		// Built whole first, so a failure never leaves half a zip on stdout.
		var buf bytes.Buffer
		skipped, err := export.Zip(ctx, db, &buf, now)
		if err != nil {
			return err
		}
		if _, err := stdout.Write(buf.Bytes()); err != nil {
			return fmt.Errorf("export: %w", err)
		}
		reportSkipped(stderr, skipped)
		return nil
	}
	tmp, err := os.CreateTemp(filepath.Dir(out), ".strata-export-*.tmp")
	if err != nil {
		return fmt.Errorf("export: %w", err)
	}
	defer os.Remove(tmp.Name()) // after the link (or a failure): never left behind
	skipped, err := export.Zip(ctx, db, tmp, now)
	if err != nil {
		tmp.Close()
		return fmt.Errorf("export: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return fmt.Errorf("export: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("export: %w", err)
	}
	// CreateTemp makes it 0600; 0640 like a backup (notes are private).
	if err := os.Chmod(tmp.Name(), 0o640); err != nil {
		return fmt.Errorf("export: %w", err)
	}
	// os.Link fails when out exists, so a file created since the check above
	// is never replaced. A filesystem without hard links falls back to a
	// rename after one more check.
	if err := os.Link(tmp.Name(), out); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("export: %s already exists", out)
		}
		if _, statErr := os.Lstat(out); statErr == nil {
			return fmt.Errorf("export: %s already exists", out)
		}
		if err := os.Rename(tmp.Name(), out); err != nil {
			return fmt.Errorf("export: %w", err)
		}
	}
	reportSkipped(stderr, skipped)
	return nil
}

// importArgs reads `import`'s arguments: one source and an optional
// --apply, in either order. Any other flag is a usage error, never a path.
func importArgs(args []string) (apply bool, src string, ok bool) {
	for _, a := range args {
		switch {
		case a == "--apply" && !apply:
			apply = true
		case a == "" || strings.HasPrefix(a, "-") || src != "":
			return false, "", false
		default:
			src = a
		}
	}
	return apply, src, src != ""
}

// importSpace reads the SilverBullet space at src and imports it into the
// database at dbPath, printing the report to stdout. A dry run opens the
// database read-only and writes nothing; --apply opens it for writing, and
// never creates it: a wrong STRATA_DB is an error, not a new empty
// database. A failed apply still prints what the batches written so far
// did. A source with no .md files at all is an error (exit 1) after the
// report: most likely the wrong folder or volume is mounted.
func importSpace(dbPath, src string, apply bool, stdout io.Writer) (err error) {
	plan, err := importsb.Read(src)
	if err != nil {
		return err
	}
	defer func() {
		if err == nil && plan.Files == 0 {
			err = fmt.Errorf("import: no pages found in %s (no .md files): is the right folder or volume mounted?", src)
		}
	}()
	ctx := context.Background()
	if !apply {
		db, err := store.OpenReadOnly(dbPath)
		if err != nil {
			return err
		}
		defer db.Close()
		r, err := importsb.DryRun(ctx, db, plan)
		if err != nil {
			return fmt.Errorf("import: %w", err)
		}
		return r.Write(stdout)
	}
	if _, err := os.Stat(dbPath); err != nil {
		return fmt.Errorf("strata db: %w", err)
	}
	db, err := store.Open(dbPath)
	if err != nil {
		return err
	}
	defer db.Close()
	r, err := importsb.Apply(ctx, db, plan)
	if werr := r.Write(stdout); err == nil {
		err = werr
	}
	return err
}

// reportSkipped says on stderr how many live blocks were left out because
// their page is deleted or missing; nothing when there are none.
func reportSkipped(stderr io.Writer, n int) {
	if n > 0 {
		fmt.Fprintf(stderr, "export: %d block(s) on deleted or missing pages were not exported\n", n)
	}
}

type config struct {
	addr, dbPath, authDBPath, backupDir string
	handoff                             string // STRATA_HANDOFF: a folder, or handoff.Off
}

func loadConfig() config {
	dbPath := env("STRATA_DB", "strata.db")
	return config{
		addr:       env("STRATA_ADDR", ":8080"),
		dbPath:     dbPath,
		authDBPath: os.Getenv("STRATA_AUTH_DB"),
		backupDir:  env("STRATA_BACKUP_DIR", backupcli.DefaultDir(dbPath)),
		handoff:    os.Getenv("STRATA_HANDOFF"),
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
