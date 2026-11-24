package main

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/backupcli"
)

func mkDB(t *testing.T, path string) {
	t.Helper()
	db, err := store.Open(path)
	if err != nil {
		t.Fatalf("seed store.Open: %v", err)
	}
	db.Close()
}

func cli(t *testing.T, args ...string) (code int, runServer bool, stdout, stderr string) {
	t.Helper()
	var out, errb bytes.Buffer
	code, runServer = dispatch(args, &out, &errb)
	return code, runServer, out.String(), errb.String()
}

// --- dispatch / exit codes -------------------------------------------

func TestDispatchNoArgsRunsServer(t *testing.T) {
	code, runServer, _, _ := cli(t)
	if !runServer || code != 0 {
		t.Fatalf("no args: code %d runServer %v, want 0/true", code, runServer)
	}
}

func TestDispatchUnknownSubcommandIsUsageError(t *testing.T) {
	code, runServer, _, stderr := cli(t, "frobnicate")
	if runServer || code != 2 {
		t.Fatalf("unknown subcommand: code %d runServer %v, want 2/false", code, runServer)
	}
	if !strings.Contains(stderr, "usage") {
		t.Errorf("no usage on stderr: %q", stderr)
	}
}

func TestDispatchHelp(t *testing.T) {
	for _, arg := range []string{"help", "-h", "--help"} {
		code, runServer, stdout, _ := cli(t, arg)
		if runServer || code != 0 {
			t.Fatalf("%s: code %d runServer %v, want 0/false", arg, code, runServer)
		}
		if !strings.Contains(stdout, "usage") {
			t.Errorf("%s: no usage on stdout: %q", arg, stdout)
		}
	}
}

func TestDispatchVersion(t *testing.T) {
	for _, arg := range []string{"version", "--version", "-v"} {
		code, runServer, stdout, _ := cli(t, arg)
		if runServer || code != 0 {
			t.Fatalf("%s: code %d runServer %v, want 0/false", arg, code, runServer)
		}
		fields := strings.Fields(strings.TrimSpace(stdout))
		if len(fields) != 3 || fields[0] != "gtdd" || !strings.HasPrefix(fields[2], "go") {
			t.Errorf("%s: version line = %q, want `gtdd <commit> go<x>`", arg, stdout)
		}
	}
}

func TestDispatchBackupBadFlagIsUsageError(t *testing.T) {
	code, runServer, _, _ := cli(t, "backup", "--nonsense")
	if runServer || code != 2 {
		t.Fatalf("bad flag: code %d runServer %v, want 2/false", code, runServer)
	}
}

// --- gtdd backup ----------------------------------------------------

func TestBackupDefaultPathFormat(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "gtd.db")
	mkDB(t, dbPath)
	t.Setenv("GTD_DB", dbPath)

	code, runServer, stdout, stderr := cli(t, "backup")
	if runServer || code != 0 {
		t.Fatalf("code %d runServer %v (stderr %s)", code, runServer, stderr)
	}
	if strings.Count(stdout, "\n") != 1 {
		t.Fatalf("stdout is not exactly one line: %q", stdout)
	}
	got := strings.TrimSpace(stdout)
	wantDir := filepath.Join(dir, "backups")
	if filepath.Dir(got) != wantDir {
		t.Errorf("backup dir = %q, want %q", filepath.Dir(got), wantDir)
	}
	if !regexp.MustCompile(`^gtd-\d{8}T\d{6}Z\.db$`).MatchString(filepath.Base(got)) {
		t.Errorf("backup name = %q, want gtd-<RFC3339-basic>.db", filepath.Base(got))
	}
	if _, err := os.Stat(got); err != nil {
		t.Errorf("backup file missing: %v", err)
	}
	// stderr carries the slog line, not stdout.
	if !strings.Contains(stderr, "backup written") {
		t.Errorf("stderr missing the slog line: %q", stderr)
	}
}

func TestBackupExplicitPath(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "gtd.db")
	mkDB(t, dbPath)
	t.Setenv("GTD_DB", dbPath)

	want := filepath.Join(dir, "sub", "snapshot.db")
	code, _, stdout, stderr := cli(t, "backup", want)
	if code != 0 {
		t.Fatalf("code %d (stderr %s)", code, stderr)
	}
	if strings.TrimSpace(stdout) != want {
		t.Errorf("stdout = %q, want %q", strings.TrimSpace(stdout), want)
	}
	if _, err := os.Stat(want); err != nil {
		t.Errorf("backup not at the explicit path: %v", err)
	}
}

func TestBackupMissingDatabaseExitsOne(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("GTD_DB", filepath.Join(dir, "absent.db"))
	code, _, stdout, stderr := cli(t, "backup")
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	if stdout != "" {
		t.Errorf("stdout not empty on failure: %q", stdout)
	}
	if stderr == "" {
		t.Errorf("no error on stderr")
	}
}

func TestBackupRefusesExistingDestinationExitsOne(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "gtd.db")
	mkDB(t, dbPath)
	t.Setenv("GTD_DB", dbPath)

	dst := filepath.Join(dir, "taken.db")
	if err := os.WriteFile(dst, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	code, _, stdout, _ := cli(t, "backup", dst)
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	if stdout != "" {
		t.Errorf("stdout not empty on failure: %q", stdout)
	}
}

// --- --keep pruning ------------------------------------------------

func TestPruneBackupsKeepsNewestAndSkipsProtectedNames(t *testing.T) {
	dir := t.TempDir()
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	autos := []string{
		"gtd-20260101T000000Z.db",
		"gtd-20260102T000000Z.db",
		"gtd-20260103T000000Z.db",
		"gtd-20260104T000000Z.db",
		"gtd-20260104T000000Z-1.db",
	}
	for i, n := range autos {
		p := filepath.Join(dir, n)
		if err := os.WriteFile(p, []byte(n), 0o644); err != nil {
			t.Fatal(err)
		}
		mt := base.Add(time.Duration(i) * time.Hour)
		if err := os.Chtimes(p, mt, mt); err != nil {
			t.Fatal(err)
		}
	}
	protected := []string{
		"pre-migration-3-20260101T000000Z.db",
		"gtd-notatimestamp.db",
		"gtd-backup.txt",
	}
	for _, n := range protected {
		if err := os.WriteFile(filepath.Join(dir, n), []byte(n), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	log := slog.New(slog.NewJSONHandler(&bytes.Buffer{}, nil))
	if err := backupcli.Prune(dir, autoNamePattern, 2, log); err != nil {
		t.Fatalf("Prune: %v", err)
	}

	left := map[string]bool{}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		left[e.Name()] = true
	}
	// Newest two auto-named survive.
	for _, keep := range []string{"gtd-20260104T000000Z-1.db", "gtd-20260104T000000Z.db"} {
		if !left[keep] {
			t.Errorf("pruned a file that should have been kept: %s", keep)
		}
	}
	for _, gone := range []string{"gtd-20260101T000000Z.db", "gtd-20260102T000000Z.db", "gtd-20260103T000000Z.db"} {
		if left[gone] {
			t.Errorf("kept a file that should have been pruned: %s", gone)
		}
	}
	for _, p := range protected {
		if !left[p] {
			t.Errorf("prune deleted a protected file: %s", p)
		}
	}
}

func TestBackupKeepPrunesEndToEnd(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "gtd.db")
	mkDB(t, dbPath)
	t.Setenv("GTD_DB", dbPath)

	backupDir := filepath.Join(dir, "backups")
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		t.Fatal(err)
	}
	old := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, n := range []string{"gtd-20200101T000000Z.db", "gtd-20200102T000000Z.db"} {
		p := filepath.Join(backupDir, n)
		os.WriteFile(p, []byte(n), 0o644)
		os.Chtimes(p, old, old)
	}
	pre := filepath.Join(backupDir, "pre-migration-3-20200101T000000Z.db")
	os.WriteFile(pre, []byte("keep"), 0o644)
	os.Chtimes(pre, old, old)

	code, _, _, stderr := cli(t, "backup", "--keep", "1")
	if code != 0 {
		t.Fatalf("code %d (stderr %s)", code, stderr)
	}

	entries, _ := os.ReadDir(backupDir)
	var autos int
	preStillThere := false
	for _, e := range entries {
		if autoNamePattern.MatchString(e.Name()) {
			autos++
		}
		if e.Name() == "pre-migration-3-20200101T000000Z.db" {
			preStillThere = true
		}
	}
	if autos != 1 {
		t.Errorf("auto-named backups after --keep 1 = %d, want 1", autos)
	}
	if !preStillThere {
		t.Errorf("--keep deleted the pre-migration snapshot")
	}
}
