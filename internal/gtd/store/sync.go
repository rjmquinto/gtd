package store

import (
	"context"
	"database/sql"
	"fmt"
	"sort"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

// Kind names one synced entity.
type Kind string

const (
	KindItem        Kind = "item"
	KindProject     Kind = "project"
	KindContext     Kind = "context"
	KindItemContext Kind = "item_context"
	// KindProjectTemplate (M23) is the fifth synced kind.
	KindProjectTemplate Kind = "project_template"
)

// Change is a tagged union over the five synced entities: exactly one pointer is
// non-nil and it matches Kind.
type Change struct {
	Kind        Kind
	Item        *domain.Item
	Project     *domain.Project
	Context     *domain.Context
	ItemContext *domain.ItemContext
	Template    *domain.ProjectTemplate
}

// ID returns the row id regardless of kind.
func (c Change) ID() string {
	switch c.Kind {
	case KindItem:
		if c.Item != nil {
			return c.Item.Id
		}
	case KindProject:
		if c.Project != nil {
			return c.Project.Id
		}
	case KindContext:
		if c.Context != nil {
			return c.Context.Id
		}
	case KindItemContext:
		if c.ItemContext != nil {
			return c.ItemContext.Id
		}
	case KindProjectTemplate:
		if c.Template != nil {
			return c.Template.Id
		}
	}
	return ""
}

// UpdatedAt returns the row's HLC string regardless of kind.
func (c Change) UpdatedAt() string {
	switch c.Kind {
	case KindItem:
		if c.Item != nil {
			return c.Item.UpdatedAt
		}
	case KindProject:
		if c.Project != nil {
			return c.Project.UpdatedAt
		}
	case KindContext:
		if c.Context != nil {
			return c.Context.UpdatedAt
		}
	case KindItemContext:
		if c.ItemContext != nil {
			return c.ItemContext.UpdatedAt
		}
	case KindProjectTemplate:
		if c.Template != nil {
			return c.Template.UpdatedAt
		}
	}
	return ""
}

// ServerSeq returns the row's server_seq regardless of kind.
func (c Change) ServerSeq() int64 {
	switch c.Kind {
	case KindItem:
		if c.Item != nil {
			return c.Item.ServerSeq
		}
	case KindProject:
		if c.Project != nil {
			return c.Project.ServerSeq
		}
	case KindContext:
		if c.Context != nil {
			return c.Context.ServerSeq
		}
	case KindItemContext:
		if c.ItemContext != nil {
			return c.ItemContext.ServerSeq
		}
	case KindProjectTemplate:
		if c.Template != nil {
			return c.Template.ServerSeq
		}
	}
	return 0
}

// DeletedAt returns the row's tombstone marker (nil = live) regardless of kind.
func (c Change) DeletedAt() *string {
	switch c.Kind {
	case KindItem:
		if c.Item != nil {
			return c.Item.DeletedAt
		}
	case KindProject:
		if c.Project != nil {
			return c.Project.DeletedAt
		}
	case KindContext:
		if c.Context != nil {
			return c.Context.DeletedAt
		}
	case KindItemContext:
		if c.ItemContext != nil {
			return c.ItemContext.DeletedAt
		}
	case KindProjectTemplate:
		if c.Template != nil {
			return c.Template.DeletedAt
		}
	}
	return nil
}

// ChangeSet is one page of the server change feed.
type ChangeSet struct {
	Changes []Change
	Cursor  int64 // highest server_seq actually emitted; == since when empty
	HasMore bool
	MaxSeq  int64 // current global counter value
}

// Rejection reports one row Apply refused to store.
type Rejection struct {
	Kind   Kind
	ID     string
	Reason string // stale | duplicate | invalid | missing_parent | clock_drift
	Detail string
	Row    *Change // authoritative server row, nil when none exists
}

// ApplyResult is the outcome of a batch.
type ApplyResult struct {
	Applied  []Change
	Rejected []Rejection
}

// applyFailAfter is a test hook: when > 0, Apply returns an error once it has
// processed that many changes, exercising the single-transaction rollback.
var applyFailAfter int

// MaxHLC returns the greatest updated_at across the five synced tables, or the
// zero HLC when there is none (or the stored value predates M2 and does not
// parse as an HLC).
func (db *DB) MaxHLC(ctx context.Context) (hlc.HLC, error) {
	var s string
	err := db.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(m), '') FROM (
			SELECT MAX(updated_at) AS m FROM items
			UNION ALL SELECT MAX(updated_at) FROM projects
			UNION ALL SELECT MAX(updated_at) FROM contexts
			UNION ALL SELECT MAX(updated_at) FROM item_contexts
			UNION ALL SELECT MAX(updated_at) FROM project_templates
		)`).Scan(&s)
	if err != nil {
		return hlc.HLC{}, err
	}
	if s == "" {
		return hlc.HLC{}, nil
	}
	h, err := hlc.ParseHLC(s)
	if err != nil {
		return hlc.HLC{}, nil
	}
	return h, nil
}

// Changes returns the rows whose server_seq is greater than since, ascending, up
// to limit, k-way merged across the five tables inside one read snapshot.
func (db *DB) Changes(ctx context.Context, since int64, limit int) (ChangeSet, error) {
	if limit <= 0 {
		limit = 500
	}
	if limit > 1000 {
		limit = 1000
	}

	out := ChangeSet{Changes: []Change{}, Cursor: since}

	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ChangeSet{}, err
	}
	defer tx.Rollback() //nolint:errcheck // read-only

	if err := tx.QueryRowContext(ctx,
		`SELECT value FROM counters WHERE name = 'server_seq'`).Scan(&out.MaxSeq); err != nil {
		return ChangeSet{}, err
	}

	lists := make([][]Change, 5)
	scanners := []struct {
		table string
		scan  func(rowScanner) (Change, error)
	}{
		{"items", func(r rowScanner) (Change, error) {
			it, err := scanItem(r)
			return Change{Kind: KindItem, Item: &it}, err
		}},
		{"projects", func(r rowScanner) (Change, error) {
			p, err := scanProject(r)
			return Change{Kind: KindProject, Project: &p}, err
		}},
		{"contexts", func(r rowScanner) (Change, error) {
			c, err := scanContext(r)
			return Change{Kind: KindContext, Context: &c}, err
		}},
		{"item_contexts", func(r rowScanner) (Change, error) {
			ic, err := scanItemContext(r)
			return Change{Kind: KindItemContext, ItemContext: &ic}, err
		}},
		{"project_templates", func(r rowScanner) (Change, error) {
			t, err := scanProjectTemplate(r)
			return Change{Kind: KindProjectTemplate, Template: &t}, err
		}},
	}
	cols := map[string]string{
		"items":             itemCols,
		"projects":          projectCols,
		"contexts":          contextCols,
		"item_contexts":     itemContextCols,
		"project_templates": projectTemplateCols,
	}
	for i, s := range scanners {
		rows, err := tx.QueryContext(ctx,
			`SELECT `+cols[s.table]+` FROM `+s.table+` WHERE server_seq > ? ORDER BY server_seq LIMIT ?`,
			since, limit)
		if err != nil {
			return ChangeSet{}, err
		}
		for rows.Next() {
			c, err := s.scan(rows)
			if err != nil {
				rows.Close()
				return ChangeSet{}, err
			}
			lists[i] = append(lists[i], c)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return ChangeSet{}, err
		}
		rows.Close()
	}

	out.Changes = mergeChanges(limit, lists)
	if n := len(out.Changes); n > 0 {
		out.Cursor = out.Changes[n-1].ServerSeq()
	}
	out.HasMore = out.Cursor < out.MaxSeq

	return out, tx.Commit()
}

// mergeChanges k-way merges per-table slices (each already ascending by
// server_seq) into one ascending slice of at most limit entries. server_seq is
// globally unique so there are never ties.
func mergeChanges(limit int, lists [][]Change) []Change {
	idx := make([]int, len(lists))
	out := make([]Change, 0, limit)
	for len(out) < limit {
		best := -1
		var bestSeq int64
		for i, list := range lists {
			if idx[i] >= len(list) {
				continue
			}
			if s := list[idx[i]].ServerSeq(); best == -1 || s < bestSeq {
				best, bestSeq = i, s
			}
		}
		if best == -1 {
			break
		}
		out = append(out, lists[best][idx[best]])
		idx[best]++
	}
	return out
}

// Apply merges a client batch into the store under per-entity last-writer-wins,
// as one transaction. Rejections are not errors; only I/O or constraint failure
// rolls the batch back.
func (db *DB) Apply(ctx context.Context, in []Change) (ApplyResult, error) {
	res := ApplyResult{Applied: []Change{}, Rejected: []Rejection{}}
	if len(in) == 0 {
		return res, nil
	}

	// Dependency sort (stable): contexts -> projects -> items -> item_contexts
	// -> project_templates (which have no parent; last is arbitrary).
	sorted := make([]Change, len(in))
	copy(sorted, in)
	sort.SliceStable(sorted, func(i, j int) bool {
		return kindOrder(sorted[i].Kind) < kindOrder(sorted[j].Kind)
	})

	err := db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `PRAGMA defer_foreign_keys = ON`); err != nil {
			return err
		}
		ap := &applier{
			db:              db,
			tx:              tx,
			res:             &res,
			appliedItems:    map[string]bool{},
			appliedProjects: map[string]bool{},
			appliedContexts: map[string]bool{},
		}
		for i, c := range sorted {
			if err := ap.one(ctx, c); err != nil {
				return err
			}
			if applyFailAfter > 0 && i+1 >= applyFailAfter {
				return fmt.Errorf("applyFailAfter test hook fired after %d changes", i+1)
			}
		}
		return nil
	})
	if err != nil {
		return ApplyResult{}, err
	}
	return res, nil
}

func kindOrder(k Kind) int {
	switch k {
	case KindContext:
		return 0
	case KindProject:
		return 1
	case KindItem:
		return 2
	case KindItemContext:
		return 3
	case KindProjectTemplate:
		return 4
	}
	return 5
}
