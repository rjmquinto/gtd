package store

import (
	"database/sql"
	"fmt"
	"testing"

	"github.com/pressly/goose/v3"
)

// downToErr reverts migrations one at a time until goose.GetDBVersion reports
// target. It is the T-free core of downTo so the "target above current" guard
// can itself be tested. goose.Down only reverts, so a target above the current
// version is a caller mistake and must be loud, not a silent no-op.
func downToErr(db *sql.DB, target int64) error {
	start, err := goose.GetDBVersion(db)
	if err != nil {
		return fmt.Errorf("GetDBVersion: %w", err)
	}
	if target > start {
		return fmt.Errorf("downTo(%d): target is above the current version %d — goose.Down only reverts", target, start)
	}
	for {
		v, err := goose.GetDBVersion(db)
		if err != nil {
			return fmt.Errorf("GetDBVersion: %w", err)
		}
		if v <= target {
			return nil
		}
		if err := goose.Down(db, "migrations"); err != nil {
			return fmt.Errorf("goose.Down from %d: %w", v, err)
		}
	}
}

// downTo reverts migrations until the schema is at target, failing the test on
// any error. It exists so a test that needs the schema at version N never has to
// hand-count goose.Down calls — a count that silently rots the moment a new
// migration lands.
func downTo(t *testing.T, db *sql.DB, target int64) {
	t.Helper()
	gooseReset(t)
	if err := downToErr(db, target); err != nil {
		t.Fatalf("downTo(%d): %v", target, err)
	}
}

func TestDownToReachesTheRequestedVersion(t *testing.T) {
	db := testDB(t)

	downTo(t, db.DB, 2)
	if v, err := goose.GetDBVersion(db.DB); err != nil || v != 2 {
		t.Fatalf("after downTo(2): version %d err %v, want 2", v, err)
	}

	// Calling it again at the target is a no-op and does not error.
	downTo(t, db.DB, 2)
	if v, err := goose.GetDBVersion(db.DB); err != nil || v != 2 {
		t.Fatalf("second downTo(2): version %d err %v, want 2", v, err)
	}

	// A target above the current version is a loud failure, not a silent return.
	if err := downToErr(db.DB, 5); err == nil {
		t.Fatal("downToErr(5) at version 2 returned nil — a too-high target must be an error")
	}
}
