package backupcli

import (
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func mkDB(t *testing.T, path string) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE x (v TEXT); INSERT INTO x VALUES ('a')`); err != nil {
		t.Fatal(err)
	}
}

func run(t *testing.T, spec Spec, args ...string) (stdout, stderr string, err error) {
	t.Helper()
	var o, e bytes.Buffer
	err = Run(&o, &e, args, spec)
	return o.String(), e.String(), err
}

func TestSpecWithOneSourceWritesOneFile(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "strata.db")
	mkDB(t, src)
	spec := Spec{BackupDir: DefaultDir(src), Sources: []Source{{Prefix: "strata", Path: src, Required: true}}}
	out, stderr, err := run(t, spec)
	if err != nil {
		t.Fatalf("Run: %v (%s)", err, stderr)
	}
	if strings.Count(out, "\n") != 1 {
		t.Fatalf("stdout is not exactly one line: %q", out)
	}
	got := strings.TrimSpace(out)
	if !Pattern("strata").MatchString(filepath.Base(got)) || filepath.Dir(got) != filepath.Join(dir, "backups") {
		t.Fatalf("copy at %s", got)
	}
	es, _ := os.ReadDir(filepath.Join(dir, "backups"))
	if len(es) != 1 {
		t.Fatalf("backups dir holds %d files, want 1", len(es))
	}
}

func TestOptionalSourceMissingWarns(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "a.db")
	mkDB(t, src)
	spec := Spec{BackupDir: DefaultDir(src), Sources: []Source{
		{Prefix: "a", Path: src, Required: true},
		{Prefix: "b", Path: filepath.Join(dir, "absent.db")},
	}}
	out, stderr, err := run(t, spec)
	if err != nil || strings.Count(out, "\n") != 1 {
		t.Fatalf("Run = %v, stdout %q", err, out)
	}
	if !strings.Contains(stderr, "b database not found; backed up a only") {
		t.Fatalf("no warning: %s", stderr)
	}
}

func TestRequiredSecondaryMissingFails(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "a.db")
	mkDB(t, src)
	spec := Spec{BackupDir: DefaultDir(src), Sources: []Source{
		{Prefix: "a", Path: src, Required: true},
		{Prefix: "b", Path: filepath.Join(dir, "absent.db"), Required: true},
	}}
	if out, _, err := run(t, spec); err == nil || out != "" {
		t.Fatalf("Run = %v, stdout %q; want an error and no stdout", err, out)
	}
}

func TestPatternNeverMatchesPreMigrationSnapshots(t *testing.T) {
	p := Pattern("gtd")
	for name, want := range map[string]bool{
		"gtd-20260101T000000Z.db":             true,
		"gtd-20260101T000000Z-3.db":           true,
		"pre-migration-8-20260101T000000Z.db": false,
		"auth-20260101T000000Z.db":            false,
		"gtd-20260101.db":                     false,
	} {
		if p.MatchString(name) != want {
			t.Errorf("Pattern(gtd).Match(%q) = %v, want %v", name, !want, want)
		}
	}
}
