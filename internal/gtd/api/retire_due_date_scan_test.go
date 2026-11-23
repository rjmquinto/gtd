package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestNoDueDateAnywhereInGo is the M10 completeness gate for the backend: the
// removal of due_date must be genuine, not a dead branch. It scans every .go
// and .sql file under cmd/ and internal/ (repo-relative), excluding test
// files and the two migration files whose entire purpose is that column —
// 00004_dates.sql added it, 00005_retire_due_date.sql migrates and drops it,
// in both its Up (references the column to migrate it away) and its Down
// (restores the column's bare shape). Everywhere else, zero mentions.
func TestNoDueDateAnywhereInGo(t *testing.T) {
	root := repoRoot(t)
	var offenders []string
	for _, dir := range []string{"cmd", "internal"} {
		start := filepath.Join(root, dir)
		if err := filepath.WalkDir(start, func(path string, d os.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				return nil
			}
			name := d.Name()
			ext := filepath.Ext(name)
			if ext != ".go" && ext != ".sql" {
				return nil
			}
			if strings.HasSuffix(name, "_test.go") {
				return nil
			}
			if name == "00004_dates.sql" || name == "00005_retire_due_date.sql" {
				return nil
			}
			b, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			s := string(b)
			if strings.Contains(s, "due_date") || strings.Contains(s, "DueDate") {
				offenders = append(offenders, path)
			}
			return nil
		}); err != nil {
			t.Fatalf("walk %s: %v", start, err)
		}
	}
	if len(offenders) != 0 {
		t.Fatalf("due_date/DueDate still present outside migrations/: %v", offenders)
	}
}

// repoRoot walks up from the current package directory to find the repo
// root, identified by go.mod.
func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("could not find repo root (go.mod not found)")
		}
		dir = parent
	}
}
