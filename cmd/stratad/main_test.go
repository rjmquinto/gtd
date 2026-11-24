package main

import (
	"bytes"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func cli(args ...string) (int, bool, string, string) {
	var o, e bytes.Buffer
	code, run := dispatch(args, &o, &e)
	return code, run, o.String(), e.String()
}

func TestMissingAuthDbSettingExitsOne(t *testing.T) {
	t.Setenv("STRATA_DB", filepath.Join(t.TempDir(), "strata.db"))
	t.Setenv("STRATA_AUTH_DB", "")
	err := run(quiet)
	if err == nil || !strings.Contains(err.Error(), "STRATA_AUTH_DB") {
		t.Fatalf("run = %v", err)
	}
}

func TestNoAccountYetExitsOneNamingGtdd(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("STRATA_DB", filepath.Join(dir, "strata.db"))
	t.Setenv("STRATA_AUTH_DB", filepath.Join(dir, "auth.db"))
	t.Setenv("STRATA_ADDR", "127.0.0.1:0")
	err := run(quiet)
	if !errors.Is(err, errNoAccount) || !strings.Contains(err.Error(), "start gtdd first") {
		t.Fatalf("run = %v", err)
	}
}

func TestStratadNeverCreatesAnAccount(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "auth.db")
	t.Setenv("STRATA_DB", filepath.Join(dir, "strata.db"))
	t.Setenv("STRATA_AUTH_DB", authPath)
	// Even with gtd's initial-credential variables in the environment.
	t.Setenv("GTD_INITIAL_USER", "me")
	t.Setenv("GTD_INITIAL_PASSWORD", "pw")
	_ = run(quiet)
	db, err := auth.Open(authPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if ok, _ := auth.NewStore(db).AccountExists(t.Context()); ok {
		t.Fatal("stratad created an account")
	}
}

func TestHelpListsTheEnvironment(t *testing.T) {
	code, run, out, _ := cli("help")
	if code != 0 || run {
		t.Fatalf("help: %d %v", code, run)
	}
	for _, v := range []string{"STRATA_ADDR", "STRATA_DB", "STRATA_AUTH_DB", "STRATA_BACKUP_DIR"} {
		if !strings.Contains(out, v) {
			t.Errorf("help omits %s", v)
		}
	}
	if code, run, _, _ := cli("nope"); code != 2 || run {
		t.Errorf("unknown subcommand: %d %v, want 2 and no server", code, run)
	}
}

func TestBackupWritesStrataFileWithOneStdoutLine(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "strata.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	t.Setenv("STRATA_DB", path)
	t.Setenv("STRATA_BACKUP_DIR", "")
	code, _, out, stderr := cli("backup")
	if code != 0 || strings.Count(out, "\n") != 1 {
		t.Fatalf("backup: %d %q (%s)", code, out, stderr)
	}
	got := strings.TrimSpace(out)
	if !strings.HasPrefix(filepath.Base(got), "strata-") || filepath.Dir(got) != filepath.Join(dir, "backups") {
		t.Fatalf("backup at %s", got)
	}
	if _, err := os.Stat(got); err != nil {
		t.Fatal(err)
	}
}
