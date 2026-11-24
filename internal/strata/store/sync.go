package store

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

const (
	pageCols  = `id, title, created_at, updated_at, deleted_at, server_seq`
	blockCols = `id, page_id, parent_id, sort_key, text, collapsed, created_at, updated_at, deleted_at, server_seq`
)

type scanner interface{ Scan(...any) error }

func scanPage(r scanner) (Page, error) {
	var p Page
	var del sql.NullString
	if err := r.Scan(&p.ID, &p.Title, &p.CreatedAt, &p.UpdatedAt, &del, &p.ServerSeq); err != nil {
		return Page{}, err
	}
	if del.Valid {
		p.DeletedAt = &del.String
	}
	return p, nil
}

func scanBlock(r scanner) (Block, error) {
	var b Block
	var parent, del sql.NullString
	if err := r.Scan(&b.ID, &b.PageID, &parent, &b.SortKey, &b.Text, &b.Collapsed,
		&b.CreatedAt, &b.UpdatedAt, &del, &b.ServerSeq); err != nil {
		return Block{}, err
	}
	if parent.Valid {
		b.ParentID = &parent.String
	}
	if del.Valid {
		b.DeletedAt = &del.String
	}
	return b, nil
}

// ChangeSet is one page of the change feed.
type ChangeSet struct {
	Changes []Change
	Cursor  int64 // highest server_seq emitted; == since when empty
	HasMore bool
	MaxSeq  int64 // the counter now
}

// Changes returns up to limit rows of either kind with server_seq > since,
// in server_seq order, tombstones included.
func (db *DB) Changes(ctx context.Context, since int64, limit int) (ChangeSet, error) {
	if limit <= 0 {
		limit = 500
	}
	var all []Change
	rows, err := db.QueryContext(ctx,
		`SELECT `+pageCols+` FROM pages WHERE server_seq > ? ORDER BY server_seq LIMIT ?`, since, limit+1)
	if err != nil {
		return ChangeSet{}, err
	}
	for rows.Next() {
		p, err := scanPage(rows)
		if err != nil {
			rows.Close()
			return ChangeSet{}, err
		}
		all = append(all, Change{Kind: KindPage, Page: &p})
	}
	rows.Close()
	rows, err = db.QueryContext(ctx,
		`SELECT `+blockCols+` FROM blocks WHERE server_seq > ? ORDER BY server_seq LIMIT ?`, since, limit+1)
	if err != nil {
		return ChangeSet{}, err
	}
	for rows.Next() {
		b, err := scanBlock(rows)
		if err != nil {
			rows.Close()
			return ChangeSet{}, err
		}
		all = append(all, Change{Kind: KindBlock, Block: &b})
	}
	rows.Close()
	// Each table contributed its own smallest limit+1, so the merged smallest
	// limit+1 are exactly the global ones.
	sort.Slice(all, func(i, j int) bool { return all[i].seq() < all[j].seq() })
	cs := ChangeSet{Cursor: since}
	if len(all) > limit {
		cs.HasMore = true
		all = all[:limit]
	}
	cs.Changes = all
	if n := len(all); n > 0 {
		cs.Cursor = all[n-1].seq()
	}
	if cs.MaxSeq, err = db.MaxSeq(ctx); err != nil {
		return ChangeSet{}, err
	}
	return cs, nil
}

// Rejection is one pushed row the merge did not apply. Row is the stored
// version when there is one.
type Rejection struct {
	Kind   Kind
	ID     string
	Reason string // invalid | stale | duplicate | clock_drift
	Detail string
	Row    *Change
}

// ApplyResult is what Apply did with a batch.
type ApplyResult struct {
	Applied  []Change
	Rejected []Rejection
}

// Apply merges a pushed batch in one transaction under whole-row
// last-writer-wins: a row is written only when its updated_at HLC is strictly
// greater than the stored one (equal is a duplicate, smaller is stale), and
// each written row takes the next server_seq. A bad row is rejected on its
// own; it never fails the batch.
func (db *DB) Apply(ctx context.Context, in []Change) (ApplyResult, error) {
	var res ApplyResult
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return res, err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	for _, c := range in {
		if err := db.applyOne(ctx, tx, c, &res); err != nil {
			return ApplyResult{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return ApplyResult{}, err
	}
	return res, nil
}

func (db *DB) applyOne(ctx context.Context, tx *sql.Tx, c Change, res *ApplyResult) error {
	reject := func(reason, detail string, stored *Change) {
		res.Rejected = append(res.Rejected, Rejection{Kind: c.Kind, ID: c.ID(), Reason: reason, Detail: detail, Row: stored})
	}
	if (c.Kind == KindPage) != (c.Page != nil) || (c.Kind == KindBlock) != (c.Block != nil) ||
		(c.Kind != KindPage && c.Kind != KindBlock) {
		reject("invalid", "unknown kind: "+string(c.Kind), nil)
		return nil
	}
	stored, found, err := getForSync(ctx, tx, c.Kind, c.ID())
	if err != nil {
		return err
	}
	var storedPtr *Change
	if found {
		storedPtr = &stored
	}
	var detail string
	if c.Page != nil {
		detail = ValidatePage(*c.Page)
	} else {
		detail = ValidateBlock(*c.Block)
	}
	if detail != "" {
		reject("invalid", detail, storedPtr)
		return nil
	}
	remote, _ := hlc.ParseHLC(c.UpdatedAt())
	if _, err := db.clock.Update(remote); err != nil {
		if errors.Is(err, hlc.ErrClockDrift) {
			reject("clock_drift", "remote HLC is too far ahead of the server clock", storedPtr)
			return nil
		}
		return err
	}
	if found {
		switch cmp := strings.Compare(c.UpdatedAt(), stored.UpdatedAt()); {
		case cmp < 0:
			reject("stale", "", storedPtr)
			return nil
		case cmp == 0:
			reject("duplicate", "", storedPtr)
			return nil
		}
	}
	seq, err := nextSeq(ctx, tx)
	if err != nil {
		return err
	}
	switch c.Kind {
	case KindPage:
		p := *c.Page
		p.ServerSeq = seq
		_, err = tx.ExecContext(ctx, `INSERT INTO pages (`+pageCols+`) VALUES (?,?,?,?,?,?)
			ON CONFLICT (id) DO UPDATE SET title=excluded.title, created_at=excluded.created_at,
			updated_at=excluded.updated_at, deleted_at=excluded.deleted_at, server_seq=excluded.server_seq`,
			p.ID, p.Title, p.CreatedAt, p.UpdatedAt, p.DeletedAt, p.ServerSeq)
		res.Applied = append(res.Applied, Change{Kind: KindPage, Page: &p})
	case KindBlock:
		b := *c.Block
		b.ServerSeq = seq
		_, err = tx.ExecContext(ctx, `INSERT INTO blocks (`+blockCols+`) VALUES (?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT (id) DO UPDATE SET page_id=excluded.page_id, parent_id=excluded.parent_id,
			sort_key=excluded.sort_key, text=excluded.text, collapsed=excluded.collapsed,
			created_at=excluded.created_at, updated_at=excluded.updated_at,
			deleted_at=excluded.deleted_at, server_seq=excluded.server_seq`,
			b.ID, b.PageID, b.ParentID, b.SortKey, b.Text, b.Collapsed, b.CreatedAt, b.UpdatedAt, b.DeletedAt, b.ServerSeq)
		res.Applied = append(res.Applied, Change{Kind: KindBlock, Block: &b})
	}
	return err
}

func getForSync(ctx context.Context, tx *sql.Tx, k Kind, id string) (Change, bool, error) {
	switch k {
	case KindPage:
		p, err := scanPage(tx.QueryRowContext(ctx, `SELECT `+pageCols+` FROM pages WHERE id = ?`, id))
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, false, nil
		}
		return Change{Kind: KindPage, Page: &p}, err == nil, err
	case KindBlock:
		b, err := scanBlock(tx.QueryRowContext(ctx, `SELECT `+blockCols+` FROM blocks WHERE id = ?`, id))
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, false, nil
		}
		return Change{Kind: KindBlock, Block: &b}, err == nil, err
	}
	return Change{}, false, nil
}
