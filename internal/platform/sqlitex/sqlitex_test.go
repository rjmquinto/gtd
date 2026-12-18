package sqlitex

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

var testMigrations = os.DirFS("testdata/migrations")

func TestOpenAppliesTheSharedPragmas(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "x.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for pragma, want := range map[string]string{
		"journal_mode": "wal", "foreign_keys": "1", "busy_timeout": "5000", "synchronous": "1",
	} {
		var got string
		if err := db.QueryRow("PRAGMA " + pragma).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("PRAGMA %s = %s, want %s", pragma, got, want)
		}
	}
	if n := db.Stats().MaxOpenConnections; n != 1 {
		t.Errorf("MaxOpenConnections = %d, want 1", n)
	}
}

func TestMigrateAppliesEmbeddedFilesAndIsIdempotent(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "x.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if err := Migrate(ctx, db, testMigrations); err != nil {
			t.Fatalf("Migrate #%d: %v", i+1, err)
		}
	}
	if _, err := db.Exec(`INSERT INTO one (id, v) VALUES (1, 'a')`); err != nil {
		t.Fatalf("table from the migration is missing: %v", err)
	}
}

// TestMigrateUsesNoGlobalGooseState: the gtd store still drives goose through
// its package-global API. Migrate must neither read nor disturb that state, so
// setting a global base FS that would break a global-API caller changes nothing
// here, and Migrate leaves the global dialect as it found it.
func TestMigrateUsesNoGlobalGooseState(t *testing.T) {
	goose.SetBaseFS(os.DirFS(t.TempDir())) // an empty tree: a global Up would find nothing
	t.Cleanup(func() { goose.SetBaseFS(nil) })
	db, err := Open(filepath.Join(t.TempDir(), "x.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(context.Background(), db, testMigrations); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`SELECT 1 FROM one`); err != nil {
		t.Fatalf("Migrate followed the global base FS instead of its own: %v", err)
	}
}

func TestVacuumIntoNeverOverwritesAndNeverWritesTheSource(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.db")
	db, err := Open(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := Migrate(context.Background(), db, testMigrations); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO one (id, v) VALUES (1, 'a')`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	before, _ := os.ReadFile(src)

	dst := filepath.Join(dir, "out", "copy.db")
	if err := VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatal(err)
	}
	if after, _ := os.ReadFile(src); string(after) != string(before) {
		t.Error("VacuumInto changed the source file")
	}
	for _, side := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(dst + side); err == nil {
			t.Errorf("copy has a %s sidecar", side)
		}
	}
	cp, err := Open(dst)
	if err != nil {
		t.Fatal(err)
	}
	var v string
	if err := cp.QueryRow(`SELECT v FROM one WHERE id = 1`).Scan(&v); err != nil || v != "a" {
		t.Fatalf("copy row = %q, %v", v, err)
	}
	cp.Close()

	if err := os.WriteFile(dst, []byte("keep me"), 0o640); err != nil {
		t.Fatal(err)
	}
	err = VacuumInto(context.Background(), src, dst)
	if err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("VacuumInto over an existing file = %v, want a refusal", err)
	}
	if b, _ := os.ReadFile(dst); string(b) != "keep me" {
		t.Error("an existing destination was overwritten")
	}
}

func TestVacuumIntoTakesASourcePathWithURICharacters(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "odd #1 ?x %41")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Made at a plain path (Open keeps its unescaped DSN), then moved.
	plain := filepath.Join(t.TempDir(), "a.db")
	db, err := Open(plain)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE t (x INTEGER)`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	src := filepath.Join(dir, "a#?.db")
	if err := os.Rename(plain, src); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(dir, "copy.db")
	if err := VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(ReadOnlyDSN("/a%b?c#d"), "file:/a%25b%3fc%23d?mode=ro") {
		t.Errorf("dsn %q", ReadOnlyDSN("/a%b?c#d"))
	}
}
