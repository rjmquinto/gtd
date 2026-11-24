// Package backupcli is the `<app> backup [path] [--keep N]` subcommand every
// app's binary offers, extracted from gtdd in M29 with no change in behaviour.
// It copies one or more SQLite databases with sqlitex.VacuumInto (never
// opening them for write, never running migrations), names the copies, prunes
// old ones, and keeps the one-line-stdout contract scripts rely on:
//
//	B=$(docker exec <service> <binary> backup)
//
// stdout is exactly one line, the absolute path of the PRIMARY copy (the first
// Source); everything else — one slog line, any error — goes to stderr.
package backupcli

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

// ErrUsage marks a usage error (bad flag, too many arguments); the binary
// turns it into exit code 2.
var ErrUsage = errors.New("usage error")

// Source is one database to copy.
type Source struct {
	// Prefix names the copies: <prefix>-<stamp>.db when auto-named. For a
	// secondary source it also names the explicit-path sibling,
	// <name>.<prefix>.db beside <name>.db.
	Prefix string
	// Path is the database file.
	Path string
	// Required: a missing primary is always an error (exit 1). A missing
	// secondary is a warning unless Required, and the run still succeeds.
	Required bool
}

// Spec is one binary's backup: Sources[0] is the primary, whose path is the
// one stdout line; the rest are copied beside it with the same stamp.
type Spec struct {
	BackupDir string
	Sources   []Source
}

// Pattern matches an auto-named copy for prefix: <prefix>-<RFC3339-basic>.db
// with an optional -N same-second collision suffix. It never matches
// pre-migration-*.db, which --keep must never touch.
//
// The \d{8}T\d{6}Z body must stay in lockstep with sqlitex.BackupTimeFormat
// ("20060102T150405Z"). Changing that layout without widening this pattern
// would orphan every backup written under the new format from --keep pruning.
func Pattern(prefix string) *regexp.Regexp {
	return regexp.MustCompile(`^` + regexp.QuoteMeta(prefix) + `-\d{8}T\d{6}Z(-\d)?\.db$`)
}

// DefaultDir is the conventional backup directory: backups/ beside the
// primary database.
func DefaultDir(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), "backups")
}

// Run implements the subcommand with args (everything after "backup").
func Run(stdout, stderr io.Writer, args []string, spec Spec) error {
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	fs.SetOutput(stderr)
	keep := fs.Int("keep", 0, "prune old auto-named backups, keeping the newest N (0 = off)")
	if err := fs.Parse(args); err != nil {
		return ErrUsage
	}
	if fs.NArg() > 1 {
		fmt.Fprintln(stderr, "backup: takes at most one path argument")
		return ErrUsage
	}
	if *keep < 0 {
		fmt.Fprintln(stderr, "backup: --keep must not be negative")
		return ErrUsage
	}
	if len(spec.Sources) == 0 {
		return errors.New("backup: no sources")
	}
	log := slog.New(slog.NewJSONHandler(stderr, nil))
	primary := spec.Sources[0]

	if fi, err := os.Stat(primary.Path); err != nil {
		return fmt.Errorf("backup: database %s: %w", primary.Path, err)
	} else if fi.IsDir() {
		return fmt.Errorf("backup: database %s is a directory", primary.Path)
	}

	arg := fs.Arg(0)
	autoNamed := arg == ""
	outDir := spec.BackupDir
	if !autoNamed {
		if fi, err := os.Stat(arg); err == nil && fi.IsDir() {
			// An existing directory: auto-name inside it, but pruning still
			// only runs for the configured backup dir when no path was given.
			outDir = arg
			autoNamed = true
			arg = ""
		}
	}

	// dsts[i] is where Sources[i] goes. Auto-named: one stamp for all, taken
	// only when every name is free. Explicit: the primary at the path given,
	// each secondary as <name>.<prefix>.db beside it.
	dsts := make([]string, len(spec.Sources))
	if autoNamed {
		now := time.Now()
		for i := 0; i <= 9 && dsts[0] == ""; i++ {
			cand := make([]string, len(spec.Sources))
			allFree := true
			for j, s := range spec.Sources {
				cand[j] = autoName(outDir, s.Prefix, now, i)
				allFree = allFree && free(cand[j])
			}
			if allFree {
				copy(dsts, cand)
			}
		}
		if dsts[0] == "" {
			return fmt.Errorf("backup: too many same-second name collisions in %s", outDir)
		}
	} else {
		dsts[0] = arg
		for j, s := range spec.Sources[1:] {
			dsts[j+1] = strings.TrimSuffix(arg, ".db") + "." + s.Prefix + ".db"
		}
	}

	start := time.Now()
	if err := sqlitex.VacuumInto(context.Background(), primary.Path, dsts[0]); err != nil {
		return fmt.Errorf("backup: %w", err)
	}
	attrs := []any{"path", dsts[0], "bytes", size(dsts[0])}

	for j, s := range spec.Sources[1:] {
		dst := dsts[j+1]
		switch _, err := os.Stat(s.Path); {
		case errors.Is(err, os.ErrNotExist) && !s.Required:
			log.Warn(s.Prefix+" database not found; backed up "+primary.Prefix+" only",
				s.Prefix+"_db", s.Path)
			dst = ""
		case err != nil:
			return fmt.Errorf("backup: %s database %s: %w (the %s backup %s was kept)",
				s.Prefix, s.Path, err, primary.Prefix, dsts[0])
		default:
			if err := sqlitex.VacuumInto(context.Background(), s.Path, dst); err != nil {
				return fmt.Errorf("backup: %s database: %w (the %s backup %s was kept)",
					s.Prefix, err, primary.Prefix, dsts[0])
			}
		}
		var n int64
		if dst != "" {
			n = size(dst)
		}
		attrs = append(attrs, s.Prefix+"_path", dst, s.Prefix+"_bytes", n)
	}
	log.Info("backup written", append(attrs, "duration", time.Since(start).String())...)

	if *keep > 0 && outDir == spec.BackupDir && fs.Arg(0) == "" {
		for _, s := range spec.Sources {
			if err := Prune(outDir, Pattern(s.Prefix), *keep, log); err != nil {
				log.Warn("prune failed", "err", err)
			}
		}
	}

	fmt.Fprintln(stdout, dsts[0])
	return nil
}

func size(path string) int64 {
	if fi, _ := os.Stat(path); fi != nil {
		return fi.Size()
	}
	return 0
}

// free reports that nothing exists at path.
func free(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, os.ErrNotExist)
}

// autoName builds <dir>/<prefix>-<stamp>.db, appending -i for i > 0.
func autoName(dir, prefix string, t time.Time, i int) string {
	name := prefix + "-" + t.UTC().Format(sqlitex.BackupTimeFormat)
	if i > 0 {
		name += fmt.Sprintf("-%d", i)
	}
	return filepath.Join(dir, name+".db")
}

// Prune deletes the backups in dir whose names match pattern beyond the newest
// keep, by mtime. It never follows a symlink and never touches a non-regular
// file.
func Prune(dir string, pattern *regexp.Regexp, keep int, log *slog.Logger) error {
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
