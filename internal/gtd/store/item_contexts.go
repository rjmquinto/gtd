package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

// ItemContextStore issues SQL for the item_contexts join table.
type ItemContextStore struct {
	db *DB
}

// NewItemContextStore returns an ItemContextStore backed by db.
func NewItemContextStore(db *DB) *ItemContextStore { return &ItemContextStore{db: db} }

// Link connects itemID to contextID. It is idempotent: if an active link
// exists it is a no-op; if only a tombstoned link exists a brand-new row (new
// id) is inserted. A missing/tombstoned item or context is domain.ErrNotFound.
func (s *ItemContextStore) Link(ctx context.Context, itemID, contextID string) error {
	return s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := requireLive(ctx, tx, "items", itemID); err != nil {
			return err
		}
		if err := requireLive(ctx, tx, "contexts", contextID); err != nil {
			return err
		}

		var existing string
		err := tx.QueryRowContext(ctx,
			`SELECT id FROM item_contexts WHERE item_id = ? AND context_id = ? AND deleted_at IS NULL LIMIT 1`,
			itemID, contextID).Scan(&existing)
		if err == nil {
			return nil // active link already present
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		now := s.db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx,
			`INSERT INTO item_contexts (id, item_id, context_id, created_at, updated_at, deleted_at, server_seq)
			 VALUES (?, ?, ?, ?, ?, NULL, ?)`,
			ids.NewID(), itemID, contextID, now, now, seq)
		return err
	})
}

// Unlink tombstones the active link between itemID and contextID. No active
// link is a no-op.
func (s *ItemContextStore) Unlink(ctx context.Context, itemID, contextID string) error {
	return s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var id string
		err := tx.QueryRowContext(ctx,
			`SELECT id FROM item_contexts WHERE item_id = ? AND context_id = ? AND deleted_at IS NULL LIMIT 1`,
			itemID, contextID).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		now := s.db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx,
			`UPDATE item_contexts SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
			now, now, seq, id)
		return err
	})
}

// ListForItem returns the live contexts linked to itemID, ordered by name.
func (s *ItemContextStore) ListForItem(ctx context.Context, itemID string) ([]domain.Context, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT c.id, c.name, c.created_at, c.updated_at, c.deleted_at, c.server_seq
		   FROM item_contexts ic
		   JOIN contexts c ON c.id = ic.context_id
		  WHERE ic.item_id = ? AND ic.deleted_at IS NULL AND c.deleted_at IS NULL
		  ORDER BY c.name COLLATE NOCASE, c.id`, itemID)
	if err != nil {
		return nil, err
	}
	return collectContexts(rows)
}

// requireLive returns domain.ErrNotFound unless table has a non-tombstoned row
// with the given id.
func requireLive(ctx context.Context, tx *sql.Tx, table, id string) error {
	var got string
	// table is a trusted constant, never user input.
	err := tx.QueryRowContext(ctx,
		fmt.Sprintf(`SELECT id FROM %s WHERE id = ? AND deleted_at IS NULL`, table), id).Scan(&got)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("%w: %s %s", domain.ErrNotFound, table, id)
	}
	return err
}
