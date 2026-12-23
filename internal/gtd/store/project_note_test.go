package store

import (
	"context"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// headSchemaVersion is the newest goose migration. Bump it with every new
// migration; the backup tests compare against it.
const headSchemaVersion = 10

// --- migration 00007 (M20: projects.note) ----------------------------------

// Up gives existing projects note = "" without touching server_seq,
// updated_at or the counter (so no device re-pulls); Down drops the column
// and every row survives.
func TestMigration00007AddsProjectNoteDefaultEmpty(t *testing.T) {
	db := testDB(t)
	if !projectColumns(t, db)["note"] {
		t.Fatal("projects missing column note at head")
	}
	downTo(t, db.DB, 6)
	if projectColumns(t, db)["note"] {
		t.Fatal("projects still has note after reverting 00007")
	}

	ua := cHLC(syncBaseMS(), 0)
	for i, id := range []string{"p-a", "p-b"} {
		if _, err := db.Exec(
			`INSERT INTO projects (id, title, outcome, status, created_at, updated_at, server_seq)
			 VALUES (?, 'seed', 'out', 'active', ?, ?, ?)`, id, ua, ua, int64(100+i)); err != nil {
			t.Fatal(err)
		}
	}
	counterBefore := counterValue(t, db)
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00007: %v", err)
	}
	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00007: %d -> %d", counterBefore, got)
	}
	for i, id := range []string{"p-a", "p-b"} {
		var note, updated, outcome string
		var seq int64
		if err := db.QueryRow(`SELECT note, updated_at, server_seq, outcome FROM projects WHERE id = ?`, id).
			Scan(&note, &updated, &seq, &outcome); err != nil {
			t.Fatal(err)
		}
		if note != "" || updated != ua || seq != int64(100+i) || outcome != "out" {
			t.Errorf("%s after Up: note=%q updated=%q seq=%d outcome=%q", id, note, updated, seq, outcome)
		}
	}

	downTo(t, db.DB, 6)
	if n := rawCount(t, db, `SELECT COUNT(*) FROM projects`); n != 2 {
		t.Fatalf("projects after Down = %d rows, want 2", n)
	}
}

func TestProjectStoreRoundTripsNote(t *testing.T) {
	db := testDB(t)
	ps := NewProjectStore(db)
	ctx := context.Background()
	p, err := ps.Create(ctx, domain.Project{Title: "Party", Note: "budget ~20k"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := ps.Get(ctx, p.Id)
	if err != nil || got.Note != "budget ~20k" {
		t.Fatalf("Get = %q, %v; want the note", got.Note, err)
	}
	title := "Party 2"
	up, err := ps.Update(ctx, p.Id, ProjectPatch{Title: &title})
	if err != nil || up.Note != "budget ~20k" {
		t.Fatalf("an Update without Note changed it: %q, %v", up.Note, err)
	}
	note := "venue near Tagaytay"
	up, err = ps.Update(ctx, p.Id, ProjectPatch{Note: &note})
	if err != nil || up.Note != note {
		t.Fatalf("Update(Note) = %q, %v", up.Note, err)
	}
}

func projRow(id, hlc string, note string) Change {
	return Change{Kind: KindProject, Project: &domain.Project{
		Id: id, Title: "P " + id, Note: note, Status: domain.ProjectActive,
		CreatedAt: hlc, UpdatedAt: hlc,
	}}
}

func TestApplyProjectCarriesNote(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db, projRow("p1", cHLC(syncBaseMS()+1, 0), "planning points"))
	assertApplied(t, res, "p1")
	var note string
	if err := db.QueryRow(`SELECT note FROM projects WHERE id = 'p1'`).Scan(&note); err != nil {
		t.Fatal(err)
	}
	if note != "planning points" {
		t.Fatalf("note = %q", note)
	}
	// An update at a greater HLC overwrites it (whole-row LWW).
	res = mustApply(t, db, projRow("p1", cHLC(syncBaseMS()+2, 0), "revised"))
	assertApplied(t, res, "p1")
	if err := db.QueryRow(`SELECT note FROM projects WHERE id = 'p1'`).Scan(&note); err != nil {
		t.Fatal(err)
	}
	if note != "revised" {
		t.Fatalf("note after update = %q", note)
	}
}

// A project row with an empty Note (the store-layer stand-in for a pre-M20
// client whose JSON omits the key) applies, stored as "".
func TestApplyAcceptsAProjectRowWithNoNoteKey(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db, projRow("p1", cHLC(syncBaseMS()+1, 0), ""))
	assertApplied(t, res, "p1")
	var note string
	if err := db.QueryRow(`SELECT note FROM projects WHERE id = 'p1'`).Scan(&note); err != nil {
		t.Fatal(err)
	}
	if note != "" {
		t.Fatalf("note = %q, want ''", note)
	}
}

func TestApplyRejectsAnOverlongProjectNote(t *testing.T) {
	db, _ := newSyncStore(t)
	long := make([]byte, 100001)
	for i := range long {
		long[i] = 'p'
	}
	res := mustApply(t, db,
		projRow("bad", cHLC(syncBaseMS()+1, 0), string(long)),
		projRow("good", cHLC(syncBaseMS()+2, 0), "ok"),
	)
	assertRejected(t, res, "bad", "invalid")
	assertApplied(t, res, "good")
}
