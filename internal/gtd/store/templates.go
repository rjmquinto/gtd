package store

import (
	"database/sql"
	"errors"
	"fmt"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// Project templates (M23) are written only through sync: there is no REST
// CRUD and so no TemplateStore. This file holds the column list and the
// scanner the change feed and Apply share.

const projectTemplateCols = `id, name, outcome, note, actions, created_at, updated_at, deleted_at, server_seq`

func scanProjectTemplate(r rowScanner) (domain.ProjectTemplate, error) {
	var t domain.ProjectTemplate
	var deletedAt sql.NullString
	err := r.Scan(&t.Id, &t.Name, &t.Outcome, &t.Note, &t.Actions,
		&t.CreatedAt, &t.UpdatedAt, &deletedAt, &t.ServerSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ProjectTemplate{}, fmt.Errorf("%w: project_template", domain.ErrNotFound)
	}
	if err != nil {
		return domain.ProjectTemplate{}, err
	}
	if deletedAt.Valid {
		t.DeletedAt = &deletedAt.String
	}
	return t, nil
}
