package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

// ProjectStore issues SQL for the projects table.
type ProjectStore struct {
	db *DB
}

// NewProjectStore returns a ProjectStore backed by db.
func NewProjectStore(db *DB) *ProjectStore { return &ProjectStore{db: db} }

// ProjectFilter narrows a List query.
type ProjectFilter struct {
	Status *domain.ProjectStatus
}

// ProjectPatch is a partial update; a nil pointer leaves the column untouched.
// ClearSourceItemID sets source_item_id to NULL (it wins over SourceItemID).
type ProjectPatch struct {
	Title             *string
	Outcome           *string
	Note              *string
	Status            *domain.ProjectStatus
	SourceItemID      *string
	ClearSourceItemID bool
}

const projectCols = `id, title, outcome, note, status, source_item_id, completed_at, created_at, updated_at, deleted_at, server_seq`

// Create inserts a new project.
func (s *ProjectStore) Create(ctx context.Context, in domain.Project) (domain.Project, error) {
	if in.Id == "" {
		in.Id = ids.NewID()
	}
	if in.Status == "" {
		in.Status = domain.ProjectActive
	}
	now := s.db.clock.Now().String()
	in.CreatedAt, in.UpdatedAt = now, now
	in.DeletedAt = nil
	if in.Status == domain.ProjectDone {
		in.CompletedAt = &now
	} else {
		in.CompletedAt = nil
	}

	err := s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		in.ServerSeq = seq
		_, err = tx.ExecContext(ctx,
			`INSERT INTO projects (`+projectCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			in.Id, in.Title, in.Outcome, in.Note, string(in.Status), in.SourceItemID, in.CompletedAt,
			in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
		return err
	})
	if err != nil {
		return domain.Project{}, err
	}
	return in, nil
}

// Get returns the project by id; missing or tombstoned is domain.ErrNotFound.
func (s *ProjectStore) Get(ctx context.Context, id string) (domain.Project, error) {
	return scanProject(s.db.QueryRowContext(ctx,
		`SELECT `+projectCols+` FROM projects WHERE id = ? AND deleted_at IS NULL`, id))
}

// List returns non-tombstoned projects matching filter, ordered by created_at.
func (s *ProjectStore) List(ctx context.Context, filter ProjectFilter) ([]domain.Project, error) {
	q := `SELECT ` + projectCols + ` FROM projects WHERE deleted_at IS NULL`
	var args []any
	if filter.Status != nil {
		q += ` AND status = ?`
		args = append(args, string(*filter.Status))
	}
	q += ` ORDER BY created_at, id`
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Project{}
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ListItems returns the non-tombstoned items belonging to projectID.
func (s *ProjectStore) ListItems(ctx context.Context, projectID string) ([]domain.Item, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+itemCols+` FROM items WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_key, created_at, id`,
		projectID)
	if err != nil {
		return nil, err
	}
	return collectItems(rows)
}

// Update applies patch and stamps a new updated_at and server_seq.
func (s *ProjectStore) Update(ctx context.Context, id string, patch ProjectPatch) (domain.Project, error) {
	var out domain.Project
	err := s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := scanProject(tx.QueryRowContext(ctx,
			`SELECT `+projectCols+` FROM projects WHERE id = ? AND deleted_at IS NULL`, id))
		if err != nil {
			return err
		}
		if patch.Title != nil {
			cur.Title = *patch.Title
		}
		if patch.Outcome != nil {
			cur.Outcome = *patch.Outcome
		}
		if patch.Note != nil {
			cur.Note = *patch.Note
		}
		if patch.Status != nil {
			cur.Status = *patch.Status
		}
		switch {
		case patch.ClearSourceItemID:
			cur.SourceItemID = nil
		case patch.SourceItemID != nil:
			v := *patch.SourceItemID
			cur.SourceItemID = &v
		}
		now := s.db.clock.Now().String()
		switch {
		case cur.Status == domain.ProjectDone && cur.CompletedAt == nil:
			cur.CompletedAt = &now
		case cur.Status != domain.ProjectDone:
			cur.CompletedAt = nil
		}
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		cur.ServerSeq = seq
		cur.UpdatedAt = now
		_, err = tx.ExecContext(ctx,
			`UPDATE projects SET title = ?, outcome = ?, note = ?, status = ?, source_item_id = ?, completed_at = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
			cur.Title, cur.Outcome, cur.Note, string(cur.Status), cur.SourceItemID, cur.CompletedAt, cur.UpdatedAt, cur.ServerSeq, id)
		if err != nil {
			return err
		}
		out = cur
		return nil
	})
	if err != nil {
		return domain.Project{}, err
	}
	return out, nil
}

// SoftDelete tombstones the project, every non-tombstoned child item (M24:
// deleting a project deletes its actions, whatever their status), and every
// live context link on those children. Each row gets its own fresh server_seq.
// Already-tombstoned children are left alone. The client's deleteProject
// writes the same set.
func (s *ProjectStore) SoftDelete(ctx context.Context, id string) error {
	return s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		now := s.db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx,
			`UPDATE projects SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ? AND deleted_at IS NULL`,
			now, now, seq, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return fmt.Errorf("%w: project %s", domain.ErrNotFound, id)
		}

		rows, err := tx.QueryContext(ctx,
			`SELECT id FROM items WHERE project_id = ? AND deleted_at IS NULL`, id)
		if err != nil {
			return err
		}
		var childIDs []string
		for rows.Next() {
			var cid string
			if err := rows.Scan(&cid); err != nil {
				rows.Close()
				return err
			}
			childIDs = append(childIDs, cid)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		rows.Close()

		for _, cid := range childIDs {
			cnow := s.db.clock.Now().String()
			cseq, err := nextSeq(ctx, tx)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx,
				`UPDATE items SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
				cnow, cnow, cseq, cid); err != nil {
				return err
			}
			if err := tombstoneItemLinks(ctx, tx, s.db.clock, cid); err != nil {
				return err
			}
		}
		return nil
	})
}

func scanProject(r rowScanner) (domain.Project, error) {
	var (
		p            domain.Project
		status       string
		sourceItemID sql.NullString
		completedAt  sql.NullString
		deletedAt    sql.NullString
	)
	err := r.Scan(&p.Id, &p.Title, &p.Outcome, &p.Note, &status, &sourceItemID, &completedAt,
		&p.CreatedAt, &p.UpdatedAt, &deletedAt, &p.ServerSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Project{}, fmt.Errorf("%w: project", domain.ErrNotFound)
	}
	if err != nil {
		return domain.Project{}, err
	}
	p.Status = domain.ProjectStatus(status)
	if sourceItemID.Valid {
		p.SourceItemID = &sourceItemID.String
	}
	if completedAt.Valid {
		p.CompletedAt = &completedAt.String
	}
	if deletedAt.Valid {
		p.DeletedAt = &deletedAt.String
	}
	return p, nil
}
