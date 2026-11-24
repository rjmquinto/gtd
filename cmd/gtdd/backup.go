package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

// errUsage marks a usage error (bad flag, too many arguments); dispatch turns it
// into exit code 2.
var errUsage = errors.New("usage error")

// autoNamePattern matches an auto-named backup: gtd-<RFC3339-basic>.db, with an
// optional -N same-second collision suffix. It deliberately does NOT match
// pre-migration-*.db, which --keep must never touch.
//
// The \d{8}T\d{6}Z body must stay in lockstep with sqlitex.BackupTimeFormat
// ("20060102T150405Z"). Changing that layout without widening this pattern would
// orphan every backup written under the new format from --keep pruning.
var autoNamePattern = regexp.MustCompile(`^gtd-\d{8}T\d{6}Z(-\d)?\.db$`)

// authAutoNamePattern matches the shared auth.db copy written beside each
// auto-named gtd backup (M28): auth-<same stamp>.db. --keep prunes it on its
// own, by the same rules.
var authAutoNamePattern = regexp.MustCompile(`^auth-\d{8}T\d{6}Z(-\d)?\.db$`)

func defaultBackupDir(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), "backups")
}

// runBackup implements `gtdd backup [path] [--keep N]`. It never calls
// store.Open — that runs migrations and writes meta.node_id. stdout carries
// exactly one line, the absolute path of the created file; everything else
// (a single slog line, any error) goes to stderr.
func runBackup(stdout, stderr io.Writer, args []string) error {
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	fs.SetOutput(stderr)
	keep := fs.Int("keep", 0, "prune old auto-named backups, keeping the newest N (0 = off)")
	if err := fs.Parse(args); err != nil {
		return errUsage
	}
	if fs.NArg() > 1 {
		fmt.Fprintln(stderr, "backup: takes at most one path argument")
		return errUsage
	}
	if *keep < 0 {
		fmt.Fprintln(stderr, "backup: --keep must not be negative")
		return errUsage
	}

	log := slog.New(slog.NewJSONHandler(stderr, nil))
	cfg := loadConfig()

	if fi, err := os.Stat(cfg.dbPath); err != nil {
		return fmt.Errorf("backup: database %s: %w", cfg.dbPath, err)
	} else if fi.IsDir() {
		return fmt.Errorf("backup: database %s is a directory", cfg.dbPath)
	}

	arg := fs.Arg(0)
	autoNamed := arg == ""
	outDir := cfg.backupDir
	if !autoNamed {
		if fi, err := os.Stat(arg); err == nil && fi.IsDir() {
			// An existing directory: auto-name inside it, but pruning still
			// only runs for the configured backup dir when no path was given.
			outDir = arg
			autoNamed = true
			arg = ""
		}
	}

	// dst is the gtd copy; authDst is the auth.db copy written beside it with
	// the same stamp (auto-named) or as <name>.auth.db (an explicit file).
	var dst, authDst string
	if autoNamed {
		now := time.Now()
		for i := 0; i <= 9; i++ {
			cand := autoBackupName(outDir, "gtd-", now, i)
			authCand := autoBackupName(outDir, "auth-", now, i)
			if free(cand) && free(authCand) {
				dst, authDst = cand, authCand
				break
			}
		}
		if dst == "" {
			return fmt.Errorf("backup: too many same-second name collisions in %s", outDir)
		}
	} else {
		dst = arg
		authDst = strings.TrimSuffix(arg, ".db") + ".auth.db"
	}

	start := time.Now()
	if err := sqlitex.VacuumInto(context.Background(), cfg.dbPath, dst); err != nil {
		return fmt.Errorf("backup: %w", err)
	}
	fi, _ := os.Stat(dst)
	var size int64
	if fi != nil {
		size = fi.Size()
	}

	// The shared auth.db (M28). Missing means a pre-1.22 deploy that has not
	// started yet: the gtd copy is still the whole state, so warn and succeed.
	// A failed copy is a failed backup (exit 1), but the gtd file is kept.
	var authSize int64
	switch _, err := os.Stat(cfg.authDBPath); {
	case errors.Is(err, os.ErrNotExist):
		log.Warn("auth database not found; backed up gtd only", "auth_db", cfg.authDBPath)
		authDst = ""
	case err != nil:
		return fmt.Errorf("backup: auth database %s: %w (the gtd backup %s was kept)", cfg.authDBPath, err, dst)
	default:
		if err := sqlitex.VacuumInto(context.Background(), cfg.authDBPath, authDst); err != nil {
			return fmt.Errorf("backup: auth database: %w (the gtd backup %s was kept)", err, dst)
		}
		if afi, _ := os.Stat(authDst); afi != nil {
			authSize = afi.Size()
		}
	}
	log.Info("backup written", "path", dst, "bytes", size,
		"auth_path", authDst, "auth_bytes", authSize, "duration", time.Since(start).String())

	if *keep > 0 && outDir == cfg.backupDir && fs.Arg(0) == "" {
		for _, pat := range []*regexp.Regexp{autoNamePattern, authAutoNamePattern} {
			if err := pruneBackups(outDir, pat, *keep, log); err != nil {
				log.Warn("prune failed", "err", err)
			}
		}
	}

	fmt.Fprintln(stdout, dst)
	return nil
}

// free reports that nothing exists at path.
func free(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, os.ErrNotExist)
}

// autoBackupName builds <dir>/<prefix><stamp>.db, appending -i for i > 0.
func autoBackupName(dir, prefix string, t time.Time, i int) string {
	name := prefix + t.UTC().Format(sqlitex.BackupTimeFormat)
	if i > 0 {
		name += fmt.Sprintf("-%d", i)
	}
	return filepath.Join(dir, name+".db")
}

// pruneBackups deletes the backups in dir whose names match pattern beyond the
// newest keep, by mtime. It never follows a symlink, and neither pattern
// matches pre-migration-*.db.
func pruneBackups(dir string, pattern *regexp.Regexp, keep int, log *slog.Logger) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	type backup struct {
		path  string
		mtime time.Time
	}
	var found []backup
	for _, e := range entries {
		if !pattern.MatchString(e.Name()) {
			continue
		}
		full := filepath.Join(dir, e.Name())
		fi, err := os.Lstat(full)
		if err != nil {
			continue
		}
		if fi.Mode()&os.ModeSymlink != 0 || !fi.Mode().IsRegular() {
			continue
		}
		found = append(found, backup{full, fi.ModTime()})
	}
	if len(found) <= keep {
		return nil
	}
	sort.Slice(found, func(i, j int) bool { return found[i].mtime.After(found[j].mtime) })
	for _, b := range found[keep:] {
		if err := os.Remove(b.path); err != nil {
			log.Warn("could not prune backup", "path", b.path, "err", err)
			continue
		}
		log.Info("pruned old backup", "path", b.path)
	}
	return nil
}
