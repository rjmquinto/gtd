package store

import (
	"context"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00008 (M23: project_templates) ------------------------------

func TestMigration00008CreatesProjectTemplatesAndDownDropsOnlyIt(t *testing.T) {
	db := testDB(t)
	if n := rawCount(t, db, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='project_templates'`); n != 1 {
		t.Fatal("project_templates missing at head")
	}
	// No CHECK on the table: a bad value must be a per-row invalid from
	// validateChange, never a constraint failure inside Apply.
	var sqlText string
	if err := db.QueryRow(`SELECT sql FROM sqlite_master WHERE name='project_templates'`).Scan(&sqlText); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"CHECK", "REFERENCES"} {
		if containsFold(sqlText, bad) {
			t.Errorf("project_templates carries %s: %s", bad, sqlText)
		}
	}

	ua := cHLC(syncBaseMS(), 0)
	if _, err := db.Exec(`INSERT INTO projects (id, title, outcome, status, created_at, updated_at, server_seq)
		VALUES ('p-a', 'seed', '', 'active', ?, ?, 100)`, ua, ua); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO items (id, title, status, created_at, updated_at, server_seq)
		VALUES ('i-a', 'seed', 'inbox', ?, ?, 101)`, ua, ua); err != nil {
		t.Fatal(err)
	}
	counterBefore := counterValue(t, db)

	downTo(t, db.DB, 7)
	if n := rawCount(t, db, `SELECT COUNT(*) FROM sqlite_master WHERE name='project_templates'`); n != 0 {
		t.Fatal("project_templates survives the Down")
	}
	if rawCount(t, db, `SELECT COUNT(*) FROM projects`) != 1 || rawCount(t, db, `SELECT COUNT(*) FROM items`) != 1 {
		t.Fatal("the Down touched another table's rows")
	}
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00008: %v", err)
	}
	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00008: %d -> %d", counterBefore, got)
	}
}

func containsFold(s, sub string) bool {
	return strings.Contains(strings.ToUpper(s), strings.ToUpper(sub))
}

// --- sync: Apply and the change feed ----------------------------------------

const tplActions = `[{"title":"Scan receipts","status":"next_action","delegated_to":"","context_ids":[]},` +
	`{"title":"Wait for transaction interface","status":"waiting_for","delegated_to":"Finance","context_ids":[]}]`

func tplRow(id, hlc, name, actions string) Change {
	return Change{Kind: KindProjectTemplate, Template: &domain.ProjectTemplate{
		Id: id, Name: name, Actions: actions, CreatedAt: hlc, UpdatedAt: hlc,
	}}
}

func TestApplyProjectTemplateStoresActionsVerbatimAndFeedsThem(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db, tplRow("t1", cHLC(syncBaseMS()+1, 0), "Work reimbursement", tplActions))
	assertApplied(t, res, "t1")

	cs, err := db.Changes(context.Background(), 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	var got *domain.ProjectTemplate
	for _, c := range cs.Changes {
		if c.Kind == KindProjectTemplate {
			got = c.Template
		}
	}
	if got == nil {
		t.Fatal("the change feed did not emit the template")
	}
	if got.Name != "Work reimbursement" || got.Actions != tplActions || got.ServerSeq == 0 {
		t.Fatalf("fed template = %+v", got)
	}
}

func TestApplyProjectTemplateIsWholeRowLWW(t *testing.T) {
	db, _ := newSyncStore(t)
	assertApplied(t, mustApply(t, db, tplRow("t1", cHLC(syncBaseMS()+2, 0), "New", `[]`)), "t1")
	// Older: stale, zero writes.
	assertRejected(t, mustApply(t, db, tplRow("t1", cHLC(syncBaseMS()+1, 0), "Old", tplActions)), "t1", "stale")
	// Same HLC: duplicate.
	assertRejected(t, mustApply(t, db, tplRow("t1", cHLC(syncBaseMS()+2, 0), "New", `[]`)), "t1", "duplicate")
	// Newer replaces every column, the list included.
	assertApplied(t, mustApply(t, db, tplRow("t1", cHLC(syncBaseMS()+3, 0), "Newer", tplActions)), "t1")
	var name, actions string
	if err := db.QueryRow(`SELECT name, actions FROM project_templates WHERE id='t1'`).Scan(&name, &actions); err != nil {
		t.Fatal(err)
	}
	if name != "Newer" || actions != tplActions {
		t.Fatalf("stored = %q, %q", name, actions)
	}
}

func TestApplyProjectTemplateTombstoneAndResurrect(t *testing.T) {
	db, _ := newSyncStore(t)
	h1, h2, h3 := cHLC(syncBaseMS()+1, 0), cHLC(syncBaseMS()+2, 0), cHLC(syncBaseMS()+3, 0)
	assertApplied(t, mustApply(t, db, tplRow("t1", h1, "T", `[]`)), "t1")
	tomb := tplRow("t1", h2, "T", `[]`)
	tomb.Template.DeletedAt = &h2
	assertApplied(t, mustApply(t, db, tomb), "t1")
	if n := rawCount(t, db, `SELECT COUNT(*) FROM project_templates WHERE deleted_at IS NOT NULL`); n != 1 {
		t.Fatal("tombstone not stored (or the row was hard-deleted)")
	}
	assertApplied(t, mustApply(t, db, tplRow("t1", h3, "T", `[]`)), "t1")
	if n := rawCount(t, db, `SELECT COUNT(*) FROM project_templates WHERE deleted_at IS NULL`); n != 1 {
		t.Fatal("a newer live row did not resurrect the template")
	}
}

// A bad template is that row's invalid only; the rest of the batch applies
// and Apply returns no error (an error would be a 500 for the whole push).
func TestApplyRejectsABadTemplatePerRow(t *testing.T) {
	db, _ := newSyncStore(t)
	bad := []struct{ id, name, actions string }{
		{"blank-name", "  ", `[]`},
		{"not-array", "T", `{}`},
		{"bad-status", "T", `[{"title":"a","status":"done"}]`},
		{"bad-ctx", "T", `[{"title":"a","status":"next_action","context_ids":["home"]}]`},
		{"malformed", "T", `[{`},
	}
	in := []Change{}
	for i, b := range bad {
		in = append(in, tplRow(b.id, cHLC(syncBaseMS()+int64(i)+1, 0), b.name, b.actions))
	}
	in = append(in, tplRow("good", cHLC(syncBaseMS()+20, 0), "T", tplActions))
	res, err := db.Apply(context.Background(), in)
	if err != nil {
		t.Fatalf("Apply returned an error (a 500): %v", err)
	}
	for _, b := range bad {
		assertRejected(t, res, b.id, "invalid")
	}
	assertApplied(t, res, "good")
	if n := rawCount(t, db, `SELECT COUNT(*) FROM project_templates`); n != 1 {
		t.Fatalf("stored %d templates, want 1", n)
	}
}

// Context ids in a template are soft references: a template naming a context
// that does not exist applies (never missing_parent).
func TestApplyTemplateContextIDsAreNotParents(t *testing.T) {
	db, _ := newSyncStore(t)
	actions := `[{"title":"a","status":"next_action","context_ids":["0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"]}]`
	assertApplied(t, mustApply(t, db, tplRow("t1", cHLC(syncBaseMS()+1, 0), "T", actions)), "t1")
}

func TestMaxHLCSeesProjectTemplates(t *testing.T) {
	db, _ := newSyncStore(t)
	h := cHLC(syncBaseMS()+5, 0)
	assertApplied(t, mustApply(t, db, tplRow("t1", h, "T", `[]`)), "t1")
	got, err := db.MaxHLC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.String() != h {
		t.Fatalf("MaxHLC = %s, want the template's %s", got, h)
	}
}
