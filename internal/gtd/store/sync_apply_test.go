package store

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- A1: validateChange is a genuine superset of the table CHECK constraints ---

func TestSqliteTextLenMatchesSqliteLength(t *testing.T) {
	db, _ := newSyncStore(t)
	cases := []string{
		"abc",
		"",
		strings.Repeat("\U0001F600", 3),
		"a" + "\u0000" + "bcd",
		"\u0000",
		"a" + "\u00A0",
	}
	for _, s := range cases {
		var want int
		if err := db.QueryRow("SELECT length(?)", s).Scan(&want); err != nil {
			t.Fatalf("SELECT length(%q): %v", s, err)
		}
		if got := sqliteTextLen(s); got != want {
			t.Fatalf("sqliteTextLen(%q) = %d, SQLite length() = %d", s, got, want)
		}
	}
}

// TestNoRowThatValidateChangePassesCanFailATableCheck states the
// internal/store/DOX.md invariant as an executable property: for every boundary
// shape, Apply returns a nil error (never a raw constraint failure) and the row
// is either applied or rejected "invalid". A future CHECK or validator change
// cannot silently re-open mechanism 3 (a whole-batch 500).
func TestNoRowThatValidateChangePassesCanFailATableCheck(t *testing.T) {
	titles := []string{
		strings.Repeat("a", 499),
		strings.Repeat("a", 500),
		strings.Repeat("a", 501),
		strings.Repeat("a", 500) + "\u0020",
		strings.Repeat("a", 500) + "\u0085",
		strings.Repeat("a", 500) + "\u00A0",
		strings.Repeat("a", 500) + "\u3000",
		strings.Repeat("a", 500) + "\uFEFF",
		"\u0000",
		"a" + "\u0000" + strings.Repeat("b", 602),
	}
	names := []string{
		strings.Repeat("c", 99),
		strings.Repeat("c", 100),
		strings.Repeat("c", 101),
		strings.Repeat("c", 100) + "\u0020",
		strings.Repeat("c", 100) + "\u0085",
		strings.Repeat("c", 100) + "\u00A0",
		strings.Repeat("c", 100) + "\u3000",
		strings.Repeat("c", 100) + "\uFEFF",
		"\u0000",
		"a" + "\u0000" + strings.Repeat("b", 202),
	}

	assertContained := func(t *testing.T, res ApplyResult, err error, id string) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s: Apply returned a raw error (a constraint failure would 500 the batch): %v", id, err)
		}
		for _, a := range res.Applied {
			if a.ID() == id {
				return
			}
		}
		for _, r := range res.Rejected {
			if r.ID == id {
				if r.Reason != "invalid" {
					t.Fatalf("%s: rejected %q, want invalid", id, r.Reason)
				}
				return
			}
		}
		t.Fatalf("%s: neither applied nor rejected: %+v", id, res)
	}

	for i, title := range titles {
		db, _ := newSyncStore(t)
		ua := cHLC(syncBaseMS()+1000, uint16(i))
		itemID := "it"
		res, err := db.Apply(context.Background(), []Change{
			{Kind: KindItem, Item: &domain.Item{Id: itemID, Title: title, Status: domain.StatusInbox, CreatedAt: ua, UpdatedAt: ua}},
		})
		assertContained(t, res, err, itemID)

		db2, _ := newSyncStore(t)
		projID := "pr"
		res2, err2 := db2.Apply(context.Background(), []Change{
			{Kind: KindProject, Project: &domain.Project{Id: projID, Title: title, Status: domain.ProjectActive, CreatedAt: ua, UpdatedAt: ua}},
		})
		assertContained(t, res2, err2, projID)
	}

	for i, name := range names {
		db, _ := newSyncStore(t)
		ua := cHLC(syncBaseMS()+2000, uint16(i))
		ctxID := "ct"
		res, err := db.Apply(context.Background(), []Change{
			{Kind: KindContext, Context: &domain.Context{Id: ctxID, Name: name, CreatedAt: ua, UpdatedAt: ua}},
		})
		assertContained(t, res, err, ctxID)
	}
}

var statusInRe = regexp.MustCompile(`(?is)\bstatus\s+IN\s*\(([^)]*)\)`)
var quotedRe = regexp.MustCompile(`'([^']*)'`)

func checkLiterals(t *testing.T, db *DB, table string) map[string]bool {
	t.Helper()
	var ddl string
	if err := db.QueryRow("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", table).Scan(&ddl); err != nil {
		t.Fatalf("read %s DDL: %v", table, err)
	}
	m := statusInRe.FindStringSubmatch(ddl)
	if m == nil {
		t.Fatalf("no `status IN (...)` CHECK found in %s DDL:\n%s", table, ddl)
	}
	out := map[string]bool{}
	for _, q := range quotedRe.FindAllStringSubmatch(m[1], -1) {
		out[q[1]] = true
	}
	return out
}

// itemStatusMirror / projectStatusMirror mirror the switch bodies of
// domain.Status.Valid() and domain.ProjectStatus.Valid(). There is no exported
// enumeration either Valid() reads (adding one would put production lines in
// internal/domain, which the M9 design forbids), so keep these in sync by hand
// with item.go / project.go. The mirror is itself guarded below: every value in
// it must satisfy Valid(), and a set of near-miss strings must not.
var itemStatusMirror = []domain.Status{
	domain.StatusInbox, domain.StatusNextAction, domain.StatusWaitingFor,
	domain.StatusSomeday, domain.StatusReference, domain.StatusDone, domain.StatusTrash,
}
var projectStatusMirror = []domain.ProjectStatus{
	domain.ProjectActive, domain.ProjectSomeday, domain.ProjectDone, domain.ProjectDropped,
}

func TestStatusCheckMatchesDomainValid(t *testing.T) {
	db, _ := newSyncStore(t)

	// The mirror must not have drifted from Valid() itself.
	for _, s := range itemStatusMirror {
		if !s.Valid() {
			t.Fatalf("itemStatusMirror lists %q but domain.Status.Valid() rejects it", s)
		}
	}
	for _, bad := range []domain.Status{"", "project", "Inbox", "done ", "archived", "next-action"} {
		if bad.Valid() {
			t.Fatalf("domain.Status(%q).Valid() is true -- item.go's switch grew and this test's mirror is stale", bad)
		}
	}
	for _, s := range projectStatusMirror {
		if !s.Valid() {
			t.Fatalf("projectStatusMirror lists %q but ProjectStatus.Valid() rejects it", s)
		}
	}
	for _, bad := range []domain.ProjectStatus{"", "inbox", "Active", "done ", "parked"} {
		if bad.Valid() {
			t.Fatalf("domain.ProjectStatus(%q).Valid() is true -- project.go's switch grew and this test's mirror is stale", bad)
		}
	}

	assertBoth := func(table string, lits map[string]bool, mirror []string, valid func(string) bool) {
		// direction 1: every CHECK literal is accepted by Valid()
		for lit := range lits {
			if !valid(lit) {
				t.Fatalf("%s.status CHECK allows %q, which Valid() rejects", table, lit)
			}
		}
		// direction 2: every Valid() value (per the mirror) is in the CHECK --
		// a Valid value missing from the CHECK is mechanism 3: validateChange
		// passes it, the INSERT 500s the whole batch
		for _, s := range mirror {
			if !lits[s] {
				t.Fatalf("Valid() accepts %q but the %s.status CHECK omits it -- a whole-batch 500 waiting to happen", s, table)
			}
		}
		if len(lits) != len(mirror) {
			t.Fatalf("%s.status CHECK has %d literals, the domain accepts %d", table, len(lits), len(mirror))
		}
	}

	itemMirror := make([]string, len(itemStatusMirror))
	for i, s := range itemStatusMirror {
		itemMirror[i] = string(s)
	}
	assertBoth("items", checkLiterals(t, db, "items"), itemMirror,
		func(lit string) bool { return domain.Status(lit).Valid() })

	projMirror := make([]string, len(projectStatusMirror))
	for i, s := range projectStatusMirror {
		projMirror[i] = string(s)
	}
	assertBoth("projects", checkLiterals(t, db, "projects"), projMirror,
		func(lit string) bool { return domain.ProjectStatus(lit).Valid() })
}

// --- M10: a stale client's due_date is accepted and dropped -----------------

// TestApplyAcceptsARowCarryingAStrayDueDateKey pins §3.5: rejecting a stale
// client's harmless extra key is the worst available outcome (a rejection is
// `invalid`, which never clears the outbox entry and — because validateChange
// runs before deleted_at is read — makes the row undeletable). The wire-shape
// struct below is a store-package-local twin of the real decode boundary
// (internal/api/sync.go's syncItemRow, which this package may not import): it
// has no DueDate destination, so json.Unmarshal (no DisallowUnknownFields)
// simply drops the key before a domain.Item is ever built, and Apply never
// sees it at all.
func TestApplyAcceptsARowCarryingAStrayDueDateKey(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := cHLC(syncBaseMS()+1, 0)
	raw := `{
		"id": "stale-1",
		"title": "still here",
		"note": "",
		"status": "next_action",
		"project_id": null,
		"delegated_to": "",
		"sort_key": 0,
		"source_item_id": null,
		"defer_date": null,
		"due_date": "2026-03-09",
		"rrule": null,
		"series_id": null,
		"occurrence_date": null,
		"completed_at": null,
		"created_at": "` + ua + `",
		"updated_at": "` + ua + `",
		"deleted_at": null,
		"server_seq": 0
	}`
	var wire struct {
		ID             string  `json:"id"`
		Title          string  `json:"title"`
		Note           string  `json:"note"`
		Status         string  `json:"status"`
		ProjectID      *string `json:"project_id"`
		DelegatedTo    string  `json:"delegated_to"`
		SortKey        float64 `json:"sort_key"`
		SourceItemID   *string `json:"source_item_id"`
		DeferDate      *string `json:"defer_date"`
		RRule          *string `json:"rrule"`
		SeriesID       *string `json:"series_id"`
		OccurrenceDate *string `json:"occurrence_date"`
		CompletedAt    *string `json:"completed_at"`
		CreatedAt      string  `json:"created_at"`
		UpdatedAt      string  `json:"updated_at"`
		DeletedAt      *string `json:"deleted_at"`
		ServerSeq      int64   `json:"server_seq"`
	}
	if err := json.Unmarshal([]byte(raw), &wire); err != nil {
		t.Fatalf("decode: %v", err)
	}
	it := domain.Item{
		Id: wire.ID, Title: wire.Title, Note: wire.Note, Status: domain.Status(wire.Status),
		ProjectID: wire.ProjectID, DelegatedTo: wire.DelegatedTo, SortKey: wire.SortKey,
		SourceItemID: wire.SourceItemID, DeferDate: wire.DeferDate, Rrule: wire.RRule,
		SeriesID: wire.SeriesID, OccurrenceDate: wire.OccurrenceDate, CompletedAt: wire.CompletedAt,
		CreatedAt: wire.CreatedAt, UpdatedAt: wire.UpdatedAt, DeletedAt: wire.DeletedAt,
	}

	res := mustApply(t, db, Change{Kind: KindItem, Item: &it})
	assertApplied(t, res, "stale-1")

	var title, status string
	if err := db.QueryRow(`SELECT title, status FROM items WHERE id = ?`, "stale-1").
		Scan(&title, &status); err != nil {
		t.Fatal(err)
	}
	if title != "still here" || status != "next_action" {
		t.Fatalf("other columns not intact: title=%q status=%q", title, status)
	}
}
