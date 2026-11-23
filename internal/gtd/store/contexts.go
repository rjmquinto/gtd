package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

// ContextStore issues SQL for the contexts table.
type ContextStore struct {
	db *DB
}

// NewContextStore returns a ContextStore backed by db.
func NewContextStore(db *DB) *ContextStore { return &ContextStore{db: db} }

// ContextPatch is a partial update; a nil pointer leaves the column untouched.
type ContextPatch struct {
	Name *string
}

const contextCols = `id, name, created_at, updated_at, deleted_at, server_seq`

// ErrDuplicateContext reports a case-insensitive name collision with a live
// context. It wraps domain.ErrValidation so the api maps it to 422.
var ErrDuplicateContext = fmt.Errorf("%w: context name already exists", domain.ErrValidation)

// Create inserts a new context. A live context with the same name (case-
// insensitive) yields ErrDuplicateContext.
func (s *ContextStore) Create(ctx context.Context, in domain.Context) (domain.Context, error) {
	if in.Id == "" {
		in.Id = ids.NewID()
	}
	now := s.db.clock.Now().String()
	in.CreatedAt, in.UpdatedAt = now, now
	in.DeletedAt = nil

	err := s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		taken, err := nameTaken(ctx, tx, in.Name, "")
		if err != nil {
			return err
		}
		if taken {
			return ErrDuplicateContext
		}
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		in.ServerSeq = seq
		_, err = tx.ExecContext(ctx,
			`INSERT INTO contexts (`+contextCols+`) VALUES (?, ?, ?, ?, ?, ?)`,
			in.Id, in.Name, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
		return err
	})
	if err != nil {
		return domain.Context{}, err
	}
	return in, nil
}

// Get returns the context by id; missing or tombstoned is domain.ErrNotFound.
func (s *ContextStore) Get(ctx context.Context, id string) (domain.Context, error) {
	return scanContext(s.db.QueryRowContext(ctx,
		`SELECT `+contextCols+` FROM contexts WHERE id = ? AND deleted_at IS NULL`, id))
}

// List returns all non-tombstoned contexts, ordered by name.
func (s *ContextStore) List(ctx context.Context) ([]domain.Context, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+contextCols+` FROM contexts WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`)
	if err != nil {
		return nil, err
	}
	return collectContexts(rows)
}

// Update renames the context. A collision with another live context yields
// ErrDuplicateContext.
func (s *ContextStore) Update(ctx context.Context, id string, patch ContextPatch) (domain.Context, error) {
	var out domain.Context
	err := s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := scanContext(tx.QueryRowContext(ctx,
			`SELECT `+contextCols+` FROM contexts WHERE id = ? AND deleted_at IS NULL`, id))
		if err != nil {
			return err
		}
		if patch.Name != nil {
			taken, err := nameTaken(ctx, tx, *patch.Name, id)
			if err != nil {
				return err
			}
			if taken {
				return ErrDuplicateContext
			}
			cur.Name = *patch.Name
		}
		now := s.db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		cur.ServerSeq = seq
		cur.UpdatedAt = now
		_, err = tx.ExecContext(ctx,
			`UPDATE contexts SET name = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
			cur.Name, cur.UpdatedAt, cur.ServerSeq, id)
		if err != nil {
			return err
		}
		out = cur
		return nil
	})
	if err != nil {
		return domain.Context{}, err
	}
	return out, nil
}

// SoftDelete tombstones the context. Its item_contexts links are cascaded by
// the caller-facing Unlink path; here we only tombstone the context row and its
// active links.
func (s *ContextStore) SoftDelete(ctx context.Context, id string) error {
	return s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		now := s.db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx,
			`UPDATE contexts SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ? AND deleted_at IS NULL`,
			now, now, seq, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return fmt.Errorf("%w: context %s", domain.ErrNotFound, id)
		}

		rows, err := tx.QueryContext(ctx,
			`SELECT id FROM item_contexts WHERE context_id = ? AND deleted_at IS NULL`, id)
		if err != nil {
			return err
		}
		var linkIDs []string
		for rows.Next() {
			var lid string
			if err := rows.Scan(&lid); err != nil {
				rows.Close()
				return err
			}
			linkIDs = append(linkIDs, lid)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		rows.Close()

		for _, lid := range linkIDs {
			lnow := s.db.clock.Now().String()
			lseq, err := nextSeq(ctx, tx)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx,
				`UPDATE item_contexts SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
				lnow, lnow, lseq, lid); err != nil {
				return err
			}
		}
		return nil
	})
}

// nameTaken reports whether a live context other than exceptID has name (case-
// insensitive).
func nameTaken(ctx context.Context, tx *sql.Tx, name, exceptID string) (bool, error) {
	var found string
	err := tx.QueryRowContext(ctx,
		`SELECT id FROM contexts WHERE lower(name) = lower(?) AND deleted_at IS NULL AND id <> ? LIMIT 1`,
		strings.TrimSpace(name), exceptID).Scan(&found)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func scanContext(r rowScanner) (domain.Context, error) {
	var (
		c         domain.Context
		deletedAt sql.NullString
	)
	err := r.Scan(&c.Id, &c.Name, &c.CreatedAt, &c.UpdatedAt, &deletedAt, &c.ServerSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Context{}, fmt.Errorf("%w: context", domain.ErrNotFound)
	}
	if err != nil {
		return domain.Context{}, err
	}
	if deletedAt.Valid {
		c.DeletedAt = &deletedAt.String
	}
	return c, nil
}

func collectContexts(rows *sql.Rows) ([]domain.Context, error) {
	defer rows.Close()
	out := []domain.Context{}
	for rows.Next() {
		c, err := scanContext(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}
