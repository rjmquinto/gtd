package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// M26: the notes hand-off ledger (migrations/00009_note_exports.sql). The
// exporter in internal/notes drives these four calls; nothing else touches the
// note_exports table, and nothing here is part of the sync feed.

// Note export states.
const (
	NoteExportPending   = "pending"
	NoteExportDone      = "done"
	NoteExportAbandoned = "abandoned"
)

// NoteExport is one ledger row.
type NoteExport struct {
	ItemID      string
	Path        string
	ExportedHLC string
	SHA256      string
	State       string
}

// PendingReference is a live reference item waiting to be handed off, with
// what the exporter needs to render and place it.
type PendingReference struct {
	ID        string
	Title     string
	Note      string
	CreatedAt string // HLC
	UpdatedAt string // HLC
	// ProjectTitle is the title of the item's project while that project is
	// live, else "".
	ProjectTitle string
	// Export is the item's ledger row, or nil when it has none.
	Export *NoteExport
}

// PendingReferences returns up to limit live reference items, oldest first by
// (created_at, id), each with its live project title and its ledger row.
func (db *DB) PendingReferences(ctx context.Context, limit int) ([]PendingReference, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT i.id, i.title, i.note, i.created_at, i.updated_at,
		       COALESCE(p.title, ''),
		       e.path, e.exported_hlc, e.sha256, e.state
		FROM items i
		LEFT JOIN projects p ON p.id = i.project_id AND p.deleted_at IS NULL
		LEFT JOIN note_exports e ON e.item_id = i.id
		WHERE i.deleted_at IS NULL AND i.status = 'reference'
		ORDER BY i.created_at, i.id
		LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PendingReference
	for rows.Next() {
		var r PendingReference
		var path, hlc, sum, state sql.NullString
		if err := rows.Scan(&r.ID, &r.Title, &r.Note, &r.CreatedAt, &r.UpdatedAt,
			&r.ProjectTitle, &path, &hlc, &sum, &state); err != nil {
			return nil, err
		}
		if path.Valid {
			r.Export = &NoteExport{
				ItemID: r.ID, Path: path.String, ExportedHLC: hlc.String,
				SHA256: sum.String, State: state.String,
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// AbandonStaleNoteExports marks every pending ledger row whose item is no
// longer a live reference as abandoned. Its file is left in place: the item
// was undone, re-clarified or deleted elsewhere after the file was written.
// Returns how many rows it marked.
func (db *DB) AbandonStaleNoteExports(ctx context.Context) (int64, error) {
	res, err := db.ExecContext(ctx, `
		UPDATE note_exports SET state = 'abandoned'
		WHERE state = 'pending' AND item_id NOT IN (
			SELECT id FROM items WHERE deleted_at IS NULL AND status = 'reference')`)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// BeginNoteExport records, BEFORE the file is written, that itemID is being
// written to path from the item version hlc with content digest sum. It
// replaces any earlier row for the item.
func (db *DB) BeginNoteExport(ctx context.Context, itemID, path, hlc, sum string) error {
	_, err := db.ExecContext(ctx, `
		INSERT INTO note_exports (item_id, path, exported_hlc, sha256, state, created_at)
		VALUES (?, ?, ?, ?, 'pending', ?)
		ON CONFLICT (item_id) DO UPDATE SET
			path = excluded.path, exported_hlc = excluded.exported_hlc,
			sha256 = excluded.sha256, state = 'pending'`,
		itemID, path, hlc, sum, db.clock.Now().String())
	return err
}

// ErrNoPendingExport is returned by FinishNoteExport when itemID has no
// pending ledger row.
var ErrNoPendingExport = errors.New("no pending note export")

// FinishNoteExport is called AFTER the file is durably on disk. In ONE
// transaction it tombstones the item and its context links — only if the item
// is still live, still a reference, and still at the exported version hlc —
// and marks the ledger row done. It reports whether the tombstone happened.
// When the item has moved on, nothing is written and the row stays pending,
// for the next pass to rewrite or abandon.
func (db *DB) FinishNoteExport(ctx context.Context, itemID, hlc string) (bool, error) {
	done := false
	err := db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var state, exported string
		err := tx.QueryRowContext(ctx,
			`SELECT state, exported_hlc FROM note_exports WHERE item_id = ?`, itemID,
		).Scan(&state, &exported)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && state != NoteExportPending) {
			return fmt.Errorf("%w: item %s", ErrNoPendingExport, itemID)
		}
		if err != nil {
			return err
		}
		if exported != hlc {
			return nil
		}
		now := db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE items SET deleted_at = ?, updated_at = ?, server_seq = ?
			WHERE id = ? AND deleted_at IS NULL AND status = 'reference' AND updated_at = ?`,
			now, now, seq, itemID, hlc)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			// Moved on since the file was written. The counter bump rolls back
			// with the transaction.
			return errRollback
		}
		if err := tombstoneItemLinks(ctx, tx, db.clock, itemID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE note_exports SET state = 'done' WHERE item_id = ?`, itemID); err != nil {
			return err
		}
		done = true
		return nil
	})
	if errors.Is(err, errRollback) {
		return false, nil
	}
	return done, err
}

// errRollback aborts a withTx transaction without it being a failure.
var errRollback = errors.New("rollback")

// NoteExportFor returns itemID's ledger row, or nil when it has none.
func (db *DB) NoteExportFor(ctx context.Context, itemID string) (*NoteExport, error) {
	e := NoteExport{ItemID: itemID}
	err := db.QueryRowContext(ctx,
		`SELECT path, exported_hlc, sha256, state FROM note_exports WHERE item_id = ?`, itemID,
	).Scan(&e.Path, &e.ExportedHLC, &e.SHA256, &e.State)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}
