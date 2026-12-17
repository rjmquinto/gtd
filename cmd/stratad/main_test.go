package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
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
	if !strings.Contains(out, "stratad export") {
		t.Error("help omits export")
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

func seedExportDB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "strata.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	ua := hlc.HLC{Physical: time.Now().UnixMilli(), Node: "00000000000000C1"}.String()
	p := store.Page{ID: "t-1", Title: "Projects/Strata", CreatedAt: ua, UpdatedAt: ua}
	b := store.Block{ID: "b1", PageID: "t-1", SortKey: "a0", Text: "ship it", CreatedAt: ua, UpdatedAt: ua}
	lost := store.Block{ID: "b2", PageID: "t-missing", SortKey: "a0", Text: "lost", CreatedAt: ua, UpdatedAt: ua}
	if _, err := db.Apply(t.Context(), []store.Change{{Kind: store.KindPage, Page: &p}, {Kind: store.KindBlock, Block: &b}, {Kind: store.KindBlock, Block: &lost}}); err != nil {
		t.Fatal(err)
	}
	db.Close()
	return path
}

func TestExportWritesAZipAndNeverOverwrites(t *testing.T) {
	t.Setenv("STRATA_DB", seedExportDB(t))
	out := filepath.Join(t.TempDir(), "notes.zip")
	code, _, stdout, stderr := cli("export", out)
	if code != 0 || stdout != "" || !strings.Contains(stderr, "1 block(s) on deleted or missing pages were not exported") {
		t.Fatalf("export: %d %q %q", code, stdout, stderr)
	}
	if fi, err := os.Stat(out); err != nil || fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode: %v %v", fi.Mode(), err)
	}
	zr, err := zip.OpenReader(out)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	if len(zr.File) != 1 || !strings.HasSuffix(zr.File[0].Name, "/Projects/Strata.md") {
		t.Fatalf("entries: %v", zr.File)
	}
	rc, _ := zr.File[0].Open()
	body, _ := io.ReadAll(rc)
	rc.Close()
	if string(body) != "- ship it\n" {
		t.Errorf("body %q", body)
	}
	entries, _ := os.ReadDir(filepath.Dir(out))
	if len(entries) != 1 {
		t.Errorf("temp file left behind: %v", entries)
	}

	before, _ := os.ReadFile(out)
	if code, _, _, stderr := cli("export", out); code != 1 || !strings.Contains(stderr, "already exists") {
		t.Fatalf("second export: %d %q", code, stderr)
	}
	if after, _ := os.ReadFile(out); !bytes.Equal(before, after) {
		t.Fatal("the existing file changed")
	}
}

func TestExportToStdoutAndUsage(t *testing.T) {
	t.Setenv("STRATA_DB", seedExportDB(t))
	code, _, stdout, stderr := cli("export", "-")
	if code != 0 {
		t.Fatalf("export -: %d %q", code, stderr)
	}
	if _, err := zip.NewReader(strings.NewReader(stdout), int64(len(stdout))); err != nil {
		t.Fatalf("stdout is not a zip: %v", err)
	}
	for _, args := range [][]string{{"export"}, {"export", "a.zip", "b.zip"}, {"export", "--help"}, {"export", "-h"}} {
		if code, run, _, _ := cli(args...); code != 2 || run {
			t.Errorf("%v: %d %v, want 2", args, code, run)
		}
	}
	t.Setenv("STRATA_DB", filepath.Join(t.TempDir(), "missing.db"))
	if code, _, _, _ := cli("export", filepath.Join(t.TempDir(), "x.zip")); code != 1 {
		t.Errorf("missing database: %d, want 1", code)
	}
}

func TestExportToStdoutReportsNothingSkippedOnFailure(t *testing.T) {
	empty := filepath.Join(t.TempDir(), "empty.db") // no tables: the snapshot fails
	if err := os.WriteFile(empty, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STRATA_DB", empty)
	code, _, stdout, stderr := cli("export", "-")
	if code != 1 || stdout != "" || strings.Contains(stderr, "not exported") {
		t.Fatalf("export - on a broken db: %d %d bytes %q", code, len(stdout), stderr)
	}
}
