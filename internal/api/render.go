package api

import (
	"context"

	"gitea.internal.joshquinto.com/josh/gtd/internal/domain"
)

type contextRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type itemDTO struct {
	ID          string       `json:"id"`
	Title       string       `json:"title"`
	Note        string       `json:"note"`
	Status      string       `json:"status"`
	ProjectID   *string      `json:"project_id"`
	CompletedAt *string      `json:"completed_at"`
	CreatedAt   string       `json:"created_at"`
	UpdatedAt   string       `json:"updated_at"`
	ServerSeq   int64        `json:"server_seq"`
	Contexts    []contextRef `json:"contexts"`
}

type projectDTO struct {
	ID          string  `json:"id"`
	Title       string  `json:"title"`
	Outcome     string  `json:"outcome"`
	Status      string  `json:"status"`
	CompletedAt *string `json:"completed_at"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
	ServerSeq   int64   `json:"server_seq"`
}

type contextDTO struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
	ServerSeq int64  `json:"server_seq"`
}

func toProjectDTO(p domain.Project) projectDTO {
	return projectDTO{
		ID:          p.Id,
		Title:       p.Title,
		Outcome:     p.Outcome,
		Status:      string(p.Status),
		CompletedAt: p.CompletedAt,
		CreatedAt:   p.CreatedAt,
		UpdatedAt:   p.UpdatedAt,
		ServerSeq:   p.ServerSeq,
	}
}

func toContextDTO(c domain.Context) contextDTO {
	return contextDTO{
		ID:        c.Id,
		Name:      c.Name,
		CreatedAt: c.CreatedAt,
		UpdatedAt: c.UpdatedAt,
		ServerSeq: c.ServerSeq,
	}
}

// itemDTOWithContexts loads an item's live context links and builds its DTO.
func (s *server) itemDTOWithContexts(ctx context.Context, it domain.Item) (itemDTO, error) {
	links, err := s.links.ListForItem(ctx, it.Id)
	if err != nil {
		return itemDTO{}, err
	}
	refs := make([]contextRef, 0, len(links))
	for _, c := range links {
		refs = append(refs, contextRef{ID: c.Id, Name: c.Name})
	}
	return itemDTO{
		ID:          it.Id,
		Title:       it.Title,
		Note:        it.Note,
		Status:      string(it.Status),
		ProjectID:   it.ProjectID,
		CompletedAt: it.CompletedAt,
		CreatedAt:   it.CreatedAt,
		UpdatedAt:   it.UpdatedAt,
		ServerSeq:   it.ServerSeq,
		Contexts:    refs,
	}, nil
}

func (s *server) itemDTOs(ctx context.Context, items []domain.Item) ([]itemDTO, error) {
	out := make([]itemDTO, 0, len(items))
	for _, it := range items {
		dto, err := s.itemDTOWithContexts(ctx, it)
		if err != nil {
			return nil, err
		}
		out = append(out, dto)
	}
	return out, nil
}
