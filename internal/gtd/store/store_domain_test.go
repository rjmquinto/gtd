package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

func testDB(t *testing.T) *DB {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func mustItem(t *testing.T, s *ItemStore, title string) domain.Item {
	t.Helper()
	it, err := s.Create(context.Background(), domain.Item{Title: title})
	if err != nil {
		t.Fatalf("Create item %q: %v", title, err)
	}
	return it
}

func TestItemCRUD(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	created, err := items.Create(ctx, domain.Item{Title: "Buy milk", Note: "2%"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.Id == "" || created.CreatedAt == "" || created.UpdatedAt == "" {
		t.Fatalf("Create did not stamp id/timestamps: %+v", created)
	}
	if created.Status != domain.StatusInbox {
		t.Errorf("default status = %q, want inbox", created.Status)
	}
	if created.ServerSeq != 1 {
		t.Errorf("first server_seq = %d, want 1", created.ServerSeq)
	}

	got, err := items.Get(ctx, created.Id)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got.Title != "Buy milk" || got.Note != "2%" {
		t.Errorf("Get returned %+v", got)
	}

	newTitle := "Buy oat milk"
	nextStatus := domain.StatusNextAction
	updated, err := items.Update(ctx, created.Id, ItemPatch{Title: &newTitle, Status: &nextStatus})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Title != newTitle || updated.Status != nextStatus {
		t.Errorf("Update returned %+v", updated)
	}
	if updated.ServerSeq <= created.ServerSeq {
		t.Errorf("Update server_seq %d not greater than %d", updated.ServerSeq, created.ServerSeq)
	}

	doneStatus := domain.StatusDone
	done, err := items.Update(ctx, created.Id, ItemPatch{Status: &doneStatus})
	if err != nil {
		t.Fatalf("Update to done: %v", err)
	}
	if done.CompletedAt == nil {
		t.Error("completed_at should be set when status becomes done")
	}

	if err := items.SoftDelete(ctx, created.Id); err != nil {
		t.Fatalf("SoftDelete: %v", err)
	}
	if _, err := items.Get(ctx, created.Id); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Get after SoftDelete: got %v, want ErrNotFound", err)
	}

	// Tombstone durability: the row must physically survive a SoftDelete with a
	// non-NULL deleted_at and a bumped server_seq. If SoftDelete were ever a
	// hard DELETE, every assertion below would fail.
	var rowCount int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM items WHERE id = ?`, created.Id).Scan(&rowCount); err != nil {
		t.Fatal(err)
	}
	if rowCount != 1 {
		t.Fatalf("item row count after SoftDelete = %d, want 1 (row must not be hard-deleted)", rowCount)
	}
	var deletedAt sql.NullString
	var tombSeq int64
	if err := db.QueryRowContext(ctx,
		`SELECT deleted_at, server_seq FROM items WHERE id = ?`, created.Id).Scan(&deletedAt, &tombSeq); err != nil {
		t.Fatal(err)
	}
	if !deletedAt.Valid || deletedAt.String == "" {
		t.Error("deleted_at is NULL after SoftDelete, want a tombstone timestamp")
	}
	if tombSeq <= done.ServerSeq {
		t.Errorf("server_seq after SoftDelete = %d, want strictly greater than pre-delete %d", tombSeq, done.ServerSeq)
	}

	list, err := items.List(ctx, ItemFilter{})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 0 {
		t.Errorf("List after delete = %d items, want 0", len(list))
	}

	// Store-layer ItemFilter.Status returns only matching, non-tombstoned rows.
	keep := mustItem(t, items, "keep")
	other := mustItem(t, items, "other")
	next := domain.StatusNextAction
	if _, err := items.Update(ctx, keep.Id, ItemPatch{Status: &next}); err != nil {
		t.Fatal(err)
	}
	_ = other // stays in inbox — must not match the next_action filter
	gone := mustItem(t, items, "gone")
	if _, err := items.Update(ctx, gone.Id, ItemPatch{Status: &next}); err != nil {
		t.Fatal(err)
	}
	if err := items.SoftDelete(ctx, gone.Id); err != nil {
		t.Fatal(err)
	}
	byStatus, err := items.List(ctx, ItemFilter{Status: &next})
	if err != nil {
		t.Fatalf("List by status: %v", err)
	}
	if len(byStatus) != 1 || byStatus[0].Id != keep.Id {
		t.Fatalf("status filter = %+v, want only the live next_action item %s", byStatus, keep.Id)
	}

	// Store-layer ItemFilter.ProjectID likewise scopes to live children.
	projects := NewProjectStore(db)
	p, err := projects.Create(ctx, domain.Project{Title: "P"})
	if err != nil {
		t.Fatal(err)
	}
	inProj, err := items.Create(ctx, domain.Item{Title: "child", ProjectID: &p.Id})
	if err != nil {
		t.Fatal(err)
	}
	byProject, err := items.List(ctx, ItemFilter{ProjectID: &p.Id})
	if err != nil {
		t.Fatalf("List by project: %v", err)
	}
	if len(byProject) != 1 || byProject[0].Id != inProj.Id {
		t.Fatalf("project filter = %+v, want only %s", byProject, inProj.Id)
	}
}

func TestGlobalServerSeqMonotonic(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	projects := NewProjectStore(db)
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)

	var seqs []int64
	record := func(s int64) { seqs = append(seqs, s) }

	it1, err := items.Create(ctx, domain.Item{Title: "a"})
	if err != nil {
		t.Fatal(err)
	}
	record(it1.ServerSeq)

	p1, err := projects.Create(ctx, domain.Project{Title: "p"})
	if err != nil {
		t.Fatal(err)
	}
	record(p1.ServerSeq)

	c1, err := contexts.Create(ctx, domain.Context{Name: "@home"})
	if err != nil {
		t.Fatal(err)
	}
	record(c1.ServerSeq)

	it2, err := items.Create(ctx, domain.Item{Title: "b"})
	if err != nil {
		t.Fatal(err)
	}
	record(it2.ServerSeq)

	linkSeq := func() int64 {
		t.Helper()
		var s int64
		if err := db.QueryRowContext(ctx,
			`SELECT server_seq FROM item_contexts WHERE item_id = ? AND context_id = ?`,
			it1.Id, c1.Id).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}

	if err := links.Link(ctx, it1.Id, c1.Id); err != nil {
		t.Fatal(err)
	}
	record(linkSeq())

	if err := links.Unlink(ctx, it1.Id, c1.Id); err != nil {
		t.Fatal(err)
	}
	record(linkSeq())

	p2, err := projects.Update(ctx, p1.Id, ProjectPatch{Title: ptr("p2")})
	if err != nil {
		t.Fatal(err)
	}
	record(p2.ServerSeq)

	c2, err := contexts.Update(ctx, c1.Id, ContextPatch{Name: ptr("@office")})
	if err != nil {
		t.Fatal(err)
	}
	record(c2.ServerSeq)

	it3, err := items.Update(ctx, it2.Id, ItemPatch{Note: ptr("note")})
	if err != nil {
		t.Fatal(err)
	}
	record(it3.ServerSeq)

	for i := 1; i < len(seqs); i++ {
		if seqs[i] <= seqs[i-1] {
			t.Fatalf("server_seq not strictly increasing: %v", seqs)
		}
	}
}

func TestUpdateBumpsUpdatedAtAndSeq(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	it := mustItem(t, items, "task")
	time.Sleep(2 * time.Millisecond)

	title := "task v2"
	updated, err := items.Update(ctx, it.Id, ItemPatch{Title: &title})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	// updated_at is now an HLC string: fixed-width and lexically sortable.
	if _, err := hlc.ParseHLC(it.UpdatedAt); err != nil {
		t.Fatalf("created updated_at is not an HLC: %v", err)
	}
	if _, err := hlc.ParseHLC(updated.UpdatedAt); err != nil {
		t.Fatalf("updated updated_at is not an HLC: %v", err)
	}
	if updated.UpdatedAt <= it.UpdatedAt {
		t.Errorf("updated_at not advanced: %q -> %q", it.UpdatedAt, updated.UpdatedAt)
	}
	if updated.CreatedAt != it.CreatedAt {
		t.Errorf("created_at changed on update: %q -> %q", it.CreatedAt, updated.CreatedAt)
	}
	if updated.ServerSeq <= it.ServerSeq {
		t.Errorf("server_seq not bumped: %d -> %d", it.ServerSeq, updated.ServerSeq)
	}
}

func TestSoftDeleteItemTombstonesContextLinks(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)

	it := mustItem(t, items, "task")
	c1, _ := contexts.Create(ctx, domain.Context{Name: "@home"})
	c2, _ := contexts.Create(ctx, domain.Context{Name: "@phone"})
	if err := links.Link(ctx, it.Id, c1.Id); err != nil {
		t.Fatal(err)
	}
	if err := links.Link(ctx, it.Id, c2.Id); err != nil {
		t.Fatal(err)
	}

	if err := items.SoftDelete(ctx, it.Id); err != nil {
		t.Fatalf("SoftDelete: %v", err)
	}

	got, err := links.ListForItem(ctx, it.Id)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Errorf("links after item delete = %d, want 0", len(got))
	}

	// Each tombstoned link carries its own fresh server_seq.
	rows, err := db.QueryContext(ctx,
		`SELECT server_seq FROM item_contexts WHERE item_id = ? AND deleted_at IS NOT NULL ORDER BY server_seq`, it.Id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var seqs []int64
	for rows.Next() {
		var s int64
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		seqs = append(seqs, s)
	}
	if len(seqs) != 2 {
		t.Fatalf("tombstoned links = %d, want 2", len(seqs))
	}
	if seqs[0] == seqs[1] {
		t.Errorf("tombstoned links share a server_seq: %v", seqs)
	}
	if seqs[0] <= it.ServerSeq || seqs[1] <= it.ServerSeq {
		t.Errorf("tombstoned link server_seqs %v not all strictly greater than the item's pre-delete server_seq %d", seqs, it.ServerSeq)
	}
}

// M24: deleting a project deletes its actions. Every live child is tombstoned
// (whatever its status) with its live context links; a dead child and every
// row outside the project are left alone.
func TestSoftDeleteProjectTombstonesChildItemsAndLinks(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	projects := NewProjectStore(db)

	p, err := projects.Create(ctx, domain.Project{Title: "proj"})
	if err != nil {
		t.Fatal(err)
	}

	// Three live children of different statuses, whose pre-delete server_seq
	// we capture.
	var children []domain.Item
	for i, st := range []domain.Status{domain.StatusNextAction, domain.StatusSomeday, domain.StatusInbox} {
		c, err := items.Create(ctx, domain.Item{Title: fmt.Sprintf("c%d", i+1), Status: st, ProjectID: &p.Id})
		if err != nil {
			t.Fatal(err)
		}
		children = append(children, c)
	}

	// A context linked to c1 and to an item in another project: c1's link
	// goes with it, the other item and its link stay.
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)
	home, err := contexts.Create(ctx, domain.Context{Name: "@home"})
	if err != nil {
		t.Fatal(err)
	}
	other, err := projects.Create(ctx, domain.Project{Title: "other"})
	if err != nil {
		t.Fatal(err)
	}
	keep, err := items.Create(ctx, domain.Item{Title: "keep", Status: domain.StatusNextAction, ProjectID: &other.Id})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{children[0].Id, keep.Id} {
		if err := links.Link(ctx, id, home.Id); err != nil {
			t.Fatal(err)
		}
	}
	keepBefore, err := items.Get(ctx, keep.Id)
	if err != nil {
		t.Fatal(err)
	}

	// A fourth child, tombstoned before the project delete: it must be left
	// completely untouched (no resurrection, no server_seq bump, no null-out).
	dead, err := items.Create(ctx, domain.Item{Title: "c4", ProjectID: &p.Id})
	if err != nil {
		t.Fatal(err)
	}
	if err := items.SoftDelete(ctx, dead.Id); err != nil {
		t.Fatal(err)
	}
	var deadSeqBefore int64
	var deadDeletedBefore, deadProjectBefore sql.NullString
	if err := db.QueryRowContext(ctx,
		`SELECT server_seq, deleted_at, project_id FROM items WHERE id = ?`, dead.Id).
		Scan(&deadSeqBefore, &deadDeletedBefore, &deadProjectBefore); err != nil {
		t.Fatal(err)
	}

	if err := projects.SoftDelete(ctx, p.Id); err != nil {
		t.Fatalf("SoftDelete project: %v", err)
	}

	// Tombstone durability for the project row itself: it survives with a
	// non-NULL deleted_at and a bumped server_seq (a hard DELETE would fail).
	var projRowCount int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM projects WHERE id = ?`, p.Id).Scan(&projRowCount); err != nil {
		t.Fatal(err)
	}
	if projRowCount != 1 {
		t.Fatalf("project row count after SoftDelete = %d, want 1 (row must not be hard-deleted)", projRowCount)
	}
	var projDeleted sql.NullString
	var projSeq int64
	if err := db.QueryRowContext(ctx,
		`SELECT deleted_at, server_seq FROM projects WHERE id = ?`, p.Id).Scan(&projDeleted, &projSeq); err != nil {
		t.Fatal(err)
	}
	if !projDeleted.Valid || projDeleted.String == "" {
		t.Error("project deleted_at is NULL after SoftDelete, want a tombstone timestamp")
	}
	if projSeq <= p.ServerSeq {
		t.Errorf("project server_seq after SoftDelete = %d, want strictly greater than pre-delete %d", projSeq, p.ServerSeq)
	}

	// Every live child: still present, project_id nulled, server_seq bumped
	// past its own pre-delete value and distinct from the other children's.
	seenSeq := map[int64]bool{}
	for _, c := range children {
		var count int
		if err := db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM items WHERE id = ?`, c.Id).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 1 {
			t.Fatalf("child %s row count = %d, want 1 (row must not be hard-deleted)", c.Title, count)
		}
		if _, err := items.Get(ctx, c.Id); !errors.Is(err, domain.ErrNotFound) {
			t.Errorf("Get child %s: got %v, want ErrNotFound (tombstoned)", c.Title, err)
		}
		var seq int64
		var deletedAt, projectID sql.NullString
		if err := db.QueryRowContext(ctx,
			`SELECT server_seq, deleted_at, project_id FROM items WHERE id = ?`, c.Id).
			Scan(&seq, &deletedAt, &projectID); err != nil {
			t.Fatal(err)
		}
		if !deletedAt.Valid {
			t.Errorf("child %s deleted_at is NULL, want a tombstone", c.Title)
		}
		if !projectID.Valid || projectID.String != p.Id {
			t.Errorf("child %s project_id = %v, want %s (kept on the tombstone)", c.Title, projectID, p.Id)
		}
		if seq <= c.ServerSeq {
			t.Errorf("child %s server_seq %d not bumped past pre-delete %d", c.Title, seq, c.ServerSeq)
		}
		if seenSeq[seq] {
			t.Errorf("child %s server_seq %d is not distinct across children", c.Title, seq)
		}
		seenSeq[seq] = true
	}

	// c1's link is tombstoned; the unrelated item and its link are untouched.
	var liveLinks int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM item_contexts WHERE item_id = ? AND deleted_at IS NULL`, children[0].Id).
		Scan(&liveLinks); err != nil {
		t.Fatal(err)
	}
	if liveLinks != 0 {
		t.Errorf("c1 live links after project delete = %d, want 0", liveLinks)
	}
	keepAfter, err := items.Get(ctx, keep.Id)
	if err != nil {
		t.Fatalf("Get unrelated item: %v", err)
	}
	if keepAfter.ServerSeq != keepBefore.ServerSeq {
		t.Errorf("unrelated item server_seq changed: %d -> %d", keepBefore.ServerSeq, keepAfter.ServerSeq)
	}
	if got, err := links.ListForItem(ctx, keep.Id); err != nil || len(got) != 1 {
		t.Errorf("unrelated item contexts = %v (err %v), want its one link", got, err)
	}

	// The tombstoned child is untouched: deleted_at, server_seq, project_id all
	// unchanged, and project_id still points at the (now-deleted) project.
	var deadSeqAfter int64
	var deadDeletedAfter, deadProjectAfter sql.NullString
	if err := db.QueryRowContext(ctx,
		`SELECT server_seq, deleted_at, project_id FROM items WHERE id = ?`, dead.Id).
		Scan(&deadSeqAfter, &deadDeletedAfter, &deadProjectAfter); err != nil {
		t.Fatal(err)
	}
	if deadSeqAfter != deadSeqBefore {
		t.Errorf("tombstoned child server_seq changed: %d -> %d", deadSeqBefore, deadSeqAfter)
	}
	if deadDeletedAfter.String != deadDeletedBefore.String || deadDeletedAfter.Valid != deadDeletedBefore.Valid {
		t.Errorf("tombstoned child deleted_at changed: %v -> %v", deadDeletedBefore, deadDeletedAfter)
	}
	if deadProjectAfter.String != deadProjectBefore.String || deadProjectAfter.Valid != deadProjectBefore.Valid {
		t.Errorf("tombstoned child project_id changed: %v -> %v", deadProjectBefore, deadProjectAfter)
	}
	if !deadProjectAfter.Valid || deadProjectAfter.String != p.Id {
		t.Errorf("tombstoned child project_id = %v, want %s (unchanged)", deadProjectAfter, p.Id)
	}

	if _, err := projects.Get(ctx, p.Id); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Get deleted project: got %v, want ErrNotFound", err)
	}
}

func TestSoftDeleteContextIsTombstoned(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	contexts := NewContextStore(db)

	c, err := contexts.Create(ctx, domain.Context{Name: "@errands"})
	if err != nil {
		t.Fatal(err)
	}
	if err := contexts.SoftDelete(ctx, c.Id); err != nil {
		t.Fatalf("SoftDelete: %v", err)
	}
	if _, err := contexts.Get(ctx, c.Id); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Get after SoftDelete: got %v, want ErrNotFound", err)
	}

	// The row must physically survive; a hard DELETE would fail every assertion.
	var count int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM contexts WHERE id = ?`, c.Id).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("context row count after SoftDelete = %d, want 1 (row must not be hard-deleted)", count)
	}
	var deletedAt sql.NullString
	var seq int64
	if err := db.QueryRowContext(ctx,
		`SELECT deleted_at, server_seq FROM contexts WHERE id = ?`, c.Id).Scan(&deletedAt, &seq); err != nil {
		t.Fatal(err)
	}
	if !deletedAt.Valid || deletedAt.String == "" {
		t.Error("context deleted_at is NULL after SoftDelete, want a tombstone timestamp")
	}
	if seq <= c.ServerSeq {
		t.Errorf("context server_seq after SoftDelete = %d, want strictly greater than pre-delete %d", seq, c.ServerSeq)
	}
}

func TestContextNameUniqueCaseInsensitive(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	contexts := NewContextStore(db)

	if _, err := contexts.Create(ctx, domain.Context{Name: "@Home"}); err != nil {
		t.Fatalf("first create: %v", err)
	}
	_, err := contexts.Create(ctx, domain.Context{Name: "@home"})
	if !errors.Is(err, domain.ErrValidation) {
		t.Errorf("duplicate (case-insensitive) create: got %v, want ErrValidation", err)
	}

	// Soft-delete frees the name for reuse.
	list, _ := contexts.List(ctx)
	if err := contexts.SoftDelete(ctx, list[0].Id); err != nil {
		t.Fatal(err)
	}
	if _, err := contexts.Create(ctx, domain.Context{Name: "@HOME"}); err != nil {
		t.Errorf("re-create after soft-delete: %v", err)
	}
}

func TestItemContextLinkIdempotent(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)

	it := mustItem(t, items, "task")
	c, _ := contexts.Create(ctx, domain.Context{Name: "@home"})

	if err := links.Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	if err := links.Link(ctx, it.Id, c.Id); err != nil {
		t.Fatalf("second Link should be a no-op: %v", err)
	}
	rowCount := func(where string, args ...any) int {
		var n int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM item_contexts WHERE `+where, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := rowCount(`item_id = ? AND context_id = ? AND deleted_at IS NULL`, it.Id, c.Id); n != 1 {
		t.Fatalf("active links = %d, want 1", n)
	}

	// Unlink then re-link creates a NEW row, leaving the tombstone in place.
	if err := links.Unlink(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	if err := links.Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	if n := rowCount(`item_id = ? AND context_id = ?`, it.Id, c.Id); n != 2 {
		t.Errorf("total link rows = %d, want 2 (one tombstoned, one active)", n)
	}
	if n := rowCount(`item_id = ? AND context_id = ? AND deleted_at IS NULL`, it.Id, c.Id); n != 1 {
		t.Errorf("active link rows = %d, want 1", n)
	}
}

func TestListExcludesTombstoned(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	a := mustItem(t, items, "a")
	mustItem(t, items, "b")
	if err := items.SoftDelete(ctx, a.Id); err != nil {
		t.Fatal(err)
	}

	list, err := items.List(ctx, ItemFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Title != "b" {
		t.Errorf("List = %+v, want just [b]", list)
	}
}

func TestGetTombstonedReturnsNotFound(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	projects := NewProjectStore(db)
	contexts := NewContextStore(db)

	it := mustItem(t, items, "a")
	if err := items.SoftDelete(ctx, it.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := items.Get(ctx, it.Id); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("item: got %v, want ErrNotFound", err)
	}

	p, _ := projects.Create(ctx, domain.Project{Title: "p"})
	if err := projects.SoftDelete(ctx, p.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := projects.Get(ctx, p.Id); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("project: got %v, want ErrNotFound", err)
	}

	c, _ := contexts.Create(ctx, domain.Context{Name: "@x"})
	if err := contexts.SoftDelete(ctx, c.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := contexts.Get(ctx, c.Id); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("context: got %v, want ErrNotFound", err)
	}

	if _, err := items.Get(ctx, "does-not-exist"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing item: got %v, want ErrNotFound", err)
	}
}

func ptr[T any](v T) *T { return &v }
